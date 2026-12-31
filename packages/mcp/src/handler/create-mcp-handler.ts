import type { CoreHandler } from '@mbc-cqrs-serverless/core'
import { Logger } from '@nestjs/common'
import type { Context } from 'aws-lambda'

import type { McpModuleOptions } from '../interfaces'
import {
  isMcpOptionsRef,
  MCP_REF_INTERNAL,
  McpOptionsRef,
} from '../options/define-mcp-options'
import { McpConfigurationError } from '../options/mcp-configuration.error'
import { DEFAULT_TOOL_TIMEOUT_MS } from '../options/validate-mcp-options'
import { MCP_ERROR_CODES } from '../protocol/error-codes'
import {
  checkJsonBody,
  createRouteMatcher,
  readHttpEvent,
  requestBodyLimit,
} from './http-event'
import { invocationStore } from './invocation-store'

const logger = new Logger('McpHandler')

type Settled<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'error'; error: unknown }
  | { kind: 'timeout' }

/**
 * Waits for `promise` until `deadline` (epoch ms). A handler is attached to
 * `promise` first, so a rejection after the deadline is never unhandled;
 * `onLate` receives it instead. A result that settles at or after the
 * deadline counts as late even if the timer has not fired yet, for example
 * because synchronous work blocked the event loop.
 */
function settleBefore<T>(
  deadline: number,
  promise: Promise<T>,
  onLate?: (result: Settled<T>) => void,
): Promise<Settled<T>> {
  return new Promise((resolve) => {
    let done = false
    const timer = setTimeout(
      () => {
        if (done) return
        done = true
        resolve({ kind: 'timeout' })
      },
      Math.max(0, deadline - Date.now()),
    )
    const finish = (result: Settled<T>) => {
      if (done) {
        onLate?.(result)
        return
      }
      done = true
      clearTimeout(timer)
      if (Date.now() >= deadline) {
        resolve({ kind: 'timeout' })
        onLate?.(result)
        return
      }
      resolve(result)
    }
    promise.then(
      (value) => finish({ kind: 'ok', value }),
      (error) => finish({ kind: 'error', error }),
    )
  })
}

function jsonRpcResponse(statusCode: number, code: number, message: string) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: null,
      error: { code, message },
    }),
    isBase64Encoded: false,
  }
}

const notFound = () => ({
  statusCode: 404,
  headers: {},
  body: '',
  isBase64Encoded: false,
})
const unavailable = () =>
  jsonRpcResponse(503, MCP_ERROR_CODES.unavailable, 'Service unavailable')
const deadlineExceeded = () =>
  jsonRpcResponse(504, MCP_ERROR_CODES.deadline, 'Deadline exceeded')

const internalError = () =>
  jsonRpcResponse(500, MCP_ERROR_CODES.internal, 'Internal error')

const errorClass = (error: unknown) =>
  error instanceof Error ? error.constructor.name : typeof error

/**
 * Wraps the core Lambda handler of an MCP-only function.
 *
 * The wrapper performs request handling step 1 (ingress) on the raw event,
 * applies the request deadline, and marks requests that it lets reach
 * NestJS. Only wrap a function that serves the MCP endpoint: when the options
 * fail to evaluate or validate, every HTTP event receives 503 and any other
 * event throws.
 */
