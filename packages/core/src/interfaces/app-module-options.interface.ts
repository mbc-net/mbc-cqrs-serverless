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
  /**
   * SDK core diagnostic logs only; operational wire payloads are unchanged.
   * Logs become fixed metadata records. Any other message passed to the Nest
   * logger, including an application's `Logger.error(...)`, is redacted to
   * `application/log/unknown` at its original level: its text, error and
   * stack are not written. `AppModule.forRoot` installs this logger as Nest's
   * process-wide logger, so it also applies when Nest is started without
   * `createHandler`; a `logger` passed to `NestFactory` replaces it. Being
   * process-wide, it also replaces the logger of any other Nest app already
   * running in the same process.
   */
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
  /**
   * Whether to write the generated OpenAPI document to `swagger.json` in the
   * working directory when `NODE_ENV` is `local`. Defaults to `true`. Set it to
   * `false` for an additional handler, such as an MCP-only function, so that it
   * does not overwrite the application's `swagger.json`. Swagger UI is set up
   * either way.
   */
  writeSwaggerFile?: boolean
}
