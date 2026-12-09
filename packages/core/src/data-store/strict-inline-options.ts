/** Opt-in, domain-owned transport for explicit-version async publication. */
export interface StrictInlineOptions {
  profile: 'strict-inline-v1'
}

export const DYNAMODB_SAFETY_OPTIONS = Symbol('DYNAMODB_SAFETY_OPTIONS')
/**
 * Strict commands are never offloaded to S3, so the whole item travels inline
 * through the command stream into the data sync Step Functions execution. The
 * standard task carries the stream record twice (as input and inside
 * $$.Execution.Input), so the item budget (DynamoDB JSON) must stay well below
 * half of the 256 KiB Step Functions payload limit.
 *
 * Binary (B/BS) values round-trip through the strict datastore itself, but the
 * standard data sync projection receives them as Base64 strings from the
 * stream and does not restore the binary type.
 */
export const STRICT_INLINE_ATTRIBUTE_BYTES = 96 * 1024
export const STRICT_INLINE_ITEM_BYTES = 120 * 1024
/**
 * Read ceilings stay above the write budget: a published row may later gain
 * processing metadata (status, taskToken) and must remain readable so the
 * next explicit version can still be published.
 */
export const STRICT_INLINE_READ_ATTRIBUTE_BYTES = 128 * 1024
export const STRICT_INLINE_READ_ITEM_BYTES = 300 * 1024

export function validateStrictInlineOptions(value: unknown): void {
  if (value === undefined) return
  if (
    !value ||
    typeof value !== 'object' ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Reflect.ownKeys(value).length !== 1 ||
    Object.getOwnPropertyDescriptor(value, 'profile')?.value !==
      'strict-inline-v1'
  ) {
    throw new Error('Invalid strict inline profile')
  }
}
