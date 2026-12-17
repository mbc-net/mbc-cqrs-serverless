import { LogLevel } from '@nestjs/common'

import { AppModuleOptions } from '../interfaces/app-module-options.interface'

export const DIAGNOSTIC_LOG_POLICY = Symbol('coreDiagnosticLogPolicy')
export const DIAGNOSTIC_LOG_LEVELS = Symbol('coreDiagnosticLogLevels')

export function diagnosticLogLevels(
  level: unknown = process.env.LOG_LEVEL,
): readonly LogLevel[] {
  const ordered: LogLevel[] = [
    'verbose',
    'debug',
    'log',
    'warn',
    'error',
    'fatal',
  ]
  const selected = level === 'info' ? 'log' : level
  const index = ordered.indexOf(selected as LogLevel)
  return Object.freeze(ordered.slice(index < 0 ? 0 : index))
}

/** Immutable, app-owned configuration; never inferred from event data. */
export class DiagnosticLogPolicy {
  readonly enabled: boolean
  constructor(profile?: 'metadata-only-v1') {
    if (profile !== undefined && profile !== 'metadata-only-v1') {
      throw new Error('Invalid core diagnostic log privacy configuration')
    }
    this.enabled = profile === 'metadata-only-v1'
    Object.freeze(this)
  }
}

export function snapshotDiagnosticLogOptions<T extends AppModuleOptions>(
  options: T,
): {
  options: T
  policy: DiagnosticLogPolicy
} {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(
      options,
      'diagnosticLogPrivacy',
    )
    if (
      (!descriptor && 'diagnosticLogPrivacy' in options) ||
      (descriptor && !('value' in descriptor))
    ) {
      throw new Error()
    }
    const policy = new DiagnosticLogPolicy(descriptor?.value)
    // Keep the original legacy options reference and behavior.
    if (!policy.enabled) return { options, policy }
    const snapshot = {
      ...options,
      diagnosticLogPrivacy: 'metadata-only-v1' as const,
    }
    return { options: Object.freeze(snapshot) as T, policy }
  } catch {
    throw new Error('Invalid core diagnostic log privacy configuration')
  }
}
