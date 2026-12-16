import {
  ConditionalCheckFailedException,
  PutItemCommand,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { DynamoDbService } from './dynamodb.service'
import {
  STRICT_INLINE_ATTRIBUTE_BYTES,
  STRICT_INLINE_ITEM_BYTES,
} from './strict-inline-options'

/** Step Functions rejects state input or output above 256 KiB. */
const STEP_FUNCTIONS_PAYLOAD_BYTES = 256 * 1024

describe('strict inline DynamoDB boundary', () => {
  const services: DynamoDbService[] = []
  const marker = 'synthetic-sensitive-marker'
  const s3 = { getItem: jest.fn(), putItem: jest.fn() }
  const config = new ConfigService({
    NODE_ENV: 'test',
    APP_NAME: 'strict',
    DYNAMODB_REGION: 'ap-northeast-1',
    ATTRIBUTE_LIMIT_SIZE: 1,
  })
  function create(strict = true) {
    const service = new (DynamoDbService as any)(
      config,
      s3,
      strict ? { profile: 'strict-inline-v1' } : undefined,
    ) as DynamoDbService
    services.push(service)
    return service
  }
  afterEach(() => {
    for (const service of services.splice(0)) service.client.destroy()
    jest.restoreAllMocks()
    jest.clearAllMocks()
  })

  it('owns an explicit single-attempt client without affecting legacy instances', async () => {
    const strict = create(),
      legacy = create(false)
    expect((strict as any).isStrictInline).toBe(true)
    expect((legacy as any).isStrictInline).toBe(false)
    expect(strict.client).not.toBe(legacy.client)
    expect(await strict.client.config.maxAttempts()).toBe(1)
  })

  it('keeps lawful attributes inline regardless of the legacy S3 threshold', async () => {
    const service = create()
    const send = jest
      .spyOn(service.client, 'send')
      .mockResolvedValue({} as never)
    const item = { pk: 'p', sk: 's', attributes: { value: marker } }
    await service.putItem('table', item)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toBeInstanceOf(PutItemCommand)
    expect(
      (send.mock.calls[0][0] as PutItemCommand).input.Item.attributes.M.value.S,
    ).toBe(marker)
    expect(s3.putItem).not.toHaveBeenCalled()
  })

  it('accepts the exact attribute byte boundary and counts Unicode in UTF-8', async () => {
    const service = create()
    const send = jest
      .spyOn(service.client, 'send')
      .mockResolvedValue({} as never)
    const overhead = Buffer.byteLength(JSON.stringify({ value: '' }))
    const bytes = STRICT_INLINE_ATTRIBUTE_BYTES - overhead
    const value = '名'.repeat(Math.floor(bytes / 3)) + 'x'.repeat(bytes % 3)
    await service.putItem('table', { pk: 'p', sk: 's', attributes: { value } })
    expect(send).toHaveBeenCalledTimes(1)
    await expect(
      service.putItem('table', {
        pk: 'p',
        sk: 's',
        attributes: { value: value + 'x' },
      }),
    ).rejects.toThrow('Strict inline data operation rejected')
    expect(send).toHaveBeenCalledTimes(1)
    expect(s3.putItem).not.toHaveBeenCalled()
  })

  it('keeps the largest accepted item within the standard Step Functions input', async () => {
    const service = create()
    const send = jest
      .spyOn(service.client, 'send')
      .mockResolvedValue({} as never)
    // DynamoDB key limits (2048 / 1024 bytes) filled with characters that
    // JSON escapes to six bytes, which maximizes the stream record's Keys.
    const pk = '\u0001'.repeat(2048)
    const sk = '\u0001'.repeat(1022) + '@1'
    const overhead = Buffer.byteLength(JSON.stringify({ value: '' }))
    const value = 'x'.repeat(STRICT_INLINE_ATTRIBUTE_BYTES / 2 - overhead)
    // Grow a top-level field until the item budget rejects the next chunk.
    let name = 'x'
    let accepted: Record<string, unknown> | undefined
    for (;;) {
      const attempt = service
        .putItem('table', { pk, sk, name, attributes: { value } })
        .then(() => true)
        .catch(() => false)
      if (!(await attempt)) break
      accepted = (send.mock.calls.at(-1)[0] as PutItemCommand).input.Item
      name += 'x'.repeat(256)
    }
    expect(accepted).toBeDefined()
    // Shape of a DynamoDB stream record as forwarded by the data sync handler.
    const record = {
      eventID: 'e'.repeat(32),
      eventName: 'INSERT',
      eventVersion: '1.1',
      eventSource: 'aws:dynamodb',
      awsRegion: 'ap-northeast-1',
      dynamodb: {
        ApproximateCreationDateTime: 1700000000,
        Keys: { pk: { S: pk }, sk: { S: sk } },
        NewImage: accepted,
        SequenceNumber: '1'.repeat(40),
        SizeBytes: 999999,
        StreamViewType: 'NEW_IMAGE',
      },
      eventSourceARN:
        'arn:aws:dynamodb:ap-northeast-1:123456789012:table/' +
        't'.repeat(255) +
        '/stream/2024-01-01T00:00:00.000',
    }
    // The standard CDK task passes the record both as input and as
    // $$.Execution.Input inside the context object.
    const taskPayload = {
      input: record,
      context: {
        Execution: {
          Id: 'x'.repeat(512),
          Input: record,
          Name: 'x'.repeat(80),
          RoleArn: 'x'.repeat(256),
          StartTime: '2024-01-01T00:00:00.000Z',
        },
        State: {
          EnteredTime: '2024-01-01T00:00:00.000Z',
          Name: 'x'.repeat(80),
        },
        StateMachine: { Id: 'x'.repeat(256), Name: 'x'.repeat(80) },
        Task: { Token: 'x'.repeat(1024) },
      },
    }
    expect(
      Buffer.byteLength(JSON.stringify(taskPayload), 'utf8'),
    ).toBeLessThanOrEqual(STEP_FUNCTIONS_PAYLOAD_BYTES)
  })

  it('rejects integers beyond MAX_SAFE_INTEGER on write but still reads them', async () => {
    // The standard data sync projection cannot JSON-serialize bigint values.
    const service = create()
    const send = jest
      .spyOn(service.client, 'send')
      .mockResolvedValue({} as never)
    const big = BigInt(Number.MAX_SAFE_INTEGER) + 2n
    for (const attributes of [{ big }, { values: new Set([big]) }]) {
      await expect(
        service.putItem('table', { pk: 'p', sk: 's', attributes }),
      ).rejects.toThrow('Strict inline data operation rejected')
    }
    expect(send).not.toHaveBeenCalled()
    send.mockResolvedValueOnce({
      Item: {
        pk: { S: 'p' },
        sk: { S: 's' },
        attributes: { M: { big: { N: big.toString() } } },
      },
    } as never)
    await expect(
      service.getItem('table', { pk: 'p', sk: 's' }),
    ).resolves.toBeDefined()
  })

  it('rejects values the SDK cannot marshall as a non-retryable 400', async () => {
    const service = create()
    const send = jest
      .spyOn(service.client, 'send')
      .mockResolvedValue({} as never)
    await expect(
      service.putItem('table', {
        pk: 'p',
        sk: 's',
        attributes: { members: new Set() },
      }),
    ).rejects.toThrow('Strict inline data operation rejected')
    expect(send).not.toHaveBeenCalled()
  })

  it('applies the item budget to writes only, so grown rows stay readable', async () => {
    // Processing metadata (status, taskToken) may be added after publication.
    const service = create()
    jest.spyOn(service.client, 'send').mockResolvedValue({
      Item: {
        pk: { S: 'p' },
        sk: { S: 's' },
        name: { S: 'x'.repeat(STRICT_INLINE_ITEM_BYTES) },
        attributes: { M: { value: { S: 'small' } } },
      },
    } as never)
    await expect(
      service.getItem('table', { pk: 'p', sk: 's' }),
    ).resolves.toMatchObject({ attributes: { value: 'small' } })
  })

  it('rejects invalid or partial profile settings before constructing a client', () => {
    for (const value of [
      null,
      {},
      { profile: 'unknown' },
      { profile: 'strict-inline-v1', extra: true },
    ]) {
      expect(() => new (DynamoDbService as any)(config, s3, value)).toThrow(
        'Invalid strict inline profile',
      )
    }
  })

  it.each(['small', 'x'.repeat(150 * 1024)])(
    'rejects an unsupported prototype map key before writing',
    async (value) => {
      const service = create()
      const send = jest
        .spyOn(service.client, 'send')
        .mockResolvedValue({} as never)
      const attributes = JSON.parse(
        JSON.stringify({ value }).replace('"value"', '"__proto__"'),
      )
      let rejected = false
      try {
        await service.putItem('table', { pk: 'p', sk: 's', attributes })
      } catch (error) {
        rejected =
          error instanceof Error &&
          error.message === 'Strict inline data operation rejected'
      }
      expect(rejected).toBe(true)
      expect(send).not.toHaveBeenCalled()
    },
  )

  it('rejects a native prototype map before unmarshalling it', async () => {
    const service = create()
    const attributes = JSON.parse('{"__proto__":{"M":{"value":{"S":"small"}}}}')
    jest.spyOn(service.client, 'send').mockResolvedValue({
      Item: { pk: { S: 'p' }, sk: { S: 's' }, attributes: { M: attributes } },
    } as never)
    await expect(
      service.getItem('table', { pk: 'p', sk: 's' }),
    ).rejects.toThrow('Strict inline data operation rejected')
  })

  it('counts every string set member against the attribute budget', async () => {
    const service = create()
    const send = jest
      .spyOn(service.client, 'send')
      .mockResolvedValue({} as never)
    let rejected = false
    try {
      await service.putItem('table', {
        pk: 'p',
        sk: 's',
        attributes: { values: new Set(['x'.repeat(150 * 1024)]) },
      })
    } catch (error) {
      rejected =
        error instanceof Error &&
        error.message === 'Strict inline data operation rejected'
    }
    expect(rejected).toBe(true)
    expect(send).not.toHaveBeenCalled()
  })

  it('rejects oversized native string sets on reads', async () => {
    const service = create()
    jest.spyOn(service.client, 'send').mockResolvedValue({
      Item: {
        pk: { S: 'p' },
        sk: { S: 's' },
        attributes: { M: { values: { SS: ['x'.repeat(150 * 1024)] } } },
      },
    } as never)
    let rejected = false
    try {
      await service.getItem('table', { pk: 'p', sk: 's' })
    } catch (error) {
      rejected =
        error instanceof Error &&
        error.message === 'Strict inline data operation rejected'
    }
    expect(rejected).toBe(true)
  })

  it.each([
    ['put', (d: DynamoDbService) => d.putItem('table', { pk: 'p', sk: 's' })],
    [
      'update',
      (d: DynamoDbService) =>
        d.updateItem('table', { pk: 'p', sk: 's' }, { set: { name: 'value' } }),
    ],
    [
      'delete',
      (d: DynamoDbService) => d.deleteItem('table', { pk: 'p', sk: 's' }),
    ],
    ['query', (d: DynamoDbService) => d.listItemsByPk('table', 'p')],
    ['scan', (d: DynamoDbService) => d.listAllItems('table')],
    [
      'admission',
      (d: DynamoDbService) =>
        d.putItemWithConditions('table', { pk: 'p', sk: 's' }, undefined, [
          {
            TableName: 'control',
            Key: { pk: { S: 'p' } },
            ConditionExpression: 'attribute_exists(pk)',
          },
        ]),
    ],
  ])('scrubs SDK error values from %s', async (_name, operation) => {
    const service = create()
    jest
      .spyOn(service.client as any, 'send')
      .mockRejectedValue(Object.assign(new Error(marker), { payload: marker }))
    let error: any
    try {
      await (operation as (d: DynamoDbService) => Promise<any>)(service)
    } catch (e) {
      error = e
    }
    expect(error.message).toBe('Strict inline data operation unavailable')
    expect(error.cause).toBeUndefined()
    expect(JSON.stringify(error)).not.toContain(marker)
  })

  it.each([
    { attributes: 's3://bucket/key' },
    { attributes: { value: 'x'.repeat(STRICT_INLINE_ATTRIBUTE_BYTES) } },
    { attributes: {}, name: 'x'.repeat(300 * 1024) },
  ])(
    'rejects unsupported inline payload before DynamoDB or S3 writes',
    async (extra) => {
      const service = create()
      const send = jest
        .spyOn(service.client, 'send')
        .mockResolvedValue({} as never)
      await expect(
        service.putItem('table', { pk: 'p', sk: 's', ...extra }),
      ).rejects.toThrow('Strict inline data operation rejected')
      expect(send).not.toHaveBeenCalled()
      expect(s3.putItem).not.toHaveBeenCalled()
    },
  )

  it('rejects S3 references on reads before S3 access', async () => {
    const service = create()
    jest.spyOn(service.client, 'send').mockResolvedValue({
      Item: {
        pk: { S: 'p' },
        sk: { S: 's' },
        attributes: { S: 's3://bucket/key' },
      },
    } as never)
    await expect(
      service.getItem('table', { pk: 'p', sk: 's' }),
    ).rejects.toThrow('Strict inline data operation rejected')
    expect(s3.getItem).not.toHaveBeenCalled()
  })

  it('never gives update values or expressions to the logger', async () => {
    const service = create()
    const log = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => undefined)
    jest
      .spyOn(service.client, 'send')
      .mockResolvedValue({ Attributes: {} } as never)
    await service.updateItem(
      'table',
      { pk: marker, sk: marker },
      { set: { attributes: { value: marker } } },
    )
    expect(JSON.stringify(log.mock.calls)).not.toContain(marker)
    expect(s3.putItem).not.toHaveBeenCalled()
  })

  it('scrubs a native TTL update failure and reports a missing row as false', async () => {
    const service = create()
    const raw = new Error(marker)
    Object.assign(raw, { cause: marker, $metadata: { requestId: marker } })
    const send = jest
      .spyOn(service.client as any, 'send')
      .mockRejectedValue(raw)
    const error: any = await service
      .updateTtlAttribute('table', { pk: 'p', sk: 's' }, 1)
      .catch((e) => e)
    expect(error).not.toBe(raw)
    expect(error.message).toBe('Strict inline data operation unavailable')
    expect(JSON.stringify(error)).not.toContain(marker)
    expect(error.cause).toBeUndefined()
    send.mockRejectedValue(
      new ConditionalCheckFailedException({
        message: marker,
        $metadata: { requestId: marker },
      }),
    )
    await expect(
      service.updateTtlAttribute('table', { pk: 'p', sk: 's' }, 1),
    ).resolves.toBe(false)
  })

  it('scrubs native failures while retaining only fixed conditional classification', async () => {
    const service = create()
    const raw = new Error(marker)
    Object.assign(raw, { cause: marker, $metadata: { requestId: marker } })
    const send = jest
      .spyOn(service.client as any, 'send')
      .mockRejectedValue(raw)
    let error: any
    try {
      await service.getItem('table', { pk: 'p', sk: 's' })
    } catch (e) {
      error = e
    }
    expect(error).not.toBe(raw)
    expect(error.message).toBe('Strict inline data operation unavailable')
    expect(JSON.stringify(error)).not.toContain(marker)
    expect(error.cause).toBeUndefined()
    send.mockRejectedValue(
      new ConditionalCheckFailedException({
        message: marker,
        $metadata: { requestId: marker },
      }),
    )
    await expect(
      service.putItem('table', { pk: 'p', sk: 's' }),
    ).rejects.toMatchObject({
      name: 'ConditionalCheckFailedException',
      message: 'The conditional request failed',
    })
  })

  it('keeps native transaction admission rejection free of raw cause and key logs', async () => {
    const service = create()
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined)
    jest.spyOn(service.client as any, 'send').mockRejectedValue(
      new TransactionCanceledException({
        message: marker,
        $metadata: { requestId: marker },
        CancellationReasons: [
          { Code: 'None' },
          { Code: 'ConditionalCheckFailed', Message: marker },
        ],
      }),
    )
    let error: any
    try {
      await service.putItemWithConditions(
        'table',
        { pk: marker, sk: marker },
        undefined,
        [
          {
            TableName: 'control',
            Key: { pk: { S: 'p' } },
            ConditionExpression: 'attribute_exists(pk)',
          },
        ],
      )
    } catch (e) {
      error = e
    }
    expect(error.message).toBe('Command admission rejected')
    expect(error.cause).toBeUndefined()
    expect(JSON.stringify(error)).not.toContain(marker)
    expect(JSON.stringify(warn.mock.calls)).not.toContain(marker)
  })

  it('destroys only its owned strict client once at shutdown', () => {
    const service = create(),
      legacy = create(false)
    const strictDestroy = jest.spyOn(service.client, 'destroy')
    const legacyDestroy = jest.spyOn(legacy.client, 'destroy')
    ;(service as any).onModuleDestroy()
    ;(service as any).onModuleDestroy()
    expect(strictDestroy).toHaveBeenCalledTimes(1)
    expect(legacyDestroy).not.toHaveBeenCalled()
  })
})
