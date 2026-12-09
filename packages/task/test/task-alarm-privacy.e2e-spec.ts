import { ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  CreateTableCommand,
  DynamoDBClient,
  GetItemCommand,
  ListTablesCommand,
  PutItemCommand,
} from '@aws-sdk/client-dynamodb'
import { PublishCommand } from '@aws-sdk/client-sns'
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb'
import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { DynamoDbService } from '../../core/src/data-store/dynamodb.service'
import { CoreAlarmPrivacyService } from '../../core/src/diagnostics/core-alarm-privacy.service'
import { CoreAlarmPrivacyPolicy } from '../../core/src/diagnostics/core-alarm-privacy-policy'
import { SnsService } from '../../core/src/queue/sns.service'
import { TaskStatusEnum } from '../src/enums/status.enum'
import { TaskSfnEventHandler } from '../src/event/task.sfn.event.handler'
import { TaskModule } from '../src/task.module'
import { MODULE_OPTIONS_TOKEN } from '../src/task.module-definition'
import { TaskService } from '../src/task.service'
import { TASK_ALARM_PRIVACY_REGISTRATION } from '../src/task-alarm-privacy'

const marker = 'synthetic-task-native-private-error'
const mainTopic = 'arn:aws:sns:us-east-1:123456789012:synthetic-main'
const alarmTopic = 'arn:aws:sns:us-east-1:123456789012:synthetic-alarm'

