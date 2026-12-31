/** The only MCP revision this release supports */
export const SUPPORTED_PROTOCOL_VERSION = '2026-07-28'

export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = Object.freeze([
  SUPPORTED_PROTOCOL_VERSION,
])

/** `params._meta` key that carries the protocol version */
export const PROTOCOL_VERSION_META_KEY =
  'io.modelcontextprotocol/protocolVersion'

/** `_meta` key of the server information in the `server/discover` result */
export const SERVER_INFO_META_KEY = 'io.modelcontextprotocol/serverInfo'

export type McpMethod = 'server/discover' | 'tools/list' | 'tools/call'

export const SUPPORTED_METHODS: ReadonlySet<string> = new Set<McpMethod>([
  'server/discover',
  'tools/list',
  'tools/call',
])

/**
 * Client notifications accepted with 202 and ignored. In revision 2026-07-28
 * no core client notification is sent over Streamable HTTP (a client cancels
 * by closing the stream), so this is only a tolerance for clients that still
 * send `notifications/cancelled`. Any other notification is 404.
 */
export const CLIENT_NOTIFICATIONS: ReadonlySet<string> = new Set([
  'notifications/cancelled',
])
