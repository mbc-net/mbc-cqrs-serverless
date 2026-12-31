/**
 * Contract tests for request handling step 4, run against the real SDK
 * classifier and schemas, so an SDK upgrade that changes a result fails here.
 */
import { checkMcpRequest, McpProtocolInput } from './check-request'
import { decodeHeaderValue } from './headers'

const PV = 'io.modelcontextprotocol/protocolVersion'
const meta = {
  [PV]: '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'test-client', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {},
}
const withoutKey = (key: string) => {
  const copy: Record<string, unknown> = { ...meta }
  delete copy[key]
  return copy
}
const metaWithoutVersion = withoutKey(PV)
const metaWithoutCapabilities = withoutKey(
  'io.modelcontextprotocol/clientCapabilities',
)

const b64 = (value: string) =>
  `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=`

const NO_VERSION = Symbol('no MCP-Protocol-Version')
function headers(
  method: string | undefined,
  name?: string,
  version: string | typeof NO_VERSION = '2026-07-28',
): Omit<McpProtocolInput, 'body'> {
  return {
    protocolVersionHeader: version === NO_VERSION ? undefined : version,
    mcpMethodHeader: method,
    mcpNameHeader: name,
  }
}
const list = (extra: Record<string, unknown> = {}) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/list',
  params: { _meta: meta },
  ...extra,
})
const call = (name: string, callMeta: Record<string, unknown> = meta) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name, arguments: {}, _meta: callMeta },
})
const initialize = (protocolVersion: string) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'test-client', version: '1' },
  },
})

type Expected = 'ok' | 202 | [status: number, code: number]

const cases: [string, Omit<McpProtocolInput, 'body'>, unknown, Expected][] = [
  // Accepted requests
  ['tools/list', headers('tools/list'), list(), 'ok'],
  [
    'server/discover',
    headers('server/discover'),
    {
      jsonrpc: '2.0',
      id: 'a',
      method: 'server/discover',
      params: { _meta: meta },
    },
    'ok',
  ],
  ['tools/call', headers('tools/call', 'search'), call('search'), 'ok'],
  [
    'Mcp-Name in the base64 form',
    headers('tools/call', b64('search')),
    call('search'),
    'ok',
  ],
  [
    'optional whitespace around a plain Mcp-Name',
    headers('tools/call', ' search\t'),
    call('search'),
    'ok',
  ],
  [
    'base64 Mcp-Name that keeps a leading space',
    headers('tools/call', b64(' search')),
    call(' search'),
    'ok',
  ],
  // Step 1: request object
  ['id null', headers('tools/list'), list({ id: null }), [400, -32600]],
  ['id 1.5', headers('tools/list'), list({ id: 1.5 }), [400, -32600]],
  [
    'wrong jsonrpc',
    headers('tools/list'),
    list({ jsonrpc: '1.0' }),
    [400, -32600],
  ],
  ['empty batch', headers('tools/list'), [], [400, -32600]],
  [
    'batch without _meta',
    headers('tools/list'),
    [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }],
    [400, -32600],
  ],
  ['batch with an envelope', headers('tools/list'), [list()], [400, -32600]],
  [
    'posted response object',
    headers('tools/list'),
    { jsonrpc: '2.0', id: 1, result: {} },
    [400, -32600],
  ],
  [
    'posted error response',
    headers('tools/list'),
    { jsonrpc: '2.0', id: 1, error: { code: 1, message: 'x' } },
    [400, -32600],
  ],
  ['JSON string body', headers('tools/list'), 'x', [400, -32600]],
  // Step 2: headers
  [
    'missing MCP-Protocol-Version',
    headers('tools/list', undefined, NO_VERSION),
    list(),
    [400, -32020],
  ],
  [
    'unsupported protocol version',
    headers('tools/list', undefined, '2099-01-01'),
    list(),
    [400, -32022],
  ],
  ['missing Mcp-Method', headers(undefined), list(), [400, -32020]],
  [
    'Mcp-Method mismatch',
    headers('tools/call', 'search'),
    list(),
    [400, -32020],
  ],
  ['missing Mcp-Name', headers('tools/call'), call('search'), [400, -32020]],
  [
    'Mcp-Name mismatch',
    headers('tools/call', 'other'),
    call('search'),
    [400, -32020],
  ],
  [
    'Mcp-Name with an invalid sentinel',
    headers('tools/call', '=?base64?@@?='),
    call('search'),
    [400, -32020],
  ],
  [
    'base64 Mcp-Name with a space the body does not have',
    headers('tools/call', b64(' search')),
    call('search'),
    [400, -32020],
  ],
  [
    'body protocol version differs from the header',
    headers('tools/list'),
    list({ params: { _meta: { ...meta, [PV]: '2025-11-25' } } }),
    [400, -32020],
  ],
  [
    'version mismatch together with an invalid envelope',
    headers('tools/list'),
    list({
      params: { _meta: { ...metaWithoutCapabilities, [PV]: '2025-11-25' } },
    }),
    [400, -32020],
  ],
  [
    'Mcp-Method mismatch together with an invalid envelope',
    headers('tools/call', 'search'),
    list({ params: { _meta: metaWithoutCapabilities } }),
    [400, -32020],
  ],
  [
    'initialize without MCP-Protocol-Version',
    headers('initialize', undefined, NO_VERSION),
    initialize('2025-11-25'),
    [400, -32020],
  ],
  // Step 3: method
  [
    'initialize with 2026-07-28 headers',
    headers('initialize'),
    initialize('2026-07-28'),
    [404, -32601],
  ],
  [
    'unknown method before an invalid envelope',
    headers('foo/bar'),
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'foo/bar',
      params: { _meta: metaWithoutCapabilities },
    },
    [404, -32601],
  ],
  [
    'unknown method without params',
    headers('foo/bar'),
    { jsonrpc: '2.0', id: 1, method: 'foo/bar' },
    [404, -32601],
  ],
  [
    'supported request method without id',
    headers('tools/list'),
    { jsonrpc: '2.0', method: 'tools/list', params: { _meta: meta } },
    [400, -32600],
  ],
  [
    'defined client notification',
    headers('notifications/cancelled'),
    {
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 1 },
    },
    202,
  ],
  [
    'undefined notification',
    headers('notifications/foo'),
    { jsonrpc: '2.0', method: 'notifications/foo' },
    [404, -32601],
  ],
  [
    'request that uses a notification name',
    headers('notifications/cancelled'),
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'notifications/cancelled',
      params: { requestId: 1 },
    },
    [404, -32601],
  ],
  // Step 4: params
  [
    'body missing only the _meta protocol version',
    headers('tools/list'),
    list({ params: { _meta: metaWithoutVersion } }),
    [400, -32602],
  ],
  [
    '_meta protocol version that is not a string',
    headers('tools/list'),
    list({ params: { _meta: { ...meta, [PV]: 7 } } }),
    [400, -32602],
  ],
  [
    '_meta without client capabilities',
    headers('tools/list'),
    list({ params: { _meta: metaWithoutCapabilities } }),
    [400, -32602],
  ],
  [
    'no params',
    headers('tools/list'),
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    [400, -32602],
  ],
  [
    'tools/call without name',
    headers('tools/call', 'search'),
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { arguments: {}, _meta: meta },
    },
    [400, -32602],
  ],
]

