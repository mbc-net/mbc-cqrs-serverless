/** Fixed classifications for Task diagnostic alarms only. */
export type TaskAlarmReason =
  | 'task-queue-failed'
  | 'task-sfn-start-failed'
  | 'task-subtask-failed'
  | 'unknown'

/** Task diagnostic wire; functional notifications remain unchanged. */
export interface TaskDiagnosticAlarmV1 {
  readonly action: 'sfn-alarm'
  readonly schemaVersion: 1
  readonly component: 'task'
  readonly reason: TaskAlarmReason
  readonly outcome: 'failed'
  readonly count: 1
  readonly occurredAt: string
}

/** Public DI token; no event, exception, key or caller-selected topic is accepted. */
export abstract class TaskDiagnosticAlarmPublisher {
  abstract readonly enabled: boolean
  abstract publishTaskAlarm(reason?: TaskAlarmReason): Promise<void>
}
