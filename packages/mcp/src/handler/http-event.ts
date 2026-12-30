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
