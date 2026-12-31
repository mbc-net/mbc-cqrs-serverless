import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common'
import type { Request, Response } from 'express'

import {
  isCompletePrincipal,
  McpAccessChecker,
  McpAccessFailure,
} from '../access/access-checker'
import { invocationStore, McpInvocation } from '../handler/invocation-store'
import type {
  AccessTokenPrincipal,
  AccessTokenPrincipalProvider,
  McpAccessPolicy,
  McpModuleOptions,
  McpRequestContext,
  McpRoleResolver,
  McpToolDefinition,
  McpToolResult,
} from '../interfaces'
import {
  DEFAULT_SERVER_NAME,
  MCP_ACCESS_POLICY,
  MCP_OPTIONS,
  MCP_OPTIONS_REF,
  MCP_PRINCIPAL_PROVIDER,
  MCP_ROLE_RESOLVER,
  MCP_TOOLS,
} from '../mcp.constants'
import { MCP_REF_INTERNAL, McpOptionsRef } from '../options/define-mcp-options'
import { McpConfigurationError } from '../options/mcp-configuration.error'
import { buildToolRegistry, McpRegisteredTool } from '../options/validate-tools'
import { checkMcpRequest } from '../protocol/check-request'
import { MCP_ERROR_CODES } from '../protocol/error-codes'
import {
  errorResponse,
  isPlainObject,
  JsonRpcId,
  McpHttpResponse,
  resultResponse,
} from '../protocol/json-rpc'
import {
  McpMethod,
  SERVER_INFO_META_KEY,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '../protocol/methods'

/**
 * This package's version, the default `serverInfo.version`. Read only when
 * `serverInfo` is not configured, and never fatal: a bundled application may
 * not ship this package's `package.json`.
 */
function packageVersion(): string {
  try {
    const version = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8'),
    ).version
    return typeof version === 'string' ? version : 'unknown'
  } catch {
    return 'unknown'
  }
}

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value !== ''

/**
 * Serializes a tool's output once. Returns `undefined` when it cannot be
 * serialized to a JSON value, such as for a cycle, a BigInt or `undefined`.
 */
function serializeOutput(
  value: unknown,
): { text: string; value: unknown } | undefined {
  try {
    const text = JSON.stringify(value)
    if (typeof text !== 'string') return undefined
    return { text, value: JSON.parse(text) }
  } catch {
    return undefined
  }
}

/** Fixed text for a `not_found` tool result, so missing and out-of-scope records look the same */
export const NOT_FOUND_MESSAGE = 'The requested record was not found.'
const INVALID_INPUT_MESSAGE = 'The tool input is invalid.'

/** The most `tools/list` policy checks that run at once */
const MAX_CONCURRENT_POLICY_CHECKS = 8

/** A pipeline step that ended the request */
class StepResult {
  constructor(readonly response: McpHttpResponse) {}
}

function headerValue(request: Request, name: string): string | undefined {
  const value = request.headers[name]
  if (value === undefined) return undefined
  return Array.isArray(value) ? value.join(', ') : value
}

function isJsonContentType(value: string | undefined): boolean {
  if (!value) return false
  const [type, ...parameters] = value.split(';')
  if (type.trim().toLowerCase() !== 'application/json') return false
  return parameters.every((parameter) => {
    const [name, raw = ''] = parameter.split('=')
    if (name.trim().toLowerCase() !== 'charset') return true
    return raw.trim().replace(/^"|"$/g, '').toLowerCase() === 'utf-8'
  })
}

const errorClass = (error: unknown) =>
  error instanceof Error ? error.constructor.name : typeof error

/**
 * Request handling steps 2 to 8 inside NestJS. The wrapper performed step 1
 * and placed the invocation in the store.
 */
@Injectable()
export class McpRequestPipeline implements OnApplicationBootstrap {
  private readonly logger = new Logger('McpRequestPipeline')
  private readonly checker: McpAccessChecker
  private registry: ReadonlyMap<string, McpRegisteredTool> = new Map()
  private readonly serverInfo: { name: string; version: string }

