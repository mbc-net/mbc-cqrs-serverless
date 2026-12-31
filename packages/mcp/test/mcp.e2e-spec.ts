/**
 * Acceptance step 1 end to end: the official MCP client talks to a core
 * handler wrapped by createMcpHandler, through API Gateway v2 events.
 */
import { randomUUID } from 'node:crypto'
import { gzipSync } from 'node:zlib'

import type { Type } from '@nestjs/common'

import type * as CoreModule from '../../core/src'
import type * as McpPackage from '../src'
import type * as NotesMcp from './fixtures/notes-app/notes-mcp'
import type * as FixtureState from './fixtures/notes-app/state'

const API_ID = 'notes-mcp-api'
const ORIGIN = 'https://mcp.notes.example'
const MCP_URL = `${ORIGIN}/api/T1/projects/P1/mcp`
const PV = 'io.modelcontextprotocol/protocolVersion'
const META = {
  [PV]: '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'notes-e2e', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {},
}

const ENV: Record<string, string> = {
  AWS_LAMBDA_FUNCTION_NAME: 'notes-mcp',
  AWS_LAMBDA_FUNCTION_VERSION: '$LATEST',
  AWS_LAMBDA_FUNCTION_MEMORY_SIZE: '1024',
  NODE_ENV: 'dev',
  APP_NAME: 'notes',
  EVENT_SOURCE_DISABLED: 'true',
  LOG_LEVEL: 'info',
  ATTRIBUTE_LIMIT_SIZE: '389000',
  S3_BUCKET_NAME: 'notes-bucket',
  SFN_COMMAND_ARN: 'arn:aws:states:us-east-1:123456789012:stateMachine:notes',
  SES_FROM_EMAIL: 'noreply@example.com',
  APPSYNC_ENDPOINT: 'https://appsync.example.com/graphql',
  NOTES_MCP_API_ID: API_ID,
}

type Handler = (event: unknown, context: unknown) => Promise<any>

let core: typeof CoreModule
let mcp: typeof McpPackage
let notes: typeof NotesMcp
let fixture: typeof FixtureState
let nest: typeof import('@nestjs/common')
let nestCore: typeof import('@nestjs/core')
const savedEnv: Record<string, string | undefined> = {}

/** Converts a fetch request to an API Gateway HTTP API (v2.0) event. */
async function toEvent(request: Request) {
  const url = new URL(request.url)
  const headers: Record<string, string> = {}
  request.headers.forEach((value, name) => {
    headers[name] = value
  })
  const body = request.method === 'GET' ? undefined : await request.text()
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: url.pathname,
    rawQueryString: url.search.replace(/^\?/, ''),
    headers,
    requestContext: {
      accountId: '123456789012',
      apiId: API_ID,
      domainName: url.host,
      domainPrefix: 'mcp',
      http: {
        method: request.method,
        path: url.pathname,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'notes-e2e',
      },
      requestId: randomUUID(),
      routeKey: '$default',
      stage: '$default',
      time: new Date().toISOString(),
      timeEpoch: Date.now(),
    },
    body,
    isBase64Encoded: false,
  }
}

function lambdaContext() {
  return {
    awsRequestId: randomUUID(),
    functionName: ENV.AWS_LAMBDA_FUNCTION_NAME,
    functionVersion: ENV.AWS_LAMBDA_FUNCTION_VERSION,
    getRemainingTimeInMillis: () => 30000,
  }
}

/** A fetch function that calls the Lambda handler directly. */
function fetchVia(handler: Handler, methods: string[] = []) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const method = request.headers.get('mcp-method')
    if (method) methods.push(method)
    const result = await handler(await toEvent(request), lambdaContext())
    const status = result.statusCode
    const body = status === 202 || status === 204 ? null : (result.body ?? '')
    return new Response(body, {
      status,
      headers: result.headers ?? {},
    })
  }
}

interface PostOptions {
  token?: string
  headers?: Record<string, string>
  httpMethod?: string
  url?: string
}

async function post(handler: Handler, body: any, options: PostOptions = {}) {
  const method = typeof body?.method === 'string' ? body.method : undefined
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'mcp-protocol-version': '2026-07-28',
    ...(method ? { 'mcp-method': method } : {}),
    ...(method === 'tools/call' ? { 'mcp-name': body.params.name } : {}),
    ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    ...options.headers,
  }
  for (const [name, value] of Object.entries(headers))
    if (value === undefined) delete headers[name]
  const httpMethod = options.httpMethod ?? 'POST'
  const response = await fetchVia(handler)(options.url ?? MCP_URL, {
    method: httpMethod,
    headers,
    body: httpMethod === 'GET' ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, json: text ? JSON.parse(text) : undefined }
}

