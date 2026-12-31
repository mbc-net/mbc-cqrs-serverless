import { Logger } from '@nestjs/common'

import { invocationStore, McpInvocation } from '../handler/invocation-store'
import type { AccessTokenPrincipal, McpModuleOptions } from '../interfaces'
import {
  defineMcpOptions,
  MCP_REF_INTERNAL,
} from '../options/define-mcp-options'
import { McpRequestPipeline, NOT_FOUND_MESSAGE } from './mcp-request-pipeline'

const SECRET = 'synthetic-secret-canary'
const PV = 'io.modelcontextprotocol/protocolVersion'
const META = {
  [PV]: '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {},
}

function principal(
  overrides: Partial<AccessTokenPrincipal> = {},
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
  }
}

function tool(overrides: Record<string, unknown> = {}): any {
  return {
    name: 'search',
    description: 'Search',
    inputSchema: {
      type: 'object',
      properties: { q: { type: 'string' } },
      required: ['q'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: { hits: { type: 'array' } },
      required: ['hits'],
    },
    operation: 'read',
    requiredScopes: ['read'],
    requiredRoles: [],
    dataScopeKeys: [],
    handle: jest.fn(async () => ({ ok: true, value: { hits: [] } })),
    ...overrides,
  }
}

interface Setup {
  options?: Partial<McpModuleOptions>
  getPrincipal?: jest.Mock
  resolveMembership?: jest.Mock
  policy?: { canAccess: jest.Mock; canUseTool: jest.Mock }
  tools?: any[]
}

function pipeline(setup: Setup = {}) {
  const options = {
    path: 'api/:tenantCode/projects/:projectCode/mcp',
    allowedOrigins: ['https://app.example.com'],
    allowedApiIds: ['api'],
    exposure: { type: 'local' },
    toolTimeoutMs: 20000,
    tools: [],
    audience: 'https://mcp.example.com',
    principalProvider: class {},
    roleResolver: class {},
    requiredEndpointRoles: null,
    ...setup.options,
  } as unknown as McpModuleOptions
  const ref = defineMcpOptions(() => options)
  const provider = {
    getPrincipal:
      setup.getPrincipal ?? jest.fn().mockResolvedValue(principal()),
  }
  const resolver = {
    resolveMembership:
      setup.resolveMembership ??
      jest
        .fn()
        .mockResolvedValue({ member: true, directRoles: [], groupRoles: [] }),
  }
  const instance = new McpRequestPipeline(
    ref,
    options,
    provider,
    resolver,
    setup.tools ?? [tool()],
    setup.policy,
  )
  instance.onApplicationBootstrap()
  return { instance, ref, provider, resolver }
}

function request(
  body: any,
  headers: Record<string, string | undefined> = {},
  method = 'POST',
) {
  const name = body?.method === 'tools/call' ? body.params?.name : undefined
  const all: Record<string, string | undefined> = {
    'content-type': 'application/json',
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': body?.method,
    ...(name ? { 'mcp-name': name } : {}),
    authorization: `Bearer ${SECRET}`,
    ...headers,
  }
  for (const key of Object.keys(all))
    if (all[key] === undefined) delete all[key]
  return {
    method,
    headers: all,
    body,
    params: { tenantCode: 'T1', projectCode: 'P1' },
  } as any
}

async function run(
  target: McpRequestPipeline,
  req: any,
  invocation: Partial<McpInvocation> = {},
) {
  const res: any = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: '',
  }
  res.status = (code: number) => ((res.statusCode = code), res)
  res.setHeader = (name: string, value: string) => (res.headers[name] = value)
  res.end = (body = '') => (res.body = body)
  await invocationStore.run(
    {
      fromMcpApi: true,
      ref: undefined as any,
      requestId: 'req-1',
      deadline: Date.now() + 10000,
      signal: new AbortController().signal,
      ...invocation,
    },
    () => target.handle(req, res),
  )
  return {
    status: res.statusCode as number,
    headers: res.headers as Record<string, string>,
    json: res.body ? JSON.parse(res.body) : undefined,
  }
}

