import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common'
import { ApplicationConfig } from '@nestjs/core'

import { MCP_OPTIONS_REF } from './mcp.constants'
import { MCP_REF_INTERNAL, McpOptionsRef } from './options/define-mcp-options'

export const GLOBAL_GUARD_NOT_SUPPORTED =
  'global-guard-not-supported-in-this-release'

/**
 * Global guards run before the MCP route guard, so NestJS cannot keep them
 * away from MCP requests. This release fails the endpoint closed when one is
 * registered; the wrapper checks the mark before entering NestJS.
 */
@Injectable()
export class McpGlobalGuardDetector implements OnApplicationBootstrap {
  private readonly logger = new Logger('McpGlobalGuardDetector')

  constructor(
    private readonly config: ApplicationConfig,
    @Inject(MCP_OPTIONS_REF) private readonly ref: McpOptionsRef,
  ) {}

  onApplicationBootstrap() {
    const count =
      this.config.getGlobalGuards().length +
      this.config.getGlobalRequestGuards().length
    if (count === 0) return
    this.logger.error(GLOBAL_GUARD_NOT_SUPPORTED)
    this.ref[MCP_REF_INTERNAL].markUnavailable(GLOBAL_GUARD_NOT_SUPPORTED)
  }
}
