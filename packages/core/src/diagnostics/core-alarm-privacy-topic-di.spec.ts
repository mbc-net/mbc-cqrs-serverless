import { PublishCommand } from '@aws-sdk/client-sns'
import { Global, Module } from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { Test } from '@nestjs/testing'

import { AppModule } from '../app.module'
import { CommandEventHandler } from '../commands/command.event.handler'
import { CommandModule } from '../commands/command.module'
import { DynamoDbService } from '../data-store/dynamodb.service'
import { S3Service } from '../data-store/s3.service'
import { SessionService } from '../data-store/session.service'
import { SnsService } from '../queue/sns.service'
import { StepFunctionService } from '../step-func/step-function.service'

@Module({})
class EmptyRoot {}
const topic = 'arn:aws:sns:us-east-1:123456789012:private-alarms'
const main = 'arn:aws:sns:us-east-1:123456789012:functional-notifications'
const invalid = 'Invalid core command alarm topic configuration'
function registration() {
  const root = AppModule.forRoot({
    rootModule: EmptyRoot,
    diagnosticLogPrivacy: 'metadata-only-v1',
    alarmMessagePrivacy: 'metadata-only-v1',
  } as any)
  const alarm = (root.imports as any[]).find(
    (entry) => entry?.module?.name === 'CoreAlarmPrivacyModule',
  )
  expect(alarm).toBeDefined()
  return alarm
}
async function graph(...values: [unknown?, boolean?]) {
  const value = values.length ? values[0] : topic
  const config = new ConfigService({
    SNS_ALARM_TOPIC_ARN: value,
    SNS_TOPIC_ARN: main,
  })
  const send = jest.fn().mockResolvedValue({ MessageId: 'synthetic' })
  const sns = new SnsService({ getClient: () => ({ send }) } as any, config)
  @Global()
  @Module({
    providers: [
      { provide: ConfigService, useValue: config },
      { provide: SnsService, useValue: sns },
      {
        provide: DynamoDbService,
        useValue: {
          isStrictInline: false,
          getTableName: (name: string, type: string) =>
            `test-fixture-${name}-${type}`,
        },
      },
      { provide: S3Service, useValue: {} },
      { provide: SessionService, useValue: {} },
      { provide: StepFunctionService, useValue: {} },
    ],
    exports: [
      ConfigService,
      SnsService,
      DynamoDbService,
      S3Service,
      SessionService,
      StepFunctionService,
    ],
  })
  class Shared {}
  const alarm = registration()
  const token = [
    ...(alarm.providers ?? []),
    ...(Reflect.getMetadata('providers', alarm.module) ?? []),
  ].find(
    (provider) =>
      typeof provider === 'function' &&
      provider.name === 'CoreAlarmPrivacyService',
  )
  expect(token).toBeDefined()
  let independent = 0,
    business = 0
  const pending = Test.createTestingModule({
    imports: [
      Shared,
      alarm,
      ...(values[1] ? [CommandModule.register({ tableName: 'fixture' })] : []),
    ],
    providers: [
      {
        provide: 'SyntheticIndependentStartup',
        useFactory: () => {
          independent++
          return {}
        },
      },
      {
        provide: 'SyntheticBusiness',
        inject: [token],
        useFactory: () => ({ execute: () => business++ }),
      },
    ],
  }).compile()
  return {
    pending,
    token,
    config,
    send,
    independent: () => independent,
    business: () => business,
  }
}

describe('alarm app-owned DI topic policy and final SNS wire', () => {
  beforeEach(() => {
    const environment = { ...process.env }
    delete environment.SNS_ALARM_TOPIC_ARN
    delete environment.SNS_TOPIC_ARN
    jest.replaceProperty(process, 'env', environment)
    jest
      .spyOn(ConfigModule, 'forRoot')
      .mockReturnValue({ module: ConfigModule } as any)
  })
  afterEach(() => jest.restoreAllMocks())
  it.each([
    undefined,
    '',
    '  ',
    7,
    'arn:aws:sqs:us-east-1:123456789012:alarm',
    'arn:aws:sns:us-east-1:123456789012:alarm.fifo',
    main,
  ])(
    'rejects invalid topic %p before alarm sends/business, without claiming zero unrelated initialization',
    async (value) => {
      const fixture = await graph(value)
      await expect(fixture.pending).rejects.toThrow(invalid)
      expect(fixture.send).not.toHaveBeenCalled()
      expect(fixture.business()).toBe(0)
      expect(fixture.independent()).toBe(1)
    },
  )
  it('snapshots the explicit topic and sends exactly the seven metadata fields using the actual SNS transport', async () => {
    const f = await graph()
    const app = await f.pending
    try {
      const service = app.get(f.token)
      expect(service.enabled).toBe(true)
      f.config.set('SNS_ALARM_TOPIC_ARN', main)
      await service.publish('step-failed')
      expect(f.send).toHaveBeenCalledTimes(1)
      const command = f.send.mock.calls[0][0]
      expect(command).toBeInstanceOf(PublishCommand)
      expect(command.input.TopicArn).toBe(topic)
      expect(command.input.MessageAttributes).toEqual({
        action: { DataType: 'String', StringValue: 'sfn-alarm' },
      })
      const body = JSON.parse(command.input.Message)
      expect(Object.keys(body).sort()).toEqual(
        [
          'action',
          'schemaVersion',
          'component',
          'reason',
          'outcome',
          'count',
          'occurredAt',
        ].sort(),
      )
      expect(body).toMatchObject({
        action: 'sfn-alarm',
        schemaVersion: 1,
        component: 'core-command',
        reason: 'step-failed',
        outcome: 'failed',
        count: 1,
      })
      expect(new Date(body.occurredAt).toISOString()).toBe(body.occurredAt)
    } finally {
      await app.close()
    }
  })
  it('does not inspect malformed reason objects and uses unknown without changing SNS rejection', async () => {
    const f = await graph()
    const app = await f.pending
    const hook = jest.fn(() => {
      throw new Error('synthetic-private-reason')
    })
    try {
      const service = app.get(f.token)
      await service.publish({
        toJSON: hook,
        toString: hook,
        [Symbol.toPrimitive]: hook,
      })
      expect(JSON.parse(f.send.mock.calls[0][0].input.Message).reason).toBe(
        'unknown',
      )
      expect(hook).not.toHaveBeenCalled()
      const failure = new Error('synthetic-private-sns-failure')
      f.send.mockRejectedValueOnce(failure)
      await expect(service.publish('step-failed')).rejects.toBe(failure)
    } finally {
      await app.close()
    }
  })
  it('propagates the app-owned service into the ordinary command handler and the same table alias', async () => {
    const f = await graph(topic, true)
    const app = await f.pending
    try {
      await app.init()
      const service = app.get(f.token)
      const handler = app.get(CommandEventHandler)
      expect(app.get('fixture_CommandEventHandler')).toBe(handler)
      expect((handler as any).coreAlarmPrivacy).toBe(service)
      expect(service.enabled).toBe(true)
      expect(f.send).not.toHaveBeenCalled()
    } finally {
      await app.close()
    }
  })
})
