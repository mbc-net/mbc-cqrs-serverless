/**
 * A configuration that the MCP module refuses to start with. The message
 * names only the rule, never a configured value.
 */
export class McpConfigurationError extends Error {
  constructor(readonly rule: string) {
    super(`Invalid MCP configuration: ${rule}`)
    this.name = 'McpConfigurationError'
  }
}
