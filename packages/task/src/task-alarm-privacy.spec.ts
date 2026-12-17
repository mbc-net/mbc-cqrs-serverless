import {
  DataStoreModule,
  DynamoDbService,
  QueueModule,
  SnsService,
  StepFunctionService,
  TaskDiagnosticAlarmPublisher,
} from '@mbc-cqrs-serverless/core'
import { Global, Logger, Module } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Test } from '@nestjs/testing'

import { SubTaskQueueEventHandler } from './event/sub-task.queue.event.handler'
import { TaskEventHandler } from './event/task.event.handler'
import { TaskQueueEventHandler } from './event/task.queue.event.handler'
import { TaskSfnEventHandler } from './event/task.sfn.event.handler'
import { TaskModule } from './task.module'
import {
  MODULE_OPTIONS_TOKEN,
  TASK_QUEUE_EVENT_FACTORY,
} from './task.module-definition'
import { TaskService } from './task.service'

const profile = 'metadata-only-v1'
function registration(options: any) {
  return TaskModule.register({ taskQueueEventFactory: class {}, ...options })
}
function marker(module: any) {
  return module.providers.find(
    (provider: any) => typeof provider?.provide === 'symbol',
  )?.useValue
}
function fixture(options?: any, policy?: any, enabled: any = true) {
  const sns = { publish: jest.fn().mockResolvedValue(undefined) }
  const port = {
    enabled,
    publishTaskAlarm: jest.fn().mockResolvedValue(undefined),
  }
  const args = [
    { getTableName: () => 'synthetic-tasks' },
    sns,
    { get: () => 'synthetic-alarm' },
    options,
    policy,
    port,
  ]
  const service = Reflect.construct(
    TaskService,
    arguments.length === 0 ? args.slice(0, 3) : args,
  ) as TaskService & { readonly alarmMessagePrivacyEnabled: boolean }
  return { service, sns, port }
}
const event = { taskKey: { pk: 'TASK#synthetic', sk: 'synthetic' } } as any

describe('Task alarm privacy registration and service', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined)
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => jest.restoreAllMocks())

  it.each([null, 'unknown', true])(
    'rejects invalid synchronous profile %p',
    (value) => {
      expect(() => registration({ alarmMessagePrivacy: value })).toThrow(
        'Invalid task alarm privacy configuration',
      )
    },
  )
  it('rejects an accessor without evaluating its value', () => {
    const getter = jest.fn(() => profile)
    const options = { taskQueueEventFactory: class {} }
    Object.defineProperty(options, 'alarmMessagePrivacy', { get: getter })
    expect(() => TaskModule.register(options)).toThrow(
      'Invalid task alarm privacy configuration',
    )
    expect(getter).not.toHaveBeenCalled()
  })
  it('captures a non-enumerable profile in options and an immutable marker', () => {
    const options = { taskQueueEventFactory: class {} }
    Object.defineProperty(options, 'alarmMessagePrivacy', { value: profile })
    const module = TaskModule.register(options)
    const captured = (module.providers as any[]).find(
      (provider) => provider.provide === MODULE_OPTIONS_TOKEN,
    ).useValue
    expect(captured.alarmMessagePrivacy).toBe(profile)
    expect(marker(module)).toBeDefined()
    expect(Object.isFrozen(marker(module))).toBe(true)
  })
  it('uses the port before reading a private event or error', async () => {
    const module = registration({ alarmMessagePrivacy: profile })
    const { service, port, sns } = fixture(
      { alarmMessagePrivacy: profile },
      marker(module),
    )
    const read = jest.fn(() => {
      throw new Error('synthetic-getter')
    })
    const hostile = Object.defineProperty({}, 'taskKey', { get: read })
    await service.publishAlarm(hostile as any, hostile)
    expect(service.alarmMessagePrivacyEnabled).toBe(true)
    expect(port.publishTaskAlarm).toHaveBeenCalledWith('unknown')
    expect(read).not.toHaveBeenCalled()
    expect(sns.publish).not.toHaveBeenCalled()
  })
  it('rejects async-style enabled options with no synchronous marker', () => {
    expect(() => fixture({ alarmMessagePrivacy: profile })).toThrow(
      'Invalid task alarm privacy configuration',
    )
  })
  it.each([null, 'unknown'])(
    'rejects async-style invalid profile %p',
    (value) => {
      expect(() => fixture({ alarmMessagePrivacy: value })).toThrow(
        'Invalid task alarm privacy configuration',
      )
    },
  )
  it('requires strict true port enablement', () => {
    const module = registration({ alarmMessagePrivacy: profile })
    expect(() =>
      fixture({ alarmMessagePrivacy: profile }, marker(module), () => true),
    ).toThrow('Invalid task alarm privacy configuration')
  })
  it('propagates the original SNS-port rejection', async () => {
    const module = registration({ alarmMessagePrivacy: profile })
    const { service, port } = fixture(
      { alarmMessagePrivacy: profile },
      marker(module),
    )
    const rejection = new Error('synthetic-rejection')
    port.publishTaskAlarm.mockRejectedValue(rejection)
    await expect(service.publishAlarm(event, 'synthetic-error')).rejects.toBe(
      rejection,
    )
  })
  it('preserves a legacy three-argument constructor and raw notification', async () => {
    const { service, sns, port } = fixture()
    await service.publishAlarm(event, 'synthetic-error')
    expect(sns.publish).toHaveBeenCalledWith(
      {
        action: 'sfn-alarm',
        id: 'TASK#synthetic#synthetic',
        table: 'synthetic-tasks',
        pk: 'TASK#synthetic',
        sk: 'synthetic',
        tenantCode: 'synthetic',
        content: { errorMessage: 'synthetic-error' },
      },
      'synthetic-alarm',
    )
    expect(port.publishTaskAlarm).not.toHaveBeenCalled()
  })
})

