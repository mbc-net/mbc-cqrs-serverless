import type { AccessTokenPrincipal } from './access-token.interface'
import type { McpToolDescriptor } from './mcp-tool.interface'

/** Built by the module. Handlers and policies receive it read-only. */
export interface McpRequestContext {
  readonly requestId: string
  /** Taken from the URL */
  readonly tenantCode: string
  /** Taken from the URL */
  readonly projectCode: string
  /** Verified caller, including dataScope */
  readonly principal: AccessTokenPrincipal
  /** Current roles resolved for this request, direct and from groups */
  readonly roles: readonly string[]
  /** Roles granted to the user directly, without groups */
  readonly directRoles: readonly string[]
  /** Aborted when the request deadline passes */
  readonly signal: AbortSignal
}

export interface McpAccessPolicy {
  /** Runs after the module's checks pass. Return false to deny with 403. */
  canAccess(method: string, context: McpRequestContext): Promise<boolean>
  canUseTool(
    tool: McpToolDescriptor,
    context: McpRequestContext,
  ): Promise<boolean>
}

export type McpMembership =
  | { member: false }
  | {
      member: true
      directRoles: readonly string[]
      groupRoles: readonly string[]
    }

export interface McpRoleResolver {
  /** Return the caller's current membership and roles. Throw on a backend failure. */
  resolveMembership(
    principal: AccessTokenPrincipal,
    tenantCode: string,
    projectCode: string,
  ): Promise<McpMembership>
}
