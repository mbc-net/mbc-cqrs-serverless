import { McpConfigurationError } from './mcp-configuration.error'
import { defineMcpOptions, MCP_REF_INTERNAL } from './define-mcp-options'
import { validateMcpOptions } from './validate-mcp-options'

class Provider {}
class Resolver {}
class Tool {}

function valid(): Record<string, unknown> {
  return {
    path: 'api/:tenantCode/projects/:projectCode/mcp',
    allowedOrigins: ['https://app.example.com'],
    allowedApiIds: ['api-1'],
    exposure: { type: 'local' },
    tools: [Tool],
    audience: 'https://mcp.example.com',
    principalProvider: Provider,
    roleResolver: Resolver,
    requiredEndpointRoles: null,
  }
}

function ruleOf(options: unknown): string {
  try {
    validateMcpOptions(options)
  } catch (error) {
    expect(error).toBeInstanceOf(McpConfigurationError)
    return (error as McpConfigurationError).rule
  }
  throw new Error('expected a configuration error')
}

describe('validateMcpOptions', () => {
  const env = { ...process.env }
  beforeEach(() => {
    delete process.env.AWS_LAMBDA_RUNTIME_API
    process.env.LOG_LEVEL = 'info'
  })
  afterAll(() => {
    process.env = env
  })

  it('accepts a valid configuration and returns a frozen copy', () => {
    const input = valid()
    const result = validateMcpOptions(input)
    expect(result).not.toBe(input)
    expect(Object.isFrozen(result)).toBe(true)
    expect(Object.isFrozen(result.allowedApiIds)).toBe(true)
    expect(result.toolTimeoutMs).toBe(20000)
  })

  it.each<[string, Record<string, unknown>, string]>([
    ['missing exposure', { exposure: undefined }, 'exposure-missing'],
    ['unknown exposure', { exposure: { type: 'other' } }, 'exposure-unknown'],
    [
      'cloudfront exposure',
      { exposure: { type: 'cloudfront', originHeader: {} } },
      'exposure-not-supported-in-this-release',
    ],
    [
      'private-rest-api exposure',
      { exposure: { type: 'private-rest-api', allowedVpceIds: ['v'] } },
      'exposure-not-supported-in-this-release',
    ],
    [
      'path without :tenantCode',
      { path: 'api/projects/:projectCode/mcp' },
      'path-missing-tenant-or-project',
    ],
    [
      'path without :projectCode',
      { path: 'api/:tenantCode/mcp' },
      'path-missing-tenant-or-project',
    ],
    [
      'path with :projectCode in an optional group',
      { path: 'api/:tenantCode{/projects/:projectCode}/mcp' },
      'path-missing-tenant-or-project',
    ],
    [
      'path with :tenantCode twice',
      { path: 'api/:tenantCode/projects/:projectCode/:tenantCode/mcp' },
      'path-missing-tenant-or-project',
    ],
    ['blank path', { path: ' ' }, 'path-invalid'],
    ['wildcard origin', { allowedOrigins: ['*'] }, 'allowed-origin-invalid'],
    [
      'origin with a wildcard',
      { allowedOrigins: ['https://*.example.com'] },
      'allowed-origin-invalid',
    ],
    [
      'origin with a path',
      { allowedOrigins: ['https://app.example.com/x'] },
      'allowed-origin-invalid',
    ],
    [
      'non-https origin',
      { allowedOrigins: ['ftp://app.example.com'] },
      'allowed-origin-invalid',
    ],
    [
      'missing origins',
      { allowedOrigins: undefined },
      'allowed-origins-missing',
    ],
    ['empty allowedApiIds', { allowedApiIds: [] }, 'allowed-api-ids-invalid'],
    ['empty API ID', { allowedApiIds: [''] }, 'allowed-api-ids-invalid'],
    ['non-string API ID', { allowedApiIds: [1] }, 'allowed-api-ids-invalid'],
    [
      'missing requiredEndpointRoles',
      { requiredEndpointRoles: undefined },
      'required-endpoint-roles-invalid',
    ],
    [
      'empty requiredEndpointRoles',
      { requiredEndpointRoles: [] },
      'required-endpoint-roles-invalid',
    ],
    [
      'empty endpoint role',
      { requiredEndpointRoles: [''] },
      'required-endpoint-roles-invalid',
    ],
    ['blank audience', { audience: '  ' }, 'audience-invalid'],
    [
      'missing roleResolver',
      { roleResolver: undefined },
      'role-resolver-missing',
    ],
    [
      'missing principalProvider',
      { principalProvider: undefined },
      'principal-provider-missing',
    ],
    [
      'toolTimeoutMs below range',
      { toolTimeoutMs: 999 },
      'tool-timeout-invalid',
    ],
    [
      'toolTimeoutMs above range',
      { toolTimeoutMs: 22001 },
      'tool-timeout-invalid',
    ],
    ['toolTimeoutMs NaN', { toolTimeoutMs: NaN }, 'tool-timeout-invalid'],
    [
      'toolTimeoutMs not an integer',
      { toolTimeoutMs: 1500.5 },
      'tool-timeout-invalid',
    ],
    ['tools that are not classes', { tools: [{}] }, 'tools-invalid'],
    [
      'blank cognito issuer',
      { cognito: { issuer: ' ', allowedAppClientIds: ['c'] } },
      'cognito-invalid',
    ],
    [
      'empty cognito clients',
      { cognito: { issuer: 'i', allowedAppClientIds: [] } },
      'cognito-invalid',
    ],
  ])('rejects %s', (_label, change, rule) => {
    expect(ruleOf({ ...valid(), ...change })).toBe(rule)
  })

  it('accepts http origins only with the local exposure', () => {
    expect(() =>
      validateMcpOptions({
        ...valid(),
        allowedOrigins: ['http://localhost:3000'],
      }),
    ).not.toThrow()
  })

  it('rejects the local exposure in a deployed function', () => {
    process.env.AWS_LAMBDA_RUNTIME_API = '127.0.0.1:9001'
    expect(ruleOf(valid())).toBe('local-exposure-in-deployed-function')
  })

  it('rejects LOG_LEVEL=debug', () => {
    process.env.LOG_LEVEL = 'debug'
    expect(ruleOf(valid())).toBe('log-level-debug-not-supported')
  })

  it('never puts configured values in the message', () => {
    const secret = 'synthetic-secret-api-id'
    try {
      validateMcpOptions({ ...valid(), allowedApiIds: [secret, ''] })
    } catch (error) {
      expect((error as Error).message).not.toContain(secret)
      return
    }
    throw new Error('expected a configuration error')
  })
})