export function createMcpHandler(
  ref: McpOptionsRef,
  inner: CoreHandler,
): CoreHandler {
  if (!isMcpOptionsRef(ref))
    throw new TypeError(
      'createMcpHandler expects the result of defineMcpOptions',
    )
  if (typeof inner !== 'function' || typeof inner.ready !== 'function')
    throw new TypeError('createMcpHandler expects the result of createHandler')
  let matcher: ReturnType<typeof createRouteMatcher> | undefined

  const handlerFn = async (event: any, context: Context) => {
    const receivedAt = Date.now()
    const http = readHttpEvent(event)
    let options: McpModuleOptions
    try {
      options = ref.resolve()
    } catch (error) {
      logger.error(
        `MCP configuration failed to load (${
          error instanceof McpConfigurationError
            ? error.rule
            : errorClass(error)
        })`,
      )
      if (http) return unavailable()
      throw new Error('MCP configuration is invalid')
    }
    if (!http) return inner(event, context)

    // Step 1: ingress
    matcher ??= createRouteMatcher(options.path)
    const exact = matcher.exactlyMatches(http.path)
    const fromMcpApi =
      !!http.apiId && options.allowedApiIds.includes(http.apiId)
    if (!fromMcpApi) {
      // Another API reaches the application's other routes, never MCP.
      if (exact || matcher.broadlyMatches(http.path)) return notFound()
      return inner(event, context)
    }
    // The MCP API serves only the exact MCP route.
    if (!exact) return notFound()
    // Only the API ID check applies to the `local` exposure, the only one in
    // this release.

    const timeoutMs = options.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS
    const startedAt =
      http.receivedAt !== undefined && http.receivedAt < receivedAt
        ? http.receivedAt
        : receivedAt
    const deadline = startedAt + timeoutMs
    const requestId = context?.awsRequestId ?? ''

    // Wait for bootstrap until the deadline, without entering NestJS after it.
    const ready = await settleBefore(deadline, inner.ready())
    if (ready.kind === 'timeout') {
      logger.error(
        `MCP request ${requestId} exceeded the deadline at bootstrap`,
      )
      return deadlineExceeded()
    }
    if (ready.kind === 'error') {
      logger.error(
        `MCP request ${requestId} failed at bootstrap (${errorClass(ready.error)})`,
      )
      return unavailable()
    }
    const unavailableRule = ref[MCP_REF_INTERNAL].unavailableRule()
    if (unavailableRule) {
      logger.error(
        `MCP request ${requestId} rejected: endpoint unavailable (${unavailableRule})`,
      )
      return unavailable()
    }

    // Core's body parser would reject these before the MCP controller, with
    // a response that is not JSON-RPC and may quote the body.
    const body = checkJsonBody(event, http.kind, requestBodyLimit())
    // Checked after the body, so a slow check cannot pass the deadline
    // unnoticed, and before its answer: past the deadline, every request
    // gets 504.
    if (Date.now() >= deadline) {
      logger.error(
        `MCP request ${requestId} exceeded the deadline before dispatch`,
      )
      return deadlineExceeded()
    }
    if (body === 'invalid-json')
      return jsonRpcResponse(400, MCP_ERROR_CODES.parse, 'Parse error')
    if (body === 'unsupported-charset')
      return jsonRpcResponse(
        400,
        MCP_ERROR_CODES.invalidRequest,
        'Invalid Request: Content-Type must be application/json',
      )
    if (body === 'not-a-container')
      return jsonRpcResponse(
        400,
        MCP_ERROR_CODES.invalidRequest,
        'Invalid request',
      )

    const controller = new AbortController()
    const result = await invocationStore.run(
      {
        fromMcpApi: true,
        ref,
        requestId,
        deadline,
        signal: controller.signal,
      },
      () =>
        settleBefore(deadline, inner(event, context), (late) => {
          if (late.kind === 'ok')
            logger.warn(`MCP request ${requestId} completed after the deadline`)
          else if (late.kind === 'error')
            logger.error(
              `MCP request ${requestId} failed after the deadline at dispatch (${errorClass(late.error)})`,
            )
        }),
    )
    if (result.kind === 'timeout') {
      controller.abort()
      logger.error(`MCP request ${requestId} exceeded the deadline at dispatch`)
      return deadlineExceeded()
    }
    if (result.kind === 'error') {
      logger.error(
        `MCP request ${requestId} failed at dispatch (${errorClass(result.error)})`,
      )
      return internalError()
    }
    return result.value
  }

  return Object.assign(handlerFn, { ready: inner.ready })
}
