import { TaskStatusEnum } from '../enums/status.enum'
import { TaskQueueEventHandler } from './task.queue.event.handler'
import { TaskSfnEventHandler } from './task.sfn.event.handler'

function fixture(privateAlarm = true) {
  const service = {
    alarmMessagePrivacyEnabled: privateAlarm,
    updateStatus: jest.fn().mockResolvedValue(undefined),
    updateSubTaskStatus: jest.fn().mockResolvedValue(undefined),
    updateStepFunctionTask: jest.fn().mockResolvedValue(undefined),
    createSubTask: jest.fn().mockResolvedValue([]),
    publishAlarm: jest.fn().mockResolvedValue(undefined),
  }
  const factory = {
    transformTask: jest.fn(),
    transformStepFunctionTask: jest.fn(),
  }
  const workflow = { startExecution: jest.fn() }
  const queue: any = new TaskQueueEventHandler(
    {} as any,
    service as any,
    factory as any,
    { get: () => 'synthetic' } as any,
    workflow as any,
  )
  const subtask: any = new TaskSfnEventHandler(
    {} as any,
    service as any,
    factory as any,
  )
  const event: any = {
    taskEvent: { taskKey: { pk: 'TASK#synthetic', sk: 'synthetic' } },
    taskKey: { pk: 'SFN_TASK#synthetic', sk: 'synthetic' },
  }
  return { service, factory, workflow, queue, subtask, event }
}

