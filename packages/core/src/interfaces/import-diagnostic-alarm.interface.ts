/** Fixed classifications for Import diagnostic alarms only. */
export type ImportAlarmReason = 'import-single-failed' | 'unknown'

/** Import diagnostic wire; functional notifications remain unchanged. */
export interface ImportDiagnosticAlarmV1 {
  readonly action: 'sfn-alarm'
  readonly schemaVersion: 1
  readonly component: 'import'
  readonly reason: ImportAlarmReason
  readonly outcome: 'failed'
  readonly count: 1
  readonly occurredAt: string
}

/** Public DI token accepting no event, exception, key or caller-selected topic. */
export abstract class ImportDiagnosticAlarmPublisher {
  abstract readonly enabled: boolean
  abstract publishImportAlarm(reason?: ImportAlarmReason): Promise<void>
}
