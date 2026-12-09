import { DiagnosticLogService } from './diagnostic-log.service'

/** Deliberately do not evaluate adapter lazy messages or additional arguments. */
export function createDiagnosticAdapterLog(
  log: DiagnosticLogService,
): Record<
  'error' | 'warn' | 'info' | 'debug' | 'verbose',
  (...messages: unknown[]) => void
> {
  return Object.freeze({
    error: () =>
      log.emit('error', {
        component: 'http',
        operation: 'dispatch',
        outcome: 'failed',
      }),
    warn: () =>
      log.emit('warn', {
        component: 'http',
        operation: 'dispatch',
        outcome: 'unknown',
      }),
    info: () =>
      log.emit('log', {
        component: 'http',
        operation: 'dispatch',
        outcome: 'completed',
      }),
    debug: () =>
      log.emit('debug', {
        component: 'http',
        operation: 'dispatch',
        outcome: 'started',
      }),
    verbose: () =>
      log.emit('verbose', {
        component: 'http',
        operation: 'dispatch',
        outcome: 'started',
      }),
  })
}
