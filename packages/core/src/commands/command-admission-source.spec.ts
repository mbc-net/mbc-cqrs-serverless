import {
  ConditionalCheckFailedException,
  ConditionCheck,
} from '@aws-sdk/client-dynamodb'
import {
  BadRequestException,
  ForbiddenException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common'

import * as userContext from '../context/user'
import { CommandAdmissionRejectedException } from '../exceptions'
import {
  bindAdmissionSource,
  COMMAND_ADMISSION_SOURCE,
  markAdmissionSourceRequired,
} from './command-admission-source'
import { CommandService } from './command.service'

class ThrowingCommands extends CommandService {
  hookError: unknown = new Error('synthetic-secret-marker')
  protected async getCommandAdmissionConditions(): Promise<ConditionCheck[]> {
    throw this.hookError
  }
}
function strictWriter(diagnosticLog?: { enabled: boolean; emit: jest.Mock }) {
  const dynamo = {
    isStrictInline: true,
    getTableName: () => 'test-ledger-command',
    putItemWithConditions: jest.fn().mockResolvedValue(undefined),
    getItem: jest.fn().mockResolvedValue(null),
  }
  const writer = new ThrowingCommands(
    { tableName: 'ledger', safety: { profile: 'strict-inline-v1' } } as any,
    dynamo as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    { calculateTtl: jest.fn().mockResolvedValue(null) } as any,
    {} as any,
    { put: jest.fn().mockResolvedValue(undefined) } as any,
    diagnosticLog as any,
  )
  return { writer, dynamo }
}
const input = {
  pk: 'TENANT#synthetic',
  sk: 'CONFIG#synthetic',
  version: 0,
  id: 'synthetic-id',
  code: 'synthetic',
  name: 'synthetic',
  tenantCode: 'synthetic',
  type: 'CONFIG',
}

describe('command admission source binding', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {})
    jest
      .spyOn(userContext, 'getUserContext')
      .mockReturnValue({ userId: 'synthetic-user' } as any)
  })
  afterEach(() => jest.restoreAllMocks())

  it('fails closed without writing when a required source is unbound', async () => {
    const control = strictWriter()
    const base = strictWriter().writer
    base.hookError = undefined
    jest
      .spyOn(base as any, 'getCommandAdmissionConditions')
      .mockResolvedValue([])
    markAdmissionSourceRequired(control.writer)
    expect(bindAdmissionSource(control.writer, base)).toBe(true)
    await control.writer.publishAsync(input as any, {} as any)
    expect(control.dynamo.putItemWithConditions).toHaveBeenCalledTimes(1)

    const { writer, dynamo } = strictWriter()
    // Its own hook would admit the write: only the unbound marker stops it.
    const ownHook = jest
      .spyOn(writer as any, 'getCommandAdmissionConditions')
      .mockResolvedValue([])
    markAdmissionSourceRequired(writer)
    await expect(
      writer.publishAsync(input as any, {} as any),
    ).rejects.toMatchObject({ status: 503 })
    expect(ownHook).not.toHaveBeenCalled()
    expect(dynamo.putItemWithConditions).not.toHaveBeenCalled()
  })

  it('binds once, accepts the same source again, and rejects any other state', () => {
    const { writer } = strictWriter()
    const source = strictWriter().writer
    const other = strictWriter().writer
    expect(bindAdmissionSource(writer, source)).toBe(false)
    markAdmissionSourceRequired(writer)
    expect(bindAdmissionSource(writer, writer)).toBe(false)
    expect(bindAdmissionSource(writer, source)).toBe(true)
    expect(bindAdmissionSource(writer, source)).toBe(true)
    expect(bindAdmissionSource(writer, other)).toBe(false)
    expect((writer as any)[COMMAND_ADMISSION_SOURCE]).toBe(source)
    expect(() => {
      ;(writer as any)[COMMAND_ADMISSION_SOURCE] = other
    }).toThrow(TypeError)
  })

  it('records a strict hook failure that becomes 503 without its message', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {})
    const { writer, dynamo } = strictWriter()
    await expect(
      writer.publishAsync(input as any, {} as any),
    ).rejects.toMatchObject({ status: 503 })
    expect(dynamo.putItemWithConditions).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      'strict_inline_admission_hook_failed errorClass=Error',
    )
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-marker')
  })

  it('records an unbound strict writer as a hook failure', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {})
    const { writer } = strictWriter()
    markAdmissionSourceRequired(writer)
    await expect(
      writer.publishAsync(input as any, {} as any),
    ).rejects.toMatchObject({ status: 503 })
    expect(warn).toHaveBeenCalledWith(
      'strict_inline_admission_hook_failed errorClass=Error',
    )
  })

  it('emits only metadata when diagnostic logs are enabled', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {})
    const diagnosticLog = { enabled: true, emit: jest.fn() }
    const { writer } = strictWriter(diagnosticLog)
    await expect(
      writer.publishAsync(input as any, {} as any),
    ).rejects.toMatchObject({ status: 503 })
    expect(diagnosticLog.emit).toHaveBeenCalledWith('warn', {
      component: 'command',
      operation: 'validate',
      outcome: 'failed',
      errorCategory: 'unexpected',
    })
    expect(warn).not.toHaveBeenCalled()
  })

  it('records an HTTP hook error that strict publication turns into 503', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {})
    const { writer, dynamo } = strictWriter()
    writer.hookError = new ForbiddenException('synthetic-secret-marker')
    await expect(
      writer.publishAsync(input as any, {} as any),
    ).rejects.toMatchObject({ status: 503 })
    expect(dynamo.putItemWithConditions).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      'strict_inline_admission_hook_failed errorClass=ForbiddenException',
    )
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-marker')
  })

  it('logs only a class name even when the error carries its own constructor data', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {})
    const { writer } = strictWriter()
    writer.hookError = Object.assign(new Error('x'), {
      constructor: { name: { secret: 'synthetic-secret-marker' } },
    })
    await expect(
      writer.publishAsync(input as any, {} as any),
    ).rejects.toMatchObject({ status: 503 })
    expect(warn).toHaveBeenCalledWith(
      'strict_inline_admission_hook_failed errorClass=Error',
    )
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-marker')
  })

  it('keeps the 503 when reading the class name throws', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {})
    class HostileError extends Error {}
    Object.defineProperty(HostileError.prototype, 'constructor', {
      get() {
        throw new BadRequestException('synthetic-secret-marker')
      },
    })
    const { writer, dynamo } = strictWriter()
    writer.hookError = new HostileError('x')
    await expect(
      writer.publishAsync(input as any, {} as any),
    ).rejects.toMatchObject({ status: 503 })
    expect(dynamo.putItemWithConditions).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      'strict_inline_admission_hook_failed errorClass=Error',
    )
  })

  it('returns the generic 503 when classifying the hook error throws', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {})
    const hostile = Object.create(Error.prototype)
    Object.defineProperty(hostile, '$fault', {
      get() {
        throw new Error('synthetic-secret-marker')
      },
    })
    const { writer, dynamo } = strictWriter()
    writer.hookError = hostile
    const error = await writer
      .publishAsync(input as any, {} as any)
      .catch((e) => e)
    expect(error).toBeInstanceOf(ServiceUnavailableException)
    expect(String(error.message)).not.toContain('secret-marker')
    expect(dynamo.putItemWithConditions).not.toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-marker')
  })

  it('classifies a hook value once and rethrows a framework-built error', async () => {
    const makeShifting = (limit: number) => {
      const counter = { reads: 0 }
      const value = Object.create(Error.prototype, {
        $fault: { value: 'client' },
        $metadata: { value: {} },
        name: {
          get() {
            counter.reads += 1
            // Any read beyond one SDK instanceof fails.
            if (counter.reads > limit)
              throw new Error('synthetic-secret-marker')
            return 'ConditionalCheckFailedException'
          },
        },
      })
      return { value, counter }
    }
    // The SDK decides how often instanceof reads `name`; measure one check.
    const probe = makeShifting(Number.POSITIVE_INFINITY)
    expect(probe.value instanceof ConditionalCheckFailedException).toBe(true)
    const readsPerInstanceof = probe.counter.reads
    expect(readsPerInstanceof).toBeGreaterThan(0)

    const shifting = makeShifting(readsPerInstanceof)
    const { writer, dynamo } = strictWriter()
    writer.hookError = shifting.value
    const error = await writer
      .publishAsync(input as any, {} as any)
      .catch((e) => e)
    expect(error).not.toBe(shifting.value)
    expect(Object.getPrototypeOf(error)).toBe(
      ConditionalCheckFailedException.prototype,
    )
    expect(shifting.counter.reads).toBe(readsPerInstanceof)
    expect(dynamo.putItemWithConditions).not.toHaveBeenCalled()
  })

  it('still records a revoked proxy as a hook failure', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {})
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    const { writer, dynamo } = strictWriter()
    writer.hookError = proxy
    await expect(
      writer.publishAsync(input as any, {} as any),
    ).rejects.toMatchObject({ status: 503 })
    expect(dynamo.putItemWithConditions).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      'strict_inline_admission_hook_failed errorClass=Error',
    )
  })

  it('does not record a typed admission rejection', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {})
    const { writer } = strictWriter()
    writer.hookError = new CommandAdmissionRejectedException()
    await expect(
      writer.publishAsync(input as any, {} as any),
    ).rejects.toMatchObject({ status: 409 })
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('strict command read failures', () => {
  const key = { pk: 'TENANT#synthetic', sk: 'CONFIG#synthetic@1' }
  afterEach(() => jest.restoreAllMocks())

  // The strict store boundary has already replaced the native error, so the
  // reader sees one of these two classes.
  class StrictInlineDataRejected extends BadRequestException {}
  it.each([
    [
      'ServiceUnavailableException',
      () => new ServiceUnavailableException('synthetic-secret-marker'),
    ],
    [
      'StrictInlineDataRejected',
      () => new StrictInlineDataRejected('synthetic-secret-marker'),
    ],
  ])(
    'records %s before returning 503, without its message',
    async (errorClass, make) => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {})
      const { writer, dynamo } = strictWriter()
      dynamo.getItem.mockRejectedValue(make())
      await expect(writer.getItem(key)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      )
      expect(warn).toHaveBeenCalledWith(
        `strict_inline_read_failed errorClass=${errorClass}`,
      )
      expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-marker')
    },
  )

  it('emits only metadata when diagnostic logs are enabled', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {})
    const diagnosticLog = { enabled: true, emit: jest.fn() }
    const { writer, dynamo } = strictWriter(diagnosticLog)
    dynamo.getItem.mockRejectedValue(new Error('synthetic-secret-marker'))
    await expect(writer.getItem(key)).rejects.toMatchObject({ status: 503 })
    expect(diagnosticLog.emit).toHaveBeenCalledWith('warn', {
      component: 'command',
      operation: 'read',
      outcome: 'failed',
      errorCategory: 'unexpected',
    })
    expect(warn).not.toHaveBeenCalled()
  })

  it('keeps the 503 when recording the read failure throws', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {
      throw new Error('logger failure')
    })
    const { writer, dynamo } = strictWriter()
    dynamo.getItem.mockRejectedValue(new Error('synthetic-secret-marker'))
    await expect(writer.getItem(key)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    )
  })
})
