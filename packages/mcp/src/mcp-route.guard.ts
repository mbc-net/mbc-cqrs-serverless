import {
  CanActivate,
  HttpException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common'

import { invocationStore } from './handler/invocation-store'
import { MCP_OPTIONS_REF } from './mcp.constants'
import type { McpOptionsRef } from './options/define-mcp-options'
import { MCP_ERROR_CODES } from './protocol/error-codes'

function rejection(status: number, code: number, message: string) {
  return new HttpException(
    { jsonrpc: '2.0', id: null, error: { code, message } },
    status,
  )
}

/**
 * Lets a request reach the MCP pipeline only when the wrapper marked it, with
 * the same options reference that this module was registered with.
 */
@Injectable()
export class McpRouteGuard implements CanActivate {
  private readonly logger = new Logger('McpRouteGuard')

  constructor(@Inject(MCP_OPTIONS_REF) private readonly ref: McpOptionsRef) {}

  canActivate(): boolean {
    const invocation = invocationStore.getStore()
    if (invocation?.fromMcpApi !== true) {
      // A request reached the MCP route without the wrapper: misconfiguration.
      this.logger.error('MCP request reached the route without the wrapper')
      throw rejection(500, MCP_ERROR_CODES.internal, 'Internal error')
    }
    if (invocation.ref !== this.ref) {
      this.logger.error(
        `MCP request ${invocation.requestId} rejected: options-ref-mismatch`,
      )
      throw rejection(503, MCP_ERROR_CODES.unavailable, 'Service unavailable')
    }
    return true
  }
}