describe('real Task FAILED persistence and separate alarm wire', () => {
  let engine: ChildProcess, closed: Promise<unknown>, directory: string
  let native: DynamoDBClient,
    store: DynamoDbService,
    config: ConfigService,
    sns: SnsService
  let table: string
  const sends: PublishCommand[] = []
  const s3 = { getItem: jest.fn(), putItem: jest.fn() }
  beforeAll(async () => {
    const home = process.env.STRICT_INLINE_DYNAMODB_HOME
    if (!home || !existsSync(join(home, 'DynamoDBLocal.jar')))
      throw new Error('Dedicated DynamoDB Local required')
    const port = await new Promise<number>((resolve, reject) => {
      const listener = createServer()
      listener.on('error', reject)
      listener.listen(0, '127.0.0.1', () => {
        const address = listener.address()
        const value = typeof address === 'object' && address?.port
        listener.close((error) =>
          error || !value
            ? reject(error || new Error('Missing isolated port'))
            : resolve(value),
        )
      })
    })
    directory = mkdtempSync(join(tmpdir(), 'task-alarm-native-'))
    engine = spawn(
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
    closed = new Promise((resolve) => engine.once('close', resolve))
    const endpoint = `http://127.0.0.1:${port}`
    native = new DynamoDBClient({
      endpoint,
      region: 'us-east-1',
      maxAttempts: 1,
      credentials: {
        accessKeyId: 'syntheticLocal',
        secretAccessKey: 'synthetic-local',
      },
    })
    const deadline = Date.now() + 20000
    while (true) {
      try {
        await native.send(new ListTablesCommand({}))
        break
      } catch {
        if (Date.now() > deadline || engine.exitCode !== null)
          throw new Error('Dedicated DynamoDB Local startup failed')
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
    config = new ConfigService({
      NODE_ENV: 'test',
      APP_NAME: `task-alarm-${process.pid}`,
      DYNAMODB_ENDPOINT: endpoint,
      DYNAMODB_REGION: 'us-east-1',
      SNS_TOPIC_ARN: mainTopic,
      SNS_ALARM_TOPIC_ARN: alarmTopic,
    })
    store = new DynamoDbService(config, s3 as any)
    store.client.config.credentials = async () => ({
      accessKeyId: 'syntheticLocal',
      secretAccessKey: 'syntheticLocal',
    })
    store.client.config.maxAttempts = async () => 1
    table = store.getTableName('tasks')
    await native.send(
      new CreateTableCommand({
        TableName: table,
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
    sns = new SnsService(
      {
        getClient: () => ({
          send: async (command: PublishCommand) => {
            sends.push(command)
            return { MessageId: 'synthetic' }
          },
        }),
      } as any,
      config,
    )
  }, 30000)
  beforeEach(() => {
    sends.length = 0
    for (const level of ['debug', 'log', 'warn', 'error'] as const)
      jest.spyOn(Logger.prototype, level).mockImplementation(() => {})
  })
  afterEach(() => jest.restoreAllMocks())
  afterAll(async () => {
    native?.destroy()
    store?.client.destroy()
    if (engine && engine.exitCode === null) {
      engine.kill('SIGTERM')
      await closed
    }
    if (directory) rmSync(directory, { recursive: true, force: true })
  }, 15000)

  function task(privateMode: boolean): TaskService {
    const registration = TaskModule.register({
      taskQueueEventFactory: class {} as any,
      alarmMessagePrivacy: privateMode ? 'metadata-only-v1' : undefined,
    })
    const providers = registration.providers as any[]
    const options = providers.find(
      (provider) => provider.provide === MODULE_OPTIONS_TOKEN,
    )?.useValue
    const marker = providers.find(
      (provider) => provider.provide === TASK_ALARM_PRIVACY_REGISTRATION,
    )?.useValue
    const publisher = new CoreAlarmPrivacyService(
      new CoreAlarmPrivacyPolicy('metadata-only-v1'),
      config,
      sns,
    )
    return new (TaskService as any)(
      store,
      sns,
      config,
      options,
      marker,
      publisher,
    )
  }
  async function seed(sk: string) {
    const key = { pk: 'SFN_TASK#synthetic', sk }
    await native.send(
      new PutItemCommand({
        TableName: table,
        Item: marshall({ ...key, status: TaskStatusEnum.QUEUED }),
      }),
    )
    return key
  }
  async function read(key: { pk: string; sk: string }) {
    const response = await native.send(
      new GetItemCommand({
        TableName: table,
        Key: marshall(key),
        ConsistentRead: true,
      }),
    )
    return response.Item ? unmarshall(response.Item) : undefined
  }
  it.each([false, true])(
    'persists functional stack and status notifications while isolating the alarm (private=%p)',
    async (privateMode) => {
      const service = task(privateMode)
      const key = await seed(privateMode ? 'private' : 'legacy')
      const original = new Error(marker)
      const stack = original.stack
      const handler = new TaskSfnEventHandler({} as any, service, {
        transformStepFunctionTask: jest.fn().mockRejectedValue(original),
      } as any)
      await expect(
        handler.execute({ taskKey: key } as any),
      ).resolves.toBeUndefined()
      const persisted = await read(key)
      expect(persisted).toMatchObject({
        status: TaskStatusEnum.FAILED,
        attributes: { error: stack },
      })
      const normal = sends
        .filter((command) => command.input.TopicArn === mainTopic)
        .map((command) => JSON.parse(String(command.input.Message)))
      expect(normal.map((message) => message.content.status)).toEqual([
        TaskStatusEnum.PROCESSING,
        TaskStatusEnum.FAILED,
      ])
      expect(normal[1]).toMatchObject({
        action: 'sub-task-status',
        content: { attributes: { error: stack } },
      })
      const alarms = sends.filter(
        (command) => command.input.TopicArn === alarmTopic,
      )
      expect(alarms).toHaveLength(1)
      const alarm = JSON.parse(String(alarms[0].input.Message))
      expect(alarms[0].input.MessageAttributes?.action.StringValue).toBe(
        'sfn-alarm',
      )
      if (privateMode) {
        expect(Object.keys(alarm).sort()).toEqual([
          'action',
          'component',
          'count',
          'occurredAt',
          'outcome',
          'reason',
          'schemaVersion',
        ])
        expect(alarm).toMatchObject({
          component: 'task',
          reason: 'task-subtask-failed',
          count: 1,
          schemaVersion: 1,
        })
        expect(String(alarms[0].input.Message)).not.toContain(marker)
      } else
        expect(alarm).toMatchObject({
          pk: key.pk,
          sk: key.sk,
          content: { errorMessage: stack },
        })
      expect(s3.getItem).not.toHaveBeenCalled()
      expect(s3.putItem).not.toHaveBeenCalled()
    },
  )
  it('compares original Error-object conversion in both modes without repairing it', async () => {
    const observations: unknown[] = []
    for (const privateMode of [false, true]) {
      const service = task(privateMode)
      const key = await seed(privateMode ? 'object-private' : 'object-legacy')
      let outcome: unknown = 'resolved'
      try {
        await service.updateStatus(key, TaskStatusEnum.FAILED, {
          error: new Error(marker),
        })
      } catch (error) {
        outcome =
          error instanceof Error
            ? { name: error.name, message: error.message }
            : 'non-error-rejection'
      }
      const stored = await read(key)
      observations.push({
        outcome,
        status: stored?.status,
        attributes: stored?.attributes,
      })
    }
    expect(observations[1]).toEqual(observations[0])
  })
})
