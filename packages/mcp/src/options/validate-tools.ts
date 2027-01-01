import Ajv2020 from 'ajv/dist/2020'
import addFormats from 'ajv-formats'

import type {
  JsonSchema,
  McpToolDefinition,
  McpToolDescriptor,
} from '../interfaces'
import { deepFreezeCopy } from '../util/deep-freeze-copy'
import { McpConfigurationError } from './mcp-configuration.error'

function fail(rule: string): never {
  throw new McpConfigurationError(rule)
}

const isStringList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) &&
  value.every((item) => typeof item === 'string' && item !== '')

function isSchemaObject(value: unknown): value is JsonSchema {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Whether `key` appears as an own key anywhere in a schema. */
function hasKey(
  schema: unknown,
  key: string,
  seen = new Set<unknown>(),
): boolean {
  if (schema === null || typeof schema !== 'object' || seen.has(schema))
    return false
  seen.add(schema)
  if (Array.isArray(schema))
    return schema.some((item) => hasKey(item, key, seen))
  return Object.entries(schema).some(
    ([name, value]) => name === key || hasKey(value, key, seen),
  )
}

export interface McpRegisteredTool {
  readonly descriptor: McpToolDescriptor
  readonly instance: McpToolDefinition
  readonly validateInput: (input: unknown) => boolean
  readonly validateOutput: (output: unknown) => boolean
}

/**
 * Validates the tool instances of an endpoint and builds their deep-frozen
 * descriptors and schema validators. Access checks and policies use only the
 * descriptors; the instance is used only to call `handle`.
 */
export function buildToolRegistry(
  tools: readonly McpToolDefinition[],
): ReadonlyMap<string, McpRegisteredTool> {
  // Strict schemas: an unknown keyword or format fails at startup instead of
  // being ignored, so a schema never validates less than its author meant.
  // JSON Schema 2020-12, the default dialect of MCP tool schemas.
  const ajv = new Ajv2020({
    allErrors: false,
    strict: true,
    strictTypes: false,
    strictTuples: false,
    strictRequired: false,
  })
  // Formats only. The comparison keywords of ajv-formats (formatMinimum and the
  // like) generate code with the ajv copy that ajv-formats resolves, which in an
  // application's node_modules can be a different version from this package's
  // copy; their validators then throw on every call. Without them, strict mode
  // rejects such a schema at startup.
  addFormats(ajv, { keywords: false })
  const registry = new Map<string, McpRegisteredTool>()
  for (const tool of tools) {
    if (tool === null || typeof tool !== 'object') fail('tool-invalid')
    if (typeof tool.name !== 'string' || tool.name.trim() === '')
      fail('tool-name-invalid')
    if (registry.has(tool.name)) fail('tool-name-duplicate')
    if (typeof tool.description !== 'string') fail('tool-description-invalid')
    if (tool.operation !== 'read') fail('tool-operation-not-read')
    if (!isStringList(tool.requiredScopes) || tool.requiredScopes.length === 0)
      fail('tool-required-scopes-invalid')
    if (!isStringList(tool.requiredRoles)) fail('tool-required-roles-invalid')
    if (!isStringList(tool.dataScopeKeys)) fail('tool-data-scope-keys-invalid')
    if (typeof tool.handle !== 'function') fail('tool-handle-missing')
    if (!isSchemaObject(tool.inputSchema) || !isSchemaObject(tool.outputSchema))
      fail('tool-schema-invalid')
    // MCP clients require an object input schema.
    if (tool.inputSchema.type !== 'object') fail('tool-input-schema-not-object')
    if (hasKey(tool.inputSchema, 'x-mcp-header'))
      fail('tool-input-declares-mcp-header')
    // Ajv never validates the value of a `__proto__` property, and may treat
    // the key as declared, so such a schema would let any value through.
    if (
      hasKey(tool.inputSchema, '__proto__') ||
      hasKey(tool.outputSchema, '__proto__')
    )
      fail('tool-schema-proto-key')
    const descriptor: McpToolDescriptor = deepFreezeCopy({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      operation: tool.operation,
      requiredScopes: tool.requiredScopes,
      requiredRoles: tool.requiredRoles,
      dataScopeKeys: tool.dataScopeKeys,
    })
    let validateInput: (input: unknown) => boolean
    let validateOutput: (output: unknown) => boolean
    try {
      const input = ajv.compile(descriptor.inputSchema as object)
      const output = ajv.compile(descriptor.outputSchema as object)
      validateInput = (value) => input(value) === true
      validateOutput = (value) => output(value) === true
    } catch {
      fail('tool-schema-invalid')
    }
    registry.set(
      tool.name,
      Object.freeze({
        descriptor,
        instance: tool,
        validateInput,
        validateOutput,
      }),
    )
  }
  return registry
}