describe('defineMcpOptions', () => {
  beforeEach(() => {
    delete process.env.AWS_LAMBDA_RUNTIME_API
    process.env.LOG_LEVEL = 'info'
  })

  it('evaluates the factory once and memoizes the result', () => {
    const factory = jest.fn(() => valid() as any)
    const ref = defineMcpOptions(factory)
    expect(factory).not.toHaveBeenCalled()
    expect(ref.resolve()).toBe(ref.resolve())
    expect(factory).toHaveBeenCalledTimes(1)
  })

  it('memoizes a thrown error, including one from the factory itself', () => {
    const failure = new Error('MCP_API_ID is not set')
    const factory = jest.fn(() => {
      throw failure
    })
    const ref = defineMcpOptions(factory)
    expect(() => ref.resolve()).toThrow(failure)
    expect(() => ref.resolve()).toThrow(failure)
    expect(factory).toHaveBeenCalledTimes(1)
  })

  it('keeps the first unavailable rule', () => {
    const ref = defineMcpOptions(() => valid() as any)
    const internal = ref[MCP_REF_INTERNAL]
    expect(internal.unavailableRule()).toBeNull()
    internal.markUnavailable('first')
    internal.markUnavailable('second')
    expect(internal.unavailableRule()).toBe('first')
  })
})
