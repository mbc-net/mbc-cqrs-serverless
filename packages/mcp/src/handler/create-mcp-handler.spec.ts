import * as zlib from 'node:zlib'
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib'

import { Logger } from '@nestjs/common'

import {
  defineMcpOptions,
  MCP_REF_INTERNAL,
} from '../options/define-mcp-options'
import { createMcpHandler } from './create-mcp-handler'
import { invocationStore } from './invocation-store'

class Provider {}
class Resolver {}

const options = (overrides: Record<string, unknown> = {}): any => ({
  path: 'api/:tenantCode/projects/:projectCode/mcp',
  allowedOrigins: [],
  allowedApiIds: ['mcp-api'],
  exposure: { type: 'local' as const },
  toolTimeoutMs: 1000,
  tools: [],
  audience: 'https://mcp.example.com',
  principalProvider: Provider,
  roleResolver: Resolver,
  requiredEndpointRoles: null,
  ...overrides,
})

function v2Event(
  path = '/api/T1/projects/P1/mcp',
  apiId = 'mcp-api',
  timeEpoch = Date.now(),
) {
  return {
    version: '2.0',
    rawPath: path,
    headers: {},
    requestContext: { apiId, http: { method: 'POST', path }, timeEpoch },
  }
}

function inner(
  call: (event: unknown) => Promise<unknown> = async () => ({
    statusCode: 200,
  }),
  ready: () => Promise<void> = async () => undefined,
) {
  const fn = jest.fn(call)
  return Object.assign(fn, { ready: jest.fn(ready) })
}

const context = { awsRequestId: 'req-1' } as any
const tick = () => new Promise((resolve) => setImmediate(resolve))

