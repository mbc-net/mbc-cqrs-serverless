import {
  CreateTableCommand,
  DeleteTableCommand,
  DynamoDBClient,
  GetItemCommand,
  ListTablesCommand,
  PutItemCommand,
} from '@aws-sdk/client-dynamodb'
import { unmarshall } from '@aws-sdk/util-dynamodb'
import { Global, Logger, Module } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import { ConfigService } from '@nestjs/config'
import { spawn } from 'child_process'
import { existsSync, mkdtempSync, rmSync } from 'fs'
import { createServer } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { inspect } from 'util'

import { S3Service } from '../src/data-store/s3.service'
import { SnsService } from '../src/queue/sns.service'
import { StepFunctionService } from '../src/step-func/step-function.service'
import { CommandModule } from '../src/commands/command.module'
import { DataService } from '../src/commands/data.service'
import { DynamoDbService } from '../src/data-store/dynamodb.service'
import { SessionService } from '../src/data-store/session.service'
import { CommandService } from '../src/commands/command.service'
import { TableType } from '../src/commands/enums'
import { TtlService } from '../src/commands/ttl.service'

/** Actual SDK, core services and isolated DynamoDB Local; no application data. */
describe('strict inline publication on real DynamoDB', () => {
  const safety = { profile: 'strict-inline-v1' as const }
  const marker = 'synthetic-sensitive-value'
  const tenant = 'synthetic-sensitive-tenant'
  const actor = 'synthetic-sensitive-actor'
  let directory: string
  let processHandle: ReturnType<typeof spawn>
  let native: DynamoDBClient
  let dynamo: DynamoDbService
  let commands: CommandService
  let commandTable: string
  let masterTable: string
  let sessionTable: string
  let closeProcess: Promise<void>
  let nativeConfig: ConfigService
  let namedDomain = 0
  const tables: string[] = []
  const requests: Array<{ operation: string; input: any }> = []
  const logs: unknown[][] = []
  let hook:
    | ((
        operation: string,
        input: any,
        forward: () => Promise<any>,
      ) => Promise<any>)
    | undefined
  const priorEnv = {
    AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
    AWS_SESSION_TOKEN: process.env.AWS_SESSION_TOKEN,
    AWS_EC2_METADATA_DISABLED: process.env.AWS_EC2_METADATA_DISABLED,
    AWS_PROFILE: process.env.AWS_PROFILE,
    AWS_SHARED_CREDENTIALS_FILE: process.env.AWS_SHARED_CREDENTIALS_FILE,
    AWS_CONFIG_FILE: process.env.AWS_CONFIG_FILE,
  }
  const s3 = {
    getItem: jest.fn(async () => {
      throw new Error('S3 is prohibited by this fixture')
    }),
    putItem: jest.fn(async () => {
      throw new Error('S3 is prohibited by this fixture')
    }),
  }
  const invoke = {
    event: {
      requestContext: {
        http: { sourceIp: '127.0.0.1' },
        authorizer: { jwt: { claims: { sub: actor } } },
      },
    },
    context: { awsRequestId: 'synthetic-request' },
  } as any
  function input(code: string, attributes: any = { value: marker }): any {
    return {
      pk: `ASSET#${tenant}`,
      sk: code,
      tenantCode: tenant,
      type: 'ASSET',
      id: `ASSET#${tenant}#${code}`,
      code,
      name: 'Synthetic fixture',
      version: 0,
      attributes,
    }
  }
  function hookedAttributes(
    kind: 'prototype' | 'nonenumerable',
    value: string,
    projection: { value: string },
  ) {
    if (kind === 'prototype') {
      return new (class {
        value = value
        toJSON() {
          return projection
        }
      })()
    }
    return Object.defineProperty({ value }, 'toJSON', {
      enumerable: false,
      value: () => projection,
    })
  }
  function commandPuts(): number {
    return requests.filter(
      ({ operation, input: request }) =>
        (operation === 'PutItem' && request.TableName === commandTable) ||
        (operation === 'TransactWriteItems' &&
          request.TransactItems?.some(
            (item: any) => item.Put?.TableName === commandTable,
          )),
    ).length
  }
  function transportFault() {
    return Object.assign(new Error(marker), { code: 'ECONNRESET' })
  }
  async function readNativeCommand(code: string, version = 1) {
    const result = await native.send(
      new GetItemCommand({
        TableName: commandTable,
        Key: { pk: { S: `ASSET#${tenant}` }, sk: { S: `${code}@${version}` } },
        ConsistentRead: true,
      }),
    )
    return result.Item
  }
  async function readCommand(code: string, version = 1) {
    const item = await readNativeCommand(code, version)
    return item ? unmarshall(item) : undefined
  }
  beforeAll(async () => {
    const home = process.env.STRICT_INLINE_DYNAMODB_HOME
    if (!home || !existsSync(join(home, 'DynamoDBLocal.jar'))) {
      throw new Error('STRICT_INLINE_DYNAMODB_HOME must name DynamoDB Local')
    }
    for (const method of [
      'debug',
      'log',
      'warn',
      'error',
      'verbose',
    ] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args) => {
        logs.push(args)
      })
    }
    process.env.AWS_ACCESS_KEY_ID = 'local'
    process.env.AWS_SECRET_ACCESS_KEY = 'local'
    delete process.env.AWS_SESSION_TOKEN
    process.env.AWS_EC2_METADATA_DISABLED = 'true'
    process.env.AWS_PROFILE = ''
    process.env.AWS_SHARED_CREDENTIALS_FILE = '/dev/null'
    process.env.AWS_CONFIG_FILE = '/dev/null'
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer()
      server.on('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        const selected = typeof address === 'object' && address?.port
        server.close((error) => {
          if (error || !selected) reject(error ?? new Error('No local port'))
          else resolve(selected)
        })
      })
    })
    directory = mkdtempSync(join(tmpdir(), 'strict-inline-ddb-'))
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
    closeProcess = new Promise((resolve) =>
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
        if (Date.now() > deadline || processHandle.exitCode !== null) {
          throw new Error('Isolated DynamoDB Local did not start')
        }
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
    const config = new ConfigService({
      NODE_ENV: 'test',
      APP_NAME: `strict-inline-${process.pid}-${Date.now()}`,
      DYNAMODB_ENDPOINT: endpoint,
      DYNAMODB_REGION: 'us-east-1',
      ATTRIBUTE_LIMIT_SIZE: 256 * 1024,
      RYW_SESSION_TTL_MINUTES: '5',
    })
    nativeConfig = config
    // The cast keeps the initial RED behavioral rather than a missing-type error.
    dynamo = new (DynamoDbService as any)(config, s3, safety)
    commandTable = dynamo.getTableName('fixture', TableType.COMMAND)
    masterTable = dynamo.getTableName('master', TableType.DATA)
    sessionTable = `${config.get('NODE_ENV')}-${config.get('APP_NAME')}-session`
    for (const TableName of [commandTable, masterTable, sessionTable]) {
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
      tables.push(TableName)
    }
    const handler = dynamo.client.config.requestHandler
    const handle = handler.handle.bind(handler)
    jest
      .spyOn(handler, 'handle')
      .mockImplementation(async (request: any, options) => {
        const operation = String(request.headers['x-amz-target'])
          .split('.')
          .pop()!
        const body = JSON.parse(Buffer.from(request.body).toString('utf8'))
        requests.push({ operation, input: body })
        const forward = () => handle(request, options)
        return hook ? hook(operation, body, forward) : forward()
      })
    const ttl = new TtlService({ tableName: 'fixture', safety } as any, dynamo)
    const session = new SessionService(dynamo, config)
    commands = new CommandService(
      { tableName: 'fixture', safety } as any,
      dynamo,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {
        getItem: () => {
          throw new Error('Projection prohibited')
        },
      } as any,
      ttl,
      {} as any,
      session,
    )
  }, 30000)
  beforeEach(() => {
    hook = undefined
    requests.length = 0
    logs.length = 0
  })
  afterEach(() => {
    // Error.message/cause are non-enumerable, so JSON alone misses raw errors.
    const serialized = inspect(logs, { depth: null })
    expect(serialized.includes(marker)).toBe(false)
    expect(serialized.includes(tenant)).toBe(false)
    expect(serialized.includes(actor)).toBe(false)
    expect(s3.getItem).not.toHaveBeenCalled()
    expect(s3.putItem).not.toHaveBeenCalled()
  })
  afterAll(async () => {
    hook = undefined
    try {
      for (const TableName of tables) {
        await native.send(new DeleteTableCommand({ TableName }))
      }
    } finally {
      if (dynamo) {
        const lifecycle = (dynamo as any).onModuleDestroy
        if (lifecycle) lifecycle.call(dynamo)
        else dynamo.client.destroy()
      }
      native?.destroy()
      if (processHandle) {
        processHandle.kill('SIGTERM')
        const timer = setTimeout(() => processHandle.kill('SIGKILL'), 3000)
        await closeProcess
        clearTimeout(timer)
      }
      if (directory) rmSync(directory, { recursive: true, force: true })
      for (const [key, value] of Object.entries(priorEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      jest.restoreAllMocks()
    }
  }, 15000)

  it('persists with real TTL lookup and enabled real RYW, using one SDK attempt', async () => {
    expect(await dynamo.client.config.maxAttempts()).toBe(1)
    const result = await commands.publishAsync(input('normal'), {
      invokeContext: invoke,
    })
    expect(result?.version).toBe(1)
    expect(commandPuts()).toBe(1)
    expect(
      requests.some(
        ({ operation, input: body }) =>
          operation === 'GetItem' && body.TableName === masterTable,
      ),
    ).toBe(true)
    expect(
      requests.some(
        ({ operation, input: body }) =>
          operation === 'PutItem' && body.TableName === sessionTable,
      ),
    ).toBe(true)
    expect((await readCommand('normal'))?.attributes).toEqual({ value: marker })
  })
  it('does not replay an accepted command when its native Put response is lost', async () => {
    hook = async (operation, body, forward) => {
      const output = await forward()
      if (operation === 'PutItem' && body.TableName === commandTable)
        throw transportFault()
      return output
    }
    await expect(
      commands.publishAsync(input('lost-command'), { invokeContext: invoke }),
    ).rejects.toThrow()
    expect(commandPuts()).toBe(1)
    expect((await readCommand('lost-command'))?.version).toBe(1)
    expect(
      requests.some(({ input: body }) => body.TableName === sessionTable),
    ).toBe(false)
  })
  it('uses the explicit native version for no-op and subsequent update', async () => {
    const body = input('explicit-update')
    await commands.publishAsync(body, { invokeContext: invoke })
    requests.length = 0
    const noop = await commands.publishAsync(
      { ...body, version: 1 },
      { invokeContext: invoke },
    )
    expect(noop).toBeNull()
    expect(commandPuts()).toBe(0)
    expect(
      requests.some(
        ({ operation, input: request }) =>
          operation === 'GetItem' &&
          request.TableName === commandTable &&
          request.ConsistentRead === true &&
          request.Key.sk.S === 'explicit-update@1',
      ),
    ).toBe(true)
    const updated = await commands.publishAsync(
      { ...body, version: 1, attributes: { value: `${marker}-updated` } },
      { invokeContext: invoke },
    )
    expect(updated?.version).toBe(2)
    expect(commandPuts()).toBe(1)
    expect((await readCommand('explicit-update', 2))?.attributes).toEqual({
      value: `${marker}-updated`,
    })
  })
  it('stops before command Put when the real TTL lookup is unconfirmed', async () => {
    hook = async (operation, body, forward) => {
      if (operation === 'GetItem' && body.TableName === masterTable)
        throw transportFault()
      return forward()
    }
    await expect(
      commands.publishAsync(input('lost-ttl'), { invokeContext: invoke }),
    ).rejects.toThrow()
    expect(commandPuts()).toBe(0)
    expect(await readCommand('lost-ttl')).toBeUndefined()
  })
  it('keeps post-Put RYW uncertainty nonfatal without replaying the command', async () => {
    hook = async (operation, body, forward) => {
      const output = await forward()
      if (operation === 'PutItem' && body.TableName === sessionTable)
        throw transportFault()
      return output
    }
    const result = await commands.publishAsync(input('lost-session'), {
      invokeContext: invoke,
    })
    expect(result?.version).toBe(1)
    expect(commandPuts()).toBe(1)
    expect(
      requests.filter(
        ({ operation, input: body }) =>
          operation === 'PutItem' && body.TableName === sessionTable,
      ),
    ).toHaveLength(1)
    expect((await readCommand('lost-session'))?.version).toBe(1)
  })
  it('rejects excessive inline attributes without a command Put or S3 request', async () => {
    await expect(
      commands.publishAsync(
        input('too-large', { value: 'x'.repeat(128 * 1024) }),
        {
          invokeContext: invoke,
        },
      ),
    ).rejects.toThrow()
    expect(commandPuts()).toBe(0)
    expect(await readCommand('too-large')).toBeUndefined()
  })
  it('rejects a native S3 reference before invoking the S3 reader', async () => {
    await native.send(
      new PutItemCommand({
        TableName: commandTable,
        Item: {
          pk: { S: `ASSET#${tenant}` },
          sk: { S: 's3-reference@1' },
          attributes: { S: 's3://synthetic-bucket/synthetic-key' },
        },
      }),
    )
    await expect(
      commands.getItem({ pk: `ASSET#${tenant}`, sk: 's3-reference@1' }),
    ).rejects.toThrow()
    expect(commandPuts()).toBe(0)
  })
  it('preserves the fixed conditional-conflict category without overwriting a native command', async () => {
    const body = input('duplicate-version')
    await commands.publishAsync(body, { invokeContext: invoke })
    requests.length = 0
    await expect(
      commands.publishAsync(
        { ...body, attributes: { value: `${marker}-replacement` } },
        { invokeContext: invoke },
      ),
    ).rejects.toMatchObject({ name: 'ConditionalCheckFailedException' })
    expect(commandPuts()).toBe(1)
    expect((await readCommand('duplicate-version'))?.attributes).toEqual({
      value: marker,
    })
  })
  it.each(['prototype', 'nonenumerable'] as const)(
    'rejects native oversized attributes despite a small %s toJSON projection',
    async (kind) => {
      const code = `oversized-hook-${kind}`
      const attributes = hookedAttributes(kind, 'x'.repeat(150 * 1024), {
        value: 'small-json-projection',
      })
      let writeRejected = false
      try {
        await commands.publishAsync(input(code, attributes), {
          invokeContext: invoke,
        })
      } catch {
        writeRejected = true
      }
      const saved = await readCommand(code)
      let readRejected = false
      if (saved) {
        try {
          await commands.getItem({ pk: `ASSET#${tenant}`, sk: `${code}@1` })
        } catch {
          readRejected = true
        }
      }
      // Keep RED diagnostics numeric; do not dump the oversized payload.
      expect({
        writeRejected,
        commandPuts: commandPuts(),
        persistedAttributeBytes: saved
          ? Buffer.byteLength(JSON.stringify(saved.attributes))
          : 0,
        readRejected,
      }).toEqual({
        writeRejected: true,
        commandPuts: 0,
        persistedAttributeBytes: 0,
        readRejected: false,
      })
    },
  )
  it.each(['prototype', 'nonenumerable'] as const)(
    'round-trips lawful native attributes despite a large %s toJSON projection',
    async (kind) => {
      const code = `small-hook-${kind}`
      const attributes = hookedAttributes(kind, marker, {
        value: 'x'.repeat(150 * 1024),
      })
      let writeSucceeded = false
      try {
        await commands.publishAsync(input(code, attributes), {
          invokeContext: invoke,
        })
        writeSucceeded = true
      } catch {
        // The compact assertion below records failure without dumping data.
      }
      const saved = await readCommand(code)
      const observed = saved
        ? await commands.getItem({ pk: `ASSET#${tenant}`, sk: `${code}@1` })
        : undefined
      expect({
        writeSucceeded,
        commandPuts: commandPuts(),
        nativeMatches: saved?.attributes?.value === marker,
        readMatches: observed?.attributes?.value === marker,
      }).toEqual({
        writeSucceeded: true,
        commandPuts: 1,
        nativeMatches: true,
        readMatches: true,
      })
    },
  )
  it('rejects oversized own __proto__ attributes from lawful JSON before command Put', async () => {
    const code = 'oversized-proto-json'
    const attributes = JSON.parse(
      '{"__proto__":' + JSON.stringify({ value: 'x'.repeat(150 * 1024) }) + '}',
    )
    let writeRejected = false
    try {
      await commands.publishAsync(input(code, attributes), {
        invokeContext: invoke,
      })
    } catch {
      writeRejected = true
    }
    expect({
      writeRejected,
      commandPuts: commandPuts(),
      commandExists: !!(await readNativeCommand(code)),
    }).toEqual({
      writeRejected: true,
      commandPuts: 0,
      commandExists: false,
    })
  })
  it.each([
    ['root', '{"__proto__":{"value":"small"}}'],
    ['nested', '{"nested":{"__proto__":{"value":"small"}}}'],
    ['list', '{"list":[{"__proto__":{"value":"small"}}]}'],
  ])(
    'rejects even small own __proto__ names in a %s before command Put',
    async (kind, json) => {
      const code = `small-proto-${kind}`
      let writeRejected = false
      try {
        await commands.publishAsync(input(code, JSON.parse(json)), {
          invokeContext: invoke,
        })
      } catch {
        writeRejected = true
      }
      expect({
        writeRejected,
        commandPuts: commandPuts(),
        commandExists: !!(await readNativeCommand(code)),
      }).toEqual({
        writeRejected: true,
        commandPuts: 0,
        commandExists: false,
      })
    },
  )
  it('round-trips ordinary toJSON, constructor and prototype map names', async () => {
    const code = 'ordinary-special-names'
    const attributes = JSON.parse(
      '{"toJSON":{"value":"ordinary"},"constructor":{"value":"ordinary"},"prototype":[{"value":"ordinary"}]}',
    )
    await commands.publishAsync(input(code, attributes), {
      invokeContext: invoke,
    })
    const saved = await readCommand(code)
    const observed = await commands.getItem({
      pk: `ASSET#${tenant}`,
      sk: `${code}@1`,
    })
    expect(commandPuts()).toBe(1)
    expect(saved?.attributes).toEqual(attributes)
    expect(observed?.attributes).toEqual(attributes)
  })
  it('rejects excessive nested native string-set payload before command Put', async () => {
    const code = 'oversized-nested-string-set'
    let writeRejected = false
    try {
      await commands.publishAsync(
        input(code, { nested: { items: new Set(['x'.repeat(150 * 1024)]) } }),
        { invokeContext: invoke },
      )
    } catch {
      writeRejected = true
    }
    const saved = await readCommand(code)
    expect({
      writeRejected,
      commandPuts: commandPuts(),
      persistedSetValueBytes: saved
        ? [...saved.attributes.nested.items].reduce(
            (bytes: number, value: string) => bytes + Buffer.byteLength(value),
            0,
          )
        : 0,
    }).toEqual({
      writeRejected: true,
      commandPuts: 0,
      persistedSetValueBytes: 0,
    })
  })
  it('round-trips lawful native string, number and binary sets with their types', async () => {
    const code = 'lawful-native-sets'
    const attributes = {
      nested: {
        strings: new Set(['alpha', 'beta']),
        numbers: new Set([1, 2]),
        binaries: new Set([Buffer.from('alpha'), Buffer.from('beta')]),
      },
    }
    await commands.publishAsync(input(code, attributes), {
      invokeContext: invoke,
    })
    const saved = await readCommand(code)
    const observed = await commands.getItem({
      pk: `ASSET#${tenant}`,
      sk: `${code}@1`,
    })
    const setSnapshot = (value: any) => {
      const { strings, numbers, binaries } = value.nested
      return {
        stringSet: strings instanceof Set,
        numberSet: numbers instanceof Set,
        binarySet: binaries instanceof Set,
        binaryValues: [...binaries].every(
          (entry) => entry instanceof Uint8Array,
        ),
        strings: [...strings].sort(),
        numbers: [...numbers].sort((left, right) => left - right),
        binaries: [...binaries]
          .map((entry: Uint8Array) => Buffer.from(entry).toString('hex'))
          .sort(),
      }
    }
    const expected = {
      stringSet: true,
      numberSet: true,
      binarySet: true,
      binaryValues: true,
      strings: ['alpha', 'beta'],
      numbers: [1, 2],
      binaries: ['616c706861', '62657461'],
    }
    expect(commandPuts()).toBe(1)
    expect(setSnapshot(saved.attributes)).toEqual(expected)
    expect(setSnapshot(observed.attributes)).toEqual(expected)
  })
  it.each([
    ['BS', 20000],
    ['B', 30000],
    ['BS', 30000],
  ] as const)(
    'round-trips a %s payload of %i bytes using the same native binary budget',
    async (kind, size) => {
      const code = `binary-budget-${kind}-${size}`
      const binary = Buffer.alloc(size, 120)
      const payload = kind === 'BS' ? new Set([binary]) : binary
      let writeSucceeded = false
      let readSucceeded = false
      let observed: any
      try {
        await commands.publishAsync(input(code, { nested: { payload } }), {
          invokeContext: invoke,
        })
        writeSucceeded = true
      } catch {
        // Assert only counts and byte lengths below, never binary payloads.
      }
      const saved = await readCommand(code)
      try {
        observed = await commands.getItem({
          pk: `ASSET#${tenant}`,
          sk: `${code}@1`,
        })
        readSucceeded = !!observed
      } catch {
        // A write/read size mismatch must produce a compact failing assertion.
      }
      const binarySnapshot = (attributes: any) => {
        const value = attributes?.nested?.payload
        const entries =
          kind === 'BS'
            ? value instanceof Set
              ? [...value]
              : []
            : value instanceof Uint8Array
              ? [value]
              : []
        return {
          correctType:
            entries.length === 1 &&
            entries.every((entry) => entry instanceof Uint8Array) &&
            (kind !== 'BS' || value instanceof Set),
          bytes: entries.reduce(
            (total, entry: Uint8Array) => total + entry.byteLength,
            0,
          ),
          contentMatches:
            entries.length === 1 &&
            entries.every((entry: Uint8Array) =>
              entry.every((byte) => byte === 120),
            ),
        }
      }
      expect({
        writeSucceeded,
        readSucceeded,
        commandPuts: commandPuts(),
        native: binarySnapshot(saved?.attributes),
        strictRead: binarySnapshot(observed?.attributes),
      }).toEqual({
        writeSucceeded: true,
        readSucceeded: true,
        commandPuts: 1,
        native: { correctType: true, bytes: size, contentMatches: true },
        strictRead: { correctType: true, bytes: size, contentMatches: true },
      })
    },
  )
  it.each(['B', 'BS'] as const)(
    'rejects a %s payload above the base64 attribute budget before command Put',
    async (kind) => {
      const code = `oversized-base64-${kind}`
      const binary = Buffer.alloc(100000, 120)
      let writeRejected = false
      try {
        await commands.publishAsync(
          input(code, {
            nested: { payload: kind === 'BS' ? new Set([binary]) : binary },
          }),
          { invokeContext: invoke },
        )
      } catch {
        writeRejected = true
      }
      expect({
        writeRejected,
        commandPuts: commandPuts(),
        commandExists: !!(await readNativeCommand(code)),
      }).toEqual({
        writeRejected: true,
        commandPuts: 0,
        commandExists: false,
      })
    },
  )

  describe('named strict port beside the normal command graph', () => {
    type Port = {
      readonly tableName: string
      publishAsync: CommandService['publishAsync']
      getItem: CommandService['getItem']
    }

    async function namedFixture(initialize = true, extraProviders: any[] = []) {
      const publisherToken = Symbol('native named publisher')
      const dataStoreToken = Symbol('native named transport')
      const domain = `named-native-${++namedDomain}`
      const normal = new DynamoDbService(nativeConfig, s3 as any)
      const normalSession = new SessionService(normal, nativeConfig)
      @Global()
      @Module({
        providers: [
          { provide: ConfigService, useValue: nativeConfig },
          { provide: S3Service, useValue: s3 },
          { provide: SnsService, useValue: {} },
          {
            provide: StepFunctionService,
            useValue: {
              resumeExecution: jest.fn(async () => {
                throw new Error(
                  'Unexpected Step Functions call in native fixture',
                )
              }),
            },
          },
          { provide: DynamoDbService, useValue: normal },
          { provide: SessionService, useValue: normalSession },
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
      class NativeSharedServices {}
      const registration = CommandModule.register({
        tableName: domain,
        strictPublication: { publisherToken, dataStoreToken },
      } as any)
      const admitted = {
        ...registration,
        providers: [...(registration.providers ?? []), ...extraProviders],
      }
      let container: TestingModule | undefined
      try {
        container = await Test.createTestingModule({
          imports: [NativeSharedServices, admitted],
        }).compile()
        const port = container.get<Port>(publisherToken)
        const dedicated = container.get<DynamoDbService>(dataStoreToken)
        const normalCommands = container.get(CommandService)
        const projection = container.get(DataService)
        const handler = dedicated.client.config.requestHandler
        const handle = handler.handle.bind(handler)
        const wire = jest
          .spyOn(handler, 'handle')
          .mockImplementation(async (request: any, options) => {
            const operation = String(request.headers['x-amz-target'])
              .split('.')
              .pop()!
            const body = JSON.parse(Buffer.from(request.body).toString('utf8'))
            requests.push({ operation, input: body })
            const forward = () => handle(request, options)
            return hook ? hook(operation, body, forward) : forward()
          })
        await native.send(
          new CreateTableCommand({
            TableName: port.tableName,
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
        tables.push(port.tableName)
        const module = container
        const close = async () => {
          try {
            await module.close()
          } finally {
            normal.client.destroy()
          }
        }
        if (initialize) await module.init()
        return {
          port,
          dedicated,
          normal,
          normalCommands,
          projection,
          module,
          wire,
          close,
        }
      } catch (error) {
        try {
          await container?.close()
        } finally {
          normal.client.destroy()
        }
        throw error
      }
    }

    async function namedRead(table: string, code: string, version = 1) {
      const response = await native.send(
        new GetItemCommand({
          TableName: table,
          Key: {
            pk: { S: `ASSET#${tenant}` },
            sk: { S: `${code}@${version}` },
          },
          ConsistentRead: true,
        }),
      )
      return response.Item ? unmarshall(response.Item) : undefined
    }
    function namedPuts(table: string) {
      return requests.filter(
        ({ operation, input: body }) =>
          (operation === 'PutItem' && body.TableName === table) ||
          (operation === 'TransactWriteItems' &&
            body.TransactItems?.some(
              (entry: any) => entry.Put?.TableName === table,
            )),
      ).length
    }

    it('blocks facade and native I/O before bootstrap, including credential resolution', async () => {
      const f = await namedFixture(false)
      const credentials = jest.spyOn(f.dedicated.client.config, 'credentials')
      try {
        await expect(
          f.port.publishAsync(input('pending'), { invokeContext: invoke }),
        ).rejects.toMatchObject({ status: 503 })
        await expect(
          f.port.getItem({ pk: `ASSET#${tenant}`, sk: 'pending@1' }),
        ).rejects.toMatchObject({ status: 503 })
        await expect(
          f.dedicated.client.send(
            new GetItemCommand({
              TableName: f.port.tableName,
              Key: { pk: { S: 'pending' }, sk: { S: 'pending' } },
            }),
          ),
        ).rejects.toMatchObject({ status: 503 })
        expect(f.wire).not.toHaveBeenCalled()
        expect(credentials).not.toHaveBeenCalled()
        expect(requests).toHaveLength(0)
        credentials.mockRestore()
        await f.module.init()
        expect(await f.dedicated.client.config.maxAttempts()).toBe(1)
        await f.port.publishAsync(input('pending'), { invokeContext: invoke })
        expect(namedPuts(f.port.tableName)).toBe(1)
      } finally {
        credentials.mockRestore()
        await f.close()
      }
    })

    it('keeps a strict version readable after the normal graph sets its TTL', async () => {
      const f = await namedFixture()
      // The normal graph offloads attributes above this size to S3.
      const get = nativeConfig.get.bind(nativeConfig)
      const limit = jest
        .spyOn(nativeConfig, 'get')
        .mockImplementation((name: string) =>
          name === 'ATTRIBUTE_LIMIT_SIZE' ? 1024 : get(name),
        )
      // S3 stays prohibited: the TTL update must not serialize attributes.
      try {
        const large = { value: 'x'.repeat(4096) }
        await f.port.publishAsync(input('ttl-large', large), {
          invokeContext: invoke,
        })
        const before = await namedRead(f.port.tableName, 'ttl-large')
        // SET_TTL_COMMAND for version 2 expires version 1. The normal graph
        // logs the row it updates; its logging is outside this fixture's
        // strict privacy check, so only those entries are dropped.
        const expiry = 4102444800
        jest
          .spyOn((f.normalCommands as any).ttlService, 'calculateTtl')
          .mockResolvedValue(expiry)
        const logged = logs.length
        await f.normalCommands.updateTtl({
          pk: `ASSET#${tenant}`,
          sk: 'ttl-large@2',
        })
        logs.splice(logged)
        const after = await namedRead(f.port.tableName, 'ttl-large')
        expect(after?.attributes).toEqual(large)
        expect(after?.ttl).toBe(expiry)
        expect({ ...after, ttl: undefined }).toEqual({
          ...before,
          ttl: undefined,
        })
        const read = await f.port.getItem({
          pk: `ASSET#${tenant}`,
          sk: 'ttl-large@1',
        })
        expect(read?.attributes).toEqual(large)
      } finally {
        limit.mockRestore()
        await f.close()
      }
    })

    it('uses a narrow strict port with real TTL/session and leaves normal publication working', async () => {
      const f = await namedFixture()
      try {
        expect(Object.keys(f.port).sort()).toEqual([
          'getItem',
          'publishAsync',
          'tableName',
        ])
        expect(Object.getPrototypeOf(f.port)).toBeNull()
        expect(Object.isFrozen(f.port)).toBe(true)
        expect(f.normal.isStrictInline).toBe(false)
        expect(f.dedicated.isStrictInline).toBe(true)
        expect(f.port.tableName).toBe(f.normalCommands.tableName)
        const result = await f.port.publishAsync(input('named-positive'), {
          invokeContext: invoke,
        })
        expect(result?.version).toBe(1)
        expect(namedPuts(f.port.tableName)).toBe(1)
        expect(
          requests.some(
            ({ operation, input: body }) =>
              operation === 'GetItem' && body.TableName === masterTable,
          ),
        ).toBe(true)
        expect(
          requests.some(
            ({ operation, input: body }) =>
              operation === 'PutItem' && body.TableName === sessionTable,
          ),
        ).toBe(true)
        const normalInput = {
          ...input('normal-positive', { value: 'normal-control' }),
          pk: 'ASSET#normal-control',
          id: 'normal-control',
          tenantCode: 'normal-control',
        }
        const normalInvoke = {
          ...invoke,
          event: {
            requestContext: {
              authorizer: { jwt: { claims: { sub: 'normal-control' } } },
            },
          },
        }
        const normalResult = await f.normalCommands.publishAsync(normalInput, {
          invokeContext: normalInvoke as any,
        })
        expect(normalResult?.version).toBe(1)
        const saved = await native.send(
          new GetItemCommand({
            TableName: f.port.tableName,
            Key: { pk: { S: normalInput.pk }, sk: { S: 'normal-positive@1' } },
            ConsistentRead: true,
          }),
        )
        expect(saved.Item?.attributes.M?.value.S).toBe('normal-control')
      } finally {
        await f.close()
      }
    })

    it('preserves explicit no-op/update versions and strong reads even for an untyped false option', async () => {
      const f = await namedFixture()
      try {
        const body = input('named-version')
        await f.port.publishAsync(body, { invokeContext: invoke })
        requests.length = 0
        expect(
          await f.port.publishAsync(
            { ...body, version: 1 },
            { invokeContext: invoke },
          ),
        ).toBeNull()
        expect(namedPuts(f.port.tableName)).toBe(0)
        const result = await f.port.publishAsync(
          { ...body, version: 1, attributes: { value: `${marker}-updated` } },
          { invokeContext: invoke },
        )
        expect(result?.version).toBe(2)
        const read = await f.port.getItem(
          { pk: body.pk, sk: 'named-version@2' },
          { consistentRead: false } as any,
        )
        expect(read?.attributes).toEqual({ value: `${marker}-updated` })
        expect(
          requests
            .filter(
              ({ operation, input: request }) =>
                operation === 'GetItem' &&
                request.TableName === f.port.tableName,
            )
            .every(({ input: request }) => request.ConsistentRead === true),
        ).toBe(true)
      } finally {
        await f.close()
      }
    })

    it('returns actual absence from one strong version read without using the normal projection', async () => {
      const f = await namedFixture()
      const projection = jest.spyOn(f.projection, 'getItem')
      try {
        expect(
          await f.port.getItem({
            pk: `ASSET#${tenant}`,
            sk: 'named-missing@1',
          }),
        ).toBeUndefined()
        expect(requests).toHaveLength(1)
        expect(requests[0]).toMatchObject({
          operation: 'GetItem',
          input: { TableName: f.port.tableName, ConsistentRead: true },
        })
        expect(projection).not.toHaveBeenCalled()
      } finally {
        projection.mockRestore()
        await f.close()
      }
    })

    it('preserves native conditional conflicts without selecting the normal publisher', async () => {
      const f = await namedFixture()
      const normalPublish = jest.spyOn(f.normalCommands, 'publishAsync')
      try {
        await f.port.publishAsync(input('named-conflict'), {
          invokeContext: invoke,
        })
        requests.length = 0
        await expect(
          f.port.publishAsync(
            input('named-conflict', { value: `${marker}-replacement` }),
            { invokeContext: invoke },
          ),
        ).rejects.toMatchObject({ name: 'ConditionalCheckFailedException' })
        expect(namedPuts(f.port.tableName)).toBe(1)
        expect(
          (await namedRead(f.port.tableName, 'named-conflict'))?.attributes,
        ).toEqual({ value: marker })
        expect(normalPublish).not.toHaveBeenCalled()
      } finally {
        normalPublish.mockRestore()
        await f.close()
      }
    })

    it('applies the module admission hook through the named port on real DynamoDB', async () => {
      const gate = { generation: '1' }
      let gateTable = ''
      class GatedCommands extends CommandService {
        async getCommandAdmissionConditions() {
          return [
            {
              TableName: gateTable,
              Key: { pk: { S: 'GATE#strict' }, sk: { S: 'generation' } },
              ConditionExpression: '#g = :g',
              ExpressionAttributeNames: { '#g': 'generation' },
              ExpressionAttributeValues: { ':g': { N: gate.generation } },
            },
          ]
        }
      }
      const f = await namedFixture(true, [
        { provide: CommandService, useClass: GatedCommands },
      ])
      try {
        gateTable = f.port.tableName
        expect(f.normalCommands).toBeInstanceOf(GatedCommands)
        await native.send(
          new PutItemCommand({
            TableName: gateTable,
            Item: {
              pk: { S: 'GATE#strict' },
              sk: { S: 'generation' },
              generation: { N: '2' },
            },
          }),
        )
        await expect(
          f.port.publishAsync(input('named-stale'), { invokeContext: invoke }),
        ).rejects.toMatchObject({ status: 409 })
        expect(await namedRead(gateTable, 'named-stale')).toBeUndefined()
        expect(
          requests.some(
            ({ operation, input: body }) =>
              operation === 'PutItem' && body.TableName === sessionTable,
          ),
        ).toBe(false)
        requests.length = 0
        gate.generation = '2'
        const result = await f.port.publishAsync(input('named-current'), {
          invokeContext: invoke,
        })
        expect(result?.version).toBe(1)
        expect(
          requests.some(
            ({ operation, input: body }) =>
              operation === 'TransactWriteItems' &&
              body.TransactItems?.some(
                (entry: any) => entry.ConditionCheck?.TableName === gateTable,
              ),
          ),
        ).toBe(true)
        expect(
          (await namedRead(gateTable, 'named-current'))?.attributes,
        ).toEqual({ value: marker })
      } finally {
        await f.close()
      }
    })

    it('keeps an accepted native command after a lost reply without replay or session write', async () => {
      const f = await namedFixture()
      const normalPublish = jest.spyOn(f.normalCommands, 'publishAsync')
      try {
        hook = async (operation, body, forward) => {
          const output = await forward()
          if (operation === 'PutItem' && body.TableName === f.port.tableName)
            throw transportFault()
          return output
        }
        const failure = await f.port
          .publishAsync(input('named-lost-command'), { invokeContext: invoke })
          .catch((error) => error)
        expect(failure).toMatchObject({ status: 503 })
        expect(inspect(failure, { depth: null }).includes(marker)).toBe(false)
        expect(failure.cause).toBeUndefined()
        expect(namedPuts(f.port.tableName)).toBe(1)
        expect(
          (await namedRead(f.port.tableName, 'named-lost-command'))?.version,
        ).toBe(1)
        expect(
          requests.some(({ input: body }) => body.TableName === sessionTable),
        ).toBe(false)
        expect(normalPublish).not.toHaveBeenCalled()
      } finally {
        hook = undefined
        normalPublish.mockRestore()
        await f.close()
      }
    })

    it('stops before command Put when its dedicated real TTL lookup fails', async () => {
      const f = await namedFixture()
      try {
        hook = async (operation, body, forward) => {
          if (operation === 'GetItem' && body.TableName === masterTable)
            throw transportFault()
          return forward()
        }
        await expect(
          f.port.publishAsync(input('named-lost-ttl'), {
            invokeContext: invoke,
          }),
        ).rejects.toMatchObject({ status: 503 })
        expect(namedPuts(f.port.tableName)).toBe(0)
        expect(
          await namedRead(f.port.tableName, 'named-lost-ttl'),
        ).toBeUndefined()
      } finally {
        hook = undefined
        await f.close()
      }
    })

    it('does not replay a committed command when the dedicated session reply is lost', async () => {
      const f = await namedFixture()
      try {
        hook = async (operation, body, forward) => {
          const output = await forward()
          if (operation === 'PutItem' && body.TableName === sessionTable)
            throw transportFault()
          return output
        }
        const result = await f.port.publishAsync(input('named-lost-session'), {
          invokeContext: invoke,
        })
        expect(result?.version).toBe(1)
        expect(namedPuts(f.port.tableName)).toBe(1)
        expect(
          requests.filter(
            ({ operation, input: body }) =>
              operation === 'PutItem' && body.TableName === sessionTable,
          ),
        ).toHaveLength(1)
        expect(
          (await namedRead(f.port.tableName, 'named-lost-session'))?.version,
        ).toBe(1)
      } finally {
        hook = undefined
        await f.close()
      }
    })

    it.each(['attributes', 'binary', 'prototype'] as const)(
      'keeps strict %s budgets before native Put',
      async (kind) => {
        const f = await namedFixture()
        try {
          const attributes =
            kind === 'attributes'
              ? { value: 'x'.repeat(128 * 1024) }
              : kind === 'binary'
                ? { value: Buffer.alloc(100000, 120) }
                : JSON.parse('{"__proto__":{"value":"small"}}')
          await expect(
            f.port.publishAsync(input(`named-invalid-${kind}`, attributes), {
              invokeContext: invoke,
            }),
          ).rejects.toThrow()
          expect(namedPuts(f.port.tableName)).toBe(0)
          expect(
            await namedRead(f.port.tableName, `named-invalid-${kind}`),
          ).toBeUndefined()
        } finally {
          await f.close()
        }
      },
    )

    it('round-trips lawful native sets and binary through the named port', async () => {
      const f = await namedFixture()
      try {
        const attributes = {
          value: marker,
          nested: {
            strings: new Set(['alpha', 'beta']),
            binary: Buffer.alloc(30000, 120),
          },
        }
        await f.port.publishAsync(input('named-lawful', attributes), {
          invokeContext: invoke,
        })
        const observed = await f.port.getItem({
          pk: `ASSET#${tenant}`,
          sk: 'named-lawful@1',
        })
        expect(observed?.attributes.nested.strings instanceof Set).toBe(true)
        expect([...observed!.attributes.nested.strings].sort()).toEqual([
          'alpha',
          'beta',
        ])
        expect(
          Buffer.from(observed!.attributes.nested.binary).equals(
            Buffer.alloc(30000, 120),
          ),
        ).toBe(true)
        expect(namedPuts(f.port.tableName)).toBe(1)
      } finally {
        await f.close()
      }
    })

    it('rejects S3 references before invoking the S3 reader on the named path', async () => {
      const f = await namedFixture()
      try {
        await native.send(
          new PutItemCommand({
            TableName: f.port.tableName,
            Item: {
              pk: { S: `ASSET#${tenant}` },
              sk: { S: 'named-s3@1' },
              attributes: { S: 's3://synthetic-bucket/synthetic-key' },
            },
          }),
        )
        await expect(
          f.port.getItem({ pk: `ASSET#${tenant}`, sk: 'named-s3@1' }),
        ).rejects.toThrow()
        expect(namedPuts(f.port.tableName)).toBe(0)
      } finally {
        await f.close()
      }
    })

    it('closes the dedicated client once and refuses new facade/native I/O after close', async () => {
      const f = await namedFixture()
      const destroyed = jest.spyOn(f.dedicated.client, 'destroy')
      try {
        await f.close()
        expect(destroyed).toHaveBeenCalledTimes(1)
        f.dedicated.onModuleDestroy()
        expect(destroyed).toHaveBeenCalledTimes(1)
        requests.length = 0
        f.wire.mockClear()
        await expect(
          f.port.publishAsync(input('named-closed'), { invokeContext: invoke }),
        ).rejects.toMatchObject({ status: 503 })
        await expect(
          f.port.getItem({ pk: `ASSET#${tenant}`, sk: 'named-closed@1' }),
        ).rejects.toMatchObject({ status: 503 })
        await expect(
          f.dedicated.client.send(
            new GetItemCommand({
              TableName: f.port.tableName,
              Key: { pk: { S: 'closed' }, sk: { S: 'closed' } },
            }),
          ),
        ).rejects.toMatchObject({ status: 503 })
        expect(f.wire).not.toHaveBeenCalled()
        expect(requests).toHaveLength(0)
      } finally {
        destroyed.mockRestore()
      }
    })
  })
})
