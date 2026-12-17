import { PublishCommand } from '@aws-sdk/client-sns'
import { ConfigService } from '@nestjs/config'

import { CommandEventHandler } from '../commands/command.event.handler'
import { SnsService } from '../queue/sns.service'
import { CoreAlarmPrivacyService } from './core-alarm-privacy.service'
import { CoreAlarmPrivacyPolicy } from './core-alarm-privacy-policy'

const topic = 'arn:aws:sns:us-east-1:123456789012:synthetic-alarm'
const marker = 'synthetic-private-alarm-value'
const keys = [
  'action',
  'schemaVersion',
  'component',
  'reason',
  'outcome',
  'count',
  'occurredAt',
].sort()
const reasonValues = [
  'step-failed',
  'version-mismatch',
  'predecessor-read-failed',
  'next-command-read-failed',
  'self-resume-failed',
  'push-resume-failed',
  'unknown',
]
function consumeAlarm(value: Record<string, unknown>): string {
  if (
    value.schemaVersion !== 1 ||
    Object.keys(value).sort().join() !== keys.join() ||
    value.action !== 'sfn-alarm' ||
    value.component !== 'core-command' ||
    value.outcome !== 'failed' ||
    value.count !== 1 ||
    !reasonValues.includes(String(value.reason)) ||
    typeof value.occurredAt !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.occurredAt)
  )
    throw new Error('Unsupported alarm schema')
  return value.reason as string
}
function consumeKnownAlarm(
  value: Record<string, unknown>,
): 'legacy' | 'metadata-v1' {
  if (value.schemaVersion !== undefined) {
    consumeAlarm(value)
    return 'metadata-v1'
  }
  if (
    value.action === 'sfn-alarm' &&
    ['id', 'table', 'pk', 'sk', 'tenantCode'].every(
      (key) => typeof value[key] === 'string',
    ) &&
    value.content &&
    typeof value.content === 'object'
  )
    return 'legacy'
  throw new Error('Unsupported alarm schema')
}
function fixture(privateAlarm = true) {
  const send = jest.fn().mockResolvedValue({ MessageId: 'synthetic-id' })
  const sns = new SnsService(
    { getClient: () => ({ send }) } as any,
    new ConfigService({
      SNS_TOPIC_ARN: 'arn:aws:sns:us-east-1:123456789012:synthetic-main',
    }),
  )
  const alarm = new CoreAlarmPrivacyService(
    new CoreAlarmPrivacyPolicy(privateAlarm ? 'metadata-only-v1' : undefined),
    new ConfigService({
      SNS_ALARM_TOPIC_ARN: topic,
      SNS_TOPIC_ARN: 'arn:aws:sns:us-east-1:123456789012:synthetic-main',
    }),
    sns,
  )
  const handler = Reflect.construct(CommandEventHandler, [
    { tableName: marker },
    {},
    {},
    {},
    {},
    sns,
    new ConfigService({ SNS_ALARM_TOPIC_ARN: topic }),
    {},
    { enabled: true, emit: jest.fn() },
    privateAlarm ? alarm : undefined,
  ])
  return { handler, send, sns, alarm }
}
const event = {
  commandKey: { pk: `TENANT#${marker}`, sk: `CONFIG#${marker}@1` },
  context: { Execution: { Id: marker } },
}