describe('createMcpHandler', () => {
  let errors: jest.SpyInstance
  let warnings: jest.SpyInstance
  beforeEach(() => {
    delete process.env.AWS_LAMBDA_RUNTIME_API
    process.env.LOG_LEVEL = 'info'
    errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined)
    warnings = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined)
  })
  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('marks MCP requests and passes them to the inner handler', async () => {
    const ref = defineMcpOptions(() => options())
    let seen: unknown
    const core = inner(async () => {
      seen = invocationStore.getStore()
      return { statusCode: 200 }
    })
    const handler = createMcpHandler(ref, core)
    await expect(handler(v2Event(), context)).resolves.toEqual({
      statusCode: 200,
    })
    expect(seen).toMatchObject({ fromMcpApi: true, ref, requestId: 'req-1' })
    expect(handler.ready).toBe(core.ready)
  })

  it('returns 404 for the MCP route from an API not in allowedApiIds', async () => {
    const core = inner()
    const handler = createMcpHandler(
      defineMcpOptions(() => options()),
      core,
    )
    const response = await handler(
      v2Event('/api/T1/projects/P1/mcp', 'rest-api'),
      context,
    )
    expect(response.statusCode).toBe(404)
    expect(core).not.toHaveBeenCalled()
  })

  it.each([
    '/API/T1/projects/P1/mcp',
    '/api/T1/projects/P1/mcp/',
    '/api//T1/projects/P1/mcp',
    '/api/T1/projects/P1/%6Dcp',
  ])('returns 404 for the variant %s, from any API', async (path) => {
    const core = inner()
    const handler = createMcpHandler(
      defineMcpOptions(() => options()),
      core,
    )
    expect((await handler(v2Event(path), context)).statusCode).toBe(404)
    expect((await handler(v2Event(path, 'rest-api'), context)).statusCode).toBe(
      404,
    )
    expect(core).not.toHaveBeenCalled()
  })

  it('passes other paths and non-HTTP events through without a mark', async () => {
    let seen: unknown = 'unset'
    const core = inner(async () => {
      seen = invocationStore.getStore()
      return 'ok'
    })
    const handler = createMcpHandler(
      defineMcpOptions(() => options()),
      core,
    )
    await expect(
      handler(v2Event('/api/health', 'rest-api'), context),
    ).resolves.toBe('ok')
    expect(seen).toBeUndefined()
    await expect(handler({ Records: [] }, context)).resolves.toBe('ok')
    expect(core).toHaveBeenCalledTimes(2)
  })

  it('returns 404 for any other path from the MCP API', async () => {
    const core = inner()
    const handler = createMcpHandler(
      defineMcpOptions(() => options()),
      core,
    )
    expect((await handler(v2Event('/api/health'), context)).statusCode).toBe(
      404,
    )
    expect(core).not.toHaveBeenCalled()
  })

  it('returns 500 with -32603 when the inner handler rejects in time', async () => {
    const core = inner(() => Promise.reject(new Error('synthetic-secret')))
    const handler = createMcpHandler(
      defineMcpOptions(() => options()),
      core,
    )
    const response = await handler(v2Event(), context)
    expect(response.statusCode).toBe(500)
    expect(JSON.parse(response.body).error.code).toBe(-32603)
    expect(JSON.stringify(errors.mock.calls)).not.toContain('synthetic-secret')
  })

  it('returns 504 without calling inner when the deadline passes during bootstrap', async () => {
    let finishBootstrap: () => void = () => undefined
    const core = inner(
      undefined,
      () => new Promise((resolve) => (finishBootstrap = resolve)),
    )
    const handler = createMcpHandler(
      defineMcpOptions(() => options()),
      core,
    )
    jest.useFakeTimers({ doNotFake: ['setImmediate'] })
    const pending = handler(v2Event(), context)
    await tick()
    jest.advanceTimersByTime(1000)
    const response = await pending
    expect(response.statusCode).toBe(504)
    expect(JSON.parse(response.body).error.code).toBe(-31004)
    finishBootstrap()
    await tick()
    expect(core).not.toHaveBeenCalled()
  })

  it('uses the API Gateway receive time for the deadline', async () => {
    const core = inner()
    const handler = createMcpHandler(
      defineMcpOptions(() => options()),
      core,
    )
    const response = await handler(
      v2Event('/api/T1/projects/P1/mcp', 'mcp-api', Date.now() - 1000),
      context,
    )
    expect(response.statusCode).toBe(504)
    expect(core).not.toHaveBeenCalled()
  })

  it('returns 503 when bootstrap fails', async () => {
    const core = inner(undefined, () => Promise.reject(new Error('boot')))
    const handler = createMcpHandler(
      defineMcpOptions(() => options()),
      core,
    )
    const response = await handler(v2Event(), context)
    expect(response.statusCode).toBe(503)
    expect(JSON.parse(response.body).error.code).toBe(-31003)
    expect(core).not.toHaveBeenCalled()
  })

  it('returns 503 when the endpoint was marked unavailable', async () => {
    const ref = defineMcpOptions(() => options())
    ref[MCP_REF_INTERNAL].markUnavailable(
      'global-guard-not-supported-in-this-release',
    )
    const core = inner()
    const response = await createMcpHandler(ref, core)(v2Event(), context)
    expect(response.statusCode).toBe(503)
    expect(core).not.toHaveBeenCalled()
  })

  it('returns 504 at the deadline, aborts the signal, and logs a late rejection', async () => {
    let signal: AbortSignal | undefined
    let rejectLate: (error: Error) => void = () => undefined
    const core = inner(
      () =>
        new Promise((_resolve, reject) => {
          signal = invocationStore.getStore()?.signal
          rejectLate = reject
        }),
    )
    const handler = createMcpHandler(
      defineMcpOptions(() => options()),
      core,
    )
    jest.useFakeTimers({ doNotFake: ['setImmediate'] })
    const pending = handler(v2Event(), context)
    await tick()
    jest.advanceTimersByTime(1000)
    const response = await pending
    expect(response.statusCode).toBe(504)
    expect(signal?.aborted).toBe(true)
    // A rejection after the deadline must not become unhandled: jest-circus
    // would fail this test if it did.
    rejectLate(new Error('late'))
    await tick()
    expect(JSON.stringify(errors.mock.calls)).toContain(
      'failed after the deadline',
    )
  })

  it('logs a late success as a warning', async () => {
    let resolveLate: (value: unknown) => void = () => undefined
    const core = inner(() => new Promise((resolve) => (resolveLate = resolve)))
    const handler = createMcpHandler(
      defineMcpOptions(() => options()),
      core,
    )
    jest.useFakeTimers({ doNotFake: ['setImmediate'] })
    const pending = handler(v2Event(), context)
    await tick()
    jest.advanceTimersByTime(1000)
    await pending
    resolveLate({ statusCode: 200 })
    await tick()
    expect(JSON.stringify(warnings.mock.calls)).toContain(
      'completed after the deadline',
    )
  })

  describe('JSON body', () => {
    const post = (
      body: string,
      headers: Record<string, string>,
      extra = {},
    ) => ({
      ...v2Event(),
      headers,
      body,
      ...extra,
    })
    const json = { 'content-type': 'application/json; charset=utf-8' }

    it.each([
      ['malformed JSON', post('{"jsonrpc":', json), -32700],
      ['a JSON string', post('"tools/list"', json), -32600],
      ['a JSON number', post('1', json), -32600],
      ['a body of only whitespace', post('  \n', json), -32700],
      [
        'base64-encoded malformed JSON',
        post(Buffer.from('{oops').toString('base64'), json, {
          isBase64Encoded: true,
        }),
        -32700,
      ],
    ])('answers %s without calling inner', async (_label, event, code) => {
      const core = inner()
      const handler = createMcpHandler(
        defineMcpOptions(() => options()),
        core,
      )
      const response = await handler(event, context)
      expect(response.statusCode).toBe(400)
      expect(JSON.parse(response.body)).toEqual({
        jsonrpc: '2.0',
        id: null,
        error: { code, message: expect.any(String) },
      })
      expect(response.body).not.toContain('oops')
      expect(core).not.toHaveBeenCalled()
    })

    it.each([
      ['a JSON object', post('{"jsonrpc":"2.0"}', json)],
      ['an empty body', post('', json)],
      ['JSON with a byte order mark', post('\uFEFF{"jsonrpc":"2.0"}', json)],
      [
        'a compressed body that does not decompress',
        post('compressed', { ...json, 'content-encoding': 'gzip' }),
      ],
      [
        'a compressed JSON object',
        post(
          gzipSync('{"jsonrpc":"2.0"}').toString('base64'),
          {
            ...json,
            'content-encoding': 'gzip',
          },
          { isBase64Encoded: true },
        ),
      ],
      [
        'an unsupported content encoding',
        post('{oops', { ...json, 'content-encoding': 'compress' }),
      ],
      ['another media type', post('{oops', { 'content-type': 'text/plain' })],
      [
        'a GET',
        {
          ...post('{oops', json),
          requestContext: {
            apiId: 'mcp-api',
            http: { method: 'GET', path: '/api/T1/projects/P1/mcp' },
            timeEpoch: Date.now(),
          },
        },
      ],
    ])('passes %s to inner', async (_label, event) => {
      const core = inner()
      const handler = createMcpHandler(
        defineMcpOptions(() => options()),
        core,
      )
      await handler(event, context)
      expect(core).toHaveBeenCalledTimes(1)
    })

    const call = async (event: unknown) => {
      const core = inner()
      const handler = createMcpHandler(
        defineMcpOptions(() => options()),
        core,
      )
      const response = await handler(event, context)
      return { response, core }
    }
    const expectParseError = ({ response, core }: any) => {
      expect(response.statusCode).toBe(400)
      expect(JSON.parse(response.body).error.code).toBe(-32700)
      expect(response.body).not.toContain('oops')
      expect(core).not.toHaveBeenCalled()
    }
    const restEvent = (extra: Record<string, unknown>) => ({
      httpMethod: 'POST',
      path: '/api/T1/projects/P1/mcp',
      requestContext: { apiId: 'mcp-api', requestTimeEpoch: Date.now() },
      body: '{oops',
      ...extra,
    })

    describe('headers, read as the core adapter reads them', () => {
      it('reads multiValueHeaders of a REST event', async () => {
        expectParseError(
          await call(
            restEvent({
              headers: null,
              multiValueHeaders: { 'Content-Type': ['application/json'] },
            }),
          ),
        )
      })

      it('prefers multiValueHeaders to headers in a REST or ALB event', async () => {
        expectParseError(
          await call(
            restEvent({
              headers: { 'content-type': 'text/plain' },
              multiValueHeaders: { 'content-type': ['application/json'] },
            }),
          ),
        )
        const { core } = await call(
          restEvent({
            headers: { 'content-type': 'application/json' },
            multiValueHeaders: { 'content-type': ['text/plain'] },
          }),
        )
        expect(core).toHaveBeenCalledTimes(1)
      })

      it('takes the first Content-Type of REST headers, as Node does', async () => {
        expectParseError(
          await call(
            restEvent({
              headers: {
                'Content-Type': 'application/json',
                'content-type': 'text/plain',
              },
            }),
          ),
        )
      })

      it('takes the last of v2 headers that differ only in case', async () => {
        const { core } = await call(
          post('{oops', {
            'Content-Type': 'application/json',
            'content-type': 'text/plain',
          }),
        )
        expect(core).toHaveBeenCalledTimes(1)
      })
    })

    it.each([
      ['gzip', gzipSync],
      ['deflate', deflateSync],
      ['br', brotliCompressSync],
    ])(
      'answers malformed JSON compressed with %s without calling inner',
      async (encoding, compress) => {
        expectParseError(
          await call(
            post(
              compress('{"jsonrpc":"2.0","oops').toString('base64'),
              { ...json, 'content-encoding': encoding },
              { isBase64Encoded: true },
            ),
          ),
        )
      },
    )

    // Node 22.15 and later can decode zstd; core's body parser then does too.
    const zstdCompressSync = (zlib as unknown as Record<string, unknown>)
      .zstdCompressSync as ((input: string) => Buffer) | undefined
    ;(zstdCompressSync ? it : it.skip)(
      'answers malformed JSON compressed with zstd without calling inner',
      async () => {
        expectParseError(
          await call(
            post(
              zstdCompressSync!('{"jsonrpc":"2.0","oops').toString('base64'),
              { ...json, 'content-encoding': 'zstd' },
              { isBase64Encoded: true },
            ),
          ),
        )
      },
    )

    it.each([
      ['utf-16le', Buffer.from('{oops', 'utf16le').toString('base64')],
      ['utf8', Buffer.from('{"jsonrpc":"2.0"}').toString('base64')],
    ])(
      'rejects charset=%s as the pipeline does, without calling inner',
      async (charset, body) => {
        const { response, core } = await call(
          post(
            body,
            { 'content-type': `application/json; charset=${charset}` },
            { isBase64Encoded: true },
          ),
        )
        expect(response.statusCode).toBe(400)
        expect(JSON.parse(response.body).error.code).toBe(-32600)
        expect(response.body).not.toContain('oops')
        expect(core).not.toHaveBeenCalled()
      },
    )

    it('reads an empty Content-Encoding as identity, as core does', async () => {
      expectParseError(
        await call(post('{oops', { ...json, 'content-encoding': '' })),
      )
    })

    describe('size limit', () => {
      afterEach(() => delete process.env.REQUEST_BODY_SIZE_LIMIT)

      it('leaves a body over the limit to core, without parsing it', async () => {
        const parse = jest.spyOn(JSON, 'parse')
        const big = JSON.stringify({ jsonrpc: '2.0', pad: 'x'.repeat(102400) })
        const { core } = await call(post(big, json))
        expect(core).toHaveBeenCalledTimes(1)
        expect(parse).not.toHaveBeenCalledWith(big)
      })

      it('uses REQUEST_BODY_SIZE_LIMIT as core does', async () => {
        process.env.REQUEST_BODY_SIZE_LIMIT = '10b'
        const { core } = await call(post('{"jsonrpc":"oops"', json))
        expect(core).toHaveBeenCalledTimes(1)
        process.env.REQUEST_BODY_SIZE_LIMIT = '17b'
        expectParseError(await call(post('{"jsonrpc":"oops"', json)))
      })

      it('stops decompressing at the limit and leaves the body to core', async () => {
        const { core } = await call(
          post(
            gzipSync('{"oops":"' + ' '.repeat(200000)).toString('base64'),
            { ...json, 'content-encoding': 'gzip' },
            { isBase64Encoded: true },
          ),
        )
        expect(core).toHaveBeenCalledTimes(1)
      })
    })

    it.each([
      ['malformed', '{oops'],
      ['valid', '{"jsonrpc":"2.0"}'],
    ])(
      'returns 504 without calling inner when the deadline passes while a %s body is checked',
      async (_label, body) => {
        const realNow = Date.now
        const realParse = JSON.parse
        jest.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
          const later = realNow() + 5000
          jest.spyOn(Date, 'now').mockImplementation(() => later)
          return realParse(text, reviver)
        })
        const { response, core } = await call(post(body, json))
        expect(response.statusCode).toBe(504)
        expect(core).not.toHaveBeenCalled()
      },
    )
  })

  it('treats a result that settles after the deadline as late, before the timer fires', async () => {
    let signal: AbortSignal | undefined
    const realNow = Date.now
    const core = inner(async () => {
      signal = invocationStore.getStore()?.signal
      // Synchronous work blocked the event loop past the deadline.
      const later = realNow() + 5000
      jest.spyOn(Date, 'now').mockImplementation(() => later)
      return { statusCode: 200 }
    })
    const handler = createMcpHandler(
      defineMcpOptions(() => options()),
      core,
    )
    const response = await handler(v2Event(), context)
    expect(response.statusCode).toBe(504)
    expect(signal?.aborted).toBe(true)
    expect(JSON.stringify(warnings.mock.calls)).toContain(
      'completed after the deadline',
    )
  })

  describe('configuration errors', () => {
    const broken = () =>
      defineMcpOptions(() => {
        throw new Error('MCP_API_ID is not set')
      })

    it.each([
      ['the MCP route', v2Event()],
      ['another path', v2Event('/api/health', 'rest-api')],
      ['another API', v2Event('/api/T1/projects/P1/mcp', 'rest-api')],
    ])(
      'returns 503 for every HTTP event, including %s',
      async (_label, event) => {
        const core = inner()
        const response = await createMcpHandler(broken(), core)(event, context)
        expect(response.statusCode).toBe(503)
        expect(core).not.toHaveBeenCalled()
      },
    )

    it('throws for a non-HTTP event', async () => {
      const core = inner()
      await expect(
        createMcpHandler(broken(), core)({ Records: [] }, context),
      ).rejects.toThrow('MCP configuration is invalid')
      expect(core).not.toHaveBeenCalled()
    })
  })

  it('rejects arguments that are not an options reference or a core handler', () => {
    expect(() => createMcpHandler({} as any, inner())).toThrow(TypeError)
    expect(() =>
      createMcpHandler(
        defineMcpOptions(() => options()),
        (async () => 1) as any,
      ),
    ).toThrow(TypeError)
  })
})
