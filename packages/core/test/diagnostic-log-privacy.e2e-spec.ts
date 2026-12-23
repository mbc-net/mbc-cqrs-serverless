import { spawn, ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'

import {
  CreateTableCommand,
  DynamoDBClient,
  GetItemCommand,
  ListTablesCommand,
  PutItemCommand,
} from '@aws-sdk/client-dynamodb'
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb'
import { Global, Injectable, Logger, Module } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Test, TestingModule } from '@nestjs/testing'

import { DataSyncModule } from '../src/command-events/data-sync.module'
import { DataSyncCommandSfnName } from '../src/command-events/sfn-name.enum'
import { CommandModule } from '../src/commands/command.module'
import { CommandService } from '../src/commands/command.service'
import { DataService } from '../src/commands/data.service'
import { TableType } from '../src/commands/enums'
import { DynamoDbService } from '../src/data-store/dynamodb.service'
import { S3Service } from '../src/data-store/s3.service'
import { SessionService } from '../src/data-store/session.service'
import { DataSyncHandler } from '../src/decorators'
import { DiagnosticLogModule } from '../src/diagnostics/diagnostic-log.module'
import { DiagnosticLogPolicy } from '../src/diagnostics/diagnostic-log-policy'
import { DiagnosticLogService } from '../src/diagnostics/diagnostic-log.service'
import { masterPk, ttlSk } from '../src/helpers'
import { EventModule } from '../src/events/event.module'
import { EventService } from '../src/events/event.services'
import { SnsService } from '../src/queue/sns.service'
import { StepFunctionService } from '../src/step-func/step-function.service'

const canary = 'synthetic-processing-private-value'
const projected: unknown[] = []
@Injectable()
@DataSyncHandler('fixture')
class SyntheticRdsHandler {
  readonly type = 'rds'
  async up(command: unknown) {
    projected.push(command)
  }
  async down() {}
}