const list = {
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/list',
  params: { _meta: META },
}
const discover = {
  jsonrpc: '2.0',
  id: 1,
  method: 'server/discover',
  params: { _meta: META },
}
const call = (name = 'search', args: unknown = { q: 'x' }) => ({
  jsonrpc: '2.0',
  id: 7,
  method: 'tools/call',
  params: { name, arguments: args, _meta: META },
})

let logs: jest.SpyInstance[]
beforeEach(() => {
  logs = (['error', 'warn', 'log'] as const).map((level) =>
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
  )
})
afterEach(() => jest.restoreAllMocks())
const logText = () => JSON.stringify(logs.flatMap((spy) => spy.mock.calls))

describe('McpRequestPipeline steps 2 to 4', () => {
  it('answers anything but POST with 405 and Allow: POST', async () => {
    const result = await run(pipeline().instance, request(undefined, {}, 'GET'))
    expect(result.status).toBe(405)
    expect(result.headers.Allow).toBe('POST')
  })

  it.each([
    ['an unlisted origin', 'https://evil.example.com'],
    ['the null origin', 'null'],
    ['an origin with a path', 'https://app.example.com/x'],
    ['a malformed origin', 'not a url'],
  ])('rejects %s with 403 and -31001', async (_label, origin) => {
    const result = await run(pipeline().instance, request(list, { origin }))
    expect(result.status).toBe(403)
    expect(result.json.error.code).toBe(-31001)
  })

  it('accepts a listed origin', async () => {
    const result = await run(
      pipeline().instance,
      request(list, { origin: 'https://app.example.com' }),
    )
    expect(result.status).toBe(200)
  })

  it.each([
    ['application/json; charset=utf-8', 200],
    ['Application/JSON; charset="UTF-8"', 200],
    ['application/json; charset=iso-8859-1', 400],
    ['application/x-www-form-urlencoded', 400],
    [undefined, 400],
  ])('Content-Type %s gives %i', async (contentType, status) => {
    const result = await run(
      pipeline().instance,
      request(list, { 'content-type': contentType }),
    )
    expect(result.status).toBe(status)
  })

  it('accepts a defined notification with 202 before authentication', async () => {
    const setup = pipeline()
    const result = await run(
      setup.instance,
      request({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 1 },
      }),
    )
    expect(result).toMatchObject({ status: 202, json: undefined })
    expect(setup.provider.getPrincipal).not.toHaveBeenCalled()
  })
})

describe('McpRequestPipeline step 5', () => {
  it.each([
    ['no principal', null],
    ['an incomplete principal', { ...principal(), allowedTools: undefined }],
    [
      'another audience',
      principal({ audiences: ['https://other.example.com'] }),
    ],
  ])('returns 401 for %s', async (_label, value) => {
    const setup = pipeline({ getPrincipal: jest.fn().mockResolvedValue(value) })
    const result = await run(setup.instance, request(list))
    expect(result.status).toBe(401)
    expect(setup.resolver.resolveMembership).not.toHaveBeenCalled()
  })

  it('returns 503 when the provider throws, without logging its message', async () => {
    const setup = pipeline({
      getPrincipal: jest.fn().mockRejectedValue(new Error(SECRET)),
    })
    const result = await run(setup.instance, request(list))
    expect(result.status).toBe(503)
    expect(result.json.error.code).toBe(-31003)
    expect(logText()).not.toContain(SECRET)
    expect(logText()).toContain('authentication')
  })
})

