import { ConditionCheck, GetItemCommand } from '@aws-sdk/client-dynamodb'
import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  Scope,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { ModulesContainer } from '@nestjs/core'
import { Test, TestingModule } from '@nestjs/testing'

import * as userContext from '../context/user'
import { DynamoDbService } from '../data-store/dynamodb.service'
import { S3Service } from '../data-store/s3.service'
import { SessionService } from '../data-store/session.service'
import {
  CommandInputModel,
  CommandModel,
  StrictPublicationPort,
} from '../interfaces'
import { CommandAdmissionRejectedException } from '../exceptions'
import { ICommandOptions } from '../interfaces/command.options.interface'
import { SnsService } from '../queue/sns.service'
import { StepFunctionService } from '../step-func/step-function.service'
import { CommandEventHandler } from './command.event.handler'
import { CommandModule } from './command.module'
import { MODULE_OPTIONS_TOKEN } from './command.module-definition'
import { CommandService } from './command.service'
import { TtlService } from './ttl.service'

// Mirrors examples/command-admission: the hook depends on a property-injected
// server provider, so it only works on the instance Nest constructs.
const WITNESS = Symbol('admission witness')
const witness: ConditionCheck = {
  TableName: 'synthetic-witness',
  Key: { pk: { S: 'TENANT#synthetic' }, sk: { S: 'GATE' } },
  ConditionExpression: 'attribute_exists(pk)',
}
@Injectable()
class AdmittedCommands extends CommandService {
  @Inject(WITNESS)
  private readonly gate: { check: () => ConditionCheck }

  protected async getCommandAdmissionConditions(): Promise<ConditionCheck[]> {
    return [this.gate.check()]
  }
}
function withAdmission(module: any, check: () => ConditionCheck) {
  return {
    ...module,
    providers: [
      ...(module.providers ?? []),
      { provide: WITNESS, useValue: { check } },
      { provide: CommandService, useClass: AdmittedCommands },
    ],
  }
}
const firstInput = {
  pk: 'TENANT#synthetic',
  sk: 'CONFIG#synthetic',
  version: 0,
  id: 'synthetic-id',
  code: 'synthetic',
  name: 'synthetic',
  tenantCode: 'synthetic',
  type: 'CONFIG',
}
function stubStrictPublication(store: DynamoDbService) {
  jest
    .spyOn(userContext, 'getUserContext')
    .mockReturnValue({ userId: 'synthetic-user' } as any)
  jest.spyOn(TtlService.prototype, 'calculateTtl').mockResolvedValue(null)
  jest.spyOn(SessionService.prototype, 'put').mockResolvedValue(undefined)
  jest.spyOn(store, 'getItem').mockResolvedValue(undefined)
  return jest
    .spyOn(store, 'putItemWithConditions')
    .mockResolvedValue(undefined as any)
}

// Compile-time controls use the exported port, without executing writes.
function assertPublicPortType(
  port: StrictPublicationPort,
  input: CommandInputModel,
  options: ICommandOptions,
) {
  const published: Promise<CommandModel | null> = port.publishAsync(
    input,
    options,
  )
  const read: Promise<CommandModel | undefined> = port.getItem(
    { pk: 'synthetic', sk: 'synthetic@1' },
    { consistentRead: true },
  )
  // @ts-expect-error The physical table is immutable.
  port.tableName = 'another-table'
  port.getItem(
    { pk: 'synthetic', sk: 'synthetic@1' },
    // @ts-expect-error Weak reads are not part of the publication contract.
    { consistentRead: false },
  )
  // @ts-expect-error Processor methods must not be exposed by the port.
  port.updateStatus({ pk: 'synthetic', sk: 'synthetic@1' }, 'started')
  // @ts-expect-error Internal transport must not be exposed by the port.
  port.dynamoDbService
  // @ts-expect-error Synchronous publication is outside this port.
  port.publishSync(input, options)
  return [published, read]
}
void assertPublicPortType

