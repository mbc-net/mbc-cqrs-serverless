/**
 * The only module that imports the MCP SDK, so that an SDK upgrade touches one
 * place. The contract tests run against the real SDK, so an upgrade that
 * changes a result fails the build.
 */
import {
  CallToolRequestSchema,
  DiscoverRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/core'
import { classifyInboundRequest } from '@modelcontextprotocol/server'

import type { McpMethod } from './methods'

export interface SdkClassifierInput {
  protocolVersionHeader: string | undefined
  mcpMethodHeader: string | undefined
  mcpNameHeader: string | undefined
  body: unknown
}

export type SdkClassification =
  | {
      kind: 'reject'
      rung: string
      cell: string
      httpStatus: number
      code: number
      settled: boolean
    }
  | { kind: 'modern' | 'legacy' }

/** Runs the SDK's inbound classifier, which never throws. */
export function classifyWithSdk(input: SdkClassifierInput): SdkClassification {
  const result = classifyInboundRequest({
    httpMethod: 'POST',
    protocolVersionHeader: input.protocolVersionHeader,
    mcpMethodHeader: input.mcpMethodHeader,
    mcpNameHeader: input.mcpNameHeader,
    body: input.body,
  })
  if (result.kind === 'reject') {
    const { rung, cell, httpStatus, code, settled } = result
    return { kind: 'reject', rung, cell, httpStatus, code, settled }
  }
  return { kind: result.kind }
}

const REQUEST_SCHEMAS = {
  'server/discover': DiscoverRequestSchema,
  'tools/list': ListToolsRequestSchema,
  'tools/call': CallToolRequestSchema,
} as const

/** Validates a request of a supported method against the SDK schema. */
export function matchesRequestSchema(
  method: McpMethod,
  body: unknown,
): boolean {
  return REQUEST_SCHEMAS[method].safeParse(body).success
}
