import type { ModuleMetadata, Type } from '@nestjs/common'

import type { AccessTokenPrincipalProvider } from './access-token.interface'
import type { McpAccessPolicy, McpRoleResolver } from './mcp-access.interface'
import type { McpToolDefinition } from './mcp-tool.interface'

export interface McpModuleOptions {
  /** Route path, for example `api/:tenantCode/projects/:projectCode/mcp` */
  path: string
  /** Browser origins allowed to call the endpoint. Empty accepts only requests without Origin. */
  allowedOrigins: readonly string[]
  /** API Gateway API IDs allowed to reach the endpoint */
  allowedApiIds: readonly string[]
  /** How requests reach the endpoint. Checked by the wrapper. */
  exposure: McpExposure
  /**
   * Default 20000. An integer from 1000 to 22000. Deadline for the whole
   * request, measured from when API Gateway received it.
   */
  toolTimeoutMs?: number
  imports?: ModuleMetadata['imports']
  /** Tool classes, resolved as providers */
  tools: readonly Type<McpToolDefinition>[]
  audience: string
  principalProvider: Type<AccessTokenPrincipalProvider>
  /** Required with a Cognito principal provider (not available in this release) */
  cognito?: { issuer: string; allowedAppClientIds: readonly string[] }
  /** Always used for membership and roles */
  roleResolver: Type<McpRoleResolver>
  /** Optional extra checks that can only deny */
  accessPolicy?: Type<McpAccessPolicy>
  /**
   * Required. Roles needed to use the endpoint, or null for any project
   * member. A direct `system_admin` role also satisfies it.
   */
  requiredEndpointRoles: readonly string[] | null
  /** Reported in `server/discover`. Defaults to this package's name and version. */
  serverInfo?: { name: string; version: string }
}

export type McpExposure =
  | {
      /** Public Regional REST API behind CloudFront and AWS WAF (not available in this release) */
      type: 'cloudfront'
      originHeader: {
        name: string
        secretArn: string
        versionIds: readonly string[]
      }
    }
  | {
      /** Private REST API reached through a VPC endpoint (not available in this release) */
      type: 'private-rest-api'
      allowedVpceIds: readonly string[]
    }
  | {
      /** Local development only */
      type: 'local'
    }
