import { HttpException, Logger } from '@nestjs/common'

import { invocationStore } from './handler/invocation-store'
import { McpRouteGuard } from './mcp-route.guard'
import { defineMcpOptions } from './options/define-mcp-options'

const options = () => ({}) as any

function invocation(ref: unknown) {
  return {
    fromMcpApi: true as const,
    ref: ref as any,
    requestId: 'req-1',
    deadline: Date.now() + 1000,
    signal: new AbortController().signal,
  }
}

function statusOf(run: () => unknown): number {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(HttpException)
    return (error as HttpException).getStatus()
  }
  return 0
}

describe('McpRouteGuard', () => {
  let errors: jest.SpyInstance
  beforeEach(() => {
    errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined)
  })
  afterEach(() => jest.restoreAllMocks())

  it('allows a request the wrapper marked with the same options', () => {
    const ref = defineMcpOptions(options)
    const guard = new McpRouteGuard(ref)
    expect(
      invocationStore.run(invocation(ref), () => guard.canActivate()),
    ).toBe(true)
  })

  it('returns 500 for a request without the wrapper mark', () => {
    const guard = new McpRouteGuard(defineMcpOptions(options))
    expect(statusOf(() => guard.canActivate())).toBe(500)
  })

  it('returns 503 and logs options-ref-mismatch for different options', () => {
    const guard = new McpRouteGuard(defineMcpOptions(options))
    const other = defineMcpOptions(options)
    expect(
      statusOf(() =>
        invocationStore.run(invocation(other), () => guard.canActivate()),
      ),
    ).toBe(503)
    expect(JSON.stringify(errors.mock.calls)).toContain('options-ref-mismatch')
  })
})
