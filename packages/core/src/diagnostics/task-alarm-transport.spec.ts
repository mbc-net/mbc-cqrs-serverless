import { PublishCommand } from '@aws-sdk/client-sns'
import { ConfigService } from '@nestjs/config'

import { TaskDiagnosticAlarmPublisher } from '../interfaces'
import { SnsService } from '../queue/sns.service'
import { CoreAlarmPrivacyModule } from './core-alarm-privacy.module'
import { CoreAlarmPrivacyService } from './core-alarm-privacy.service'
import { CoreAlarmPrivacyPolicy } from './core-alarm-privacy-policy'

const alarmTopic = 'arn:aws:sns:us-east-1:123456789012:synthetic-alarm'
const mainTopic = 'arn:aws:sns:us-east-1:123456789012:synthetic-main'
const timestamp = '2026-11-29T00:00:00.000Z'
const reasons = [
  'task-queue-failed',
  'task-sfn-start-failed',
  'task-subtask-failed',
  'unknown',
]
function fixture(enabled = true) {
  const send = jest.fn().mockResolvedValue({ MessageId: 'synthetic' })
  const config = new ConfigService({
    SNS_ALARM_TOPIC_ARN: alarmTopic,
    SNS_TOPIC_ARN: mainTopic,
  })
  const sns = new SnsService({ getClient: () => ({ send }) } as any, config)
  const service = new CoreAlarmPrivacyService(
    new CoreAlarmPrivacyPolicy(enabled ? 'metadata-only-v1' : undefined),
    config,
    sns,
  )
  return { service, send, sns, config }
}
describe('Task alarm public port and final SNS transport', () => {
  beforeEach(() =>
    jest.spyOn(Date.prototype, 'toISOString').mockReturnValue(timestamp),
  )
  afterEach(() => jest.restoreAllMocks())
  it.each(reasons)(
    'sends exact Task metadata for reason %s',
    async (reason) => {
      const { service, send } = fixture()
      expect(typeof (service as any).publishTaskAlarm).toBe('function')
      await (service as any).publishTaskAlarm(reason)
      expect(send).toHaveBeenCalledTimes(1)
      const command = send.mock.calls[0][0]
      expect(command).toBeInstanceOf(PublishCommand)
      expect(command.input).toEqual({
        TopicArn: alarmTopic,
        MessageAttributes: {
          action: { DataType: 'String', StringValue: 'sfn-alarm' },
        },
        Message: JSON.stringify({
          action: 'sfn-alarm',
          schemaVersion: 1,
          component: 'task',
          reason,
          outcome: 'failed',
          count: 1,
          occurredAt: timestamp,
        }),
      })
    },
  )
  it('has a public narrow token aliased to the same private service provider', () => {
    const token = TaskDiagnosticAlarmPublisher
    expect(typeof token).toBe('function')
    const graph = CoreAlarmPrivacyModule.register(
      new CoreAlarmPrivacyPolicy('metadata-only-v1'),
    )
    expect(graph.providers).toContainEqual({
      provide: token,
      useExisting: CoreAlarmPrivacyService,
    })
    expect(graph.exports).toContain(token)
  })
  it('preserves the exact existing core body and activation', async () => {
    const { service, send } = fixture()
    await service.publish('step-failed')
    expect(send.mock.calls[0][0].input.Message).toBe(
      JSON.stringify({
        action: 'sfn-alarm',
        schemaVersion: 1,
        component: 'core-command',
        reason: 'step-failed',
        outcome: 'failed',
        count: 1,
        occurredAt: timestamp,
      }),
    )
  })
  it('does not enable or send Task alarms when the underlying root profile is disabled', async () => {
    const { service, send } = fixture(false)
    expect(typeof (service as any).publishTaskAlarm).toBe('function')
    await (service as any).publishTaskAlarm('task-queue-failed')
    expect(service.enabled).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })
  it('propagates the original SNS rejection without retries or conversion', async () => {
    const { service, send } = fixture()
    const rejection = new Error('synthetic-private-rejection')
    send.mockRejectedValue(rejection)
    expect(typeof (service as any).publishTaskAlarm).toBe('function')
    await expect(
      (service as any).publishTaskAlarm('task-queue-failed'),
    ).rejects.toBe(rejection)
    expect(send).toHaveBeenCalledTimes(1)
  })
  it.each([undefined, null, false, 'step-failed', 'synthetic-private-reason'])(
    'normalizes an unsupported Task reason %p to unknown',
    async (value) => {
      const { service, send } = fixture()
      await service.publishTaskAlarm(value as any)
      const body = JSON.parse(send.mock.calls[0][0].input.Message)
      expect(body.reason).toBe('unknown')
      expect(JSON.stringify(body)).not.toContain('synthetic-private-reason')
    },
  )
  it('does not evaluate unknown reason Proxy or serialization hooks', async () => {
    const { service, send } = fixture()
    const inspect = jest.fn(() => {
      throw new Error('synthetic-private-hook')
    })
    const unknown = new Proxy(
      {},
      { get: inspect, ownKeys: inspect, getOwnPropertyDescriptor: inspect },
    )
    await service.publishTaskAlarm(unknown as any)
    expect(inspect).not.toHaveBeenCalled()
    expect(JSON.parse(send.mock.calls[0][0].input.Message).reason).toBe(
      'unknown',
    )
  })
  it('uses the immutable topic snapshot and cannot flip its root mode', async () => {
    const { service, config, send } = fixture()
    config.set('SNS_ALARM_TOPIC_ARN', mainTopic)
    expect(Reflect.set(service, 'enabled', false)).toBe(false)
    await service.publishTaskAlarm('task-queue-failed')
    expect(send.mock.calls[0][0].input.TopicArn).toBe(alarmTopic)
  })
})
