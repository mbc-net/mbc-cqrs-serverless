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
 * Notifications that revision 2026-07-28 defines for clients on the
 * Streamable HTTP transport. They are accepted with 202 and ignored.
 */
export const CLIENT_NOTIFICATIONS: ReadonlySet<string> = new Set([
  'notifications/cancelled',
])