describe('McpRequestPipeline step 6', () => {
  it('returns 503 when the role resolver throws', async () => {
    const setup = pipeline({
      resolveMembership: jest.fn().mockRejectedValue(new Error(SECRET)),
    })
    const result = await run(setup.instance, request(list))
    expect(result.status).toBe(503)
    expect(logText()).not.toContain(SECRET)
  })

  it('returns 500 when the policy throws', async () => {
    const policy = {
      canAccess: jest.fn().mockRejectedValue(new Error(SECRET)),
      canUseTool: jest.fn(),
    }
    const result = await run(pipeline({ policy }).instance, request(list))
    expect(result.status).toBe(500)
    expect(result.json.error.code).toBe(-32603)
    expect(logText()).not.toContain(SECRET)
  })

  it('returns 403 with -31001 when requiredEndpointRoles is not met', async () => {
    const result = await run(
      pipeline({ options: { requiredEndpointRoles: ['admin'] } }).instance,
      request(list),
    )
    expect(result.status).toBe(403)
    expect(result.json.error.code).toBe(-31001)
  })

  const manyTools = (count: number) =>
    Array.from({ length: count }, (_, i) => tool({ name: `tool${i}` }))
  const settle = () => new Promise((resolve) => setImmediate(resolve))

  it('checks at most 8 tool policies at a time and keeps registry order', async () => {
    const pending: Array<() => void> = []
    let running = 0
    let peak = 0
    const policy = {
      canAccess: jest.fn().mockResolvedValue(true),
      canUseTool: jest.fn(
        () =>
          new Promise<boolean>((resolve) => {
            running++
            peak = Math.max(peak, running)
            pending.push(() => {
              running--
              resolve(true)
            })
          }),
      ),
    }
    const setup = pipeline({ policy, tools: manyTools(20) })
    const done = run(setup.instance, request(list))
    await settle()
    // Several checks run at once, so policy latency does not add up.
    expect(policy.canUseTool).toHaveBeenCalledTimes(8)
    while (pending.length > 0) {
      pending.shift()!()
      await settle()
    }
    const result = await done
    expect(peak).toBe(8)
    expect(policy.canUseTool).toHaveBeenCalledTimes(20)
    expect(
      result.json.result.tools.map((t: { name: string }) => t.name),
    ).toEqual(Array.from({ length: 20 }, (_, i) => `tool${i}`))
  })

  it('starts no further policy check after one fails, and logs it once', async () => {
    const pending: Array<(value: boolean | Error) => void> = []
    const policy = {
      canAccess: jest.fn().mockResolvedValue(true),
      canUseTool: jest.fn(
        () =>
          new Promise<boolean>((resolve, reject) =>
            pending.push((value) =>
              value instanceof Error ? reject(value) : resolve(value),
            ),
          ),
      ),
    }
    const setup = pipeline({ policy, tools: manyTools(20) })
    const done = run(setup.instance, request(list))
    await settle()
    expect(policy.canUseTool).toHaveBeenCalledTimes(8)
    // The first check fails, and the others in flight fail as well.
    pending.forEach((settleOne) => settleOne(new Error('policy down')))
    const result = await done
    expect(result.status).toBe(500)
    expect(policy.canUseTool).toHaveBeenCalledTimes(8)
    expect(
      logs[0].mock.calls.filter(([message]) =>
        String(message).includes('access-policy'),
      ),
    ).toHaveLength(1)
  })

  it('answers a failed policy check without waiting for the others', async () => {
    const policy = {
      canAccess: jest.fn().mockResolvedValue(true),
      canUseTool: jest
        .fn()
        .mockRejectedValueOnce(new Error('policy down'))
        // The other check never settles.
        .mockReturnValueOnce(new Promise(() => undefined)),
    }
    const setup = pipeline({ policy, tools: manyTools(2) })
    const result = await run(setup.instance, request(list))
    expect(result.status).toBe(500)
    expect(logText()).toContain('access-policy')
  })

  it('starts no further policy check once the deadline passed during one', async () => {
    const realNow = Date.now
    const policy = {
      canAccess: jest.fn().mockResolvedValue(true),
      canUseTool: jest.fn(async () => {
        // Synchronous work in the policy ran past the deadline.
        const later = realNow() + 60000
        jest.spyOn(Date, 'now').mockImplementation(() => later)
        return true
      }),
    }
    const setup = pipeline({ policy, tools: manyTools(2) })
    const result = await run(setup.instance, request(list))
    expect(result.status).toBe(504)
    expect(policy.canUseTool).toHaveBeenCalledTimes(1)
  })

  it('starts no policy check once the request was aborted', async () => {
    const policy = {
      canAccess: jest.fn().mockResolvedValue(true),
      canUseTool: jest.fn().mockResolvedValue(true),
    }
    const controller = new AbortController()
    controller.abort()
    const result = await run(pipeline({ policy }).instance, request(list), {
      signal: controller.signal,
    })
    expect(result.status).toBe(504)
    expect(policy.canUseTool).not.toHaveBeenCalled()
  })

  it('returns 500 without authenticating when route parameters are missing', async () => {
    const setup = pipeline()
    const req = request(list)
    req.params = { tenantCode: 'T1' }
    const result = await run(setup.instance, req)
    expect(result.status).toBe(500)
    expect(setup.provider.getPrincipal).not.toHaveBeenCalled()
  })

  it('lists only permitted tools, with private cache hints', async () => {
    const setup = pipeline({
      tools: [tool(), tool({ name: 'admin', requiredScopes: ['admin'] })],
    })
    const result = await run(setup.instance, request(list))
    expect(result.status).toBe(200)
    expect(result.json.result).toMatchObject({
      resultType: 'complete',
      ttlMs: 0,
      cacheScope: 'private',
    })
    expect(
      result.json.result.tools.map((t: { name: string }) => t.name),
    ).toEqual(['search'])
  })

  it.each([
    ['not in allowedTools', principal({ allowedTools: ['other'] }), {}],
    ['missing a scope', principal(), { requiredScopes: ['read', 'admin'] }],
    [
      'with an undeclared data scope key',
      principal({ dataScope: { k: ['v'] } }),
      {},
    ],
  ])('denies a tool %s with 403 and -32602', async (_label, p, overrides) => {
    const target = tool(overrides)
    const setup = pipeline({
      getPrincipal: jest.fn().mockResolvedValue(p),
      tools: [target],
    })
    const result = await run(setup.instance, request(call()))
    expect(result.status).toBe(403)
    expect(result.json.error.code).toBe(-32602)
    expect(target.handle).not.toHaveBeenCalled()
  })

  it('treats an unregistered tool like a denied one', async () => {
    const result = await run(pipeline().instance, request(call('__proto__')))
    expect(result.status).toBe(403)
    expect(result.json.error.code).toBe(-32602)
  })
})

