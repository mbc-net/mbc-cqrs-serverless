/** Injection tokens of the MCP module. Package-internal. */
export const MCP_OPTIONS_REF = Symbol('MCP_OPTIONS_REF')
export const MCP_OPTIONS = Symbol('MCP_OPTIONS')
export const MCP_PRINCIPAL_PROVIDER = Symbol('MCP_PRINCIPAL_PROVIDER')
export const MCP_ROLE_RESOLVER = Symbol('MCP_ROLE_RESOLVER')
export const MCP_ACCESS_POLICY = Symbol('MCP_ACCESS_POLICY')
export const MCP_TOOLS = Symbol('MCP_TOOLS')

/** Metadata key that marks the MCP route handler */
export const MCP_ROUTE_METADATA = Symbol('MCP_ROUTE_METADATA')

/** Default `serverInfo` reported by `server/discover` */
export const DEFAULT_SERVER_NAME = 'mbc-cqrs-serverless-mcp'