const discover = {
  jsonrpc: '2.0',
  id: 1,
  method: 'server/discover',
  params: { _meta: META },
}
const listTools = {
  jsonrpc: '2.0',
  id: 2,
  method: 'tools/list',
  params: { _meta: META },
}
const callSearch = (query = 'notes') => ({
  jsonrpc: '2.0',
  id: 3,
  method: 'tools/call',
  params: { name: 'search_notes', arguments: { query }, _meta: META },
})

function grant(token: string, overrides: Record<string, unknown> = {}) {
  fixture.state.tokens.set(token, {
    principal: {
      id: 'user-1',
      audiences: [notes.NOTES_AUDIENCE],
      scopes: ['read'],
      tenantCode: 'T1',
      projectCode: 'P1',
      allowedTools: null,
      dataScope: null,
      ...overrides,
    } as any,
    expiresAt: Date.now() + 3600_000,
  })
}

function rootModule(
  ref: McpPackage.McpOptionsRef,
  providers: any[] = [],
): Type<unknown> {
  @nest.Module({ imports: [mcp.McpModule.register(ref)], providers })
  class NotesRootModule {}
  return NotesRootModule
}

function createApp(ref: McpPackage.McpOptionsRef, providers: any[] = []) {
  const inner = core.createHandler({ rootModule: rootModule(ref, providers) })
  return mcp.createMcpHandler(ref, inner) as unknown as Handler & {
    ready(): Promise<void>
  }
}

let handler: Handler & { ready(): Promise<void> }

beforeAll(async () => {
  for (const [key, value] of Object.entries(ENV)) {
    savedEnv[key] = process.env[key]
    process.env[key] = value
  }
  savedEnv.AWS_LAMBDA_RUNTIME_API = process.env.AWS_LAMBDA_RUNTIME_API
  delete process.env.AWS_LAMBDA_RUNTIME_API
  // Load after the environment is set: core reads it at load time.
  core = require('../../core/src')
  mcp = require('../src')
  notes = require('./fixtures/notes-app/notes-mcp')
  fixture = require('./fixtures/notes-app/state')
  nest = require('@nestjs/common')
  nestCore = require('@nestjs/core')
  jest.spyOn(nest.Logger.prototype, 'log').mockImplementation(() => undefined)
  const ref = mcp.defineMcpOptions(() =>
    notes.notesMcpOptions(() => process.env.NOTES_MCP_API_ID ?? ''),
  )
  handler = createApp(ref)
  await handler.ready()
}, 60000)

afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  jest.restoreAllMocks()
})

beforeEach(() => fixture.resetState())

