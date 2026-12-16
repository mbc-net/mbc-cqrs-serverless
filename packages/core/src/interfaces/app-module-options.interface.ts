import { ClassConstructor } from 'class-transformer'

import { EnvironmentVariables } from '../env.validation'

/**
 * Configuration options for the root AppModule.
 * Used when bootstrapping the NestJS application.
 *
 * @example
 * bootstrap({
 *   rootModule: AppModule,
 *   envCls: CustomEnvironmentVariables,
 * })
 */
export interface AppModuleOptions {
  /** SDK core diagnostic logs only; operational wire payloads are unchanged. */
  diagnosticLogPrivacy?: 'metadata-only-v1'
  /**
   * Core-command SNS alarm bodies only; requires diagnosticLogPrivacy. Task
   * alarms use TaskModule's own `alarmMessagePrivacy`. Import alarms are not
   * covered yet and still carry keys and error details on the same topic.
   */
  alarmMessagePrivacy?: 'metadata-only-v1'
  /** The root NestJS module class */
  rootModule: any
  /** Optional custom environment variables class for validation */
  envCls?: ClassConstructor<EnvironmentVariables>
}
