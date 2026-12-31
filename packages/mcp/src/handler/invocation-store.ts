import { AsyncLocalStorage } from 'node:async_hooks'

import type { McpOptionsRef } from '../options/define-mcp-options'

/** Per-invocation state that the wrapper passes to the module inside NestJS */
export interface McpInvocation {
  /** Set only by the wrapper, after its ingress checks passed */
  readonly fromMcpApi: true
  /** The options reference the wrapper was created with */
  readonly ref: McpOptionsRef
  readonly requestId: string
  /** Epoch milliseconds after which no further step starts */
  readonly deadline: number
  /** Aborted when the deadline passes */
  readonly signal: AbortSignal
}

export const invocationStore = new AsyncLocalStorage<McpInvocation>()
