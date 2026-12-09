import { ConsoleLogger, Logger, Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'

import { createHandler } from '../bootstrap'

// Keep the real SDK bootstrap and real NestFactory, replacing only the root
// module selection with an isolated module that cannot create AWS clients.
jest.mock('../app.module', () => ({
  AppModule: {
    forRoot: jest.fn((options) => ({ module: options.rootModule })),
  },
}))
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  IS_LAMBDA_RUNNING: true,
}))

const failingFactory = jest.fn(() => {
  throw new Error('SYNTHETIC_REAL_DI_CANARY')
})
@Module({
  providers: [
    { provide: 'SYNTHETIC_BOOTSTRAP_FAILURE', useFactory: failingFactory },
  ],
})
class FailingRootModule {}

describe('SDK privacy bootstrap with real Nest DI failure', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    Logger.overrideLogger(new ConsoleLogger())
  })

  it('survives a real provider failure, redacts Nest diagnostics and never retries', async () => {
    const create = jest.spyOn(NestFactory, 'create')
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
    const handler = createHandler({
      rootModule: FailingRootModule,
      diagnosticLogPrivacy: 'metadata-only-v1',
    })
    const first = await Promise.resolve(
      handler({}, {} as any, undefined),
    ).catch((error) => error)
    const second = await Promise.resolve(
      handler({}, {} as any, undefined),
    ).catch((error) => error)
    expect(first.message).toBe('Core application bootstrap failed')
    expect(second.message).toBe(first.message)
    expect(first.cause).toBeUndefined()
    expect(first.stack).not.toContain('SYNTHETIC_REAL_DI_CANARY')
    expect(create).toHaveBeenCalledTimes(1)
    expect(failingFactory).toHaveBeenCalledTimes(1)
    expect(exit).not.toHaveBeenCalled()
    expect(abort).not.toHaveBeenCalled()
    expect(output.some((spy) => spy.mock.calls.length > 0)).toBe(true)
    expect(
      JSON.stringify(output.flatMap((spy) => spy.mock.calls)),
    ).not.toContain('SYNTHETIC_REAL_DI_CANARY')
  })
})
