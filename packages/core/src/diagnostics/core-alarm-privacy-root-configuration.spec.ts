import serverlessExpress from '@codegenie/serverless-express'
import { Module } from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { HttpAdapterHost, NestFactory, Reflector } from '@nestjs/core'

import { AppModule } from '../app.module'
import { createHandler } from '../bootstrap'
import { snapshotCoreAlarmPrivacyOptions } from './core-alarm-privacy-policy'

jest.mock('@codegenie/serverless-express', () => ({
  __esModule: true,
  default: jest.fn(),
}))
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  IS_LAMBDA_RUNNING: true,
}))
@Module({})
class EmptyRoot {}
const failure = 'Invalid core command alarm privacy configuration'
function fakeApp() {
  const config = new ConfigService({ NODE_ENV: 'test' })
  return {
    get: (token: unknown) =>
      token === ConfigService
        ? config
        : token === HttpAdapterHost
          ? { httpAdapter: { getInstance: () => ({}) } }
          : new Reflector(),
    set: jest.fn(),
    use: jest.fn(),
    useGlobalPipes: jest.fn(),
    useGlobalInterceptors: jest.fn(),
    useGlobalFilters: jest.fn(),
    init: jest.fn().mockResolvedValue(undefined),
    getHttpAdapter: () => ({ getInstance: () => ({}) }),
  }
}

