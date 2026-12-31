import type { AccessTokenPrincipal } from '../../../src'

/** Mutable fixture state that the e2e test changes between requests */
export const state = {
  /** Token secret → verified principal and expiry (epoch ms) */
  tokens: new Map<
    string,
    { principal: AccessTokenPrincipal; expiresAt: number }
  >(),
  /** `${userId}:${tenantCode}:${projectCode}` → roles */
  members: new Map<string, { directRoles: string[]; groupRoles: string[] }>(),
  principalCalls: 0,
  resolverPrincipals: [] as AccessTokenPrincipal[],
  toolPrincipals: [] as AccessTokenPrincipal[],
}

export function resetState() {
  state.tokens.clear()
  state.members.clear()
  state.principalCalls = 0
  state.resolverPrincipals.length = 0
  state.toolPrincipals.length = 0
}
