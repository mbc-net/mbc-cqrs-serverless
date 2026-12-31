import { DynamicModule, Logger, Module, Provider } from '@nestjs/common'

import type { McpModuleOptions } from './interfaces'
import {
  MCP_ACCESS_POLICY,
  MCP_OPTIONS,
  MCP_OPTIONS_REF,
  MCP_PRINCIPAL_PROVIDER,
  MCP_ROLE_RESOLVER,
  MCP_TOOLS,
} from './mcp.constants'
import { createMcpController } from './mcp-controller.factory'
import { McpGlobalGuardDetector } from './mcp-global-guard.detector'
import { McpRouteGuard } from './mcp-route.guard'
import { isMcpOptionsRef, McpOptionsRef } from './options/define-mcp-options'
import { McpConfigurationError } from './options/mcp-configuration.error'
import { McpRequestPipeline } from './pipeline/mcp-request-pipeline'

@Module({})
export class McpModule {
  private static readonly logger = new Logger('McpModule')

  /**
   * Registers the MCP endpoint. Pass the same reference to `createMcpHandler`.
   *
   * When the options fail to evaluate or validate, the module registers
   * nothing, so the application still starts and the wrapper answers MCP
   * requests with 503.
   */
  static async register(ref: McpOptionsRef): Promise<DynamicModule> {
    if (!isMcpOptionsRef(ref))
      throw new TypeError(
        'McpModule.register expects the result of defineMcpOptions',
      )
    let options: McpModuleOptions
    try {
      options = ref.resolve()
    } catch (error) {
      McpModule.logger.error(
        `MCP configuration failed to load (${
          error instanceof McpConfigurationError
            ? error.rule
            : error instanceof Error
              ? error.constructor.name
              : typeof error
        }); the MCP endpoint is unavailable`,
      )
      return { module: McpModule }
    }

    const providers: Provider[] = [
      ...options.tools,
      options.principalProvider,
      options.roleResolver,
      ...(options.accessPolicy ? [options.accessPolicy] : []),
      { provide: MCP_OPTIONS_REF, useValue: ref },
      { provide: MCP_OPTIONS, useValue: options },
      {
        provide: MCP_PRINCIPAL_PROVIDER,
        useExisting: options.principalProvider,
      },
      { provide: MCP_ROLE_RESOLVER, useExisting: options.roleResolver },
      ...(options.accessPolicy
        ? [{ provide: MCP_ACCESS_POLICY, useExisting: options.accessPolicy }]
        : []),
      {
        provide: MCP_TOOLS,
        useFactory: (...tools: unknown[]) => tools,
        inject: [...options.tools],
      },
      McpRouteGuard,
      McpRequestPipeline,
      McpGlobalGuardDetector,
    ]
    return {
      module: McpModule,
      imports: [...(options.imports ?? [])],
      controllers: [createMcpController(options.path)],
      providers,
    }
  }
}