describe('Task alarm option boundaries', () => {
  const fixedError = 'Invalid task alarm privacy configuration'
  it('rejects inherited and throwing-descriptor options with a fixed error', () => {
    expect(() =>
      TaskModule.register(
        Object.assign(Object.create({ alarmMessagePrivacy: profile }), {
          taskQueueEventFactory: class {},
        }),
      ),
    ).toThrow(fixedError)
    const options = new Proxy(
      { taskQueueEventFactory: class {} },
      {
        getOwnPropertyDescriptor() {
          throw new Error('synthetic-sensitive')
        },
      },
    )
    expect(() => TaskModule.register(options)).toThrow(fixedError)
  })
  it('pins undefined even when another getter installs an alarm accessor', () => {
    const alarmGetter = jest.fn(() => profile)
    const options: any = {}
    Object.defineProperty(options, 'taskQueueEventFactory', {
      enumerable: true,
      get() {
        Object.defineProperty(options, 'alarmMessagePrivacy', {
          configurable: true,
          enumerable: true,
          get: alarmGetter,
        })
        return class {}
      },
    })
    options.alarmMessagePrivacy = undefined
    const module = TaskModule.register(options)
    const captured = (module.providers as any[]).find(
      (p) => p.provide === MODULE_OPTIONS_TOKEN,
    ).useValue
    expect(captured.alarmMessagePrivacy).toBeUndefined()
    expect(marker(module).profile).toBeUndefined()
    expect(alarmGetter).not.toHaveBeenCalled()
  })
  it('captures a changing proxy flag once', () => {
    let reads = 0
    const options = new Proxy(
      { taskQueueEventFactory: class {}, alarmMessagePrivacy: undefined },
      {
        getOwnPropertyDescriptor(target, key) {
          if (key === 'alarmMessagePrivacy')
            return {
              configurable: true,
              enumerable: true,
              value: reads++ === 0 ? undefined : profile,
            }
          return Reflect.getOwnPropertyDescriptor(target, key)
        },
      },
    )
    const module = TaskModule.register(options)
    expect(marker(module).profile).toBeUndefined()
    expect(reads).toBe(1)
  })
  it('does not freeze or mutate caller options and freezes captured mode', () => {
    const options = {
      taskQueueEventFactory: class {},
      alarmMessagePrivacy: profile as 'metadata-only-v1' | undefined,
    }
    const module = TaskModule.register(options)
    expect(Object.isFrozen(options)).toBe(false)
    options.alarmMessagePrivacy = undefined
    const { service } = fixture(
      { alarmMessagePrivacy: profile },
      marker(module),
    )
    expect(service.alarmMessagePrivacyEnabled).toBe(true)
    expect(() => {
      ;(service as any).alarmMessagePrivacyEnabled = false
    }).toThrow()
    expect(service.alarmMessagePrivacyEnabled).toBe(true)
  })
  it.each([undefined, false, 'true', 1])(
    'rejects unavailable or nonboolean enabled port %p',
    (enabled) => {
      const module = registration({ alarmMessagePrivacy: profile })
      const port =
        enabled === undefined
          ? undefined
          : { enabled, publishTaskAlarm: jest.fn() }
      expect(() =>
        Reflect.construct(TaskService, [
          { getTableName: () => 'synthetic' },
          {},
          { get: () => 'synthetic' },
          { alarmMessagePrivacy: profile },
          marker(module),
          port,
        ]),
      ).toThrow(fixedError)
    },
  )
  it('rejects marker mismatch with a fixed error', () => {
    const module = registration({ alarmMessagePrivacy: profile })
    expect(() => fixture({}, marker(module))).toThrow(fixedError)
  })
})

