import type { CommandService } from './command.service'

// Internal: not exported from the package index. A named strict publication
// writer is built by a factory, so it cannot be the application's CommandService
// subclass; it borrows the module's resolved instance for admission instead.
// The factory marks the writer unbound (null); the bootstrap guard binds the
// source once, before the publication port is activated. Binding is not a DI
// dependency, so a subclass that reaches the port does not form a cycle.
export const COMMAND_ADMISSION_SOURCE = Symbol('commandAdmissionSource')

export function markAdmissionSourceRequired(writer: CommandService): void {
  Object.defineProperty(writer, COMMAND_ADMISSION_SOURCE, {
    value: null,
    writable: false,
    configurable: true,
    enumerable: false,
  })
}

/**
 * Binds an unbound writer once. Every module's guard validates every
 * declaration, so a repeat with the same source succeeds; any other state fails.
 */
export function bindAdmissionSource(
  writer: CommandService,
  source: CommandService,
): boolean {
  const current = Object.getOwnPropertyDescriptor(
    writer,
    COMMAND_ADMISSION_SOURCE,
  )
  if (!current || writer === source) return false
  if (!current.configurable) return current.value === source
  if (current.value !== null) return false
  Object.defineProperty(writer, COMMAND_ADMISSION_SOURCE, {
    value: source,
    writable: false,
    configurable: false,
    enumerable: false,
  })
  return true
}