describe('official client', () => {
  it('starts with server/discover, then lists and calls tools', async () => {
    const {
      Client,
      StreamableHTTPClientTransport,
    } = require('@modelcontextprotocol/client')
    grant('token-a')
    fixture.state.members.set('user-1:T1:P1', {
      directRoles: ['member'],
      groupRoles: [],
    })
    const methods: string[] = []
    const client = new Client(
      { name: 'notes-e2e', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    )
    await client.connect(
      new StreamableHTTPClientTransport(new URL(MCP_URL), {
        fetch: fetchVia(handler, methods),
        requestInit: { headers: { authorization: 'Bearer token-a' } },
      }),
    )
    const listed = await client.listTools()
    expect(listed.tools.map((tool: { name: string }) => tool.name)).toEqual([
      'search_notes',
    ])
    const called = await client.callTool({
      name: 'search_notes',
      arguments: { query: 'notes' },
    })
    expect(called.isError).toBeFalsy()
    expect(called.structuredContent).toEqual({
      notes: [{ id: 'n2', title: 'Release notes' }],
    })
    expect(methods[0]).toBe('server/discover')
    expect(methods).not.toContain('initialize')
    expect(methods).toEqual(
      expect.arrayContaining(['server/discover', 'tools/list', 'tools/call']),
    )
    await client.close()
  })
})

describe('authentication and authorization', () => {
  beforeEach(() => {
    grant('token-a')
    fixture.state.members.set('user-1:T1:P1', {
      directRoles: ['member'],
      groupRoles: [],
    })
  })

  it('returns 401 for server/discover without credentials', async () => {
    const response = await post(handler, discover)
    expect(response.status).toBe(401)
  })

  it('returns 401 right after the token is revoked', async () => {
    expect((await post(handler, listTools, { token: 'token-a' })).status).toBe(
      200,
    )
    fixture.state.tokens.delete('token-a')
    expect((await post(handler, listTools, { token: 'token-a' })).status).toBe(
      401,
    )
    expect(
      (await post(handler, callSearch(), { token: 'token-a' })).status,
    ).toBe(401)
  })

  it('returns 401 for an expired token', async () => {
    fixture.state.tokens.get('token-a')!.expiresAt = Date.now() - 1
    expect((await post(handler, listTools, { token: 'token-a' })).status).toBe(
      401,
    )
    expect(
      (await post(handler, callSearch(), { token: 'token-a' })).status,
    ).toBe(401)
  })

  it('returns 401 for a token without the endpoint audience', async () => {
    grant('token-b', { audiences: ['https://other.example'] })
    expect((await post(handler, listTools, { token: 'token-b' })).status).toBe(
      401,
    )
  })

  it('returns 403 right after the member is removed', async () => {
    fixture.state.members.delete('user-1:T1:P1')
    const listed = await post(handler, listTools, { token: 'token-a' })
    expect(listed.status).toBe(403)
    expect(listed.json.error.code).toBe(-31001)
    const called = await post(handler, callSearch(), { token: 'token-a' })
    expect(called.status).toBe(403)
    expect(called.json.error.code).toBe(-31001)
  })

  it('returns 403 for a token restricted to another project', async () => {
    grant('token-c', { projectCode: 'P2' })
    const response = await post(handler, listTools, { token: 'token-c' })
    expect(response.status).toBe(403)
    expect(response.json.error.code).toBe(-31001)
  })

  it('returns 403 with -32602 for an unregistered tool', async () => {
    const body = callSearch()
    body.params.name = 'delete_everything'
    const response = await post(handler, body, { token: 'token-a' })
    expect(response.status).toBe(403)
    expect(response.json.error.code).toBe(-32602)
  })

  it('verifies the token once per request and passes the verified principal', async () => {
    await post(handler, callSearch(), { token: 'token-a' })
    expect(fixture.state.principalCalls).toBe(1)
    const verified = fixture.state.tokens.get('token-a')!.principal
    expect(fixture.state.resolverPrincipals).toEqual([verified])
    expect(fixture.state.toolPrincipals).toEqual([verified])
    expect(Object.isFrozen(fixture.state.toolPrincipals[0])).toBe(true)
  })

  it('returns an isError tool result for invalid input', async () => {
    const response = await post(handler, callSearch(''), { token: 'token-a' })
    expect(response.status).toBe(200)
    expect(response.json.result.isError).toBe(true)
  })
})

describe('protocol and ingress', () => {
  it('returns 405 for GET', async () => {
    const response = await post(handler, undefined, { httpMethod: 'GET' })
    expect(response.status).toBe(405)
  })

  it('returns 404 with -32601 for initialize with 2026-07-28 headers', async () => {
    const response = await post(handler, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2026-07-28',
        capabilities: {},
        clientInfo: { name: 'x', version: '1' },
      },
    })
    expect(response.status).toBe(404)
    expect(response.json.error.code).toBe(-32601)
  })

  it('returns 400 for initialize without MCP-Protocol-Version', async () => {
    const response = await post(
      handler,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'x', version: '1' },
        },
      },
      { headers: { 'mcp-protocol-version': undefined as unknown as string } },
    )
    expect(response.status).toBe(400)
    expect(response.json.error.code).toBe(-32020)
  })

  it('returns 404 for a request from another API', async () => {
    const other = async (event: any, context: unknown) =>
      handler(
        {
          ...event,
          requestContext: { ...event.requestContext, apiId: 'rest-api' },
        },
        context,
      )
    const response = await fetchVia(other)(MCP_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(discover),
    })
    expect(response.status).toBe(404)
  })

  it('answers malformed JSON with a JSON-RPC parse error that does not quote the body', async () => {
    const response = await fetchVia(handler)(MCP_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'tools/list',
        authorization: 'Bearer token-a',
      },
      body: '{"jsonrpc":"2.0","secret-fragment',
    })
    const text = await response.text()
    expect(response.status).toBe(400)
    expect(JSON.parse(text)).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    })
    expect(text).not.toContain('secret-fragment')
  })

  /** A tools/list request whose body is gzip-compressed and base64-encoded. */
  async function gzipListEvent(text: string) {
    const event = await toEvent(
      new Request(MCP_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'mcp-protocol-version': '2026-07-28',
          'mcp-method': 'tools/list',
          authorization: 'Bearer token-a',
        },
        body: '',
      }),
    )
    return {
      ...event,
      body: gzipSync(text).toString('base64'),
      isBase64Encoded: true,
    }
  }

  it('answers compressed malformed JSON with a parse error that does not quote the body', async () => {
    const result = await handler(
      await gzipListEvent('{"jsonrpc":"2.0","secret-fragment'),
      lambdaContext(),
    )
    expect(result.statusCode).toBe(400)
    expect(JSON.parse(result.body).error.code).toBe(-32700)
    expect(result.body).not.toContain('secret-fragment')
  })

  it('serves a compressed request that core decodes', async () => {
    grant('token-a')
    fixture.state.members.set('user-1:T1:P1', {
      directRoles: ['member'],
      groupRoles: [],
    })
    const result = await handler(
      await gzipListEvent(JSON.stringify(listTools)),
      lambdaContext(),
    )
    expect(result.statusCode).toBe(200)
    expect(Array.isArray(JSON.parse(result.body).result.tools)).toBe(true)
  })

  it('returns 404 for a variant of the MCP path', async () => {
    const response = await post(handler, discover, {
      url: `${ORIGIN}/API/T1/projects/P1/mcp/`,
    })
    expect(response.status).toBe(404)
  })
})