  constructor(
    @Inject(MCP_OPTIONS_REF) private readonly ref: McpOptionsRef,
    @Inject(MCP_OPTIONS) private readonly options: McpModuleOptions,
    @Inject(MCP_PRINCIPAL_PROVIDER)
    private readonly principalProvider: AccessTokenPrincipalProvider,
    @Inject(MCP_ROLE_RESOLVER) roleResolver: McpRoleResolver,
    @Inject(MCP_TOOLS) private readonly tools: McpToolDefinition[],
    @Optional()
    @Inject(MCP_ACCESS_POLICY)
    accessPolicy?: McpAccessPolicy,
  ) {
    this.checker = new McpAccessChecker(options, roleResolver, accessPolicy)
    this.serverInfo = options.serverInfo ?? {
      name: DEFAULT_SERVER_NAME,
      version: packageVersion(),
    }
  }

  onApplicationBootstrap() {
    try {
      this.registry = buildToolRegistry(this.tools)
    } catch (error) {
      // The design refuses to start; this release keeps the application
      // running and fails the MCP endpoint closed.
      const rule =
        error instanceof McpConfigurationError ? error.rule : 'tool-invalid'
      this.logger.error(`MCP tools are invalid: ${rule}`)
      this.ref[MCP_REF_INTERNAL].markUnavailable(rule)
    }
  }