describe('McpRequestPipeline server/discover', () => {
  it('returns the supported version, the tools capability and serverInfo', async () => {
    const result = await run(
      pipeline({ options: { serverInfo: { name: 'notes', version: '9.9.9' } } })
        .instance,
      request(discover),
    )
    expect(result.json.result).toEqual({
      resultType: 'complete',
      ttlMs: 0,
      cacheScope: 'private',
      supportedVersions: ['2026-07-28'],
      capabilities: { tools: {} },
      _meta: {
        'io.modelcontextprotocol/serverInfo': {
          name: 'notes',
          version: '9.9.9',
        },
      },
    })
  })
})

describe('McpRequestPipeline steps 7 and 8', () => {
  it('returns structuredContent and one JSON text item', async () => {
    const result = await run(pipeline().instance, request(call()))
    expect(result.status).toBe(200)
    expect(result.headers['Content-Type']).toBe('application/json')
    expect(result.json).toMatchObject({
      id: 7,
      result: {
        resultType: 'complete',
        structuredContent: { hits: [] },
        content: [{ type: 'text', text: '{"hits":[]}' }],
      },
    })
  })

  it('returns an isError result for input that fails the schema, without calling the tool', async () => {
    const target = tool()
    const result = await run(
      pipeline({ tools: [target] }).instance,
      request(call('search', { q: 1, extra: SECRET })),
    )
    expect(result.status).toBe(200)
    expect(result.json.result.isError).toBe(true)
    expect(JSON.stringify(result.json)).not.toContain(SECRET)
    expect(target.handle).not.toHaveBeenCalled()
  })

  it('returns the fixed message for not_found', async () => {
    const target = tool({
      handle: jest.fn(async () => ({ ok: false, error: 'not_found' })),
    })
    const result = await run(
      pipeline({ tools: [target] }).instance,
      request(call()),
    )
    expect(result.json.result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: NOT_FOUND_MESSAGE }],
    })
  })

  it('returns the handler message for invalid_input', async () => {
    const target = tool({
      handle: jest.fn(async () => ({
        ok: false,
        error: 'invalid_input',
        message: 'q is too short',
      })),
    })
    const result = await run(
      pipeline({ tools: [target] }).instance,
      request(call()),
    )
    expect(result.json.result.content[0].text).toBe('q is too short')
  })

  it.each([
    ['throws', jest.fn(async () => Promise.reject(new Error(SECRET)))],
    [
      'returns output that fails the schema',
      jest.fn(async () => ({ ok: true, value: { secret: SECRET } })),
    ],
    ['returns an invalid result', jest.fn(async () => ({ nope: SECRET }))],
  ])(
    'returns 500 when the tool %s, without logging details',
    async (_label, handle) => {
      const result = await run(
        pipeline({ tools: [tool({ handle })] }).instance,
        request(call()),
      )
      expect(result.status).toBe(500)
      expect(result.json.error.code).toBe(-32603)
      expect(JSON.stringify(result.json)).not.toContain(SECRET)
      expect(logText()).not.toContain(SECRET)
    },
  )

  it('validates the serialized output, so toJSON cannot add a field', async () => {
    class Hit {
      constructor(readonly id: string) {}
      toJSON() {
        return { id: this.id, email: SECRET }
      }
    }
    const handle = jest.fn(async () => ({ ok: true, value: new Hit('n1') }))
    const strict = tool({
      handle,
      outputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
    })
    const result = await run(
      pipeline({ tools: [strict] }).instance,
      request(call()),
    )
    expect(result.status).toBe(500)
    expect(JSON.stringify(result.json)).not.toContain(SECRET)
  })

  it('sends the same serialized value in content and structuredContent', async () => {
    const handle = jest.fn(async () => ({
      ok: true,
      value: { hits: [], at: new Date(0), skipped: undefined },
    }))
    const result = await run(
      pipeline({ tools: [tool({ handle })] }).instance,
      request(call()),
    )
    expect(result.status).toBe(200)
    const { content, structuredContent } = result.json.result
    expect(structuredContent).toEqual({
      hits: [],
      at: '1970-01-01T00:00:00.000Z',
    })
    expect(JSON.parse(content[0].text)).toEqual(structuredContent)
  })

  it.each([
    [
      'a cycle',
      () => {
        const value: Record<string, unknown> = { hits: [] }
        value.self = value
        return value
      },
    ],
    ['a BigInt', () => ({ hits: [], n: BigInt(1) })],
  ])('returns 500 for output with %s', async (_label, make) => {
    const handle = jest.fn(async () => ({ ok: true, value: make() }))
    const result = await run(
      pipeline({ tools: [tool({ handle })] }).instance,
      request(call()),
    )
    expect(result.status).toBe(500)
    expect(logText()).toContain('output not serializable')
  })

  it('never logs the credential', async () => {
    await run(pipeline().instance, request(call()))
    expect(logText()).not.toContain(SECRET)
  })

  it('returns 504 without calling the tool once the deadline has passed', async () => {
    const target = tool()
    const result = await run(
      pipeline({ tools: [target] }).instance,
      request(call()),
      {
        deadline: Date.now() - 1,
      },
    )
    expect(result.status).toBe(504)
    expect(result.json.error.code).toBe(-31004)
    expect(target.handle).not.toHaveBeenCalled()
  })

  it('passes a frozen context with the live signal to the tool', async () => {
    const target = tool()
    const controller = new AbortController()
    await run(pipeline({ tools: [target] }).instance, request(call()), {
      signal: controller.signal,
    })
    const context = target.handle.mock.calls[0][1]
    expect(Object.isFrozen(context)).toBe(true)
    expect(context.signal).toBe(controller.signal)
    expect(context).toMatchObject({
      tenantCode: 'T1',
      projectCode: 'P1',
      requestId: 'req-1',
    })
  })
})

describe('McpRequestPipeline tool registry', () => {
  it('marks the endpoint unavailable when a tool is invalid', () => {
    const { ref } = pipeline({ tools: [tool(), tool()] })
    expect(ref[MCP_REF_INTERNAL].unavailableRule()).toBe('tool-name-duplicate')
  })
})
