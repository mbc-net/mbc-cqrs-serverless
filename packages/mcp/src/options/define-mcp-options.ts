import type { McpModuleOptions } from '../interfaces'
import { validateMcpOptions } from './validate-mcp-options'

const REF = Symbol('McpOptionsRef')

/**
 * Package-internal state of an options reference. Not exported from the
 * package entry point.
 */
export const MCP_REF_INTERNAL = Symbol('McpOptionsRefInternal')

export interface McpOptionsRefInternal {
  /** The rule that made the endpoint unavailable, or null */
  unavailableRule(): string | null
  /** Makes the endpoint unavailable (503). The first rule is kept. */
  markUnavailable(rule: string): void
}

/**
 * A lazily evaluated, validated set of MCP options. Pass the same reference to
 * `McpModule.register` and `createMcpHandler`.
 */
export interface McpOptionsRef {
  readonly [REF]: true
  /**
   * Evaluates and validates the options on the first call and returns the
   * same result, or throws the same error, on every call.
   */
  resolve(): McpModuleOptions
  readonly [MCP_REF_INTERNAL]: McpOptionsRefInternal
}

export function isMcpOptionsRef(value: unknown): value is McpOptionsRef {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as Record<symbol, unknown>)[REF] === true
  )
}

/**
 * Defines the MCP options once, for both `McpModule.register` and
 * `createMcpHandler`. The factory runs on first use, so it may read
 * environment variables that are set only at runtime. A factory or
 * validation error makes the endpoint answer 503 while the application still
 * starts.
 */
export function defineMcpOptions(
  factory: () => McpModuleOptions,
): McpOptionsRef {
  if (typeof factory !== 'function')
    throw new TypeError('defineMcpOptions expects a factory function')
  let state:
    | { ok: true; value: McpModuleOptions }
    | { ok: false; error: unknown }
    | undefined
  let unavailable: string | null = null
  return Object.freeze({
    [REF]: true as const,
    [MCP_REF_INTERNAL]: Object.freeze({
      unavailableRule: () => unavailable,
      markUnavailable: (rule: string) => {
        unavailable ??= rule
      },
    }),
    resolve() {
      if (!state) {
        try {
          state = { ok: true, value: validateMcpOptions(factory()) }
        } catch (error) {
          state = { ok: false, error }
        }
      }
      if (state.ok === false) throw state.error
      return state.value
    },
  })
}