/** Runs the normal graph, not the publication-only strict graph. All external wire is captured. */
describe('metadata-only normal processor on native DynamoDB', () => {
  let processHandle: ChildProcess
  let processClosed: Promise<unknown>
  let directory: string
  let native: DynamoDBClient
  let store: DynamoDbService
  let module: TestingModule
  let commands: CommandService
  let data: DataService
  let events: EventService
  let commandTable: string
  let historyTable: string
  const originalEnv = { ...process.env }
  const logs: unknown[][] = []
  const startExecution = jest
    .fn()
    .mockResolvedValue({ executionArn: 'synthetic' })
  const publish = jest.fn().mockResolvedValue(undefined)
  const s3 = { putItem: jest.fn(), getItem: jest.fn() }

  beforeAll(async () => {
    const home = process.env.STRICT_INLINE_DYNAMODB_HOME
    if (!home || !existsSync(join(home, 'DynamoDBLocal.jar')))
      throw new Error('STRICT_INLINE_DYNAMODB_HOME must name DynamoDB Local')
    for (const method of [
      'debug',
      'log',
      'warn',
      'error',
      'verbose',
      'fatal',
    ] as const)
      jest.spyOn(Logger.prototype, method).mockImplementation((...args) => {
        logs.push(args)
      })
    for (const method of [
      'debug',
      'info',
      'warn',
      'error',
      'trace',
      'log',
    ] as const)
      jest.spyOn(console, method).mockImplementation((...args) => {
        logs.push(args)
      })
    Object.assign(process.env, {
      AWS_ACCESS_KEY_ID: 'local',
      AWS_SECRET_ACCESS_KEY: 'local',
      AWS_EC2_METADATA_DISABLED: 'true',
      AWS_PROFILE: '',
      AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
      AWS_CONFIG_FILE: '/dev/null',
    })
    delete process.env.AWS_SESSION_TOKEN
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer()
      server.on('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        const value = typeof address === 'object' && address?.port
        server.close((error) =>
          error || !value
            ? reject(error ?? new Error('No local port'))
            : resolve(value),
        )
      })
    })
    directory = mkdtempSync(join(tmpdir(), 'diagnostic-native-ddb-'))
    processHandle = spawn(
      'java',
      [
        `-Djava.library.path=${join(home, 'DynamoDBLocal_lib')}`,
        '-jar',
        join(home, 'DynamoDBLocal.jar'),
        '-inMemory',
        '-sharedDb',
        '-port',
        String(port),
      ],
      { cwd: directory, stdio: 'ignore' },
    )
    processClosed = new Promise((resolve) =>
      processHandle.once('close', resolve),
    )
    const endpoint = `http://127.0.0.1:${port}`
    native = new DynamoDBClient({
      endpoint,
      region: 'us-east-1',
      credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
      maxAttempts: 1,
    })
    const deadline = Date.now() + 20000
    while (true) {
      try {
        await native.send(new ListTablesCommand({}))
        break
      } catch {
        if (Date.now() > deadline || processHandle.exitCode !== null)
          throw new Error('Isolated DynamoDB Local did not start')
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
    const config = new ConfigService({
      NODE_ENV: 'test',
      APP_NAME: `diagnostic-${process.pid}-${Date.now()}`,
      DYNAMODB_ENDPOINT: endpoint,
      DYNAMODB_REGION: 'us-east-1',
      ATTRIBUTE_LIMIT_SIZE: 256 * 1024,
      RYW_SESSION_TTL_MINUTES: '5',
    })
    @Global()
    @Module({
      providers: [
        { provide: ConfigService, useValue: config },
        { provide: S3Service, useValue: s3 },
        { provide: SnsService, useValue: { publish } },
        {
          provide: StepFunctionService,
          useValue: {
            startExecution,
            resumeExecution: jest.fn().mockResolvedValue({}),
          },
        },
        DynamoDbService,
        SessionService,
      ],
      exports: [
        ConfigService,
        S3Service,
        SnsService,
        StepFunctionService,
        DynamoDbService,
        SessionService,
      ],
    })
    class SharedNativeServices {}
    module = await Test.createTestingModule({
      imports: [
        DiagnosticLogModule.register(
          new DiagnosticLogPolicy('metadata-only-v1'),
        ),
        SharedNativeServices,
        EventModule,
        DataSyncModule,
        CommandModule.register({ tableName: 'fixture' }),
      ],
      providers: [SyntheticRdsHandler],
    }).compile()
    store = module.get(DynamoDbService)
    store.client.config.credentials = async () => ({
      accessKeyId: 'local',
      secretAccessKey: 'local',
    })
    // Bound retries for the local fixture without altering production client defaults.
    store.client.config.maxAttempts = async () => 1
    commandTable = store.getTableName('fixture', TableType.COMMAND)
    historyTable = store.getTableName('fixture', TableType.HISTORY)
    for (const TableName of [
      commandTable,
      store.getTableName('fixture', TableType.DATA),
      historyTable,
      store.getTableName('master', TableType.DATA),
      `test-${config.get('APP_NAME')}-session`,
    ]) {
      await native.send(
        new CreateTableCommand({
          TableName,
          BillingMode: 'PAY_PER_REQUEST',
          AttributeDefinitions: [
            { AttributeName: 'pk', AttributeType: 'S' },
            { AttributeName: 'sk', AttributeType: 'S' },
          ],
          KeySchema: [
            { AttributeName: 'pk', KeyType: 'HASH' },
            { AttributeName: 'sk', KeyType: 'RANGE' },
          ],
        }),
      )
    }
    for (const TableName of [
      commandTable,
      historyTable,
      store.getTableName('fixture', TableType.DATA),
    ]) {
      await native.send(
        new PutItemCommand({
          TableName: store.getTableName('master', TableType.DATA),
          Item: marshall({
            pk: masterPk(canary),
            sk: ttlSk(TableName),
            attributes: { days: 2 },
          }),
        }),
      )
    }
    await module.init()
    commands = module.get(CommandService)
    data = module.get(DataService)
    events = module.get(EventService)
  }, 30000)

  afterAll(async () => {
    await module?.close()
    store?.client.destroy()
    native?.destroy()
    if (processHandle && processHandle.exitCode === null) {
      processHandle.kill('SIGTERM')
      await processClosed
    }
    if (directory) rmSync(directory, { recursive: true, force: true })
    for (const key of Object.keys(process.env))
      if (!(key in originalEnv)) delete process.env[key]
    Object.assign(process.env, originalEnv)
    jest.restoreAllMocks()
  })

  async function read(table: string, pk: string, sk: string) {
    const result = await native.send(
      new GetItemCommand({
        TableName: table,
        Key: marshall({ pk, sk }),
        ConsistentRead: true,
      }),
    )
    return result.Item ? unmarshall(result.Item) : undefined
  }
  async function processVersion(version: number) {
    const image = await native.send(
      new GetItemCommand({
        TableName: commandTable,
        Key: marshall({ pk: `ASSET#${canary}`, sk: `item@${version}` }),
        ConsistentRead: true,
      }),
    )
    const record = {
      eventName: 'INSERT',
      eventSourceARN: `arn:aws:dynamodb:us-east-1:000000000000:table/${commandTable}/stream/synthetic`,
      dynamodb: {
        Keys: marshall({ pk: `ASSET#${canary}`, sk: `item@${version}` }),
        NewImage: image.Item,
      },
    }
    await events.handleDynamoDBEvent({ Records: [record] } as any)
    const executionInput =
      startExecution.mock.calls[startExecution.mock.calls.length - 1][1]
    expect(inspect(executionInput, { depth: null })).toContain(canary)
    let transformed: unknown
    for (const step of [
      DataSyncCommandSfnName.CHECK_VERSION,
      DataSyncCommandSfnName.SET_TTL_COMMAND,
      DataSyncCommandSfnName.HISTORY_COPY,
      DataSyncCommandSfnName.TRANSFORM_DATA,
    ]) {
      const result = await events.handleStepFunctionsEvent({
        context: {
          Execution: { Input: executionInput },
          StateMachine: { Id: 'synthetic' },
          State: { Name: step },
        },
      } as any)
      if (step === DataSyncCommandSfnName.TRANSFORM_DATA) transformed = result
    }
    const handlers = (transformed as any[]).flat(2)
    expect(handlers.map((handler) => handler.result).sort()).toEqual([
      'DataSyncDdsHandler',
      'SyntheticRdsHandler',
    ])
    for (const handler of handlers)
      await events.handleStepFunctionsEvent({
        context: {
          Execution: { Input: executionInput },
          StateMachine: { Id: 'synthetic' },
          State: { Name: DataSyncCommandSfnName.SYNC_DATA },
        },
        input: handler,
      } as any)
    await events.handleStepFunctionsEvent({
      context: {
        Execution: { Input: executionInput },
        StateMachine: { Id: 'synthetic' },
        State: { Name: DataSyncCommandSfnName.FINISH },
      },
    } as any)
  }

  it('preserves publish/session/status/TTL/history/DDS/RDS/notification on the ordinary graph without raw diagnostic values', async () => {
    expect(store.isStrictInline).toBe(false)
    expect(module.get(DiagnosticLogService).enabled).toBe(true)
    const invokeContext = {
      event: {
        requestContext: {
          authorizer: { jwt: { claims: { sub: canary } } },
          http: { sourceIp: canary },
        },
      },
      context: { awsRequestId: canary },
    } as any
    const input = {
      pk: `ASSET#${canary}`,
      sk: 'item',
      id: canary,
      code: 'item',
      tenantCode: canary,
      type: 'ASSET',
      name: canary,
      version: 0,
      attributes: { value: canary },
    }
    await commands.publishAsync(input, { invokeContext })
    const session = await module
      .get(SessionService)
      .get(canary, canary, 'fixture', canary)
    expect(session?.version).toBe(1)
    await processVersion(1)
    expect(
      (await data.getItem({ pk: input.pk, sk: 'item' }))?.attributes,
    ).toEqual({ value: canary })
    await commands.publishAsync(
      { ...input, version: 1, attributes: { value: `${canary}-updated` } },
      { invokeContext },
    )
    await processVersion(2)
    expect((await read(historyTable, input.pk, 'item@1'))?.attributes).toEqual({
      value: canary,
    })
    expect((await read(commandTable, input.pk, 'item@2'))?.status).toBe(
      'finish:FINISHED',
    )
    expect((await data.getItem({ pk: input.pk, sk: 'item' }))?.version).toBe(2)
    expect((await read(commandTable, input.pk, 'item@2'))?.ttl).toBeGreaterThan(
      Math.floor(Date.now() / 1000),
    )
    expect((await read(historyTable, input.pk, 'item@1'))?.ttl).toBeGreaterThan(
      Math.floor(Date.now() / 1000),
    )
    expect(projected).toHaveLength(2)
    expect(startExecution).toHaveBeenCalledTimes(2)
    expect(
      publish.mock.calls.some(
        ([body]) => body.content.status === 'finish:FINISHED',
      ),
    ).toBe(true)
    expect(s3.putItem).not.toHaveBeenCalled()
    expect(inspect(logs, { depth: null })).not.toContain(canary)
    expect(logs.length).toBeGreaterThan(0)
  })
  it('restores ordinary S3-backed attributes and propagates S3 failure with no raw diagnostic', async () => {
    const table = store.getTableName('fixture', TableType.DATA)
    await native.send(
      new PutItemCommand({
        TableName: table,
        Item: marshall({
          pk: `ASSET#${canary}`,
          sk: 's3-item',
          attributes: `s3://synthetic-bucket/${canary}`,
        }),
      }),
    )
    s3.getItem.mockResolvedValueOnce({ value: canary })
    expect(
      (await store.getItem(table, { pk: `ASSET#${canary}`, sk: 's3-item' }))
        ?.attributes,
    ).toEqual({ value: canary })
    expect(s3.getItem).toHaveBeenLastCalledWith(canary)
    const error = new Error(canary)
    s3.getItem.mockRejectedValueOnce(error)
    await expect(
      store.getItem(table, { pk: `ASSET#${canary}`, sk: 's3-item' }),
    ).rejects.toBe(error)
    expect(inspect(logs, { depth: null })).not.toContain(canary)
  })
})
