import { parse, pathToRegexp, Token } from 'path-to-regexp'

import type { McpExposure, McpModuleOptions } from '../interfaces'
import { McpConfigurationError } from './mcp-configuration.error'

export const DEFAULT_TOOL_TIMEOUT_MS = 20000
const MIN_TOOL_TIMEOUT_MS = 1000
const MAX_TOOL_TIMEOUT_MS = 22000

function fail(rule: string): never {
  throw new McpConfigurationError(rule)
}

const isNonBlankString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== ''

const isClass = (value: unknown): boolean => typeof value === 'function'

function isNonEmptyStringList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'string' && item !== '')
  )
}

function validateExposure(exposure: unknown): McpExposure {
  if (exposure === null || typeof exposure !== 'object')
    fail('exposure-missing')
  const type = (exposure as { type?: unknown }).type
  if (type === 'cloudfront' || type === 'private-rest-api')
    fail('exposure-not-supported-in-this-release')
  if (type !== 'local') fail('exposure-unknown')
  // The Lambda runtime sets this variable in every deployed function.
  if (process.env.AWS_LAMBDA_RUNTIME_API)
    fail('local-exposure-in-deployed-function')
  return Object.freeze({ type: 'local' })
}

function validateOrigin(origin: unknown, allowHttp: boolean): string {
  if (typeof origin !== 'string' || origin.includes('*'))
    fail('allowed-origin-invalid')
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    fail('allowed-origin-invalid')
  }
  const schemeAllowed =
    url.protocol === 'https:' || (allowHttp && url.protocol === 'http:')
  // An origin is scheme, host and an optional port only.
  if (!schemeAllowed || url.origin !== origin) fail('allowed-origin-invalid')
  return origin
}

/** Counts parameters named `name`, including those inside groups. */
function countParams(tokens: Token[], name: string): number {
  return tokens.reduce(
    (count, token) =>
      count +
      (token.type === 'group'
        ? countParams(token.tokens, name)
        : (token.type === 'param' || token.type === 'wildcard') &&
            token.name === name
          ? 1
          : 0),
    0,
  )
}

function validatePath(path: unknown): string {
  if (!isNonBlankString(path)) fail('path-invalid')
  let tokens: Token[]
  try {
    pathToRegexp(path)
    tokens = parse(path).tokens
  } catch {
    fail('path-invalid')
  }
  // Each code must be a required parameter: exactly once, and not inside an
  // optional group, where a request could omit it.
  for (const name of ['tenantCode', 'projectCode'])
    if (
      countParams(tokens, name) !== 1 ||
      !tokens.some((token) => token.type === 'param' && token.name === name)
    )
      fail('path-missing-tenant-or-project')
  return path
}

/**
 * Validates MCP module options and returns a frozen copy.
 *
 * Tool metadata (names, operation, scopes and schemas) lives on the tool
 * instances, which only exist after dependency injection, so it is validated
 * by the module when it builds the tool registry.
 */
export function validateMcpOptions(options: unknown): McpModuleOptions {
  if (options === null || typeof options !== 'object') fail('options-missing')
  const o = options as Partial<Record<keyof McpModuleOptions, unknown>>

  // serverless-express logs the raw event, including credentials, at debug.
  if (process.env.LOG_LEVEL === 'debug') fail('log-level-debug-not-supported')

  const exposure = validateExposure(o.exposure)
  const path = validatePath(o.path)

  if (!Array.isArray(o.allowedOrigins)) fail('allowed-origins-missing')
  const allowedOrigins = Object.freeze(
    o.allowedOrigins.map((origin) =>
      validateOrigin(origin, exposure.type === 'local'),
    ),
  )

  if (!isNonEmptyStringList(o.allowedApiIds)) fail('allowed-api-ids-invalid')

  let toolTimeoutMs = DEFAULT_TOOL_TIMEOUT_MS
  if (o.toolTimeoutMs !== undefined) {
    if (
      !Number.isInteger(o.toolTimeoutMs) ||
      (o.toolTimeoutMs as number) < MIN_TOOL_TIMEOUT_MS ||
      (o.toolTimeoutMs as number) > MAX_TOOL_TIMEOUT_MS
    )
      fail('tool-timeout-invalid')
    toolTimeoutMs = o.toolTimeoutMs as number
  }

  if (o.imports !== undefined && !Array.isArray(o.imports))
    fail('imports-invalid')
  if (!Array.isArray(o.tools) || !o.tools.every(isClass)) fail('tools-invalid')
  if (!isNonBlankString(o.audience)) fail('audience-invalid')
  if (!isClass(o.principalProvider)) fail('principal-provider-missing')
  if (!isClass(o.roleResolver)) fail('role-resolver-missing')
  if (o.accessPolicy !== undefined && !isClass(o.accessPolicy))
    fail('access-policy-invalid')
  if (
    o.requiredEndpointRoles !== null &&
    !isNonEmptyStringList(o.requiredEndpointRoles)
  )
    fail('required-endpoint-roles-invalid')

  let cognito: McpModuleOptions['cognito']
  if (o.cognito !== undefined) {
    const c = o.cognito as { issuer?: unknown; allowedAppClientIds?: unknown }
    if (
      c === null ||
      typeof c !== 'object' ||
      !isNonBlankString(c.issuer) ||
      !isNonEmptyStringList(c.allowedAppClientIds)
    )
      fail('cognito-invalid')
    cognito = Object.freeze({
      issuer: c.issuer,
      allowedAppClientIds: Object.freeze([...c.allowedAppClientIds]),
    })
  }

  let serverInfo: McpModuleOptions['serverInfo']
  if (o.serverInfo !== undefined) {
    const s = o.serverInfo as { name?: unknown; version?: unknown }
    if (
      s === null ||
      typeof s !== 'object' ||
      !isNonBlankString(s.name) ||
      !isNonBlankString(s.version)
    )
      fail('server-info-invalid')
    serverInfo = Object.freeze({ name: s.name, version: s.version })
  }

  return Object.freeze({
    path,
    allowedOrigins,
    allowedApiIds: Object.freeze([...o.allowedApiIds]),
    exposure,
    toolTimeoutMs,
    imports: o.imports as McpModuleOptions['imports'],
    tools: Object.freeze([...(o.tools as McpModuleOptions['tools'])]),
    audience: o.audience,
    principalProvider:
      o.principalProvider as McpModuleOptions['principalProvider'],
    ...(cognito ? { cognito } : {}),
    roleResolver: o.roleResolver as McpModuleOptions['roleResolver'],
    ...(o.accessPolicy
      ? { accessPolicy: o.accessPolicy as McpModuleOptions['accessPolicy'] }
      : {}),
    requiredEndpointRoles:
      o.requiredEndpointRoles === null
        ? null
        : Object.freeze([...(o.requiredEndpointRoles as string[])]),
    ...(serverInfo ? { serverInfo } : {}),
  })
}