describe('core alarm final SNS wire and explicit consumer boundary', () => {
  it('sends only the seven private fields through the actual SNS transport', async () => {
    const { handler, send } = fixture()
    await handler.publishAlarm(event, { stack: marker })
    expect(send).toHaveBeenCalledTimes(1)
    const command = send.mock.calls[0][0]
    expect(command).toBeInstanceOf(PublishCommand)
    expect(command.input.TopicArn).toBe(topic)
    expect(command.input.MessageAttributes).toEqual({
      action: { DataType: 'String', StringValue: 'sfn-alarm' },
    })
    const body = JSON.parse(command.input.Message)
    expect(Object.keys(body).sort()).toEqual(keys)
    expect(consumeAlarm(body)).toBe('unknown')
    expect(command.input.Message).not.toContain(marker)
  })
  it('does not read event or error serialization hooks for direct private alarms', async () => {
    const { handler, send } = fixture()
    const read = jest.fn(() => {
      throw new Error(marker)
    })
    const opaqueEvent = Object.defineProperties(
      {},
      {
        commandKey: { get: read },
        context: { get: read },
        stepStateName: { get: read },
      },
    )
    const opaqueError = { toJSON: read, toString: read }
    await expect(
      handler.publishAlarm(opaqueEvent, opaqueError),
    ).resolves.toBeUndefined()
    expect(read).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('keeps SNS rejection nonfatal with no second send', async () => {
    const { handler, send } = fixture()
    send.mockRejectedValue(new Error(marker))
    await expect(
      handler.publishAlarmSafely(event, marker),
    ).resolves.toBeUndefined()
    expect(send).toHaveBeenCalledTimes(1)
  })
  it.each(['command-status', 'task-status', 'task-execute'])(
    'keeps functional %s wire untouched',
    async (action) => {
      const { sns, send } = fixture()
      const payload = {
        action,
        id: marker,
        table: 'synthetic',
        pk: `TENANT#${marker}`,
        sk: marker,
        tenantCode: marker,
        content: { status: 'finish:FINISHED', secret: marker },
      }
      await sns.publish(payload)
      expect(send.mock.calls[0][0].input).toEqual({
        TopicArn: 'arn:aws:sns:us-east-1:123456789012:synthetic-main',
        MessageAttributes: {
          action: { DataType: 'String', StringValue: action },
        },
        Message: JSON.stringify(payload),
      })
    },
  )
  it.each([
    { action: 'sfn-alarm', schemaVersion: 2 },
    { action: 'sfn-alarm', id: marker, content: { errorMessage: marker } },
  ])('consumer fixture refuses unknown/legacy schema explicitly', (body) => {
    expect(() => consumeAlarm(body)).toThrow('Unsupported alarm schema')
  })
  it('identifies a valid legacy alarm separately from the new metadata schema', () => {
    const legacy = {
      action: 'sfn-alarm',
      id: marker,
      table: 'fixture',
      pk: marker,
      sk: marker,
      tenantCode: marker,
      content: { errorMessage: marker },
    }
    expect(consumeKnownAlarm(legacy)).toBe('legacy')
    const current = {
      action: 'sfn-alarm',
      schemaVersion: 1,
      component: 'core-command',
      reason: 'unknown',
      outcome: 'failed',
      count: 1,
      occurredAt: new Date().toISOString(),
    }
    expect(consumeKnownAlarm(current)).toBe('metadata-v1')
    expect(() => consumeKnownAlarm({ ...current, schemaVersion: 2 })).toThrow(
      'Unsupported alarm schema',
    )
  })

  it('keeps the exact legacy alarm bytes when only diagnostic logging is private', async () => {
    const { handler, send } = fixture(false)
    const details = { errorName: marker, cause: marker }
    await handler.publishAlarm(event, details)
    const legacy = {
      action: 'sfn-alarm',
      id: `${event.commandKey.pk}#${event.commandKey.sk}`,
      table: marker,
      pk: event.commandKey.pk,
      sk: event.commandKey.sk,
      tenantCode: marker,
      content: { errorMessage: details, sfnId: marker },
    }
    expect(send.mock.calls[0][0].input).toEqual({
      TopicArn: topic,
      MessageAttributes: {
        action: { DataType: 'String', StringValue: 'sfn-alarm' },
      },
      Message: JSON.stringify(legacy),
    })
    expect(
      consumeKnownAlarm(JSON.parse(send.mock.calls[0][0].input.Message)),
    ).toBe('legacy')
  })
  it.each(reasonValues)(
    'serializes real service reason %s through actual transport',
    async (reason) => {
      const { alarm, send } = fixture()
      await alarm.publish(reason as any)
      expect(send).toHaveBeenCalledTimes(1)
      const command = send.mock.calls[0][0]
      const body = JSON.parse(command.input.Message)
      expect(Object.keys(body).sort()).toEqual(keys)
      expect(consumeKnownAlarm(body)).toBe('metadata-v1')
      expect(body.reason).toBe(reason)
      expect(command.input.TopicArn).toBe(topic)
      expect(command.input.Message).not.toContain(marker)
    },
  )
  it('normalizes unknown direct service reason without reading hooks', async () => {
    const { alarm, send } = fixture()
    const read = jest.fn(() => {
      throw Error(marker)
    })
    await alarm.publish({ toString: read, toJSON: read } as any)
    expect(read).not.toHaveBeenCalled()
    expect(JSON.parse(send.mock.calls[0][0].input.Message).reason).toBe(
      'unknown',
    )
  })
})