const key = { pk: 'TENANT#synthetic', sk: 'CONFIG#synthetic@1' }
const shared = {
  isStrictInline: false,
  getTableName: (name: string, type: string) => `test-fixture-${name}-${type}`,
}
const config = new ConfigService({
  NODE_ENV: 'test',
  APP_NAME: 'fixture',
  DYNAMODB_ENDPOINT: 'http://127.0.0.1:1',
  DYNAMODB_REGION: 'us-east-1',
})
@Global()
@Module({
  providers: [
    { provide: ConfigService, useValue: config },
    { provide: DynamoDbService, useValue: shared },
    { provide: S3Service, useValue: {} },
    { provide: SessionService, useValue: {} },
    { provide: SnsService, useValue: {} },
    { provide: StepFunctionService, useValue: {} },
  ],
  exports: [
    ConfigService,
    DynamoDbService,
    S3Service,
    SessionService,
    SnsService,
    StepFunctionService,
  ],
})
class SharedServices {}

function registration(
  tableName = 'ledger',
  publisherToken = Symbol('publisher'),
  dataStoreToken = Symbol('store'),
) {
  const options = {
    tableName,
    strictPublication: { publisherToken, dataStoreToken },
  }
  return {
    options,
    publisherToken,
    dataStoreToken,
    module: CommandModule.register(options as any),
  }
}
async function compile(...imports: any[]): Promise<TestingModule> {
  return Test.createTestingModule({
    imports: [SharedServices, ...imports],
  }).compile()
}
function aliases(app: TestingModule, name: string) {
  return [...app.get(ModulesContainer).values()].filter((entry) =>
    entry.providers.has(`${name}_CommandEventHandler`),
  )
}
async function denied(port: StrictPublicationPort, store: DynamoDbService) {
  const handle = jest.spyOn(store.client.config.requestHandler, 'handle')
  const credentials = jest.fn(async () => ({
    accessKeyId: 'synthetic',
    secretAccessKey: 'synthetic',
  }))
  store.client.config.credentials = credentials
  await expect(port.getItem(key)).rejects.toMatchObject({ status: 503 })
  await expect(
    port.publishAsync({} as CommandInputModel, {} as ICommandOptions),
  ).rejects.toMatchObject({ status: 503 })
  await expect(
    store.client.send(
      new GetItemCommand({ TableName: port.tableName, Key: {} }),
    ),
  ).rejects.toBeDefined()
  expect(handle).not.toHaveBeenCalled()
  expect(credentials).not.toHaveBeenCalled()
  handle.mockRestore()
}

