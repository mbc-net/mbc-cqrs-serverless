import { TaskModuleOptions } from './task.module-definition'

export const TASK_ALARM_PRIVACY_REGISTRATION = Symbol(
  'TaskAlarmPrivacyRegistration',
)
export interface TaskAlarmPrivacyRegistration {
  readonly profile: 'metadata-only-v1' | undefined
}
export function invalidTaskAlarmPrivacy(): never {
  throw new Error('Invalid task alarm privacy configuration')
}
export function readTaskAlarmPrivacy(
  options?: unknown,
): 'metadata-only-v1' | undefined {
  if (options === undefined) return undefined
  try {
    if (options === null || typeof options !== 'object')
      return invalidTaskAlarmPrivacy()
    const descriptor = Object.getOwnPropertyDescriptor(
      options,
      'alarmMessagePrivacy',
    )
    if (!descriptor) {
      if ('alarmMessagePrivacy' in options) return invalidTaskAlarmPrivacy()
      return undefined
    }
    if (!('value' in descriptor)) return invalidTaskAlarmPrivacy()
    if (
      descriptor.value !== undefined &&
      descriptor.value !== 'metadata-only-v1'
    )
      return invalidTaskAlarmPrivacy()
    return descriptor.value
  } catch {
    return invalidTaskAlarmPrivacy()
  }
}
export function snapshotTaskAlarmPrivacyOptions(options: TaskModuleOptions): {
  options: TaskModuleOptions
  registration: TaskAlarmPrivacyRegistration
} {
  const profile = readTaskAlarmPrivacy(options)
  try {
    const taskQueueEventFactory = Reflect.get(options, 'taskQueueEventFactory')
    const enableController = Reflect.get(options, 'enableController')
    const copy = {} as TaskModuleOptions
    for (const key of Reflect.ownKeys(options)) {
      if (
        key === 'alarmMessagePrivacy' ||
        key === 'taskQueueEventFactory' ||
        key === 'enableController'
      )
        continue
      if (Object.getOwnPropertyDescriptor(options, key)?.enumerable) {
        Object.defineProperty(copy, key, {
          value: Reflect.get(options, key),
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
    }
    Object.defineProperty(copy, 'taskQueueEventFactory', {
      value: taskQueueEventFactory,
      enumerable: true,
      writable: true,
      configurable: true,
    })
    Object.defineProperty(copy, 'enableController', {
      value: enableController,
      enumerable: true,
      writable: true,
      configurable: true,
    })
    Object.defineProperty(copy, 'alarmMessagePrivacy', {
      value: profile,
      enumerable: true,
      writable: true,
      configurable: true,
    })
    return {
      options: copy,
      registration: Object.freeze({ profile }),
    }
  } catch {
    return invalidTaskAlarmPrivacy()
  }
}