describe('checkMcpRequest', () => {
  it.each(cases)('%s', (_label, input, body, expected) => {
    const result = checkMcpRequest({ ...input, body })
    if (expected === 'ok') {
      expect(result).toMatchObject({ kind: 'request' })
      return
    }
    expect(result.kind).toBe('response')
    if (result.kind !== 'response') return
    expect(result.classifier).toBeUndefined()
    if (expected === 202) {
      expect(result.response).toEqual({ status: 202 })
      return
    }
    const [status, code] = expected
    expect(result.response.status).toBe(status)
    expect(result.response.body).toMatchObject({
      jsonrpc: '2.0',
      error: { code },
    })
  })

  it('returns the request id, method and params of an accepted request', () => {
    const result = checkMcpRequest({
      ...headers('tools/call', 'search'),
      body: call('search'),
    })
    expect(result).toEqual({
      kind: 'request',
      id: 1,
      method: 'tools/call',
      params: { name: 'search', arguments: {}, _meta: meta },
    })
  })

  it('lists the supported versions for an unsupported version', () => {
    const result = checkMcpRequest({
      ...headers('tools/list', undefined, '2099-01-01'),
      body: list(),
    })
    expect(result).toMatchObject({
      response: {
        body: {
          id: 1,
          error: {
            code: -32022,
            data: { supported: ['2026-07-28'], requested: '2099-01-01' },
          },
        },
      },
    })
  })

  it('echoes a null id when the body has no usable id', () => {
    const result = checkMcpRequest({ ...headers('tools/list'), body: [] })
    expect(result).toMatchObject({ response: { body: { id: null } } })
  })
})

describe('decodeHeaderValue', () => {
  it.each([
    ['plain value', 'search', 'search'],
    ['optional whitespace on a plain value', ' \tsearch \t', 'search'],
    ['base64 value', b64('検索'), '検索'],
    ['optional whitespace around a sentinel', ` ${b64('a')}\t`, 'a'],
    ['whitespace inside a decoded value is kept', b64(' a '), ' a '],
    ['invalid base64', '=?base64?@@?=', undefined],
    [
      'invalid UTF-8',
      `=?base64?${Buffer.from([0xff]).toString('base64')}?=`,
      undefined,
    ],
    ['prefix only', '=?base64?', '=?base64?'],
  ])('%s', (_label, raw, expected) => {
    expect(decodeHeaderValue(raw)).toBe(expected)
  })
})
