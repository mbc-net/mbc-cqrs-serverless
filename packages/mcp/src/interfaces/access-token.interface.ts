import type { Request } from 'express'

/**
 * The verified caller of an MCP request. A `null` restriction means the
 * credential is explicitly not narrowed on that dimension; the caller's
 * current access still applies. `undefined`, an empty list or an empty object
 * is an incomplete verification result and is rejected with 401.
 */
export interface AccessTokenPrincipal {
  readonly id: string
  readonly audiences: readonly string[]
  readonly scopes: readonly string[]
  readonly tenantCode: string | null
  readonly projectCode: string | null
  /** Tools this credential may call */
  readonly allowedTools: readonly string[] | null
  /** Application-defined data filters */
  readonly dataScope: Readonly<Record<string, readonly string[]>> | null
}

/**
 * Maps the verified credential of a request to an `AccessTokenPrincipal`.
 * Return `null` for a missing or invalid credential (401). Throw on a
 * verifier outage (503).
 */
export interface AccessTokenPrincipalProvider {
  getPrincipal(request: Request): Promise<AccessTokenPrincipal | null>
}
