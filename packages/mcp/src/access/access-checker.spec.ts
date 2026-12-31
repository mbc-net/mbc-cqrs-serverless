import type { AccessTokenPrincipal, McpToolDescriptor } from '../interfaces'
import { isCompletePrincipal, McpAccessChecker } from './access-checker'

function principal(
  overrides: Partial<Record<keyof AccessTokenPrincipal, unknown>> = {},
): AccessTokenPrincipal {
  return {
    id: 'user-1',
    audiences: ['https://mcp.example.com'],
    scopes: ['read'],
    tenantCode: 'T1',
    projectCode: 'P1',
    allowedTools: null,
    dataScope: null,
    ...overrides,
  } as AccessTokenPrincipal
}

function descriptor(
  overrides: Partial<McpToolDescriptor> = {},
): McpToolDescriptor {
  return {
    name: 'search',
    description: '',
    inputSchema: {},
    outputSchema: {},
    operation: 'read',
    requiredScopes: ['read'],
    requiredRoles: [],
    dataScopeKeys: [],
    ...overrides,
  }
}

const member = (directRoles: string[] = [], groupRoles: string[] = []) => ({
  resolveMembership: jest.fn().mockResolvedValue({
    member: true,
    directRoles,
    groupRoles,
  }),
})

function input(p = principal()) {
  return {
    requestId: 'r1',
    tenantCode: 'T1',
    projectCode: 'P1',
    principal: p,
    signal: new AbortController().signal,
  }
}

describe('isCompletePrincipal', () => {
  it('accepts explicit nulls', () => {
    expect(isCompletePrincipal(principal())).toBe(true)
  })
  it.each([
    ['tenantCode undefined', { tenantCode: undefined }],
    ['projectCode undefined', { projectCode: undefined }],
    ['allowedTools undefined', { allowedTools: undefined }],
    ['allowedTools empty', { allowedTools: [] }],
    ['dataScope undefined', { dataScope: undefined }],
    ['dataScope empty', { dataScope: {} }],
    ['dataScope key with no values', { dataScope: { folderIds: [] } }],
    [
      'a __proto__ dataScope key from parsed JSON',
      { dataScope: JSON.parse('{"__proto__":["inbox"]}') },
    ],
    ['a constructor dataScope key', { dataScope: { constructor: ['inbox'] } }],
    ['id missing', { id: '' }],
    ['scopes missing', { scopes: undefined }],
  ])('rejects %s', (_label, overrides) => {
    expect(isCompletePrincipal(principal(overrides))).toBe(false)
  })
})

describe('McpAccessChecker.checkRequest', () => {
  it.each([
    ['tenant mismatch', { tenantCode: 'T2' }],
    ['project mismatch', { projectCode: 'P2' }],
  ])('denies a token restricted to another %s', async (_label, overrides) => {
    const resolver = member()
    const checker = new McpAccessChecker(
      { requiredEndpointRoles: null },
      resolver,
      undefined,
    )
    const result = await checker.checkRequest(
      'tools/list',
      input(principal(overrides)),
    )
    expect(result).toEqual({ ok: false, failure: { kind: 'denied' } })
    expect(resolver.resolveMembership).not.toHaveBeenCalled()
  })

  it('accepts an unrestricted tenant and project for a member', async () => {
    const checker = new McpAccessChecker(
      { requiredEndpointRoles: null },
      member(),
      undefined,
    )
    const result = await checker.checkRequest(
      'tools/list',
      input(principal({ tenantCode: null, projectCode: null })),
    )
    expect(result.ok).toBe(true)
  })

  it('denies a non-member', async () => {
    const resolver = {
      resolveMembership: jest.fn().mockResolvedValue({ member: false }),
    }
    const checker = new McpAccessChecker(
      { requiredEndpointRoles: null },
      resolver,
      undefined,
    )
    expect(await checker.checkRequest('tools/list', input())).toEqual({
      ok: false,
      failure: { kind: 'denied' },
    })
  })

  it('reports a resolver exception as unavailable', async () => {
    const error = new Error('down')
    const resolver = { resolveMembership: jest.fn().mockRejectedValue(error) }
    const checker = new McpAccessChecker(
      { requiredEndpointRoles: null },
      resolver,
      undefined,
    )
    expect(await checker.checkRequest('tools/list', input())).toEqual({
      ok: false,
      failure: { kind: 'unavailable', step: 'role-resolver', error },
    })
  })

  it.each([
    ['a listed direct role', ['admin'], [], true],
    ['a listed group role', [], ['admin'], true],
    ['a direct system_admin', ['system_admin'], [], true],
    ['system_admin only from a group', [], ['system_admin'], false],
    ['no listed role', ['member'], [], false],
  ])(
    'requiredEndpointRoles with %s',
    async (_label, direct, group, allowed) => {
      const checker = new McpAccessChecker(
        { requiredEndpointRoles: ['admin'] },
        member(direct, group),
        undefined,
      )
      expect((await checker.checkRequest('tools/list', input())).ok).toBe(
        allowed,
      )
    },
  )

  it('builds a deep-frozen context with a live signal', async () => {
    const checker = new McpAccessChecker(
      { requiredEndpointRoles: null },
      member(['a']),
      undefined,
    )
    const controller = new AbortController()
    const result = await checker.checkRequest('tools/list', {
      ...input(principal({ dataScope: { folderIds: ['inbox'] } })),
      signal: controller.signal,
    })
    if (result.ok !== true) throw new Error('expected success')
    const context = result.value
    expect(Object.isFrozen(context)).toBe(true)
    expect(Object.isFrozen(context.principal)).toBe(true)
    expect(Object.isFrozen(context.principal.dataScope!.folderIds)).toBe(true)
    expect(Object.isFrozen(context.signal)).toBe(false)
    controller.abort()
    expect(context.signal.aborted).toBe(true)
  })

  it('denies when the policy denies, and fails when it throws', async () => {
    const deny = {
      canAccess: jest.fn().mockResolvedValue(false),
      canUseTool: jest.fn(),
    }
    const checker = new McpAccessChecker(
      { requiredEndpointRoles: null },
      member(),
      deny,
    )
    expect(await checker.checkRequest('tools/list', input())).toEqual({
      ok: false,
      failure: { kind: 'denied' },
    })
    const error = new Error('policy')
    const throwing = {
      canAccess: jest.fn().mockRejectedValue(error),
      canUseTool: jest.fn(),
    }
    const failing = new McpAccessChecker(
      { requiredEndpointRoles: null },
      member(),
      throwing,
    )
    expect(await failing.checkRequest('tools/list', input())).toEqual({
      ok: false,
      failure: { kind: 'failed', step: 'access-policy', error },
    })
  })

  it('does not call the policy for a request the module denied', async () => {
    const policy = {
      canAccess: jest.fn().mockResolvedValue(true),
      canUseTool: jest.fn(),
    }
    const resolver = {
      resolveMembership: jest.fn().mockResolvedValue({ member: false }),
    }
    const checker = new McpAccessChecker(
      { requiredEndpointRoles: null },
      resolver,
      policy,
    )
    await checker.checkRequest('tools/list', input())
    expect(policy.canAccess).not.toHaveBeenCalled()
  })
})

