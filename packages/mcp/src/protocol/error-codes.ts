/** JSON-RPC error codes returned by the MCP endpoint */
export const MCP_ERROR_CODES = Object.freeze({
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  headerMismatch: -32020,
  unsupportedVersion: -32022,
  accessDenied: -31001,
  unavailable: -31003,
  deadline: -31004,
} as const)

export type McpErrorCode =
  (typeof MCP_ERROR_CODES)[keyof typeof MCP_ERROR_CODES]
