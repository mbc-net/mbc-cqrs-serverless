import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'

import { AppModule } from '../app.module'
import { RequestLogger } from '../services/request-logger.service'

@Module({})
class EmptyRoot {}

describe('diagnostic log root configuration and early logger', () => {
  beforeEach(() => {
    jest
      .spyOn(ConfigModule, 'forRoot')
      .mockReturnValue({ module: ConfigModule } as any)
  })
  afterEach(() => jest.restoreAllMocks())

  it.each([null, false, {}, 'unknown'])(
    'rejects an invalid root profile: %p',
    (diagnosticLogPrivacy) => {
      expect(() =>
        AppModule.forRoot({
          rootModule: EmptyRoot,
          diagnosticLogPrivacy,
        } as any),
      ).toThrow('Invalid core diagnostic log privacy configuration')
    },
  )

  it('rejects a root profile accessor without evaluating it', () => {
    const getter = jest.fn(() => 'metadata-only-v1')
    const options = { rootModule: EmptyRoot }
    Object.defineProperty(options, 'diagnosticLogPrivacy', {
      get: getter,
      enumerable: true,
    })
    expect(() => AppModule.forRoot(options)).toThrow(
      'Invalid core diagnostic log privacy configuration',
    )
    expect(getter).not.toHaveBeenCalled()
  })

  it('never inspects unknown values or forwards raw context and stack from the early logger', () => {
    const hook = jest.fn(() => 'synthetic-private-value')
    const value = {
      toJSON: hook,
      toString: hook,
      [Symbol.for('nodejs.util.inspect.custom')]: hook,
    }
    const emit = jest.fn()
    const logger = new (RequestLogger as any)(
      'synthetic-private-context',
      { logLevels: ['debug', 'error', 'verbose'] },
      { enabled: true, emit },
    )
    const stdout = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true)
    const stderr = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true)
    try {
      logger.debug(value, 'synthetic-private-context')
      logger.error(
        value,
        'synthetic-private-stack',
        'synthetic-private-context',
      )
      logger.verbose(value)
      expect(hook).not.toHaveBeenCalled()
      expect(emit).toHaveBeenCalled()
      expect(JSON.stringify(emit.mock.calls)).not.toContain('synthetic-private')
      expect(stdout).not.toHaveBeenCalled()
      expect(stderr).not.toHaveBeenCalled()
    } finally {
      stdout.mockRestore()
      stderr.mockRestore()
    }
  })
})
