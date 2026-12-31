import {
  All,
  Controller,
  Req,
  Res,
  SetMetadata,
  Type,
  UseGuards,
} from '@nestjs/common'
import type { Request, Response } from 'express'

import { MCP_ROUTE_METADATA } from './mcp.constants'
import { McpRouteGuard } from './mcp-route.guard'
import { McpRequestPipeline } from './pipeline/mcp-request-pipeline'

/**
 * Builds the controller of the MCP route. Every HTTP method reaches the
 * pipeline, which answers anything but POST with 405.
 */
export function createMcpController(path: string): Type<unknown> {
  @Controller()
  class McpController {
    constructor(private readonly pipeline: McpRequestPipeline) {}

    @All(path)
    @UseGuards(McpRouteGuard)
    @SetMetadata(MCP_ROUTE_METADATA, true)
    handle(@Req() request: Request, @Res() response: Response): Promise<void> {
      return this.pipeline.handle(request, response)
    }
  }
  return McpController
}
