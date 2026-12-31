/**
 * Returns a deeply frozen copy of plain data.
 *
 * Keys are defined as own properties, so a `__proto__` key from parsed JSON
 * stays a key instead of replacing the copy's prototype.
 */
export function deepFreezeCopy<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value))
    return Object.freeze(value.map((item) => deepFreezeCopy(item))) as T
  const copy: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value))
    Object.defineProperty(copy, key, {
      value: deepFreezeCopy(item),
      enumerable: true,
      writable: false,
      configurable: false,
    })
  return Object.freeze(copy) as T
}
