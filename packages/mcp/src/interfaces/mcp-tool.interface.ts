import type { McpRequestContext } from './mcp-access.interface'

/** A JSON Schema object */
export type JsonSchema = Readonly<Record<string, unknown>>

export interface McpToolDefinition<I = unknown, O = unknown> {
  /** Unique within the endpoint */
  name: string
  description: string
  inputSchema: JsonSchema
  outputSchema: JsonSchema
  /** Only read tools are accepted in this release */
  operation: 'read'
  /** The credential must grant every scope */
  requiredScopes: readonly string[]
  /** The caller must currently hold one of these roles. Empty means any member. */
  requiredRoles: readonly string[]
  /** Data scope keys the tool applies. Empty means it accepts no data scope. */
  dataScopeKeys: readonly string[]
  handle(input: I, context: McpRequestContext): Promise<McpToolResult<O>>
}

export type McpToolResult<O> =
  | { ok: true; value: O }
  /** Missing or out of scope. The module returns one fixed message. */
  | { ok: false; error: 'not_found' }
  /** The handler's own text, never record data */
  | { ok: false; error: 'invalid_input'; message: string }

type DeepReadonly<T> = T extends readonly (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T

/** Deep-frozen copy of a tool's metadata, made at startup */
export type McpToolDescriptor = DeepReadonly<Omit<McpToolDefinition, 'handle'>>
