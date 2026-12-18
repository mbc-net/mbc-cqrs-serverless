import serverlessExpress from '@codegenie/serverless-express'
import { ConfigService } from '@nestjs/config'
import { HttpAdapterHost, NestFactory, Reflector } from '@nestjs/core'

import { createHandler } from '../bootstrap'

jest.mock('@codegenie/serverless-express', () => ({
  __esModule: true,
  default: jest.fn(),
}))
jest.mock('../app.module', () => ({
  AppModule: {
    forRoot: jest.fn((options) => ({ module: options.rootModule })),
  },
}))
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  IS_LAMBDA_RUNNING: true,
}))

function app() {
  const config = new ConfigService({ NODE_ENV: 'test' })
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
    getHttpAdapter: () => ({ getInstance: () => ({}) }),
  }
}

describe('SDK diagnostic bootstrap adapter', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    ;(serverlessExpress as jest.Mock).mockReset()
  })
  it('does not inspect adapter lazy values and preserves normal event/response', async () => {
    const instance = app()
    const create = jest
      .spyOn(NestFactory, 'create')
      .mockResolvedValue(instance as any)
    const server = jest.fn().mockResolvedValue('normal-result')
    ;(serverlessExpress as jest.Mock).mockReturnValue(server)
    const handler = createHandler({
      rootModule: class {},
      diagnosticLogPrivacy: 'metadata-only-v1',
    } as any)
    const event = { body: 'synthetic-private-body' },
      context = {} as any
    await expect(handler(event, context, undefined)).resolves.toBe(
      'normal-result',
    )
    expect(server).toHaveBeenCalledWith(event, context, null)
    expect(create.mock.calls[0][1]).toMatchObject({ abortOnError: false })
    const adapter = (serverlessExpress as jest.Mock).mock.calls[0][0]
    expect(adapter.respondWithErrors).toBe(false)
    expect(adapter.log).toBeDefined()
    const inspect = jest.fn(() => event)
    const consoleSpy = jest.spyOn(console, 'debug').mockImplementation(() => {})
    adapter.log.debug('synthetic-private-message', inspect)
    expect(inspect).not.toHaveBeenCalled()
    expect(JSON.stringify(consoleSpy.mock.calls)).not.toContain(
      'synthetic-private',
    )
  })

  it('owns each privacy handler instead of sharing the module-level legacy subject', async () => {
    jest
      .spyOn(NestFactory, 'create')
      .mockImplementation(async () => app() as any)
    ;(serverlessExpress as jest.Mock)
      .mockReturnValueOnce(jest.fn().mockResolvedValue('first'))
      .mockReturnValueOnce(jest.fn().mockResolvedValue('second'))
    const first = createHandler({
      rootModule: class {},
      diagnosticLogPrivacy: 'metadata-only-v1',
    } as any)
    const second = createHandler({
      rootModule: class {},
      diagnosticLogPrivacy: 'metadata-only-v1',
    } as any)
    await expect(first({}, {} as any, undefined)).resolves.toBe('first')
    await expect(second({}, {} as any, undefined)).resolves.toBe('second')
  })
  it('observes bootstrap failure before invocation and retries on the next invocation', async () => {
    const create = jest
      .spyOn(NestFactory, 'create')
      .mockImplementation(async (_module, options: any) => {
        options.logger.error(
          new Error('SYNTHETIC_BOOTSTRAP_CANARY'),
          'SYNTHETIC_STACK_CANARY',
        )
        throw new Error('SYNTHETIC_BOOTSTRAP_CANARY')
      })
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('unexpected exit')
    })
    const abort = jest.spyOn(process, 'abort').mockImplementation(() => {
      throw new Error('unexpected abort')
    })
    const output = ['error', 'warn', 'debug', 'info', 'log', 'trace'].map(
      (method) =>
        jest.spyOn(console, method as any).mockImplementation(() => {}),
    )
    const unhandled = jest.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const handler = createHandler({
        rootModule: class {},
        diagnosticLogPrivacy: 'metadata-only-v1',
      } as any)
      await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled).not.toHaveBeenCalled()
      for (let invocation = 0; invocation < 2; invocation++) {
        const failure = await Promise.resolve(
          handler({}, {} as any, undefined),
        ).catch((error) => error)
        expect(failure.message).toBe('Core application bootstrap failed')
        expect(failure.cause).toBeUndefined()
        expect(failure.stack).not.toContain('SYNTHETIC_BOOTSTRAP_CANARY')
      }
      // Initial attempt plus one retry per failed invocation.
      expect(create).toHaveBeenCalledTimes(3)
      expect(create.mock.calls[0][1]).toMatchObject({ abortOnError: false })
      expect(serverlessExpress).not.toHaveBeenCalled()
      expect(exit).not.toHaveBeenCalled()
      expect(abort).not.toHaveBeenCalled()
      expect(
        JSON.stringify(output.flatMap((spy) => spy.mock.calls)),
      ).not.toContain('SYNTHETIC_')
    } finally {
      process.removeListener('unhandledRejection', unhandled)
    }
  })

  it('recovers on the next invocation after a transient bootstrap failure', async () => {
    const create = jest
      .spyOn(NestFactory, 'create')
      .mockRejectedValueOnce(new Error('SYNTHETIC_TRANSIENT_CANARY'))
      .mockResolvedValue(app() as any)
    ;(serverlessExpress as jest.Mock).mockReturnValue(
      jest.fn().mockResolvedValue('recovered'),
    )
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const handler = createHandler({
      rootModule: class {},
      diagnosticLogPrivacy: 'metadata-only-v1',
    } as any)
    await expect(handler({}, {} as any, undefined)).resolves.toBe('recovered')
    await expect(handler({}, {} as any, undefined)).resolves.toBe('recovered')
    expect(create).toHaveBeenCalledTimes(2)
  })

  it('closes a partially initialized app before retrying bootstrap', async () => {
    const first = app()
    first.init = jest.fn().mockRejectedValue(new Error('SYNTHETIC_INIT_CANARY'))
    const close = jest.fn().mockResolvedValue(undefined)
    Object.assign(first, { close })
    const create = jest
      .spyOn(NestFactory, 'create')
      .mockResolvedValueOnce(first as any)
      .mockResolvedValue(app() as any)
    ;(serverlessExpress as jest.Mock).mockReturnValue(
      jest.fn().mockResolvedValue('recovered'),
    )
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const handler = createHandler({
      rootModule: class {},
      diagnosticLogPrivacy: 'metadata-only-v1',
    } as any)
    await expect(handler({}, {} as any, undefined)).resolves.toBe('recovered')
    expect(close).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(2)
  })

  it('bounds bootstrap attempts so a persistent failure cannot leak without limit', async () => {
    // Resources acquired inside a failing NestFactory.create cannot be released,
    // so retries stop after a fixed number of attempts per environment.
    const create = jest
      .spyOn(NestFactory, 'create')
      .mockRejectedValue(new Error('SYNTHETIC_PERSISTENT_CANARY'))
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const handler = createHandler({
      rootModule: class {},
      diagnosticLogPrivacy: 'metadata-only-v1',
    } as any)
    for (let invocation = 0; invocation < 5; invocation++) {
      await expect(handler({}, {} as any, undefined)).rejects.toThrow(
        'Core application bootstrap failed',
      )
    }
    expect(create).toHaveBeenCalledTimes(3)
  })

  it('all five adapter methods ignore lazy/unknown arguments', async () => {
    jest.spyOn(NestFactory, 'create').mockResolvedValue(app() as any)
    ;(serverlessExpress as jest.Mock).mockReturnValue(
      jest.fn().mockResolvedValue('ok'),
    )
    const output = ['error', 'warn', 'debug', 'info', 'log', 'trace'].map(
      (method) =>
        jest.spyOn(console, method as any).mockImplementation(() => {}),
    )
    const handler = createHandler({
      rootModule: class {},
      diagnosticLogPrivacy: 'metadata-only-v1',
    } as any)
    await handler({}, {} as any, undefined)
    const log = (serverlessExpress as jest.Mock).mock.calls[0][0].log
    const inspect = jest.fn(() => {
      throw new Error('SYNTHETIC_LAZY_CANARY')
    })
    const unknown = {
      get secret() {
        inspect()
        return 'SYNTHETIC_CANARY'
      },
      toJSON: inspect,
      toString: inspect,
    }
    for (const method of ['error', 'warn', 'info', 'debug', 'verbose'])
      log[method](inspect, unknown, new Error('SYNTHETIC_CANARY'))
    expect(inspect).not.toHaveBeenCalled()
    expect(
      output.reduce((count, spy) => count + spy.mock.calls.length, 0),
    ).toBe(5)
    expect(
      JSON.stringify(output.flatMap((spy) => spy.mock.calls)),
    ).not.toContain('SYNTHETIC_')
  })

  it('normal server rejection becomes a fixed failure without a raw cause', async () => {
    jest.spyOn(NestFactory, 'create').mockResolvedValue(app() as any)
    const original = new Error('SYNTHETIC_SERVER_CANARY')
    const server = jest.fn().mockRejectedValue(original)
    ;(serverlessExpress as jest.Mock).mockReturnValue(server)
    const output = jest.spyOn(console, 'error').mockImplementation(() => {})
    const handler = createHandler({
      rootModule: class {},
      diagnosticLogPrivacy: 'metadata-only-v1',
    } as any)
    const failure = await Promise.resolve(
      handler({}, {} as any, undefined),
    ).catch((error) => error)
    expect(failure.message).toBe('Event processing failed')
    expect(failure.cause).toBeUndefined()
    expect(failure).not.toBe(original)
    expect(failure.stack).not.toContain('SYNTHETIC_SERVER_CANARY')
    expect(server).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(output.mock.calls)).not.toContain(
      'SYNTHETIC_SERVER_CANARY',
    )
  })

  it('legacy handler preserves adapter defaults and the original server rejection', async () => {
    const create = jest
      .spyOn(NestFactory, 'create')
      .mockResolvedValue(app() as any)
    const original = new Error('legacy-failure')
    ;(serverlessExpress as jest.Mock).mockReturnValue(
      jest.fn().mockRejectedValue(original),
    )
    const handler = createHandler({ rootModule: class {} } as any)
    await expect(handler({}, {} as any, undefined)).rejects.toBe(original)
    expect(create.mock.calls[0][1]).not.toHaveProperty('abortOnError')
    const configuration = (serverlessExpress as jest.Mock).mock.calls[0][0]
    expect(configuration).not.toHaveProperty('log')
    expect(configuration).not.toHaveProperty('respondWithErrors')
    expect(configuration.resolutionMode).toBe('PROMISE')
    expect(configuration.eventSourceRoutes.AWS_DYNAMODB).toBe('/event/dynamodb')
  })
})