function deferred() {
  let resolve!: () => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<void>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
function runFailure(
  f: ReturnType<typeof fixture>,
  side: string,
  original: Error,
): Promise<unknown> {
  f.queue.logger = f.subtask.logger = { debug: jest.fn(), error: jest.fn() }
  if (side === 'queue') {
    f.factory.transformTask.mockRejectedValue(original)
    return f.queue.handleTask(f.event)
  }
  if (side === 'start') {
    f.service.createSubTask.mockRejectedValue(original)
    return f.queue.handleStepFunctionTask(f.event)
  }
  f.factory.transformStepFunctionTask.mockRejectedValue(original)
  return f.subtask.execute(f.event)
}

describe('Task alarm-only handler boundary', () => {
  afterEach(() => jest.restoreAllMocks())
  it('removes only the ordinary task alarm stack read and preserves the error object/status and outward identity', async () => {
    const { service, factory, queue, event } = fixture()
    const read = jest.fn(() => 'synthetic-private-stack')
    const original = Object.defineProperty(new Error('synthetic'), 'stack', {
      get: read,
    })
    factory.transformTask.mockRejectedValue(original)
    queue.logger = { debug: jest.fn(), error: jest.fn() }
    await expect(queue.handleTask(event)).rejects.toBe(original)
    expect(service.updateStatus).toHaveBeenNthCalledWith(
      2,
      event.taskEvent.taskKey,
      TaskStatusEnum.FAILED,
      { error: original },
    )
    expect(service.publishAlarm).toHaveBeenCalledWith(
      event,
      undefined,
      'task-queue-failed',
    )
    expect(read).not.toHaveBeenCalled()
  })
  it.each(['start', 'subtask'])(
    'keeps one functional stack read but removes the second alarm read for %s',
    async (side) => {
      const { service, factory, queue, subtask, event } = fixture()
      const read = jest.fn(() => 'synthetic-private-stack')
      const original = Object.defineProperty(new Error('synthetic'), 'stack', {
        get: read,
      })
      queue.logger = subtask.logger = { debug: jest.fn(), error: jest.fn() }
      if (side === 'start') {
        service.createSubTask.mockRejectedValue(original)
        await expect(queue.handleStepFunctionTask(event)).rejects.toBe(original)
        expect(service.updateStatus).toHaveBeenCalledWith(
          event.taskEvent.taskKey,
          TaskStatusEnum.FAILED,
          { error: 'synthetic-private-stack' },
        )
      } else {
        factory.transformStepFunctionTask.mockRejectedValue(original)
        await expect(subtask.execute(event)).resolves.toBeUndefined()
        expect(service.updateSubTaskStatus).toHaveBeenNthCalledWith(
          2,
          event.taskKey,
          TaskStatusEnum.FAILED,
          { error: 'synthetic-private-stack' },
        )
      }
      expect(read).toHaveBeenCalledTimes(1)
      expect(service.publishAlarm).toHaveBeenCalledWith(
        event,
        undefined,
        side === 'start' ? 'task-sfn-start-failed' : 'task-subtask-failed',
      )
    },
  )
  it.each(['queue', 'start', 'subtask'])(
    'preserves status/SNS first rejection identity and concurrent start for %s',
    async (side) => {
      for (const privateAlarm of [false, true]) {
        for (const winner of ['status', 'alarm']) {
          const f = fixture(privateAlarm)
          const status = deferred(),
            alarm = deferred(),
            started = deferred()
          const order: string[] = []
          const method =
            side === 'subtask'
              ? f.service.updateSubTaskStatus
              : f.service.updateStatus
          method.mockImplementation((_key: unknown, state: string) => {
            if (state !== TaskStatusEnum.FAILED) return Promise.resolve()
            order.push('status')
            return status.promise
          })
          f.service.publishAlarm.mockImplementation(() => {
            order.push('alarm')
            started.resolve()
            return alarm.promise
          })
          const original = new Error('synthetic-processing-failure')
          const pending = runFailure(f, side, original).then(
            (value) => ({ value }),
            (error) => ({ error }),
          )
          await started.promise
          expect(order).toEqual(['status', 'alarm'])
          const failure = new Error('synthetic-' + winner + '-failure')
          const first = winner === 'status' ? status : alarm
          const second = winner === 'status' ? alarm : status
          first.reject(failure)
          const result = await pending
          expect('error' in result && result.error).toBe(failure)
          second.reject(new Error('synthetic-later-rejection'))
          await Promise.resolve()
          expect(f.service.publishAlarm).toHaveBeenCalledTimes(1)
        }
      }
    },
  )
  it.each(['queue', 'start', 'subtask'])(
    'does not start the later alarm after synchronous FAILED method throw for %s',
    async (side) => {
      for (const enabled of [false, true]) {
        const f = fixture(enabled)
        const failure = new Error('synthetic-sync-status-failure')
        const method =
          side === 'subtask'
            ? f.service.updateSubTaskStatus
            : f.service.updateStatus
        method.mockImplementation((_key: unknown, state: string) => {
          if (state === TaskStatusEnum.FAILED) throw failure
          return Promise.resolve()
        })
        await expect(
          runFailure(f, side, new Error('synthetic-original')),
        ).rejects.toBe(failure)
        expect(f.service.publishAlarm).not.toHaveBeenCalled()
      }
    },
  )
  it.each(['start', 'subtask'])(
    'preserves functional stack getter failure before both FAILED calls for %s',
    async (side) => {
      const f = fixture()
      const failure = new Error('synthetic-functional-stack-failure')
      const read = jest.fn(() => {
        throw failure
      })
      const original = Object.defineProperty(new Error('synthetic'), 'stack', {
        get: read,
      })
      await expect(runFailure(f, side, original)).rejects.toBe(failure)
      expect(read).toHaveBeenCalledTimes(1)
      const method =
        side === 'subtask'
          ? f.service.updateSubTaskStatus
          : f.service.updateStatus
      expect(
        method.mock.calls.filter((call) => call[1] === TaskStatusEnum.FAILED),
      ).toEqual([])
      expect(f.service.publishAlarm).not.toHaveBeenCalled()
    },
  )
  it.each(['queue', 'start', 'subtask'])(
    'keeps two-argument legacy alarm calls for absent/false/truthy mode on %s',
    async (side) => {
      for (const enabled of [undefined, false, 'truthy']) {
        const f = fixture(enabled as any)
        ;(f.service as any).alarmMessagePrivacyEnabled = enabled
        const read = jest.fn(() => 'synthetic-legacy-stack')
        const original = Object.defineProperty(
          new Error('synthetic'),
          'stack',
          { get: read },
        )
        const pending = runFailure(f, side, original)
        if (side === 'subtask') await expect(pending).resolves.toBeUndefined()
        else await expect(pending).rejects.toBe(original)
        expect(f.service.publishAlarm).toHaveBeenCalledWith(
          f.event,
          'synthetic-legacy-stack',
        )
        expect(read).toHaveBeenCalledTimes(side === 'queue' ? 1 : 2)
      }
    },
  )
})