describe('Task actual module DI boundaries', () => {
  async function compile(asyncProfile: unknown, synchronous: boolean) {
    const port = {
      enabled: true,
      publishTaskAlarm: jest.fn().mockResolvedValue(undefined),
    }
    @Global()
    @Module({
      providers: [
        {
          provide: DynamoDbService,
          useValue: { getTableName: () => 'synthetic-tasks' },
        },
        { provide: SnsService, useValue: { publish: jest.fn() } },
        { provide: ConfigService, useValue: { get: () => 'synthetic' } },
        { provide: StepFunctionService, useValue: {} },
        { provide: TaskDiagnosticAlarmPublisher, useValue: port },
        { provide: TASK_QUEUE_EVENT_FACTORY, useValue: {} },
      ],
      exports: [
        DynamoDbService,
        SnsService,
        ConfigService,
        StepFunctionService,
        TaskDiagnosticAlarmPublisher,
        TASK_QUEUE_EVENT_FACTORY,
      ],
    })
    class SyntheticDependencies {}
    @Module({})
    class EmptyTransport {}
    const options = {
      taskQueueEventFactory: class {},
      alarmMessagePrivacy: asyncProfile,
    } as any
    const dynamic = synchronous
      ? TaskModule.register(options)
      : TaskModule.registerAsync({ useFactory: async () => options })
    const module = await Test.createTestingModule({
      imports: [SyntheticDependencies, dynamic],
    })
      .overrideProvider(TaskEventHandler)
      .useValue({})
      .overrideProvider(TaskQueueEventHandler)
      .useValue({})
      .overrideProvider(TaskSfnEventHandler)
      .useValue({})
      .overrideProvider(SubTaskQueueEventHandler)
      .useValue({})
      .overrideModule(DataStoreModule)
      .useModule(EmptyTransport)
      .overrideModule(QueueModule)
      .useModule(EmptyTransport)
      .compile()
    return { module, port }
  }
  it('connects the synchronous registration marker and public port to actual TaskService', async () => {
    const { module, port } = await compile(profile, true)
    try {
      const service = module.get(TaskService)
      expect(service.alarmMessagePrivacyEnabled).toBe(true)
      await service.publishAlarm(undefined, undefined)
      expect(port.publishTaskAlarm).toHaveBeenCalledWith('unknown')
    } finally {
      await module.close()
    }
  })
  it.each([profile, null, 'unknown'])(
    'rejects resolved async profile %p in an otherwise valid graph',
    async (value) => {
      await expect(compile(value, false)).rejects.toThrow(
        'Invalid task alarm privacy configuration',
      )
    },
  )
  it('keeps unspecified existing async configurations available', async () => {
    const { module } = await compile(undefined, false)
    try {
      expect(module.get(TaskService).alarmMessagePrivacyEnabled).toBe(false)
    } finally {
      await module.close()
    }
  })
})

describe('Task snapshot copying failure privacy', () => {
  it.each(['ownKeys', 'descriptor', 'value'])(
    'normalizes a throwing copy %s operation',
    (failure) => {
      const options = new Proxy(
        {
          taskQueueEventFactory: class {},
          alarmMessagePrivacy: profile,
          extension: 'synthetic',
        },
        {
          ownKeys(target) {
            if (failure === 'ownKeys') throw new Error('synthetic-sensitive')
            return Reflect.ownKeys(target)
          },
          getOwnPropertyDescriptor(target, key) {
            if (key === 'extension' && failure === 'descriptor')
              throw new Error('synthetic-sensitive')
            return Reflect.getOwnPropertyDescriptor(target, key)
          },
          get(target, key) {
            if (key === 'extension' && failure === 'value')
              throw new Error('synthetic-sensitive')
            return Reflect.get(target, key)
          },
        },
      )
      expect(() => TaskModule.register(options as any)).toThrow(
        'Invalid task alarm privacy configuration',
      )
    },
  )
})

describe('Task legacy business option descriptors', () => {
  it.each(['inherited', 'nonenumerable'])(
    'preserves legacy factory and controller for %s properties',
    (kind) => {
      class Factory {}
      const values = { taskQueueEventFactory: Factory, enableController: true }
      const options =
        kind === 'inherited'
          ? Object.create(values)
          : Object.defineProperties(
              {},
              {
                taskQueueEventFactory: { value: Factory },
                enableController: { value: true },
              },
            )
      const module = TaskModule.register(options)
      expect(module.providers).toContainEqual({
        provide: TASK_QUEUE_EVENT_FACTORY,
        useClass: Factory,
      })
      expect(module.controllers).toHaveLength(1)
      expect(module.controllers?.[0].name).toBe('TaskController')
    },
  )
  it('reads inherited business getters with the original receiver', () => {
    class Factory {}
    const receivers: unknown[] = []
    const prototype = {
      get taskQueueEventFactory() {
        receivers.push(this)
        return Factory
      },
      get enableController() {
        receivers.push(this)
        return true
      },
    }
    const options = Object.create(prototype)
    const module = TaskModule.register(options)
    expect(module.providers).toContainEqual({
      provide: TASK_QUEUE_EVENT_FACTORY,
      useClass: Factory,
    })
    expect(module.controllers).toHaveLength(1)
    expect(receivers).toEqual([options, options])
  })
})