describe('named strict publication registration', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {})
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {})
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {})
  })
  afterEach(() => jest.restoreAllMocks())

  it.each([null, {}, { publisherToken: 'text', dataStoreToken: Symbol() }])(
    'rejects malformed registration synchronously: %p',
    (strictPublication) => {
      expect(() =>
        CommandModule.register({
          tableName: 'ledger',
          strictPublication,
        } as any),
      ).toThrow('Invalid named strict publication registration')
    },
  )
  it('rejects equal tokens, accessors, extra keys, and incompatible ownership', () => {
    const token = Symbol('same')
    const getter = jest.fn(() => token)
    const accessor = { dataStoreToken: Symbol('store') }
    Object.defineProperty(accessor, 'publisherToken', {
      get: getter,
      enumerable: true,
    })
    for (const strictPublication of [
      { publisherToken: token, dataStoreToken: token },
      accessor,
      { publisherToken: token, dataStoreToken: Symbol(), extra: true },
      { publisherToken: token, dataStoreToken: Symbol(), [Symbol()]: true },
    ])
      expect(() =>
        CommandModule.register({
          tableName: 'ledger',
          strictPublication,
        } as any),
      ).toThrow('Invalid named strict publication registration')
    expect(getter).not.toHaveBeenCalled()
    for (const extra of [
      { registerEventHandlerAlias: false },
      {
        safety: { profile: 'strict-inline-v1' },
        strictDataStoreToken: Symbol(),
      },
    ])
      expect(() =>
        CommandModule.register({ ...registration().options, ...extra } as any),
      ).toThrow()
  })

  it('preserves ordinary and standalone strict registrations', async () => {
    const legacy = CommandModule.register({ tableName: 'ordinary' })
    const transport = Symbol('legacy strict')
    const strict = CommandModule.register({
      tableName: 'standalone',
      safety: { profile: 'strict-inline-v1' },
      strictDataStoreToken: transport,
    } as any)
    const app = await compile(legacy, strict)
    try {
      await app.init()
      expect(aliases(app, 'ordinary')).toHaveLength(1)
      expect(aliases(app, 'standalone')).toHaveLength(0)
      expect(app.get<DynamoDbService>(transport).isStrictInline).toBe(true)
      expect(strict.exports).toEqual([CommandService, transport])
      expect(
        app.select(SharedServices).get(DynamoDbService, { strict: true }),
      ).toBe(shared)
    } finally {
      await app.close()
    }
  })

  it('keeps two normal processor graphs and two isolated narrow publication ports', async () => {
    const one = registration('one'),
      two = registration('two')
    const app = await compile(one.module, two.module)
    try {
      await app.init()
      for (const domain of [one, two]) {
        const port = app.get<StrictPublicationPort>(domain.publisherToken)
        const store = app.get<DynamoDbService>(domain.dataStoreToken)
        const normal = app
          .select(domain.module)
          .get(CommandService, { strict: true })
        expect(port.tableName).toBe(normal.tableName)
        expect(Object.getPrototypeOf(port)).toBeNull()
        expect(Object.isFrozen(port)).toBe(true)
        expect(Reflect.ownKeys(port).sort()).toEqual([
          'getItem',
          'publishAsync',
          'tableName',
        ])
        expect(port).not.toBe(normal)
        expect(store.isStrictInline).toBe(true)
        expect(await store.client.config.maxAttempts()).toBe(1)
        expect(aliases(app, domain.options.tableName)).toHaveLength(1)
        expect(
          app.get(`${domain.options.tableName}_CommandEventHandler`),
        ).toBeInstanceOf(CommandEventHandler)
        expect((normal as any).dynamoDbService).toBe(shared)
      }
      expect(app.get(one.dataStoreToken)).not.toBe(app.get(two.dataStoreToken))
      expect(app.get(one.publisherToken)).not.toBe(app.get(two.publisherToken))
    } finally {
      await app.close()
    }
  })

  it('binds facade reads to the dedicated service and forces strong explicit-version reads', async () => {
    const domain = registration()
    const app = await compile(domain.module)
    try {
      await app.init()
      const port = app.get<StrictPublicationPort>(domain.publisherToken)
      const store = app.get<DynamoDbService>(domain.dataStoreToken)
      const read = jest.spyOn(store, 'getItem').mockResolvedValue(undefined)
      await expect(
        port.getItem.call({ tableName: 'foreign' }, key, {
          consistentRead: false,
        } as any),
      ).resolves.toBeUndefined()
      expect(read).toHaveBeenCalledWith(port.tableName, key, {
        consistentRead: true,
      })
      read.mockClear()
      await expect(
        port.getItem({ ...key, sk: 'CONFIG#synthetic' }),
      ).rejects.toBeDefined()
      expect(read).not.toHaveBeenCalled()
    } finally {
      await app.close()
    }
  })

  it('rejects constructor and onModuleInit consumer calls before credentials and transport', async () => {
    const domain = registration()
    const credentials = jest.fn(async () => ({
      accessKeyId: 'synthetic',
      secretAccessKey: 'synthetic',
    }))
    const phases: PromiseSettledResult<unknown>[][] = []
    let handle: jest.SpyInstance
    @Injectable()
    class EarlyConsumer {
      private readonly constructorProbe: Promise<
        PromiseSettledResult<unknown>[]
      >
      constructor(
        @Inject(domain.publisherToken)
        private readonly port: StrictPublicationPort,
        @Inject(domain.dataStoreToken) private readonly store: DynamoDbService,
      ) {
        store.client.config.credentials = credentials
        handle = jest.spyOn(store.client.config.requestHandler, 'handle')
        this.constructorProbe = this.probe()
      }
      private probe() {
        return Promise.allSettled([
          this.port.getItem(key),
          this.port.publishAsync(
            {} as CommandInputModel,
            {} as ICommandOptions,
          ),
          this.store.client.send(
            new GetItemCommand({ TableName: this.port.tableName, Key: {} }),
          ),
        ])
      }
      async onModuleInit() {
        phases.push(await this.constructorProbe)
        phases.push(await this.probe())
      }
    }
    @Module({ imports: [domain.module], providers: [EarlyConsumer] })
    class ConsumerModule {}
    const app = await compile(ConsumerModule)
    try {
      await app.init()
      expect(phases).toHaveLength(2)
      for (const phase of phases) {
        expect(phase).toHaveLength(3)
        for (const result of phase) {
          expect(result.status).toBe('rejected')
          if (result.status === 'rejected')
            expect(result.reason).toMatchObject({ status: 503 })
        }
      }
      expect(credentials).not.toHaveBeenCalled()
      expect(handle).not.toHaveBeenCalled()
    } finally {
      await app.close()
    }
  })

  it('rejects Pending and Closed calls before credentials or native transport and destroys once', async () => {
    const domain = registration()
    const app = await compile(domain.module)
    const port = app.get<StrictPublicationPort>(domain.publisherToken)
    const store = app.get<DynamoDbService>(domain.dataStoreToken)
    const destroy = jest.spyOn(store.client, 'destroy')
    await denied(port, store)
    await app.init()
    await app.close()
    await denied(port, store)
    store.onModuleDestroy()
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it.each(['publisher', 'cross-role', 'foreign-provider', 'alias'])(
    'fails every domain before activation on %s collision',
    async (kind) => {
      const one = registration('one')
      const two = registration(
        'two',
        kind === 'publisher' ? one.publisherToken : Symbol('publisher'),
        kind === 'cross-role' ? one.publisherToken : Symbol('store'),
      )
      const foreign =
        kind === 'foreign-provider'
          ? { provide: one.publisherToken, useValue: {} }
          : kind === 'alias'
            ? { provide: 'one_CommandEventHandler', useValue: {} }
            : { provide: Symbol('unrelated'), useValue: {} }
      @Module({ providers: [foreign] })
      class Foreign {}
      const app = await compile(one.module, two.module, Foreign)
      const destroy = [one, two].map((domain) =>
        jest.spyOn(
          app
            .select(domain.module)
            .get<DynamoDbService>(domain.dataStoreToken, { strict: true })
            .client,
          'destroy',
        ),
      )
      try {
        await expect(app.init()).rejects.toThrow(
          'Invalid named strict publication registration',
        )
        for (const spy of destroy) expect(spy).toHaveBeenCalledTimes(1)
        for (const domain of [one, two]) {
          const port = app
            .select(domain.module)
            .get<StrictPublicationPort>(domain.publisherToken, { strict: true })
          await denied(
            port,
            app
              .select(domain.module)
              .get<DynamoDbService>(domain.dataStoreToken, { strict: true }),
          )
        }
      } finally {
        await app.close().catch(() => undefined)
      }
    },
  )

  it('permits symbol reuse in separate applications and distinct symbols with the same description', async () => {
    const publisher = Symbol('same'),
      store = Symbol('same')
    for (let index = 0; index < 2; index++) {
      const domain = registration('ledger', publisher, store)
      const app = await compile(domain.module)
      try {
        await app.init()
        expect(app.get(publisher)).not.toBe(app.get(store))
      } finally {
        await app.close()
      }
    }
  })

  it('rejects a non-enumerable outer table that cannot enter the captured snapshot', () => {
    const options = {
      strictPublication: {
        publisherToken: Symbol('publisher'),
        dataStoreToken: Symbol('store'),
      },
    }
    Object.defineProperty(options, 'tableName', {
      value: 'ledger',
      enumerable: false,
    })
    expect(() => CommandModule.register(options as any)).toThrow(
      'Invalid named strict publication registration',
    )
  })

  it.each(['', 'different'])(
    'captures an outer table getter once before validating (%p)',
    async (later) => {
      const publisherToken = Symbol('publisher')
      const dataStoreToken = Symbol('store')
      const getter = jest
        .fn()
        .mockReturnValueOnce('ledger')
        .mockReturnValue(later)
      const options = { strictPublication: { publisherToken, dataStoreToken } }
      Object.defineProperty(options, 'tableName', {
        enumerable: true,
        get: getter,
      })
      const module = CommandModule.register(options as any)
      expect(getter).toHaveBeenCalledTimes(1)
      const app = await compile(module)
      try {
        await app.init()
        const normal = app.select(module).get(CommandService, { strict: true })
        const facade = app.get<StrictPublicationPort>(publisherToken)
        const store = app.get<DynamoDbService>(dataStoreToken)
        expect(normal.tableName).toBe('test-fixture-ledger-command')
        expect(facade.tableName).toBe(normal.tableName)
        expect(store.getTableName('ledger', 'command' as any)).toBe(
          normal.tableName,
        )
        expect(aliases(app, 'ledger')).toHaveLength(1)
        expect(
          app.select(module).get<any>(MODULE_OPTIONS_TOKEN, { strict: true })
            .tableName,
        ).toBe('ledger')
        expect(getter).toHaveBeenCalledTimes(1)
      } finally {
        await app.close()
      }
    },
  )

  it('snapshots the normal options, tokens, alias, and handler array without freezing the caller', async () => {
    @Injectable()
    class Handler {
      async up() {}
      async down() {}
    }
    const handlers = [Handler]
    const publisherToken = Symbol('publisher'),
      dataStoreToken = Symbol('store')
    const options = {
      tableName: 'original',
      dataSyncHandlers: handlers,
      strictPublication: { publisherToken, dataStoreToken },
    }
    const module = CommandModule.register(options as any)
    options.tableName = 'mutated'
    options.strictPublication.publisherToken = Symbol('changed')
    handlers.length = 0
    expect(Object.isFrozen(options)).toBe(false)
    expect(Object.isFrozen(handlers)).toBe(false)
    const app = await compile(module)
    try {
      const captured = app
        .select(module)
        .get<any>(MODULE_OPTIONS_TOKEN, { strict: true })
      expect(captured.tableName).toBe('original')
      expect(captured.dataSyncHandlers).toEqual([Handler])
      expect(captured.dataSyncHandlers).not.toBe(handlers)
      options.tableName = 'changed-again'
      await app.init()
      expect(app.get<StrictPublicationPort>(publisherToken).tableName).toBe(
        'test-fixture-original-command',
      )
      expect(aliases(app, 'original')).toHaveLength(1)
      expect(aliases(app, 'mutated')).toHaveLength(0)
      const normal = app.select(module).get(CommandService, { strict: true })
      expect((normal as any).options.dataSyncHandlers).toEqual([Handler])
      expect((normal as any).ttlService.options.tableName).toBe('original')
    } finally {
      await app.close()
    }
  })

  it('applies the module CommandService admission hook to the strict publication port', async () => {
    const domain = registration()
    const module = withAdmission(domain.module, () => witness)
    const app = await compile(module)
    try {
      await app.init()
      const port = app.get<StrictPublicationPort>(domain.publisherToken)
      const store = app.get<DynamoDbService>(domain.dataStoreToken)
      const write = stubStrictPublication(store)
      await port.publishAsync(firstInput as any, {} as any)
      expect(write).toHaveBeenCalledTimes(1)
      expect(write).toHaveBeenCalledWith(
        port.tableName,
        expect.objectContaining({
          pk: firstInput.pk,
          sk: 'CONFIG#synthetic@1',
        }),
        'attribute_not_exists(pk) AND attribute_not_exists(sk)',
        [witness],
      )
    } finally {
      await app.close()
    }
  })

  it('rejects strict publication without writing when the admission hook throws', async () => {
    const domain = registration()
    const module = withAdmission(domain.module, () => {
      throw new Error('Missing server admission witness')
    })
    const app = await compile(module)
    try {
      await app.init()
      const port = app.get<StrictPublicationPort>(domain.publisherToken)
      const write = stubStrictPublication(
        app.get<DynamoDbService>(domain.dataStoreToken),
      )
      await expect(
        port.publishAsync(firstInput as any, {} as any),
      ).rejects.toMatchObject({ status: 503 })
      expect(write).not.toHaveBeenCalled()
    } finally {
      await app.close()
    }
  })

  it('starts when the admission subclass reaches the port through a helper provider', async () => {
    const domain = registration()
    @Injectable()
    class ExplicitReads {
      constructor(
        @Inject(domain.publisherToken) readonly port: StrictPublicationPort,
      ) {}
    }
    @Injectable()
    class HelperCommands extends CommandService {
      @Inject(ExplicitReads)
      private readonly reads: ExplicitReads

      protected async getCommandAdmissionConditions(): Promise<
        ConditionCheck[]
      > {
        return this.reads.port ? [witness] : []
      }
    }
    const module = {
      ...domain.module,
      providers: [
        ...(domain.module.providers ?? []),
        ExplicitReads,
        { provide: CommandService, useClass: HelperCommands },
      ],
    }
    const app = await compile(module)
    try {
      await app.init()
      const port = app.get<StrictPublicationPort>(domain.publisherToken)
      const write = stubStrictPublication(
        app.get<DynamoDbService>(domain.dataStoreToken),
      )
      await port.publishAsync(firstInput as any, {} as any)
      expect(write).toHaveBeenCalledWith(
        port.tableName,
        expect.anything(),
        expect.any(String),
        [witness],
      )
    } finally {
      await app.close()
    }
  }, 15000)

  it.each([
    ['transient', Scope.TRANSIENT],
    ['request', Scope.REQUEST],
  ])(
    'rejects a %s-scoped admission subclass before activation',
    async (_label, scope) => {
      const domain = registration()
      @Injectable({ scope })
      class ScopedCommands extends CommandService {
        @Inject(WITNESS)
        private readonly gate?: { check: () => ConditionCheck }

        // A table getter must not let an uninitialized prototype pass the guard.
        get tableName(): string {
          return 'test-fixture-ledger-command'
        }
        set tableName(_value: string) {}

        protected async getCommandAdmissionConditions(): Promise<
          ConditionCheck[]
        > {
          return this.gate ? [this.gate.check()] : []
        }
      }
      const module = {
        ...domain.module,
        providers: [
          ...(domain.module.providers ?? []),
          { provide: WITNESS, useValue: { check: () => witness } },
          { provide: CommandService, useClass: ScopedCommands },
        ],
      }
      const app = await compile(module)
      try {
        await expect(app.init()).rejects.toThrow(
          'Invalid named strict publication registration',
        )
      } finally {
        await app.close().catch(() => undefined)
      }
    },
  )

  it('keeps a typed admission rejection as 409 without writing', async () => {
    const domain = registration()
    const module = withAdmission(domain.module, () => {
      throw new CommandAdmissionRejectedException()
    })
    const app = await compile(module)
    try {
      await app.init()
      const port = app.get<StrictPublicationPort>(domain.publisherToken)
      const write = stubStrictPublication(
        app.get<DynamoDbService>(domain.dataStoreToken),
      )
      await expect(
        port.publishAsync(firstInput as any, {} as any),
      ).rejects.toMatchObject({ status: 409 })
      expect(write).not.toHaveBeenCalled()
    } finally {
      await app.close()
    }
  })

  it('applies an appended admission subclass to a standalone strict profile', async () => {
    const transport = Symbol('standalone strict')
    const module = withAdmission(
      CommandModule.register({
        tableName: 'standalone',
        safety: { profile: 'strict-inline-v1' },
        strictDataStoreToken: transport,
      } as any),
      () => witness,
    )
    const app = await compile(module)
    try {
      await app.init()
      const service = app.select(module).get(CommandService, { strict: true })
      expect(service).toBeInstanceOf(AdmittedCommands)
      const write = stubStrictPublication(app.get<DynamoDbService>(transport))
      await service.publishAsync(firstInput as any, {} as any)
      expect(write).toHaveBeenCalledWith(
        service.tableName,
        expect.anything(),
        expect.any(String),
        [witness],
      )
    } finally {
      await app.close()
    }
  })
})
