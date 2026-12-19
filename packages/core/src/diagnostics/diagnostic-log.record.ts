import { types } from 'util'

const components = [
  'application',
  'bootstrap',
  'event',
  'command',
  'projection',
  'store',
  'session',
  'ttl',
  'workflow',
  'notification',
  'queue',
  'authorization',
  'http',
] as const
const operations = [
  'initialize',
  'log',
  'receive',
  'dispatch',
  'publish',
  'read',
  'write',
  'synchronize',
  'resume',
  'validate',
  'notify',
  'cleanup',
] as const
const outcomes = [
  'started',
  'completed',
  'skipped',
  'rejected',
  'failed',
  'unknown',
] as const
const categories = [
  'invalid-input',
  'version-conflict',
  'admission-rejected',
  'task-consumed',
  'dependency-unavailable',
  'unexpected',
] as const

export interface DiagnosticLogMetadata {
  readonly component: (typeof components)[number]
  readonly operation: (typeof operations)[number]
  readonly outcome: (typeof outcomes)[number]
  readonly errorCategory?: (typeof categories)[number]
  readonly count?: number
}

const unknownMetadata: DiagnosticLogMetadata = Object.freeze({
  component: 'event',
  operation: 'dispatch',
  outcome: 'unknown',
  errorCategory: 'unexpected',
})

/** Private-field branding prevents forged records and inspection hooks. */
export class DiagnosticLogRecord {
  readonly #metadata: Readonly<DiagnosticLogMetadata>
  private constructor(metadata: DiagnosticLogMetadata) {
    this.#metadata = Object.freeze(metadata)
    Object.freeze(this)
  }

  static create(input: DiagnosticLogMetadata): DiagnosticLogRecord {
    try {
      if (!input || typeof input !== 'object' || types.isProxy(input))
        return new this(unknownMetadata)
      const keys = Reflect.ownKeys(input)
      if (
        keys.some(
          (key) =>
            typeof key !== 'string' ||
            ![
              'component',
              'operation',
              'outcome',
              'errorCategory',
              'count',
            ].includes(key),
        )
      )
        return new this(unknownMetadata)
      const values: Record<string, unknown> = Object.create(null)
      for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(input, key)
        if (!descriptor || !('value' in descriptor))
          return new this(unknownMetadata)
        values[key as string] = descriptor.value
      }
      if (
        !components.includes(values.component as any) ||
        !operations.includes(values.operation as any) ||
        !outcomes.includes(values.outcome as any) ||
        (values.errorCategory !== undefined &&
          !categories.includes(values.errorCategory as any)) ||
        (values.count !== undefined &&
          (!Number.isInteger(values.count) ||
            (values.count as number) < 0 ||
            (values.count as number) > 10000))
      )
        return new this(unknownMetadata)
      return new this({
        component: values.component as DiagnosticLogMetadata['component'],
        operation: values.operation as DiagnosticLogMetadata['operation'],
        outcome: values.outcome as DiagnosticLogMetadata['outcome'],
        ...(values.errorCategory === undefined
          ? {}
          : {
              errorCategory:
                values.errorCategory as DiagnosticLogMetadata['errorCategory'],
            }),
        ...(values.count === undefined
          ? {}
          : { count: values.count as number }),
      })
    } catch {
      return new this(unknownMetadata)
    }
  }

  static read(input: unknown): Readonly<DiagnosticLogMetadata> | undefined {
    if (typeof input === 'object' && input !== null && #metadata in input)
      return input.#metadata
    return undefined
  }
}