  /** Handles one request and writes the response. */
  async handle(request: Request, response: Response): Promise<void> {
    const invocation = invocationStore.getStore()
    let result: McpHttpResponse
    try {
      result = await this.process(request, invocation)
    } catch (error) {
      if (error instanceof StepResult) result = error.response
      else {
        this.logger.error(
          `MCP request ${invocation?.requestId ?? ''} failed (${errorClass(error)})`,
        )
        result = errorResponse(
          500,
          null,
          MCP_ERROR_CODES.internal,
          'Internal error',
        )
      }
    }
    response.status(result.status)
    if (result.status === 405) response.setHeader('Allow', 'POST')
    if (result.body === undefined) {
      response.end()
      return
    }
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify(result.body))
  }

  private checkDeadline(invocation: McpInvocation, step: string) {
    if (Date.now() < invocation.deadline && !invocation.signal.aborted) return
    this.logger.error(
      `MCP request ${invocation.requestId} exceeded the deadline at ${step}`,
    )
    throw new StepResult(
      errorResponse(504, null, MCP_ERROR_CODES.deadline, 'Deadline exceeded'),
    )
  }

  private async process(
    request: Request,
    invocation: McpInvocation | undefined,
  ): Promise<McpHttpResponse> {
    // McpRouteGuard has already rejected a request without the wrapper's mark.
    if (!invocation)
      return errorResponse(
        500,
        null,
        MCP_ERROR_CODES.internal,
        'Internal error',
      )

    // Step 2: method
    if (request.method !== 'POST') return { status: 405 }

    // Step 3: Origin
    const origin = headerValue(request, 'origin')
    if (origin !== undefined && !this.isAllowedOrigin(origin))
      return errorResponse(
        403,
        null,
        MCP_ERROR_CODES.accessDenied,
        'Access denied',
      )

    // Step 4: media type and protocol
    if (!isJsonContentType(headerValue(request, 'content-type')))
      return errorResponse(
        400,
        null,
        MCP_ERROR_CODES.invalidRequest,
        'Invalid Request: Content-Type must be application/json',
      )
    const protocol = checkMcpRequest({
      protocolVersionHeader: headerValue(request, 'mcp-protocol-version'),
      mcpMethodHeader: headerValue(request, 'mcp-method'),
      mcpNameHeader: headerValue(request, 'mcp-name'),
      body: request.body,
    })
    if (protocol.kind === 'response') {
      if (protocol.classifier)
        this.logger.error(
          `MCP request ${invocation.requestId} rejected by the SDK classifier (rung ${protocol.classifier.rung}, cell ${protocol.classifier.cell})`,
        )
      return protocol.response
    }
    const { id, method, params } = protocol
    // The options require both codes in the path; never authorize without them.
    const { tenantCode, projectCode } = request.params ?? {}
    if (!isNonEmptyString(tenantCode) || !isNonEmptyString(projectCode)) {
      this.logger.error(
        `MCP request ${invocation.requestId} rejected: route parameters missing`,
      )
      return errorResponse(500, id, MCP_ERROR_CODES.internal, 'Internal error')
    }

    // Step 5: authentication
    const principal = await this.authenticate(request, invocation)
    this.checkDeadline(invocation, 'authentication')

    // Step 6: authorization (and steps 7 and 8 for tools/call)
    const access = await this.checker.checkRequest(method, {
      requestId: invocation.requestId,
      tenantCode,
      projectCode,
      principal,
      signal: invocation.signal,
    })
    if (access.ok === false)
      return this.accessFailure(access.failure, id, invocation)
    this.checkDeadline(invocation, 'authorization')
    const context = access.value

    switch (method as McpMethod) {
      case 'server/discover':
        return resultResponse(id, this.discoverResult())
      case 'tools/list':
        return resultResponse(id, await this.listTools(id, context, invocation))
      case 'tools/call':
        return this.callTool(id, params, context, invocation)
      default:
        // Unreachable: the protocol check accepts only the methods above.
        return errorResponse(
          500,
          id,
          MCP_ERROR_CODES.internal,
          'Internal error',
        )
    }
  }

  private isAllowedOrigin(origin: string): boolean {
    let url: URL
    try {
      url = new URL(origin)
    } catch {
      return false
    }
    // Reject anything that is not a plain origin, such as one with a path.
    if (url.origin !== origin) return false
    return this.options.allowedOrigins.includes(url.origin)
  }

  private async authenticate(
    request: Request,
    invocation: McpInvocation,
  ): Promise<AccessTokenPrincipal> {
    let principal: unknown
    try {
      principal = await this.principalProvider.getPrincipal(request)
    } catch (error) {
      this.logger.error(
        `MCP request ${invocation.requestId} failed at authentication (${errorClass(error)})`,
      )
      throw new StepResult(
        errorResponse(
          503,
          null,
          MCP_ERROR_CODES.unavailable,
          'Service unavailable',
        ),
      )
    }
    if (
      !isCompletePrincipal(principal) ||
      !principal.audiences.includes(this.options.audience)
    )
      throw new StepResult({ status: 401 })
    return principal
  }

  private accessFailure(
    failure: McpAccessFailure,
    id: JsonRpcId,
    invocation: McpInvocation,
  ): McpHttpResponse {
    switch (failure.kind) {
      case 'unauthenticated':
        return { status: 401 }
      case 'denied':
        return errorResponse(
          403,
          id,
          MCP_ERROR_CODES.accessDenied,
          'Access denied',
        )
      case 'unavailable':
        this.logger.error(
          `MCP request ${invocation.requestId} failed at ${failure.step} (${errorClass(failure.error)})`,
        )
        return errorResponse(
          503,
          id,
          MCP_ERROR_CODES.unavailable,
          'Service unavailable',
        )
      case 'failed':
        this.logger.error(
          `MCP request ${invocation.requestId} failed at ${failure.step} (${errorClass(failure.error)})`,
        )
        return errorResponse(
          500,
          id,
          MCP_ERROR_CODES.internal,
          'Internal error',
        )
    }
  }

  /** Results that depend on permissions must not be cached or shared. */
  private cacheHints() {
    return { ttlMs: 0, cacheScope: 'private' as const }
  }

  private resultMeta() {
    return { [SERVER_INFO_META_KEY]: { ...this.serverInfo } }
  }

  private discoverResult() {
    return {
      resultType: 'complete',
      ...this.cacheHints(),
      supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
      capabilities: { tools: {} },
      _meta: this.resultMeta(),
    }
  }

  /** Whether the caller may use a tool. Throws a StepResult on a policy failure. */
  private async permitted(
    tool: McpRegisteredTool,
    id: JsonRpcId,
    context: McpRequestContext,
    invocation: McpInvocation,
  ): Promise<boolean> {
    const result = await this.checker.canUseTool(tool.descriptor, context)
    if (result.ok === false)
      throw new StepResult(this.accessFailure(result.failure, id, invocation))
    return result.value
  }

  private async listTools(
    id: JsonRpcId,
    context: McpRequestContext,
    invocation: McpInvocation,
  ) {
    this.checkDeadline(invocation, 'authorization')
    const registered = [...this.registry.values()]
    const permitted = registered.map(() => false)
    // Up to MAX_CONCURRENT_POLICY_CHECKS checks run at once, so policy
    // latency does not add up. None starts after the deadline or after a
    // check failed; the first failure decides the response.
    // The response does not wait for checks still running when one stops it.
    let next = 0
    let stop: { kind: 'deadline' } | McpAccessFailure | undefined
    let stopped: () => void = () => undefined
    const stopping = new Promise<void>((resolve) => (stopped = resolve))
    const worker = async () => {
      while (stop === undefined && next < registered.length) {
        if (Date.now() >= invocation.deadline || invocation.signal.aborted) {
          stop = { kind: 'deadline' }
          stopped()
          return
        }
        const index = next++
        const result = await this.checker.canUseTool(
          registered[index].descriptor,
          context,
        )
        if (result.ok === false) {
          stop ??= result.failure
          stopped()
        } else permitted[index] = result.value
      }
    }
    await Promise.race([
      Promise.all(
        Array.from(
          { length: Math.min(MAX_CONCURRENT_POLICY_CHECKS, registered.length) },
          worker,
        ),
      ),
      stopping,
    ])
    if (stop?.kind === 'deadline')
      this.checkDeadline(invocation, 'authorization')
    else if (stop !== undefined)
      throw new StepResult(this.accessFailure(stop, id, invocation))
    const tools = registered
      .filter((_tool, index) => permitted[index])
      .map(
        ({ descriptor: { name, description, inputSchema, outputSchema } }) => ({
          name,
          description,
          inputSchema,
          outputSchema,
        }),
      )
    this.checkDeadline(invocation, 'authorization')
    return {
      resultType: 'complete',
      ...this.cacheHints(),
      tools,
      _meta: this.resultMeta(),
    }
  }

  private async callTool(
    id: JsonRpcId,
    params: Readonly<Record<string, unknown>>,
    context: McpRequestContext,
    invocation: McpInvocation,
  ): Promise<McpHttpResponse> {
    // The schema check guarantees a string name. A Map has no inherited keys.
    const tool = this.registry.get(params.name as string)
    // An unregistered tool gets the same response as a forbidden one.
    if (!tool || !(await this.permitted(tool, id, context, invocation)))
      return errorResponse(
        403,
        id,
        MCP_ERROR_CODES.invalidParams,
        'Tool not available',
      )
    this.checkDeadline(invocation, 'authorization')

    // Step 7: dispatch
    const input = params.arguments ?? {}
    if (!isPlainObject(input) || !tool.validateInput(input))
      return resultResponse(id, this.toolError(INVALID_INPUT_MESSAGE))
    this.checkDeadline(invocation, 'dispatch')
    let outcome: McpToolResult<unknown>
    try {
      outcome = await tool.instance.handle(input, context)
    } catch (error) {
      this.logger.error(
        `MCP request ${invocation.requestId} failed at tool ${tool.descriptor.name} (${errorClass(error)})`,
      )
      return errorResponse(500, id, MCP_ERROR_CODES.internal, 'Internal error')
    }
    this.checkDeadline(invocation, 'result')

    // Step 8: result
    if (outcome?.ok === true) {
      // Validate exactly what is sent: serialize once (applying any
      // `toJSON`), validate the parsed copy, and send that copy and string.
      const output = serializeOutput(outcome.value)
      if (!output || !tool.validateOutput(output.value)) {
        this.logger.error(
          `MCP request ${invocation.requestId} failed at tool ${tool.descriptor.name} (${output ? 'output schema' : 'output not serializable'})`,
        )
        return errorResponse(
          500,
          id,
          MCP_ERROR_CODES.internal,
          'Internal error',
        )
      }
      return resultResponse(id, {
        resultType: 'complete',
        content: [{ type: 'text', text: output.text }],
        structuredContent: output.value,
        _meta: this.resultMeta(),
      })
    }
    if (outcome?.ok === false && outcome.error === 'not_found')
      return resultResponse(id, this.toolError(NOT_FOUND_MESSAGE))
    if (
      outcome?.ok === false &&
      outcome.error === 'invalid_input' &&
      typeof outcome.message === 'string'
    )
      return resultResponse(id, this.toolError(outcome.message))
    this.logger.error(
      `MCP request ${invocation.requestId} failed at tool ${tool.descriptor.name} (invalid result)`,
    )
    return errorResponse(500, id, MCP_ERROR_CODES.internal, 'Internal error')
  }

  private toolError(message: string) {
    return {
      resultType: 'complete',
      content: [{ type: 'text', text: message }],
      isError: true,
      _meta: this.resultMeta(),
    }
  }
}