describe('core alarm privacy root entry configuration', () => {
  beforeEach(() => {
    jest
      .spyOn(ConfigModule, 'forRoot')
      .mockReturnValue({ module: ConfigModule } as any)
    jest.spyOn(NestFactory, 'create').mockResolvedValue(fakeApp() as any)
    ;(serverlessExpress as unknown as jest.Mock).mockReturnValue(jest.fn())
  })
  afterEach(async () => {
    await new Promise((resolve) => setImmediate(resolve))
    jest.restoreAllMocks()
  })
  it.each([null, false, {}, 'unknown'])(
    'rejects %p at both roots before starting bootstrap',
    (alarmMessagePrivacy) => {
      const options = {
        rootModule: EmptyRoot,
        diagnosticLogPrivacy: 'metadata-only-v1',
        alarmMessagePrivacy,
      }
      expect(() => AppModule.forRoot(options as any)).toThrow(failure)
      expect(() => createHandler(options as any)).toThrow(failure)
      expect(NestFactory.create).not.toHaveBeenCalled()
      expect(ConfigModule.forRoot).not.toHaveBeenCalled()
    },
  )
  it('requires the diagnostic log profile for an alarm opt-in at both roots', () => {
    const options = {
      rootModule: EmptyRoot,
      alarmMessagePrivacy: 'metadata-only-v1',
    }
    expect(() => AppModule.forRoot(options as any)).toThrow(failure)
    expect(() => createHandler(options as any)).toThrow(failure)
    expect(NestFactory.create).not.toHaveBeenCalled()
  })
  it('rejects inherited and accessor alarm profiles without invoking their value getter', () => {
    const get = jest.fn(() => {
      throw new Error('synthetic-private-alarm-profile')
    })
    const options = {
      rootModule: EmptyRoot,
      diagnosticLogPrivacy: 'metadata-only-v1',
    }
    Object.defineProperty(options, 'alarmMessagePrivacy', {
      get,
      enumerable: true,
    })
    expect(() => AppModule.forRoot(options as any)).toThrow(failure)
    expect(() => createHandler(options as any)).toThrow(failure)
    const inherited = Object.assign(
      Object.create({ alarmMessagePrivacy: 'metadata-only-v1' }),
      { rootModule: EmptyRoot, diagnosticLogPrivacy: 'metadata-only-v1' },
    )
    expect(() => AppModule.forRoot(inherited)).toThrow(failure)
    expect(() => createHandler(inherited)).toThrow(failure)
    expect(get).not.toHaveBeenCalled()
    expect(NestFactory.create).not.toHaveBeenCalled()
  })
  it('copies an explicit non-enumerable alarm profile without mutating or freezing its caller', () => {
    const options = {
      rootModule: EmptyRoot,
      diagnosticLogPrivacy: 'metadata-only-v1',
    }
    Object.defineProperty(options, 'alarmMessagePrivacy', {
      value: 'metadata-only-v1',
      configurable: true,
      writable: true,
    })
    const registration = AppModule.forRoot(options as any)
    const alarm = (registration.imports as any[]).find(
      (entry) => entry?.module?.name === 'CoreAlarmPrivacyModule',
    )
    expect(alarm).toBeDefined()
    const policy = alarm.providers.find(
      (provider: any) =>
        provider.useValue?.constructor?.name === 'CoreAlarmPrivacyPolicy',
    )?.useValue
    expect(policy?.enabled).toBe(true)
    expect(Object.isFrozen(policy)).toBe(true)
    expect(Object.isFrozen(options)).toBe(false)
    expect(
      Object.getOwnPropertyDescriptor(options, 'alarmMessagePrivacy')?.value,
    ).toBe('metadata-only-v1')
    Object.defineProperty(options, 'alarmMessagePrivacy', { value: undefined })
    expect(policy.enabled).toBe(true)
  })
  it('leaves absent and diagnostic-only alarm modes on the legacy graph', () => {
    for (const options of [
      { rootModule: EmptyRoot },
      { rootModule: EmptyRoot, diagnosticLogPrivacy: 'metadata-only-v1' },
    ]) {
      const registration = AppModule.forRoot(options as any)
      expect(
        (registration.imports as any[]).some(
          (entry) => entry?.module?.name === 'CoreAlarmPrivacyModule',
        ),
      ).toBe(false)
    }
  })
  it('keeps the captured absent alarm flag across nested snapshots even when another option getter mutates the caller', () => {
    const options: any = {
      rootModule: EmptyRoot,
      diagnosticLogPrivacy: 'metadata-only-v1',
      alarmMessagePrivacy: undefined,
    }
    const get = jest.fn(() => {
      options.alarmMessagePrivacy = 'metadata-only-v1'
      return EmptyRoot
    })
    Object.defineProperty(options, 'rootModule', { get, enumerable: true })
    const first = snapshotCoreAlarmPrivacyOptions(options)
    expect(first.alarmPolicy.enabled).toBe(false)
    expect(first.options.alarmMessagePrivacy).toBeUndefined()
    const second = snapshotCoreAlarmPrivacyOptions(first.options)
    expect(second.alarmPolicy.enabled).toBe(false)
    expect(get).toHaveBeenCalledTimes(1)
    expect(Object.isFrozen(options)).toBe(false)
  })
  it('does not adopt an alarm flag value returned differently by a spread-time proxy get trap', () => {
    const options: any = {
      rootModule: EmptyRoot,
      diagnosticLogPrivacy: 'metadata-only-v1',
      alarmMessagePrivacy: undefined,
    }
    const proxied = new Proxy(options, {
      get(target, key, receiver) {
        return key === 'alarmMessagePrivacy'
          ? 'metadata-only-v1'
          : Reflect.get(target, key, receiver)
      },
    })
    const first = snapshotCoreAlarmPrivacyOptions(proxied)
    expect(first.alarmPolicy.enabled).toBe(false)
    expect(first.options.alarmMessagePrivacy).toBeUndefined()
    expect(
      snapshotCoreAlarmPrivacyOptions(first.options).alarmPolicy.enabled,
    ).toBe(false)
  })
  it('preserves the existing absent legacy options reference and diagnostic-only mode', () => {
    const options = { rootModule: EmptyRoot }
    expect(snapshotCoreAlarmPrivacyOptions(options).options).toBe(options)
    const diagnostic = snapshotCoreAlarmPrivacyOptions({
      ...options,
      diagnosticLogPrivacy: 'metadata-only-v1',
    })
    expect(diagnostic.policy.enabled).toBe(true)
    expect(diagnostic.alarmPolicy.enabled).toBe(false)
    expect((diagnostic.options as any).alarmMessagePrivacy).toBeUndefined()
  })
  it('fixes throwing descriptor errors and never inspects unknown profile objects at either root', () => {
    const hook = jest.fn(() => {
      throw new Error('synthetic-private-profile')
    })
    const opaque = {
      toJSON: hook,
      toString: hook,
      [Symbol.for('nodejs.util.inspect.custom')]: hook,
    }
    const malformed = {
      rootModule: EmptyRoot,
      diagnosticLogPrivacy: 'metadata-only-v1',
      alarmMessagePrivacy: opaque,
    }
    const throwing = new Proxy(
      { rootModule: EmptyRoot, diagnosticLogPrivacy: 'metadata-only-v1' },
      {
        getOwnPropertyDescriptor() {
          throw new Error('synthetic-private-descriptor')
        },
      },
    )
    for (const options of [malformed, throwing]) {
      expect(() => AppModule.forRoot(options as any)).toThrow(failure)
      expect(() => createHandler(options as any)).toThrow(failure)
    }
    expect(hook).not.toHaveBeenCalled()
    expect(NestFactory.create).not.toHaveBeenCalled()
    expect(ConfigModule.forRoot).not.toHaveBeenCalled()
  })
})
