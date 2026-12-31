import { Injectable } from '@nestjs/common'
import type { Request } from 'express'

import type {
  AccessTokenPrincipal,
  AccessTokenPrincipalProvider,
  McpMembership,
  McpModuleOptions,
  McpRequestContext,
  McpRoleResolver,
  McpToolDefinition,
  McpToolResult,
} from '../../../src'
import { NotesModule, NotesRepository } from './notes.module'
import { state } from './state'

export const NOTES_AUDIENCE = 'https://mcp.notes.example'
export const NOTES_MCP_PATH = 'api/:tenantCode/projects/:projectCode/mcp'

@Injectable()
export class FixturePrincipalProvider implements AccessTokenPrincipalProvider {
  async getPrincipal(request: Request): Promise<AccessTokenPrincipal | null> {
    state.principalCalls++
    const header = request.headers.authorization
    if (!header?.startsWith('Bearer ')) return null
    const record = state.tokens.get(header.slice('Bearer '.length))
    if (!record || record.expiresAt <= Date.now()) return null
    return record.principal
  }
}

@Injectable()
export class FixtureRoleResolver implements McpRoleResolver {
  async resolveMembership(
    principal: AccessTokenPrincipal,
    tenantCode: string,
    projectCode: string,
  ): Promise<McpMembership> {
    state.resolverPrincipals.push(principal)
    const member = state.members.get(
      `${principal.id}:${tenantCode}:${projectCode}`,
    )
    return member ? { member: true, ...member } : { member: false }
  }
}

interface SearchInput {
  query: string
}
interface SearchOutput {
  notes: { id: string; title: string }[]
}

@Injectable()
export class SearchNotesTool
  implements McpToolDefinition<SearchInput, SearchOutput>
{
  readonly name = 'search_notes'
  readonly description = 'Search notes by title'
  readonly inputSchema = {
    type: 'object',
    properties: { query: { type: 'string', minLength: 1 } },
    required: ['query'],
    additionalProperties: false,
  }
  readonly outputSchema = {
    type: 'object',
    properties: {
      notes: {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: { type: 'string' }, title: { type: 'string' } },
          required: ['id', 'title'],
        },
      },
    },
    required: ['notes'],
  }
  readonly operation = 'read' as const
  readonly requiredScopes = ['read']
  readonly requiredRoles: string[] = []
  readonly dataScopeKeys: string[] = []

  constructor(private readonly notes: NotesRepository) {}

  async handle(
    input: SearchInput,
    context: McpRequestContext,
  ): Promise<McpToolResult<SearchOutput>> {
    state.toolPrincipals.push(context.principal)
    const notes = this.notes
      .search(context.tenantCode, context.projectCode, input.query)
      .map(({ id, title }) => ({ id, title }))
    return { ok: true, value: { notes } }
  }
}

/** Options of the fixture endpoint. `apiId` is read lazily, like an env var. */
export function notesMcpOptions(apiId: () => string): McpModuleOptions {
  return {
    path: NOTES_MCP_PATH,
    allowedOrigins: [],
    allowedApiIds: [apiId()],
    exposure: { type: 'local' },
    // Passed through options.imports, not the root module, so that tools see
    // only what this module exports.
    imports: [NotesModule],
    tools: [SearchNotesTool],
    audience: NOTES_AUDIENCE,
    principalProvider: FixturePrincipalProvider,
    roleResolver: FixtureRoleResolver,
    requiredEndpointRoles: null,
  }
}