describe('fail closed', () => {
  it('returns 503 when the root module registers a global guard', async () => {
    const ref = mcp.defineMcpOptions(() =>
      notes.notesMcpOptions(() => process.env.NOTES_MCP_API_ID ?? ''),
    )
    const errors = jest
      .spyOn(nest.Logger.prototype, 'error')
      .mockImplementation(() => undefined)
    @nest.Injectable()
    class AllowAllGuard {
      canActivate() {
        return true
      }
    }
    const guarded = createApp(ref, [
      { provide: nestCore.APP_GUARD, useClass: AllowAllGuard },
    ])
    await guarded.ready()
    grant('token-a')
    const response = await post(guarded, listTools, { token: 'token-a' })
    expect(response.status).toBe(503)
    expect(response.json.error.code).toBe(-31003)
    expect(JSON.stringify(errors.mock.calls)).toContain(
      'global-guard-not-supported-in-this-release',
    )
    errors.mockRestore()
  }, 60000)

  it('boots NestJS and returns 503 when the factory misses an env var', async () => {
    const errors = jest
      .spyOn(nest.Logger.prototype, 'error')
      .mockImplementation(() => undefined)
    const ref = mcp.defineMcpOptions(() =>
      notes.notesMcpOptions(() => {
        const value = process.env.NOTES_MCP_MISSING_API_ID
        if (!value) throw new Error('NOTES_MCP_MISSING_API_ID is not set')
        return value
      }),
    )
    const broken = createApp(ref)
    await expect(broken.ready()).resolves.toBeUndefined()
    const response = await post(broken, discover)
    expect(response.status).toBe(503)
    expect(response.json.error.code).toBe(-31003)
    errors.mockRestore()
  }, 60000)

  it('returns 503 when the wrapper and the module have different options', async () => {
    const errors = jest
      .spyOn(nest.Logger.prototype, 'error')
      .mockImplementation(() => undefined)
    const options = () =>
      notes.notesMcpOptions(() => process.env.NOTES_MCP_API_ID ?? '')
    const moduleRef = mcp.defineMcpOptions(options)
    const wrapperRef = mcp.defineMcpOptions(options)
    const inner = core.createHandler({ rootModule: rootModule(moduleRef) })
    const mismatched = mcp.createMcpHandler(
      wrapperRef,
      inner,
    ) as unknown as Handler & {
      ready(): Promise<void>
    }
    await mismatched.ready()
    grant('token-a')
    const response = await post(mismatched, listTools, { token: 'token-a' })
    expect(response.status).toBe(503)
    expect(response.json.error.code).toBe(-31003)
    expect(JSON.stringify(errors.mock.calls)).toContain('options-ref-mismatch')
    errors.mockRestore()
  }, 60000)
})
