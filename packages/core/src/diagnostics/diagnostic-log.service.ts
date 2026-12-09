/* eslint-disable no-console */
import { Inject, Injectable, LogLevel, Optional } from '@nestjs/common'

import {
  DiagnosticLogMetadata,
  DiagnosticLogRecord,
} from './diagnostic-log.record'
import {
  DIAGNOSTIC_LOG_LEVELS,
  DIAGNOSTIC_LOG_POLICY,
  diagnosticLogLevels,
  DiagnosticLogPolicy,
} from './diagnostic-log-policy'

/** Dedicated sink: no dependency on Nest's process-global logger instance. */
@Injectable()
export class DiagnosticLogService {
  readonly enabled: boolean
  private readonly levels: readonly LogLevel[]
  constructor(
    @Inject(DIAGNOSTIC_LOG_POLICY) policy: DiagnosticLogPolicy,
    @Optional() @Inject(DIAGNOSTIC_LOG_LEVELS) levels?: readonly LogLevel[],
  ) {
    this.enabled = policy.enabled
    this.levels = Object.freeze([...(levels || diagnosticLogLevels())])
    Object.defineProperty(this, 'enabled', {
      writable: false,
      configurable: false,
    })
  }

  emit(level: LogLevel, metadata: DiagnosticLogMetadata): void {
    if (!this.enabled) return
    const safeLevel: LogLevel = [
      'verbose',
      'debug',
      'log',
      'warn',
      'error',
      'fatal',
    ].includes(level)
      ? level
      : 'error'
    if (!this.levels.includes(safeLevel)) return
    const safe = DiagnosticLogRecord.read(DiagnosticLogRecord.create(metadata))
    const record = { ...safe, level: safeLevel, timestamp: Date.now() }
    // Read console methods at emission time; never use trace or user hooks.
    if (safeLevel === 'error' || safeLevel === 'fatal') console.error(record)
    else if (safeLevel === 'warn') console.warn(record)
    else if (safeLevel === 'log') console.info(record)
    else console.debug(record)
  }
}
