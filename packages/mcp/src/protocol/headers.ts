const SENTINEL_PREFIX = '=?base64?'
const SENTINEL_SUFFIX = '?='
const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

/** Removes HTTP optional whitespace (SP and HTAB) from both ends. */
export function stripOptionalWhitespace(value: string): string {
  return value.replace(/^[ \t]+|[ \t]+$/g, '')
}

/**
 * Returns the value an MCP client meant to send in a header.
 *
 * Optional whitespace is removed from the raw value first. A value in the
 * `=?base64?…?=` form is then decoded as UTF-8; whitespace is never removed
 * from a decoded value. Any other value is used as sent. Returns `undefined`
 * for a sentinel that is not valid Base64 or not valid UTF-8.
 */
export function decodeHeaderValue(raw: string): string | undefined {
  const value = stripOptionalWhitespace(raw)
  if (
    value.length < SENTINEL_PREFIX.length + SENTINEL_SUFFIX.length ||
    !value.startsWith(SENTINEL_PREFIX) ||
    !value.endsWith(SENTINEL_SUFFIX)
  )
    return value
  const encoded = value.slice(SENTINEL_PREFIX.length, -SENTINEL_SUFFIX.length)
  if (!BASE64.test(encoded)) return undefined
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.from(encoded, 'base64'),
    )
  } catch {
    return undefined
  }
}
