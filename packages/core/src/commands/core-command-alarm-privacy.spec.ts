import { DataSyncCommandSfnName } from '../command-events/sfn-name.enum'
import { CommandEventHandler } from './command.event.handler'

const marker = 'synthetic-alarm-private-marker'
function fixture(enabled = true) {
  const alarm = { enabled, publish: jest.fn().mockResolvedValue(undefined) }
  const commands = {
    updateStatus: jest.fn().mockResolvedValue(undefined),
    updateTaskToken: jest.fn().mockResolvedValue(undefined),
    getItem: jest.fn(),
    getNextCommand: jest.fn(),
  }
  const sns = { publish: jest.fn().mockResolvedValue(undefined) }
  const workflow = { resumeExecution: jest.fn() }
  const data = { getItem: jest.fn() }
  const handler: any = new (CommandEventHandler as any)(
    { tableName: marker },
    commands,
    data,
    {},
    {},
    sns,
    { get: () => 'arn:aws:sns:us-east-1:000000000000:synthetic-alarm' },
    workflow,
    { enabled: true, emit: jest.fn() },
    alarm,
  )
  return { handler, alarm, commands, sns, workflow, data }
}
function event() {
  return {
    stepStateName: DataSyncCommandSfnName.SYNC_DATA,
    context: { Execution: { Id: marker } },
    commandKey: { pk: 'TENANT#synthetic', sk: 'CONFIG#synthetic@2' },
    commandRecord: {
      pk: 'TENANT#synthetic',
      sk: 'CONFIG#synthetic@2',
      version: 2,
      requestId: marker,
    },
    taskToken: marker,
  }
}
function opaqueFailure() {
  const read = jest.fn(() => {
    throw new Error(marker)
  })
  const error = Object.defineProperties(new Error(), {
    stack: { get: read },
    message: { get: read },
    cause: { get: read },
  })
  return { error, read }
}

