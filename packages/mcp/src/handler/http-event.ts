import * as zlib from 'node:zlib'

import { parse as parseBytes } from 'bytes'
import { pathToRegexp } from 'path-to-regexp'

export type HttpEventKind = 'rest' | 'v2' | 'alb'

export interface HttpEventInfo {
  kind: HttpEventKind
  apiId: string | undefined
  path: string
  /** When API Gateway received the request, in epoch milliseconds */
  receivedAt: number | undefined
}

const isObject = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object'

/** Recognizes API Gateway REST proxy, HTTP API v2.0 and ALB events. */
export function readHttpEvent(event: unknown): HttpEventInfo | null {
  if (!isObject(event) || !isObject(event.requestContext)) return null
  const context = event.requestContext
  if (isObject(context.elb))
    return {
      kind: 'alb',
      apiId: undefined,
      path: typeof event.path === 'string' ? event.path : '',
      receivedAt: undefined,
    }
  if (event.version === '2.0' && isObject(context.http))
    return {
      kind: 'v2',
      apiId: typeof context.apiId === 'string' ? context.apiId : undefined,
      path: typeof event.rawPath === 'string' ? event.rawPath : '',
      receivedAt:
        typeof context.timeEpoch === 'number' ? context.timeEpoch : undefined,
    }
  if (typeof event.httpMethod === 'string')
    return {
      kind: 'rest',
      apiId: typeof context.apiId === 'string' ? context.apiId : undefined,
      path: typeof event.path === 'string' ? event.path : '',
      receivedAt:
        typeof context.requestTimeEpoch === 'number'
          ? context.requestTimeEpoch
          : undefined,
    }
  return null
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Matches request paths against the MCP route. */
export interface McpRouteMatcher {
  /**
   * Whether a path could reach the MCP route through NestJS, ignoring case,
   * empty segments and percent-encoding.
   */
  broadlyMatches(path: string): boolean
  /** Whether a path is exactly the MCP route as defined, without variants. */
  exactlyMatches(path: string): boolean
}

export function createRouteMatcher(routePath: string): McpRouteMatcher {
  const segments = routePath.split('/').filter((segment) => segment !== '')
  const broad = new RegExp(
    '^' +
      segments
        .map((segment) =>
          segment.startsWith(':')
            ? '[^/]+'
            : escapeRegExp(segment.toLowerCase()),
        )
        .join('/') +
      '$',
  )
  const { regexp: exact } = pathToRegexp('/' + segments.join('/'), {
    sensitive: true,
    trailing: false,
  })
  return {
    broadlyMatches(path) {
      // Test both the raw and the decoded segments: NestJS matches the raw
      // path, and an encoded slash inside a segment must not hide the route.
      const normalize = (decode: boolean) =>
        path
          .split('/')
          .map((segment) => (decode ? safeDecode(segment) : segment))
          .filter((segment) => segment !== '')
          .join('/')
          .toLowerCase()
      return broad.test(normalize(false)) || broad.test(normalize(true))
    },
    exactlyMatches(path) {
      return exact.test(path)
    },
  }
}

/**
 * The result of reading a JSON request body as core's `express.json()` would.
 * `pass` leaves the body to core: it is not JSON, or core rejects it without
 * parsing it (too large, or an encoding it cannot decode).
 * `unsupported-charset` is a charset other than UTF-8, which the pipeline
 * rejects; core would decode and parse it first.
 */
export type JsonBodyCheck =
  | 'pass'
  | 'ok'
  | 'invalid-json'
  | 'not-a-container'
  | 'unsupported-charset'

/**
 * Reads a header as the core adapter (`@codegenie/serverless-express`) and
 * Node hand it to Express. `name` is in lower case.
 */
function header(
  event: Record<string, any>,
  kind: HttpEventKind,
  name: string,
): string | undefined {
  let found: unknown
  if (kind !== 'v2' && event.multiValueHeaders) {
    // REST and ALB: multiValueHeaders win over headers. Each list is joined
    // with ',', and the last of keys that differ only in case wins.
    if (!isObject(event.multiValueHeaders)) return undefined
    for (const [key, value] of Object.entries(event.multiValueHeaders))
      if (key.toLowerCase() === name)
        found = Array.isArray(value) ? value.join(',') : value
    return typeof found === 'string' ? found : undefined
  }
  if (!isObject(event.headers)) return undefined
  const values: unknown[] = []
  for (const [key, value] of Object.entries(event.headers))
    if (key.toLowerCase() === name) values.push(value)
  if (values.length === 0) return undefined
  if (kind === 'v2') {
    // The adapter lower-cases the keys, so the last one wins.
    found = values[values.length - 1]
    return typeof found === 'string' ? found : undefined
  }
  // REST and ALB headers reach Node as they are. Node keeps the first
  // Content-Type and joins repeated other headers with ', '.
  const strings = values.filter((value) => typeof value === 'string')
  if (strings.length !== values.length) return undefined
  return name === 'content-type' ? strings[0] : strings.join(', ')
}

type Decompress = (
  buffer: Buffer,
  options: { maxOutputLength: number },
) => Buffer

/**
 * The decoders of core's body parser, which rejects any other encoding. It
 * decodes zstd when Node can (22.15 and later); the type definitions in use
 * do not declare it yet.
 */
const zstdDecompressSync = (zlib as unknown as Record<string, unknown>)
  .zstdDecompressSync
const DECOMPRESS = new Map<string, Decompress>([
  ['deflate', zlib.inflateSync],
  ['gzip', zlib.gunzipSync],
  ['br', zlib.brotliDecompressSync],
  ...(typeof zstdDecompressSync === 'function'
    ? [['zstd', zstdDecompressSync as Decompress] as const]
    : []),
])

/**
 * Core's request body size limit, read as core reads it in `bootstrap.ts`.
 * `null` when the setting is not a size; core then fails to start.
 */
export function requestBodyLimit(): number | null {
  return parseBytes(process.env.REQUEST_BODY_SIZE_LIMIT || '100kb')
}

/** Whether every `charset` parameter of a media type is UTF-8, as the pipeline requires. */
function onlyUtf8Charset(parameters: string[]): boolean {
  return parameters.every((parameter) => {
    const [name, raw = ''] = parameter.split('=')
    if (name.trim().toLowerCase() !== 'charset') return true
    return raw.trim().replace(/^"|"$/g, '').toLowerCase() === 'utf-8'
  })
}

/**
 * Checks the body of a POST with a JSON media type before NestJS sees it.
 * Core parses such bodies with `express.json()`, which rejects invalid JSON
 * and, in strict mode, any top-level value that is not an object or array.
 * Its error never reaches the MCP controller and may quote the body, so the
 * wrapper answers instead. Like the parser, it decodes a compressed body
 * and never reads more than `limit` bytes of it.
 */
export function checkJsonBody(
  event: unknown,
  kind: HttpEventKind,
  limit: number | null,
): JsonBodyCheck {
  if (!isObject(event)) return 'pass'
  const method =
    kind === 'v2' ? event.requestContext?.http?.method : event.httpMethod
  if (typeof method !== 'string' || method.toUpperCase() !== 'POST')
    return 'pass'
  const [mediaType, ...parameters] = (
    header(event, kind, 'content-type') ?? ''
  ).split(';')
  if (mediaType.trim().toLowerCase() !== 'application/json') return 'pass'
  // The pipeline rejects any other charset, but only after core decoded
  // and parsed the body.
  if (!onlyUtf8Charset(parameters)) return 'unsupported-charset'
  if (limit === null) return 'pass'
  if (typeof event.body !== 'string' || event.body === '') return 'ok'
  const bodyEncoding = event.isBase64Encoded ? 'base64' : 'utf8'
  // Like the parser, the encoding is compared without trimming.
  // An empty header means identity, as in the parser.
  const encoding = (
    header(event, kind, 'content-encoding') || 'identity'
  ).toLowerCase()
  let raw: Buffer
  if (encoding === 'identity') {
    if (Buffer.byteLength(event.body, bodyEncoding) > limit) return 'pass'
    raw = Buffer.from(event.body, bodyEncoding)
  } else {
    const decompress = DECOMPRESS.get(encoding)
    if (!decompress) return 'pass'
    try {
      // One byte over the limit is enough to know the body is too large.
      raw = decompress(Buffer.from(event.body, bodyEncoding), {
        maxOutputLength: limit + 1,
      })
    } catch {
      // Corrupt, or larger than the limit: core rejects it without parsing.
      return 'pass'
    }
    if (raw.length > limit) return 'pass'
  }
  // Like the parser: drop a byte order mark; an empty body is `{}`, but
  // a body of only whitespace is invalid.
  const text = raw.toString('utf8').replace(/^\uFEFF/, '')
  if (text === '') return 'ok'
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return 'invalid-json'
  }
  return value !== null && typeof value === 'object' ? 'ok' : 'not-a-container'
}
