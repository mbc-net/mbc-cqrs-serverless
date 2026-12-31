import { Context } from 'aws-lambda'

/**
 * Lambda handler returned by `createHandler`.
 *
 * The handler is async and takes `(event, context)`; Node.js 24 does not
 * support callback-based handlers. The optional third parameter exists only so
 * that callers written against `Handler` from `aws-lambda` keep compiling; it
 * is ignored.
 */
export type CoreHandler = ((
  event: any,
  context: Context,
  callback?: unknown,
) => Promise<any>) & {
  /**
   * Resolves once the Nest application of this handler has bootstrapped.
   * It never starts a new bootstrap attempt. When the app is not running on
   * Lambda, it listens on a port instead and `ready()` still resolves, but the
   * handler itself has no server to call.
   *
   * With `diagnosticLogPrivacy`, a failed attempt rejects it with the fixed
   * error `Core application bootstrap failed`. Without it, bootstrap failure
   * behaves as it always has: a module scan or dependency injection failure
   * aborts the process, and any other failure is an unhandled rejection that
   * ends the process. The promise then rejects with the original error, but
   * the caller cannot rely on observing it.
   */
  readonly ready: () => Promise<void>
}
