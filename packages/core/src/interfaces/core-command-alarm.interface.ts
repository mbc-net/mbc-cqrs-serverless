/** Fixed classifications for core-command diagnostic alarms only. */
export type CoreCommandAlarmReason =
  | 'step-failed'
  | 'version-mismatch'
  | 'predecessor-read-failed'
  | 'next-command-read-failed'
  | 'self-resume-failed'
  | 'push-resume-failed'
  | 'unknown'

/** Diagnostic wire contract; functional INotification payloads stay unchanged. */
export interface CoreCommandAlarmV1 {
  readonly action: 'sfn-alarm'
  readonly schemaVersion: 1
  readonly component: 'core-command'
  readonly reason: CoreCommandAlarmReason
  readonly outcome: 'failed'
  readonly count: 1
  readonly occurredAt: string
}
