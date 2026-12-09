import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'

import { GroupRoleResolverRegistry } from '../auth/group-role-resolver.registry'
import {
  DEFAULT_COMMON_TENANT_CODES,
  DEFAULT_CROSS_TENANT_ROLES,
  getExplicitTenantSelectionCodes,
  ROLE_SYSTEM_ADMIN,
} from '../constants'
import {
  extractInvokeContext,
  getAuthorizerClaims,
  getUserContext,
  UserContext,
} from '../context'
import { ROLE_METADATA } from '../decorators'
import { DiagnosticLogService } from '../diagnostics/diagnostic-log.service'

@Injectable()
export class RolesGuard implements CanActivate {
  protected readonly logger = new Logger(RolesGuard.name)

  constructor(
    protected reflector: Reflector,
    @Optional() protected registry?: GroupRoleResolverRegistry,
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // check tenant
    const allowedTenant = await this.verifyTenant(context)
    if (!allowedTenant) {
      return false
    }

    // check role permissions
    const allowedRole = await this.verifyRole(context)
    return allowedRole
  }

  /**
   * Verify tenant access.
   * This method checks if the user has valid tenant access, including
   * validation for header-based tenant override.
   */
  protected async verifyTenant(context: ExecutionContext): Promise<boolean> {
    const userContext = getUserContext(context)

    // Tenant code is required
    if (!userContext.tenantCode) {
      return false
    }

    // If tenant code comes from header (not from custom:tenant), verify permission
    if (this.isHeaderOverride(context, userContext)) {
      return this.canOverrideTenant(context, userContext)
    }

    return true
  }

  /**
   * Check whether the resolved tenant differs from the JWT home tenant.
   * Override this method to customize header override detection logic.
   */
  protected isHeaderOverride(
    context: ExecutionContext,
    userContext: UserContext,
  ): boolean {
    const claims = this.getAuthorizerClaims(context)
    return (
      !!userContext.tenantCode &&
      claims['custom:tenant']?.toLowerCase() !== userContext.tenantCode
    )
  }

  /**
   * Check if user can override tenant via header.
   * Override this method to implement custom authorization logic for cross-tenant access.
   *
   * Default behavior:
   * - Allow access to common tenant codes (e.g., 'common')
   * - Allow users with cross-tenant roles (e.g., 'system_admin')
   */
  protected canOverrideTenant(
    context: ExecutionContext,
    userContext: UserContext,
  ): boolean {
    // getUserContext only resolves an opted-in header without a matching home
    // after validating direct membership or system_admin authority.
    const explicitCodes = getExplicitTenantSelectionCodes()
    if (
      userContext.tenantCode !== '*' &&
      (explicitCodes.includes(userContext.tenantCode) ||
        explicitCodes.includes('*'))
    ) {
      return true
    }

    // Allow access to common tenant
    if (this.getCommonTenantCodes().includes(userContext.tenantCode)) {
      return true
    }

    // Allow users with cross-tenant roles
    return this.getCrossTenantRoles().includes(userContext.tenantRole)
  }

  /**
   * Get list of common tenant codes that anyone can access via header.
   * By default, reads from COMMON_TENANT_CODES environment variable (comma-separated).
   * Override this method to customize common tenant codes.
   *
   * Example override in application:
   * ```typescript
   * protected getCommonTenantCodes(): string[] {
   *   const codes = this.configService.get('COMMON_TENANT_CODES', 'common')
   *   return codes.split(',').map(c => c.trim())
   * }
   * ```
   */
  protected getCommonTenantCodes(): string[] {
    return DEFAULT_COMMON_TENANT_CODES
  }

  /**
   * Get list of roles that can perform cross-tenant operations via header override.
   * By default, reads from CROSS_TENANT_ROLES environment variable (comma-separated).
   * Override this method to customize cross-tenant roles.
   *
   * Example override in application:
   * ```typescript
   * protected getCrossTenantRoles(): string[] {
   *   const roles = this.configService.get('CROSS_TENANT_ROLES', 'system_admin,general_manager')
   *   return roles.split(',').map(r => r.trim())
   * }
   * ```
   */
  protected getCrossTenantRoles(): string[] {
    return DEFAULT_CROSS_TENANT_ROLES
  }

  /**
   * Get JWT authorizer claims from execution context.
   * This is a helper method that can be used by subclasses.
   */
  protected getAuthorizerClaims(context: ExecutionContext) {
    const invokeContext = extractInvokeContext(context)
    return getAuthorizerClaims(invokeContext)
  }

  protected hasAnyRole(requiredRoles: string[], userRoles: string[]): boolean {
    return requiredRoles.some((role) => userRoles.includes(role))
  }

  protected async resolveGroupRoles(
    context: ExecutionContext,
    groupIds: string[],
  ): Promise<string[]> {
    const resolver = this.registry?.get()
    if (!resolver || !groupIds.length) {
      return []
    }

    const userContext = getUserContext(context)
    const claims = this.getAuthorizerClaims(context)

    try {
      return await resolver.resolveRoles({
        tenantCode: userContext.tenantCode,
        groupIds,
        claims,
      })
    } catch (err) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('error', {
          component: 'authorization',
          operation: 'validate',
          outcome: 'failed',
          errorCategory: 'unexpected',
        })
      } else {
        this.logger.error('GroupRoleResolver.resolveRoles failed', err)
      }
      throw err
    }
  }

  protected async verifyRole(context: ExecutionContext): Promise<boolean> {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(
      ROLE_METADATA,
      [context.getHandler(), context.getClass()],
    )
    if (!requiredRoles || !requiredRoles.length) {
      // all user can access
      return true
    }

    const userContext = getUserContext(context)
    const { tenantRoles, tenantGroupIds } = userContext

    if (tenantRoles.includes(ROLE_SYSTEM_ADMIN)) {
      return true
    }
    if (this.hasAnyRole(requiredRoles, tenantRoles)) {
      return true
    }

    const groupRoles = await this.resolveGroupRoles(context, tenantGroupIds)
    return this.hasAnyRole(requiredRoles, groupRoles)
  }

  /**
   * Returns the primary direct role string from JWT context.
   *
   * @deprecated Not invoked by `verifyRole`. For custom authorization, override
   * `verifyRole`, `resolveGroupRoles`, or `canOverrideTenant` instead.
   */
  protected async getUserRole(context: ExecutionContext): Promise<string> {
    const userContext = getUserContext(context)

    return userContext.tenantRole
  }
}
