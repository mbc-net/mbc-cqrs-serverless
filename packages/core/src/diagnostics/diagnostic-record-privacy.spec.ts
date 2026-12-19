import { LogLevel } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import { RequestLogger } from '../services/request-logger.service'
import {
  DiagnosticLogPolicy,
  snapshotDiagnosticLogOptions,
} from './diagnostic-log-policy'
import { DiagnosticLogModule } from './diagnostic-log.module'
import { DiagnosticLogRecord } from './diagnostic-log.record'
import { DiagnosticLogService } from './diagnostic-log.service'

const metadata = {
  component: 'event',
  operation: 'receive',
  outcome: 'started',
} as const
const canary = 'synthetic-record-private-marker'
const allLevels: LogLevel[] = [
  'verbose',
  'debug',
  'log',
  'warn',
  'error',
  'fatal',
]

describe('diagnostic metadata boundary', () => {
  afterEach(() => jest.restoreAllMocks())

  it.each([NaN, Infinity, -1, 0.5, 10001, canary])(
    'normalizes invalid count %p without outputting it',
    (count) => {
      const record = DiagnosticLogRecord.read(
        DiagnosticLogRecord.create({ ...metadata, count } as any),
      )
      expect(record).toMatchObject({
        outcome: 'unknown',
        errorCategory: 'unexpected',
      })
      expect(record).not.toHaveProperty('count')
    },
  )

  it.each([0, 10000])('accepts bounded integer count %p', (count) => {
    expect(
      DiagnosticLogRecord.read(
        DiagnosticLogRecord.create({ ...metadata, count }),
      ),
    ).toEqual({ ...metadata, count })
  })

  it('does not evaluate record getters, inherited fields or inspection hooks', () => {
    const getter = jest.fn(() => canary)
    const object = { ...metadata }
    Object.defineProperty(object, 'count', { enumerable: true, get: getter })
    expect(
      DiagnosticLogRecord.read(DiagnosticLogRecord.create(object)),
    ).toMatchObject({ outcome: 'unknown' })
    const hooks = {
      toJSON: jest.fn(() => canary),
      toString: jest.fn(() => canary),
      [Symbol.for('nodejs.util.inspect.custom')]: jest.fn(() => canary),
    }
    expect(DiagnosticLogRecord.read(hooks)).toBeUndefined()
    expect(DiagnosticLogRecord.read(Object.create(metadata))).toBeUndefined()
    expect(
      DiagnosticLogRecord.read(
        DiagnosticLogRecord.create(Object.create(metadata)),
      ),
    ).toMatchObject({ outcome: 'unknown' })
    expect(getter).not.toHaveBeenCalled()
    for (const hook of Reflect.ownKeys(hooks))
      expect(hooks[hook]).not.toHaveBeenCalled()
  })

  it('rejects proxy metadata before evaluating any proxy traps', () => {
    const ownKeys = jest.fn(() => Reflect.ownKeys(metadata))
    const getOwnPropertyDescriptor = jest.fn((target, key) =>
      Reflect.getOwnPropertyDescriptor(target, key),
    )
    const get = jest.fn((target, key) => Reflect.get(target, key))
    const proxy = new Proxy(metadata, {
      ownKeys,
      getOwnPropertyDescriptor,
      get,
    })
    expect(
      DiagnosticLogRecord.read(DiagnosticLogRecord.create(proxy)),
    ).toMatchObject({ outcome: 'unknown', errorCategory: 'unexpected' })
    expect(ownKeys).not.toHaveBeenCalled()
    expect(getOwnPropertyDescriptor).not.toHaveBeenCalled()
    expect(get).not.toHaveBeenCalled()
  })

  it('rejects prototype and proxy branding forgery without invoking traps', () => {
    const real = DiagnosticLogRecord.create(metadata)
    const get = jest.fn(() => {
      throw new Error(canary)
    })
    const ownKeys = jest.fn(() => {
      throw new Error(canary)
    })
    expect(DiagnosticLogRecord.read(Object.create(real))).toBeUndefined()
    expect(
      DiagnosticLogRecord.read(Object.create(DiagnosticLogRecord.prototype)),
    ).toBeUndefined()
    expect(
      DiagnosticLogRecord.read(new Proxy(real, { get, ownKeys })),
    ).toBeUndefined()
    expect(get).not.toHaveBeenCalled()
    expect(ownKeys).not.toHaveBeenCalled()
    expect(Object.isFrozen(real)).toBe(true)
    expect(Object.isFrozen(DiagnosticLogRecord.read(real))).toBe(true)
  })

  it.each([null, canary, {}, 1])(
    'rejects unknown profiles with a fixed message: %p',
    (diagnosticLogPrivacy) => {
      expect(() =>
        snapshotDiagnosticLogOptions({
          rootModule: class {},
          diagnosticLogPrivacy,
        } as any),
      ).toThrow('Invalid core diagnostic log privacy configuration')
    },
  )

  it('rejects inherited and accessor profiles without evaluating them', () => {
    const getter = jest.fn(() => 'metadata-only-v1')
    const accessor = { rootModule: class {} }
    Object.defineProperty(accessor, 'diagnosticLogPrivacy', { get: getter })
    expect(() => snapshotDiagnosticLogOptions(accessor)).toThrow(
      'Invalid core diagnostic log privacy configuration',
    )
    expect(() =>
      snapshotDiagnosticLogOptions(
        Object.assign(
          Object.create({ diagnosticLogPrivacy: 'metadata-only-v1' }),
          { rootModule: class {} },
        ),
      ),
    ).toThrow('Invalid core diagnostic log privacy configuration')
    expect(getter).not.toHaveBeenCalled()
  })

  it('snapshots an own nonenumerable profile and does not freeze the caller', () => {
    const options = { rootModule: class {} }
    Object.defineProperty(options, 'diagnosticLogPrivacy', {
      value: 'metadata-only-v1',
      writable: true,
    })
    const result = snapshotDiagnosticLogOptions(options)
    ;(options as any).diagnosticLogPrivacy = undefined
    expect(result.policy.enabled).toBe(true)
    expect(result.options).toMatchObject({
      diagnosticLogPrivacy: 'metadata-only-v1',
    })
    expect(Object.isFrozen(result.options)).toBe(true)
    expect(Object.isFrozen(options)).toBe(false)
    expect(snapshotDiagnosticLogOptions(options).options).toBe(options)
  })

  it('keeps policy and service enabled immutable at runtime', () => {
    const policy = new DiagnosticLogPolicy('metadata-only-v1')
    const service = new DiagnosticLogService(policy)
    expect(Reflect.set(policy, 'enabled', false)).toBe(false)
    expect(Reflect.set(service, 'enabled', false)).toBe(false)
    expect(policy.enabled).toBe(true)
    expect(service.enabled).toBe(true)
  })

  it('respects a copied log-level list after the caller mutates it', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    const debug = jest.spyOn(console, 'debug').mockImplementation(() => {})
    const info = jest.spyOn(console, 'info').mockImplementation(() => {})
    const levels: LogLevel[] = ['error']
    const service = new DiagnosticLogService(
      new DiagnosticLogPolicy('metadata-only-v1'),
      levels,
    )
    levels.length = 0
    levels.push('debug', 'log')
    service.emit('debug', metadata)
    service.emit('log', metadata)
    service.emit('error', metadata)
    expect(error).toHaveBeenCalledTimes(1)
    expect(debug).not.toHaveBeenCalled()
    expect(info).not.toHaveBeenCalled()
    expect(Object.isFrozen(levels)).toBe(false)
  })

  it('normalizes unknown levels and metadata before console output', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    const trace = jest.spyOn(console, 'trace').mockImplementation(() => {})
    const service = new DiagnosticLogService(
      new DiagnosticLogPolicy('metadata-only-v1'),
      allLevels,
    )
    const hook = jest.fn(() => canary)
    service.emit({ toString: hook } as any, { ...metadata, count: NaN })
    expect(hook).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'error', outcome: 'unknown' }),
    )
    expect(JSON.stringify(error.mock.calls)).not.toContain(canary)
    expect(trace).not.toHaveBeenCalled()
  })

  it('keeps module services app-owned and legacy policy independent', async () => {
    const one = await Test.createTestingModule({
      imports: [
        DiagnosticLogModule.register(
          new DiagnosticLogPolicy('metadata-only-v1'),
        ),
      ],
    }).compile()
    const two = await Test.createTestingModule({
      imports: [
        DiagnosticLogModule.register(
          new DiagnosticLogPolicy('metadata-only-v1'),
        ),
      ],
    }).compile()
    const legacy = new DiagnosticLogService(new DiagnosticLogPolicy())
    try {
      const first = one.get(DiagnosticLogService),
        second = two.get(DiagnosticLogService)
      expect(first).not.toBe(second)
      expect(first.enabled).toBe(true)
      expect(second.enabled).toBe(true)
      expect(legacy.enabled).toBe(false)
    } finally {
      await one.close()
      await two.close()
    }
  })

  it.each(['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const)(
    'does not evaluate unknown %s logger inputs or auto context',
    (level) => {
      const captures = ['error', 'warn', 'info', 'debug', 'trace'].map((name) =>
        jest.spyOn(console, name as any).mockImplementation(() => {}),
      )
      const service = new DiagnosticLogService(
        new DiagnosticLogPolicy('metadata-only-v1'),
        allLevels,
      )
      const logger = new RequestLogger(canary, {}, service)
      const getter = jest.fn(() => canary)
      const object = {
        toJSON: jest.fn(() => canary),
        toString: jest.fn(() => canary),
      }
      Object.defineProperty(object, 'stack', { get: getter })
      logger[level](object, object, canary)
      expect(getter).not.toHaveBeenCalled()
      expect(object.toJSON).not.toHaveBeenCalled()
      expect(object.toString).not.toHaveBeenCalled()
      expect(
        JSON.stringify(captures.flatMap((spy) => spy.mock.calls)),
      ).not.toContain(canary)
      expect(
        captures.reduce((count, spy) => count + spy.mock.calls.length, 0),
      ).toBeGreaterThan(0)
    },
  )
})