describe('McpAccessChecker.canUseTool', () => {
  async function context(
    p = principal(),
    direct: string[] = [],
    group: string[] = [],
  ) {
    const checker = new McpAccessChecker(
      { requiredEndpointRoles: null },
      member(direct, group),
      undefined,
    )
    const result = await checker.checkRequest('tools/call', input(p))
    if (result.ok !== true) throw new Error('expected success')
    return { checker, context: result.value }
  }

  it.each<
    [
      string,
      AccessTokenPrincipal,
      Partial<McpToolDescriptor>,
      string[],
      string[],
      boolean,
    ]
  >([
    ['all checks pass', principal(), {}, [], [], true],
    [
      'tool not in allowedTools',
      principal({ allowedTools: ['other'] }),
      {},
      [],
      [],
      false,
    ],
    [
      'tool in allowedTools',
      principal({ allowedTools: ['search'] }),
      {},
      [],
      [],
      true,
    ],
    [
      'missing scope',
      principal(),
      { requiredScopes: ['read', 'admin'] },
      [],
      [],
      false,
    ],
    [
      'dataScope key the tool does not declare',
      principal({ dataScope: { folderIds: ['a'] } }),
      {},
      [],
      [],
      false,
    ],
    [
      'dataScope key the tool declares',
      principal({ dataScope: { folderIds: ['a'] } }),
      { dataScopeKeys: ['folderIds'] },
      [],
      [],
      true,
    ],
    [
      'required role held through a group',
      principal(),
      { requiredRoles: ['editor'] },
      [],
      ['editor'],
      true,
    ],
    [
      'required role missing',
      principal(),
      { requiredRoles: ['editor'] },
      ['member'],
      [],
      false,
    ],
    [
      'direct system_admin satisfies requiredRoles',
      principal(),
      { requiredRoles: ['editor'] },
      ['system_admin'],
      [],
      true,
    ],
    [
      'group system_admin does not',
      principal(),
      { requiredRoles: ['editor'] },
      [],
      ['system_admin'],
      false,
    ],
  ])('%s', async (_label, p, tool, direct, group, allowed) => {
    const { checker, context: ctx } = await context(p, direct, group)
    expect(await checker.canUseTool(descriptor(tool), ctx)).toEqual({
      ok: true,
      value: allowed,
    })
  })

  it('reports a canUseTool exception as a failure and never calls it for a denied tool', async () => {
    const error = new Error('policy')
    const policy = {
      canAccess: jest.fn().mockResolvedValue(true),
      canUseTool: jest.fn().mockRejectedValue(error),
    }
    const checker = new McpAccessChecker(
      { requiredEndpointRoles: null },
      member(),
      policy,
    )
    const result = await checker.checkRequest('tools/call', input())
    if (result.ok !== true) throw new Error('expected success')
    expect(await checker.canUseTool(descriptor(), result.value)).toEqual({
      ok: false,
      failure: { kind: 'failed', step: 'access-policy', error },
    })
    policy.canUseTool.mockClear()
    await checker.canUseTool(
      descriptor({ requiredScopes: ['admin'] }),
      result.value,
    )
    expect(policy.canUseTool).not.toHaveBeenCalled()
  })
})
