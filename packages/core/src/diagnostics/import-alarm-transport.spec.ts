import { PublishCommand } from '@aws-sdk/client-sns'
import { ConfigService } from '@nestjs/config'

import * as interfaces from '../interfaces'
import { SnsService } from '../queue/sns.service'
import { CoreAlarmPrivacyModule } from './core-alarm-privacy.module'
import { CoreAlarmPrivacyService } from './core-alarm-privacy.service'
import { CoreAlarmPrivacyPolicy } from './core-alarm-privacy-policy'

const alarmTopic = 'arn:aws:sns:us-east-1:123456789012:synthetic-alarm'
const mainTopic = 'arn:aws:sns:us-east-1:123456789012:synthetic-main'
const timestamp = '2026-11-29T00:00:00.000Z'
function fixture(enabled = true) {
  const send = jest.fn().mockResolvedValue({ MessageId: 'synthetic' })
  const config = new ConfigService({
    SNS_ALARM_TOPIC_ARN: alarmTopic,
    SNS_TOPIC_ARN: mainTopic,
  })
  const service = new CoreAlarmPrivacyService(
    new CoreAlarmPrivacyPolicy(enabled ? 'metadata-only-v1' : undefined),
    config,
    new SnsService({ getClient: () => ({ send }) } as any, config),
  )
  return { service, send }
}
async function publish(service: CoreAlarmPrivacyService, reason?: unknown) {
  expect(typeof (service as any).publishImportAlarm).toBe('function')
  return (service as any).publishImportAlarm(reason)
}
describe('Import alarm narrow port and actual SNS transport', () => {
  beforeEach(() =>
    jest.spyOn(Date.prototype, 'toISOString').mockReturnValue(timestamp),
  )
  afterEach(() => jest.restoreAllMocks())
  it.each(['import-single-failed', 'unknown'])(
    'sends exact seven-field Import wire for %s',
    async (reason) => {
      const { service, send } = fixture()
      await publish(service, reason)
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
          component: 'import',
          reason,
          outcome: 'failed',
          count: 1,
          occurredAt: timestamp,
        }),
      })
    },
  )
  it.each([
    undefined,
    null,
    false,
    'task-queue-failed',
    'synthetic-raw-reason',
  ])('maps unsupported reason %p to unknown', async (reason) => {
    const { service, send } = fixture()
    await publish(service, reason)
    expect(JSON.parse(send.mock.calls[0][0].input.Message).reason).toBe(
      'unknown',
    )
    expect(send.mock.calls[0][0].input.Message).not.toContain(
      'synthetic-raw-reason',
    )
  })
  it('does not inspect hostile hooks or properties', async () => {
    const trap = jest.fn(() => {
      throw new Error('synthetic-sensitive')
    })
    const hostile = new Proxy(
      {},
      { get: trap, ownKeys: trap, getOwnPropertyDescriptor: trap },
    )
    const { service, send } = fixture()
    await publish(service, hostile)
    expect(trap).not.toHaveBeenCalled()
    expect(JSON.parse(send.mock.calls[0][0].input.Message).reason).toBe(
      'unknown',
    )
  })
  it('propagates the exact SNS rejection in one attempt', async () => {
    const { service, send } = fixture()
    const rejection = new Error('synthetic-SNS-rejection')
    send.mockRejectedValue(rejection)
    await expect(publish(service, 'import-single-failed')).rejects.toBe(
      rejection,
    )
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('does not send when root policy is disabled', async () => {
    const { service, send } = fixture(false)
    await publish(service, 'import-single-failed')
    expect(service.enabled).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })
  it('exports an alias token for the same existing service', () => {
    const token = (interfaces as any).ImportDiagnosticAlarmPublisher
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
  it('keeps existing Task and core wire exact', async () => {
    const { service, send } = fixture()
    await service.publish('step-failed')
    await service.publishTaskAlarm('task-queue-failed')
    for (const [index, component, reason] of [
      [0, 'core-command', 'step-failed'],
      [1, 'task', 'task-queue-failed'],
    ] as const) {
      expect(send.mock.calls[index][0].input.Message).toBe(
        JSON.stringify({
          action: 'sfn-alarm',
          schemaVersion: 1,
          component,
          reason,
          outcome: 'failed',
          count: 1,
          occurredAt: timestamp,
        }),
      )
    }
  })
})
