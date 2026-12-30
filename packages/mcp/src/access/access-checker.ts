import type {
  AccessTokenPrincipal,
  McpAccessPolicy,
  McpMembership,
  McpModuleOptions,
  McpRequestContext,
  McpRoleResolver,
  McpToolDescriptor,
} from '../interfaces'

/** The role that satisfies role requirements when held directly */
export const SYSTEM_ADMIN_ROLE = 'system_admin'

/** Why a request or tool was denied. Each maps to one HTTP status. */
export type McpAccessFailure =
  | { kind: 'unauthenticated' } // 401
  | { kind: 'denied' } // 403 + -31001
  | { kind: 'unavailable'; step: 'role-resolver'; error: unknown } // 503 + -31003
  | { kind: 'failed'; step: 'access-policy'; error: unknown } // 500 + -32603

export type McpAccessResult<T> =
  | { ok: true; value: T }
  | { ok: false; failure: McpAccessFailure }

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

/**
 * Whether a principal is a complete verification result. Only an explicit
 * `null` means "not narrowed"; `undefined`, an empty list or an empty object
 * is incomplete and rejected with 401, so a missing restriction never fails
 * open.
 */
export function isCompletePrincipal(
  principal: unknown,
): principal is AccessTokenPrincipal {
  if (principal === null || typeof principal !== 'object') return false
  const p = principal as Record<string, unknown>
  if (typeof p.id !== 'string' || p.id === '') return false
  if (!isStringArray(p.audiences) || !isStringArray(p.scopes)) return false
  for (const key of ['tenantCode', 'projectCode'] as const)
    if (p[key] !== null && (typeof p[key] !== 'string' || p[key] === ''))
      return false
  if (
    p.allowedTools !== null &&
    (!isStringArray(p.allowedTools) || p.allowedTools.length === 0)
  )
    return false
  if (p.dataScope !== null) {
    if (typeof p.dataScope !== 'object' || Array.isArray(p.dataScope))
      return false
    const entries = Object.entries(p.dataScope as object)
    if (entries.length === 0) return false
    if (
      !entries.every(([, values]) => isStringArray(values) && values.length > 0)
    )
      return false
  }
  return true
}

function deepFreezeCopy<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value))
    return Object.freeze(value.map((item) => deepFreezeCopy(item))) as T
  const copy: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value))
    copy[key] = deepFreezeCopy(item)
  return Object.freeze(copy) as T
}

export interface McpAccessInput {
  requestId: string
  tenantCode: string
  projectCode: string
  principal: AccessTokenPrincipal
  signal: AbortSignal
}

/**
 * Applies the access checks of the design ("Access checks" 1 to 4). The
 * module performs every required check; an access policy can only deny.
 */
export class McpAccessChecker {
  constructor(
    private readonly options: Pick<McpModuleOptions, 'requiredEndpointRoles'>,
    private readonly roleResolver: McpRoleResolver,
    private readonly accessPolicy: McpAccessPolicy | undefined,
  ) {}

  /**
   * Checks 1 and 2, then the policy's `canAccess`. Returns the deep-frozen
   * request context on success.
   */
  async checkRequest(
    method: string,
    input: McpAccessInput,
  ): Promise<McpAccessResult<McpRequestContext>> {
    const { principal, tenantCode, projectCode } = input
    // 1. Token restrictions against the URL
    if (
      (principal.tenantCode !== null && principal.tenantCode !== tenantCode) ||
      (principal.projectCode !== null && principal.projectCode !== projectCode)
    )
      return { ok: false, failure: { kind: 'denied' } }

    // 2. Current membership and endpoint roles
    let membership: McpMembership
    try {
      membership = await this.roleResolver.resolveMembership(
        principal,
        tenantCode,
        projectCode,
      )
    } catch (error) {
      return {
        ok: false,
        failure: { kind: 'unavailable', step: 'role-resolver', error },
      }
    }
    if (membership?.member !== true)
      return { ok: false, failure: { kind: 'denied' } }
    const directRoles = isStringArray(membership.directRoles)
      ? membership.directRoles
      : []
    const groupRoles = isStringArray(membership.groupRoles)
      ? membership.groupRoles
      : []
    const roles = [...new Set([...directRoles, ...groupRoles])]
    const required = this.options.requiredEndpointRoles
    if (
      required !== null &&
      !directRoles.includes(SYSTEM_ADMIN_ROLE) &&
      !required.some((role) => roles.includes(role))
    )
      return { ok: false, failure: { kind: 'denied' } }

    // The signal stays live; every data field is a frozen copy.
    const context: McpRequestContext = Object.freeze({
      requestId: input.requestId,
      tenantCode,
      projectCode,
      principal: deepFreezeCopy(principal),
      roles: Object.freeze(roles),
      directRoles: Object.freeze([...directRoles]),
      signal: input.signal,
    })

    // 4. The policy runs only after the module's checks pass.
    if (this.accessPolicy) {
      let allowed: boolean
      try {
        allowed = await this.accessPolicy.canAccess(method, context)
      } catch (error) {
        return {
          ok: false,
          failure: { kind: 'failed', step: 'access-policy', error },
        }
      }
      if (allowed !== true) return { ok: false, failure: { kind: 'denied' } }
    }
    return { ok: true, value: context }
  }

  /** Check 3 for one tool, then the policy's `canUseTool`. */
  async canUseTool(
    tool: McpToolDescriptor,
    context: McpRequestContext,
  ): Promise<McpAccessResult<boolean>> {
    const { principal } = context
    const allowed =
      (principal.allowedTools === null ||
        principal.allowedTools.includes(tool.name)) &&
      tool.requiredScopes.every((scope) => principal.scopes.includes(scope)) &&
      (principal.dataScope === null ||
        Object.keys(principal.dataScope).every((key) =>
          tool.dataScopeKeys.includes(key),
        )) &&
      (tool.requiredRoles.length === 0 ||
        context.directRoles.includes(SYSTEM_ADMIN_ROLE) ||
        tool.requiredRoles.some((role) => context.roles.includes(role)))
    if (!allowed) return { ok: true, value: false }
    if (!this.accessPolicy) return { ok: true, value: true }
    try {
      return {
        ok: true,
        value: (await this.accessPolicy.canUseTool(tool, context)) === true,
      }
    } catch (error) {
      return {
        ok: false,
        failure: { kind: 'failed', step: 'access-policy', error },
      }
    }
  }
}
