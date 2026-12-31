// The part of `bytes` this package uses. The package ships no types.
declare module 'bytes' {
  /** Parses a size such as `100kb` to bytes; `null` when it is not a size. */
  export function parse(value: string | number): number | null
}
