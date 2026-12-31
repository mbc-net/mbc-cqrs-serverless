/**
 * createHandler runtime tests: `ready()`, one app per handler, and the
 * `writeSwaggerFile` option.
 */
import serverlessExpress from '@codegenie/serverless-express'
import { ConfigService } from '@nestjs/config'
import { HttpAdapterHost, NestFactory, Reflector } from '@nestjs/core'
import { SwaggerModule } from '@nestjs/swagger'

import { createHandler } from './bootstrap'
import { writeSwaggerDocument } from './swagger/write-swagger-document'

let lambdaRunning = true

jest.mock('@codegenie/serverless-express', () => ({
  __esModule: true,
  default: jest.fn(),
}))
jest.mock('./app.module', () => ({
  AppModule: {
    forRoot: jest.fn((options) => ({ module: options.rootModule })),
  },
}))
jest.mock('./helpers', () => ({
  ...jest.requireActual('./helpers'),
  get IS_LAMBDA_RUNNING() {
    return lambdaRunning
  },
}))
jest.mock('./swagger/write-swagger-document', () => ({
  writeSwaggerDocument: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('@nestjs/swagger', () => {
  const builder: Record<string, jest.Mock> = {}
  for (const method of [
    'setTitle',
    'setDescription',
    'addServer',
    'addApiKey',
    'addSecurityRequirements',
    'addGlobalParameters',
  ])
    builder[method] = jest.fn(() => builder)
  builder.build = jest.fn(() => ({}))
  return {
    DocumentBuilder: jest.fn(() => builder),
    SwaggerModule: {
      createDocument: jest.fn(() => ({ openapi: '3.0.0' })),
      setup: jest.fn(),
    },
  }
})

function app(nodeEnv = 'test') {
  const config = new ConfigService({ NODE_ENV: nodeEnv })
  return {
    get: jest.fn((token) =>
      token === ConfigService
        ? config
        : token === HttpAdapterHost
          ? { httpAdapter: { getInstance: () => ({}) } }
          : new Reflector(),
    ),
    set: jest.fn(),
    use: jest.fn(),
    useGlobalPipes: jest.fn(),
    useGlobalInterceptors: jest.fn(),
    useGlobalFilters: jest.fn(),
    init: jest.fn().mockResolvedValue(undefined),
    listen: jest.fn().mockResolvedValue(undefined),
    getHttpAdapter: () => ({ getInstance: () => ({}) }),
  }
}

/** Resolves on the next macrotask, after pending promise callbacks. */
const tick = () => new Promise((resolve) => setImmediate(resolve))

/** Reports whether `promise` has settled by the next macrotask. */
async function settled(promise: Promise<unknown>) {
  let done = false
  promise.then(
    () => (done = true),
    () => (done = true),
  )
  await tick()
  return done
}

const privacy = { diagnosticLogPrivacy: 'metadata-only-v1' } as const

describe('createHandler', () => {
  beforeEach(() => {
    lambdaRunning = true
  })
  afterEach(() => {
    jest.restoreAllMocks()
    ;(serverlessExpress as jest.Mock).mockReset()
    ;(writeSwaggerDocument as jest.Mock).mockClear()
    ;(SwaggerModule.setup as jest.Mock).mockClear()
  })

  it('returns a handler that declares only event and context', () => {
    jest.spyOn(NestFactory, 'create').mockResolvedValue(app() as any)
    ;(serverlessExpress as jest.Mock).mockReturnValue(jest.fn())
    expect(createHandler({ rootModule: class {} }).length).toBe(2)
    expect(createHandler({ rootModule: class {}, ...privacy }).length).toBe(2)
  })

  describe.each([
    ['default path', {}],
    ['privacy path', privacy],
  ])('%s', (_name, extra) => {
    it('keeps ready() pending until bootstrap finishes, then resolves', async () => {
      let resolveCreate: (value: unknown) => void = () => undefined
      jest.spyOn(NestFactory, 'create').mockReturnValue(
        new Promise((resolve) => {
          resolveCreate = resolve
        }) as any,
      )
      ;(serverlessExpress as jest.Mock).mockReturnValue(
        jest.fn().mockResolvedValue('served'),
      )
      const handler = createHandler({ rootModule: class {}, ...extra })
      const ready = handler.ready()
      expect(await settled(ready)).toBe(false)
      resolveCreate(app())
      await expect(ready).resolves.toBeUndefined()
      await expect(handler({}, {} as any)).resolves.toBe('served')
    })

    it('gives each handler its own app and its own ready()', async () => {
      jest
        .spyOn(NestFactory, 'create')
        .mockImplementation(async () => app() as any)
      ;(serverlessExpress as jest.Mock)
        .mockReturnValueOnce(jest.fn().mockResolvedValue('first'))
        .mockReturnValueOnce(jest.fn().mockResolvedValue('second'))
      const first = createHandler({ rootModule: class {}, ...extra })
      const second = createHandler({ rootModule: class {}, ...extra })
      await expect(first.ready()).resolves.toBeUndefined()
      await expect(second.ready()).resolves.toBeUndefined()
      await expect(first({}, {} as any)).resolves.toBe('first')
      await expect(second({}, {} as any)).resolves.toBe('second')
    })

    it('resolves ready() when the app listens on a port instead of Lambda', async () => {
      lambdaRunning = false
      const instance = app()
      jest.spyOn(NestFactory, 'create').mockResolvedValue(instance as any)
      const handler = createHandler({ rootModule: class {}, ...extra })
      await expect(handler.ready()).resolves.toBeUndefined()
      expect(instance.listen).toHaveBeenCalledTimes(1)
      expect(serverlessExpress).not.toHaveBeenCalled()
    })
  })

  it('rejects ready() on the privacy path without starting another attempt', async () => {
    const create = jest
      .spyOn(NestFactory, 'create')
      .mockRejectedValue(new Error('SYNTHETIC_BOOTSTRAP_CANARY'))
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const handler = createHandler({ rootModule: class {}, ...privacy })
    for (let call = 0; call < 3; call++) {
      const failure = await handler.ready().catch((error) => error)
      expect(failure).toBeInstanceOf(Error)
      expect(failure.message).toBe('Core application bootstrap failed')
      expect(failure.stack).not.toContain('SYNTHETIC_BOOTSTRAP_CANARY')
    }
    expect(create).toHaveBeenCalledTimes(1)
    // The handler still retries on its own.
    await expect(handler({}, {} as any)).rejects.toThrow(
      'Core application bootstrap failed',
    )
    expect(create).toHaveBeenCalledTimes(2)
  })

  describe('writeSwaggerFile', () => {
    it.each([
      ['unset', undefined, 1],
      ['true', true, 1],
      ['false', false, 0],
    ])(
      'when %s, writes swagger.json %i time(s) and still sets up Swagger UI',
      async (_name, writeSwaggerFile, writes) => {
        jest.spyOn(NestFactory, 'create').mockResolvedValue(app('local') as any)
        ;(serverlessExpress as jest.Mock).mockReturnValue(jest.fn())
        const handler = createHandler({
          rootModule: class {},
          ...(writeSwaggerFile === undefined ? {} : { writeSwaggerFile }),
        })
        await handler.ready()
        expect(SwaggerModule.setup).toHaveBeenCalledTimes(1)
        expect(writeSwaggerDocument).toHaveBeenCalledTimes(writes)
        if (writes)
          expect(writeSwaggerDocument).toHaveBeenCalledWith({
            openapi: '3.0.0',
          })
      },
    )

    it('applies on the privacy path too', async () => {
      jest.spyOn(NestFactory, 'create').mockResolvedValue(app('local') as any)
      ;(serverlessExpress as jest.Mock).mockReturnValue(jest.fn())
      const handler = createHandler({
        rootModule: class {},
        ...privacy,
        writeSwaggerFile: false,
      })
      await handler.ready()
      expect(SwaggerModule.setup).toHaveBeenCalledTimes(1)
      expect(writeSwaggerDocument).not.toHaveBeenCalled()
    })

    it('does not write outside NODE_ENV=local', async () => {
      jest.spyOn(NestFactory, 'create').mockResolvedValue(app('dev') as any)
      ;(serverlessExpress as jest.Mock).mockReturnValue(jest.fn())
      await createHandler({ rootModule: class {} }).ready()
      expect(SwaggerModule.setup).not.toHaveBeenCalled()
      expect(writeSwaggerDocument).not.toHaveBeenCalled()
    })
  })
})