describe('core command alarm private call-site boundary', () => {
  it('preserves the original failed-step error without evaluating diagnostic fields', async () => {
    const { handler, alarm, commands, sns } = fixture()
    const { error, read } = opaqueFailure()
    handler.handleStepState = jest.fn().mockRejectedValue(error)
    const caught = await handler
      .execute(event())
      .catch((failure: unknown) => failure)
    expect(caught).toBe(error)
    expect(read).not.toHaveBeenCalled()
    expect(alarm.publish).toHaveBeenCalledWith('step-failed')
    expect(
      commands.updateStatus.mock.calls.map((call: any[]) => call[1]),
    ).toEqual(['sync_data:STARTED', 'sync_data:FAILED'])
    expect(sns.publish).not.toHaveBeenCalled()
  })
  it('direct protected publication ignores hostile event/details and classifies unknown', async () => {
    const { handler, alarm, sns } = fixture()
    const read = jest.fn(() => {
      throw new Error(marker)
    })
    const input = new Proxy(
      {},
      { get: read, ownKeys: read, getOwnPropertyDescriptor: read },
    )
    await expect(handler.publishAlarm(input, input)).resolves.toBeUndefined()
    expect(read).not.toHaveBeenCalled()
    expect(alarm.publish).toHaveBeenCalledWith('unknown')
    expect(sns.publish).not.toHaveBeenCalled()
  })
  it('retains degraded predecessor-read result without inspecting error detail', async () => {
    const { handler, alarm, commands } = fixture()
    const { error, read } = opaqueFailure()
    handler.getItemWithRetry = jest.fn().mockRejectedValue(error)
    await expect(handler.waitConfirmToken(event())).resolves.toEqual({
      result: { token: marker },
    })
    expect(commands.updateTaskToken).toHaveBeenCalledTimes(1)
    expect(alarm.publish).toHaveBeenCalledWith('predecessor-read-failed')
    expect(read).not.toHaveBeenCalled()
  })
  it('retains successful finish behavior after a degraded next-command read', async () => {
    const { handler, alarm } = fixture()
    const { error, read } = opaqueFailure()
    handler.withRetry = jest.fn().mockRejectedValue(error)
    await expect(handler.checkNextToken(event())).resolves.toBeNull()
    expect(alarm.publish).toHaveBeenCalledWith('next-command-read-failed')
    expect(read).not.toHaveBeenCalled()
  })
  it('keeps version mismatch return data while publishing only the fixed reason', async () => {
    const { handler, alarm, data, commands } = fixture()
    data.getItem.mockResolvedValue({ version: 4 })
    commands.getItem.mockResolvedValue({ version: 1 })
    await expect(handler.checkVersion(event())).resolves.toEqual({
      result: -1,
      error: 'version is not match',
      cause: 'next version must be 5 but got 2',
    })
    expect(alarm.publish).toHaveBeenCalledWith('version-mismatch')
  })
  it('keeps self-resume failure nonfatal and avoids error detail inspection', async () => {
    const { handler, alarm, workflow } = fixture()
    const { error, read } = opaqueFailure()
    handler.getItemWithRetry = jest
      .fn()
      .mockResolvedValue({ status: 'finish:FINISHED' })
    workflow.resumeExecution.mockRejectedValue(error)
    await expect(handler.waitConfirmToken(event())).resolves.toEqual({
      result: { token: marker },
    })
    expect(workflow.resumeExecution).toHaveBeenCalledWith(marker, {
      result: 'resumed_by_prev_version',
      prevVersion: 1,
    })
    expect(alarm.publish).toHaveBeenCalledWith('self-resume-failed')
    expect(read).not.toHaveBeenCalled()
  })
  it('keeps push-resume failure nonfatal without reading diagnostic successor keys', async () => {
    const { handler, alarm, workflow } = fixture()
    const { error, read } = opaqueFailure()
    const successor = Object.defineProperty(
      { version: 3, taskToken: marker },
      'sk',
      { get: read },
    )
    handler.withRetry = jest.fn().mockResolvedValue(successor)
    workflow.resumeExecution.mockRejectedValue(error)
    await expect(handler.checkNextToken(event())).resolves.toBeNull()
    expect(workflow.resumeExecution).toHaveBeenCalledWith(marker, {
      result: 'resumed_by_prev_version',
      prevVersion: 2,
    })
    expect(alarm.publish).toHaveBeenCalledWith('push-resume-failed')
    expect(read).not.toHaveBeenCalled()
  })
  it.each([
    ['self', 'TaskDoesNotExist', false],
    ['self', 'TaskTimedOut', false],
    ['push', 'TaskDoesNotExist', false],
    ['push', 'TaskTimedOut', true],
  ])(
    'preserves %s benign classification for %s',
    async (side, name, publishes) => {
      const { handler, alarm, workflow } = fixture()
      const error = Object.assign(new Error(marker), { name })
      workflow.resumeExecution.mockRejectedValue(error)
      if (side === 'self') {
        handler.getItemWithRetry = jest
          .fn()
          .mockResolvedValue({ status: 'finish:FINISHED' })
        await handler.waitConfirmToken(event())
      } else {
        handler.withRetry = jest
          .fn()
          .mockResolvedValue({ version: 3, taskToken: marker, sk: marker })
        await handler.checkNextToken(event())
      }
      expect(workflow.resumeExecution).toHaveBeenCalledTimes(1)
      expect(alarm.publish).toHaveBeenCalledTimes(publishes ? 1 : 0)
    },
  )
  it('retains the original failed-step error when private SNS publication rejects', async () => {
    const { handler, alarm, commands } = fixture()
    const original = new Error('synthetic-original-error')
    handler.handleStepState = jest.fn().mockRejectedValue(original)
    alarm.publish.mockRejectedValue(new Error(marker))
    await expect(handler.execute(event())).rejects.toBe(original)
    expect(
      commands.updateStatus.mock.calls.map((call: any[]) => call[1]),
    ).toEqual(['sync_data:STARTED', 'sync_data:FAILED'])
    expect(alarm.publish).toHaveBeenCalledTimes(1)
  })
  it.each([false, undefined, 'truthy'])(
    'keeps diagnostic-only/absent/nonboolean alarm configuration legacy (%p)',
    async (enabled) => {
      const { handler, alarm, sns } = fixture(enabled as any)
      if (enabled === undefined) (handler as any).coreAlarmPrivacy = undefined
      await handler.publishAlarm(event(), marker)
      expect(sns.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'sfn-alarm',
          pk: 'TENANT#synthetic',
          content: { errorMessage: marker, sfnId: marker },
        }),
        'arn:aws:sns:us-east-1:000000000000:synthetic-alarm',
      )
      expect(alarm.publish).not.toHaveBeenCalled()
    },
  )
  it.each(['predecessor', 'next'])(
    'preserves three bounded reads and 100/200ms delays for %s',
    async (side) => {
      jest.useFakeTimers()
      const timeout = jest.spyOn(global, 'setTimeout')
      try {
        const { handler, alarm, commands } = fixture()
        const { error, read } = opaqueFailure()
        const get =
          side === 'predecessor' ? commands.getItem : commands.getNextCommand
        get.mockRejectedValue(error)
        const pending =
          side === 'predecessor'
            ? handler.waitConfirmToken(event())
            : handler.checkNextToken(event())
        await jest.runAllTimersAsync()
        await pending
        expect(get).toHaveBeenCalledTimes(3)
        expect(timeout.mock.calls.map((call) => call[1])).toEqual([100, 200])
        expect(alarm.publish).toHaveBeenCalledWith(
          side === 'predecessor'
            ? 'predecessor-read-failed'
            : 'next-command-read-failed',
        )
        expect(read).not.toHaveBeenCalled()
      } finally {
        timeout.mockRestore()
        jest.useRealTimers()
      }
    },
  )
})
