import { AppModuleOptions } from '../interfaces/app-module-options.interface'
import { snapshotDiagnosticLogOptions } from './diagnostic-log-policy'

export const CORE_ALARM_PRIVACY_POLICY = Symbol('coreCommandAlarmPrivacy')
function invalid(): never {
  throw new Error('Invalid core command alarm privacy configuration')
}
/** Immutable app policy, independent of the diagnostic-log-only profile. */
export class CoreAlarmPrivacyPolicy {
  readonly enabled: boolean
  constructor(profile?: 'metadata-only-v1') {
    if (profile !== undefined && profile !== 'metadata-only-v1') invalid()
    this.enabled = profile === 'metadata-only-v1'
    Object.freeze(this)
  }
}
/** Inspect the new flag before the existing diagnostic snapshot can spread it. */
export function snapshotCoreAlarmPrivacyOptions<T extends AppModuleOptions>(
  options: T,
) {
  let profile: unknown
  try {
    const descriptor = Object.getOwnPropertyDescriptor(
      options,
      'alarmMessagePrivacy',
    )
    if (
      (!descriptor && 'alarmMessagePrivacy' in options) ||
      (descriptor && !('value' in descriptor))
    )
      invalid()
    profile = descriptor?.value
  } catch {
    invalid()
  }
  const alarmPolicy = new CoreAlarmPrivacyPolicy(
    profile as 'metadata-only-v1' | undefined,
  )
  let diagnostic: ReturnType<typeof snapshotDiagnosticLogOptions<T>>
  try {
    diagnostic = snapshotDiagnosticLogOptions(options)
  } catch (error) {
    if (alarmPolicy.enabled) invalid()
    throw error
  }
  if (alarmPolicy.enabled && !diagnostic.policy.enabled) invalid()
  if (!diagnostic.policy.enabled) return { ...diagnostic, alarmPolicy }
  return {
    ...diagnostic,
    alarmPolicy,
    options: Object.freeze({
      ...diagnostic.options,
      alarmMessagePrivacy: profile as 'metadata-only-v1' | undefined,
    }) as T,
  }
}
