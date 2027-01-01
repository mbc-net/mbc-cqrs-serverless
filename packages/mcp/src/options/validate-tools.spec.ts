import { McpConfigurationError } from './mcp-configuration.error'
import { buildToolRegistry } from './validate-tools'

function tool(overrides: Record<string, unknown> = {}): any {
  return {
    name: 'search',
    description: 'Search',
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    outputSchema: { type: 'object' },
    operation: 'read',
    requiredScopes: ['read'],
    requiredRoles: [],
    dataScopeKeys: [],
    handle: async () => ({ ok: true, value: {} }),
    ...overrides,
  }
}

function ruleOf(tools: unknown[]): string {
  try {
    buildToolRegistry(tools as any)
  } catch (error) {
    expect(error).toBeInstanceOf(McpConfigurationError)
    return (error as McpConfigurationError).rule
  }
  throw new Error('expected a configuration error')
}

/**
 * An object schema with nine properties and a `__proto__` one, from JSON.
 * With that many properties, Ajv treats `__proto__` as declared but never
 * validates its value.
 */
function protoSchema() {
  const properties: Record<string, unknown> = {}
  for (let i = 0; i < 9; i++) properties[`p${i}`] = { type: 'string' }
  return JSON.parse(
    JSON.stringify({
      type: 'object',
      properties,
      additionalProperties: false,
    }).replace('"p0"', '"__proto__":{"type":"string"},"p0"'),
  )
}

describe('buildToolRegistry', () => {
  it('builds deep-frozen descriptors and validators', () => {
    const registry = buildToolRegistry([tool()])
    const entry = registry.get('search')!
    expect(Object.isFrozen(entry.descriptor)).toBe(true)
    expect(Object.isFrozen(entry.descriptor.inputSchema)).toBe(true)
    expect(Object.isFrozen(entry.descriptor.requiredScopes)).toBe(true)
    expect(entry.validateInput({ q: 'x' })).toBe(true)
    expect(entry.validateInput({ q: 1 })).toBe(false)
  })

  it('copies metadata, so later changes to the tool do not affect it', () => {
    const instance = tool()
    const registry = buildToolRegistry([instance])
    instance.requiredScopes.push('write')
    expect(registry.get('search')!.descriptor.requiredScopes).toEqual(['read'])
  })

  it.each<[string, unknown[], string]>([
    ['duplicate names', [tool(), tool()], 'tool-name-duplicate'],
    [
      'a write operation',
      [tool({ operation: 'write' })],
      'tool-operation-not-read',
    ],
    [
      'empty requiredScopes',
      [tool({ requiredScopes: [] })],
      'tool-required-scopes-invalid',
    ],
    ['blank name', [tool({ name: ' ' })], 'tool-name-invalid'],
    ['no handle', [tool({ handle: undefined })], 'tool-handle-missing'],
    [
      'x-mcp-header in a nested input property',
      [
        tool({
          inputSchema: {
            type: 'object',
            properties: { q: { type: 'string', 'x-mcp-header': 'Q' } },
          },
        }),
      ],
      'tool-input-declares-mcp-header',
    ],
    [
      'an unknown format',
      [
        tool({
          inputSchema: {
            type: 'object',
            properties: { q: { type: 'string', format: 'no-such-format' } },
          },
        }),
      ],
      'tool-schema-invalid',
    ],
    [
      // The format comparison keywords of ajv-formats generate code with the
      // ajv copy that ajv-formats resolves, which can differ from the package's
      // own copy in an application's node_modules. They are not supported, so
      // strict mode reports them as unknown keywords.
      'a formatMinimum keyword in the input schema',
      [
        tool({
          inputSchema: {
            type: 'object',
            properties: {
              since: {
                type: 'string',
                format: 'date',
                formatMinimum: '2020-01-01',
              },
            },
          },
        }),
      ],
      'tool-schema-invalid',
    ],
    [
      'a formatExclusiveMaximum keyword in the output schema',
      [
        tool({
          outputSchema: {
            type: 'object',
            properties: {
              at: {
                type: 'string',
                format: 'date-time',
                formatExclusiveMaximum: '2100-01-01T00:00:00Z',
              },
            },
          },
        }),
      ],
      'tool-schema-invalid',
    ],
    [
      'an unknown keyword in the output schema',
      [tool({ outputSchema: { type: 'object', requird: ['a'] } })],
      'tool-schema-invalid',
    ],
    [
      'an invalid schema',
      [tool({ outputSchema: { type: 'nope' } })],
      'tool-schema-invalid',
    ],
    [
      'an input schema that is not an object',
      [tool({ inputSchema: { type: 'string' } })],
      'tool-input-schema-not-object',
    ],
    [
      'a __proto__ property in the input schema',
      [tool({ inputSchema: protoSchema() })],
      'tool-schema-proto-key',
    ],
    [
      'a __proto__ property in the output schema',
      [tool({ outputSchema: protoSchema() })],
      'tool-schema-proto-key',
    ],
  ])('rejects %s', (_label, tools, rule) => {
    expect(ruleOf(tools)).toBe(rule)
  })

  it('accepts JSON Schema 2020-12 and validates known formats', () => {
    const registry = buildToolRegistry([
      tool({
        inputSchema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
            pair: { type: 'array', prefixItems: [{ type: 'string' }] },
          },
          unevaluatedProperties: false,
        },
      }),
    ])
    const entry = registry.get('search')!
    expect(entry.validateInput({ email: 'a@example.com' })).toBe(true)
    expect(entry.validateInput({ email: 'not-an-email' })).toBe(false)
    expect(entry.validateInput({ pair: [1] })).toBe(false)
    expect(entry.validateInput({ other: 1 })).toBe(false)
  })
})
