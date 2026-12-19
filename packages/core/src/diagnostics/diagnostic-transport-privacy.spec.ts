import {
  TransactionCanceledException,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb'
import { SESv2Client } from '@aws-sdk/client-sesv2'
import { SendTaskSuccessCommand } from '@aws-sdk/client-sfn'
import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import fetch from 'node-fetch'

import { DynamoDbService } from '../data-store/dynamodb.service'
import { SessionService } from '../data-store/session.service'
import { AppSyncService } from '../notifications/appsync.service'
import { AppSyncEventsService } from '../notifications/appsync-events.service'
import { EmailService } from '../notifications/email.service'
import { NotificationEventHandler } from '../notifications/event/notification.event.handler'
import { SqsService } from '../queue/sqs.service'
import { StepFunctionService } from '../step-func/step-function.service'

jest.mock('node-fetch', () => ({ __esModule: true, default: jest.fn() }))

const canary = 'synthetic-transport-private-value'
const config = new ConfigService({
  NODE_ENV: canary,
  APP_NAME: canary,
  DYNAMODB_REGION: 'local',
  SFN_REGION: 'local',
  SES_REGION: 'local',
  RYW_SESSION_TTL_MINUTES: '5',
  APPSYNC_ENDPOINT: 'https://synthetic.invalid/graphql',
  APPSYNC_API_KEY: canary,
  APPSYNC_EVENTS_ENDPOINT: 'https://synthetic.invalid/event',
  NOTIFICATION_TRANSPORTS: 'appsync-graphql',
})
const notification = {
  id: canary,
  table: canary,
  pk: canary,
  sk: canary,
  tenantCode: canary,
  action: 'command-status',
  content: { value: canary },
} as any

/** Fake only the policy sink; real transport methods and wire builders are exercised. */
function diagnostics(enabled = true) {
  return { enabled, emit: jest.fn() }
}

describe('transport diagnostic privacy without wire changes', () => {
  let loggers: jest.SpyInstance[]
  beforeEach(() => {
    loggers = (
      ['log', 'debug', 'warn', 'error', 'verbose', 'fatal'] as const
    ).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    )
  })
  afterEach(() => jest.restoreAllMocks())

  function expectPrivate(diag: ReturnType<typeof diagnostics>) {
    expect(diag.emit).toHaveBeenCalled()
    expect(loggers.flatMap((spy) => spy.mock.calls)).toEqual([])
    expect(JSON.stringify(diag.emit.mock.calls)).not.toContain(canary)
    for (const [, record] of diag.emit.mock.calls) {
      expect(
        Object.keys(record).every((key) =>
          [
            'component',
            'operation',
            'outcome',
            'errorCategory',
            'count',
          ].includes(key),
        ),
      ).toBe(true)
    }
  }

  it('keeps Dynamo update wire and admission classification while excluding raw keys/values', async () => {
    const diag = diagnostics()
    const service = new (DynamoDbService as any)(
      config,
      {},
      undefined,
      diag,
    ) as DynamoDbService
    const send = jest
      .spyOn(service.client, 'send')
      .mockResolvedValue({} as never)
    try {
      await service.updateItem(
        canary,
        { pk: canary, sk: canary },
        { set: { value: canary } },
      )
      expect(send.mock.calls[0][0]).toBeInstanceOf(UpdateItemCommand)
      expect(
        JSON.stringify((send.mock.calls[0][0] as UpdateItemCommand).input),
      ).toContain(canary)
      const failure = new TransactionCanceledException({
        message: canary,
        $metadata: {},
        CancellationReasons: [
          { Code: 'None' },
          { Code: 'ConditionalCheckFailed', Message: canary },
        ],
      })
      const translated = (service as any).translateAdmissionFailure(failure, {
        pk: canary,
        sk: canary,
      })
      expect(translated.name).toBe('CommandAdmissionRejectedException')
      expect(translated.cause).toBe(failure)
      expectPrivate(diag)
    } finally {
      service.client.destroy()
    }
  })

  it('keeps session writes and nonfatal cleanup with no raw session/error diagnostic', async () => {
    const diag = diagnostics()
    const store = {
      isStrictInline: false,
      putItem: jest.fn().mockResolvedValue(undefined),
      deleteItem: jest.fn().mockRejectedValue(new Error(canary)),
    }
    const service = new (SessionService as any)(
      store,
      config,
      diag,
    ) as SessionService
    await service.put(canary, canary, canary, canary, 1)
    expect(store.putItem.mock.calls[0][1]).toMatchObject({
      pk: `${canary}#${canary}`,
      sk: `${canary}#${canary}`,
      version: 1,
    })
    await expect(
      service.delete(canary, canary, canary, canary),
    ).resolves.toBeUndefined()
    expect(store.deleteItem).toHaveBeenCalledTimes(1)
    expectPrivate(diag)
  })

  it('keeps workflow task token/output and original failure without logging either', async () => {
    const diag = diagnostics()
    const service = new (StepFunctionService as any)(
      config,
      diag,
    ) as StepFunctionService
    const send = jest
      .spyOn(service.client, 'send')
      .mockResolvedValue({} as never)
    const failure = Object.assign(new Error(canary), {
      name: 'TaskDoesNotExist',
    })
    try {
      await service.resumeExecution(canary, { value: canary })
      expect(send.mock.calls[0][0]).toBeInstanceOf(SendTaskSuccessCommand)
      expect((send.mock.calls[0][0] as SendTaskSuccessCommand).input).toEqual({
        taskToken: canary,
        output: JSON.stringify({ Payload: [[{ value: canary }]] }),
      })
      send.mockRejectedValueOnce(failure as never)
      await expect(service.resumeExecution(canary)).rejects.toBe(failure)
      expect(send).toHaveBeenCalledTimes(2)
      expectPrivate(diag)
    } finally {
      service.client.destroy()
    }
  })

  it('keeps GraphQL request and returned response while excluding raw response diagnostics', async () => {
    const diag = diagnostics()
    const response = { data: { sendMessage: notification } }
    ;(fetch as jest.MockedFunction<typeof fetch>).mockResolvedValue({
      json: async () => response,
    } as any)
    const service = new (AppSyncService as any)(config, diag) as AppSyncService
    expect(await service.sendMessage(notification)).toBe(response)
    expect(
      JSON.parse(
        (fetch as unknown as jest.Mock).mock.calls[
          (fetch as unknown as jest.Mock).mock.calls.length - 1
        ][1].body,
      ).variables.message,
    ).toBe(JSON.stringify(notification))
    expectPrivate(diag)
  })

  it('keeps AppSync Events channel/body and original HTTP failure', async () => {
    const diag = diagnostics()
    const service = new (AppSyncEventsService as any)(
      config,
      diag,
    ) as AppSyncEventsService
    ;(service as any).signer = { sign: jest.fn(async (request) => request) }
    ;(fetch as jest.MockedFunction<typeof fetch>).mockResolvedValue({
      ok: true,
    } as any)
    await service.sendMessage(notification)
    const body = JSON.parse(
      (fetch as unknown as jest.Mock).mock.calls[
        (fetch as unknown as jest.Mock).mock.calls.length - 1
      ][1].body,
    )
    expect(body.channel).toContain(canary)
    expect(body.events).toEqual([JSON.stringify(notification)])
    ;(fetch as jest.MockedFunction<typeof fetch>).mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => canary,
    } as any)
    await expect(service.sendMessage(notification)).rejects.toThrow(canary)
    expectPrivate(diag)
  })

  it('keeps SES destination/content and error propagation without recipient or stack logs', async () => {
    const diag = diagnostics()
    const send = jest
      .spyOn(SESv2Client.prototype, 'send')
      .mockResolvedValue({ MessageId: canary } as never)
    const service = new (EmailService as any)(config, diag) as EmailService
    const msg = {
      toAddrs: [canary],
      fromAddr: canary,
      subject: canary,
      body: canary,
    }
    await service.sendEmail(msg)
    expect((send.mock.calls[0][0] as any).input).toMatchObject({
      Destination: { ToAddresses: [canary] },
      Content: { Simple: { Subject: { Data: canary } } },
    })
    const failure = new Error(canary)
    send.mockRejectedValueOnce(failure as never)
    await expect(service.sendEmail(msg)).rejects.toBe(failure)
    expect(send).toHaveBeenCalledTimes(2)
    expectPrivate(diag)
  })

  it('keeps raw attachment MIME content while logging fixed metadata', async () => {
    const diag = diagnostics()
    const send = jest
      .spyOn(SESv2Client.prototype, 'send')
      .mockResolvedValue({ MessageId: canary } as never)
    const service = new (EmailService as any)(config, diag) as EmailService
    await service.sendEmail({
      toAddrs: [`${canary}@example.invalid`],
      fromAddr: 'synthetic@example.invalid',
      subject: canary,
      body: canary,
      attachments: [{ filename: 'synthetic.txt', content: canary }],
    } as any)
    const wire = (send.mock.calls[0][0] as any).input
    expect(wire.Destination.ToAddresses).toEqual([`${canary}@example.invalid`])
    expect(Buffer.from(wire.Content.Raw.Data).toString()).toContain(canary)
    expectPrivate(diag)
  })

  it.each(['native', 'offline'] as const)(
    'keeps %s inline template content and original SES failure',
    async (mode) => {
      const original = process.env.IS_OFFLINE
      if (mode === 'offline') process.env.IS_OFFLINE = 'true'
      else delete process.env.IS_OFFLINE
      const diag = diagnostics()
      const send = jest
        .spyOn(SESv2Client.prototype, 'send')
        .mockResolvedValue({ MessageId: canary } as never)
      const service = new (EmailService as any)(config, diag) as EmailService
      const msg = {
        toAddrs: [canary],
        configurationSetName: canary,
        template: { subject: '{{ value }}', html: '{{ value }}' },
        data: { value: canary },
      }
      try {
        await service.sendInlineTemplateEmail(msg)
        const wire = (send.mock.calls[0][0] as any).input
        expect(wire.ConfigurationSetName).toBe(canary)
        if (mode === 'offline')
          expect(wire.Content.Simple.Subject.Data).toBe(canary)
        else
          expect(JSON.parse(wire.Content.Template.TemplateData)).toEqual({
            value: canary,
          })
        const failure = new Error(canary)
        send.mockRejectedValueOnce(failure as never)
        await expect(service.sendInlineTemplateEmail(msg)).rejects.toBe(failure)
        expectPrivate(diag)
      } finally {
        if (original === undefined) delete process.env.IS_OFFLINE
        else process.env.IS_OFFLINE = original
      }
    },
  )

  it('retains endpoint and empty-recipient skip decisions without raw logger calls', async () => {
    const diag = diagnostics()
    const missing = new ConfigService({})
    await new (AppSyncService as any)(missing, diag).sendMessage(notification)
    await new (AppSyncEventsService as any)(missing, diag).sendMessage(
      notification,
    )
    await new (EmailService as any)(config, diag).sendInlineTemplateEmail({
      toAddrs: [],
    })
    expectPrivate(diag)
  })

  it('keeps notification dispatch and uses metadata for discovery and broadcast', async () => {
    const diag = diagnostics()
    const service = new (NotificationEventHandler as any)(
      {},
      { exploreNotificationTransports: () => ({ notificationTransports: [] }) },
      config,
      diag,
    ) as NotificationEventHandler
    service.onModuleInit()
    const sendMessage = jest.fn().mockResolvedValue(undefined)
    ;(service as any).transports.set(canary, { sendMessage })
    await service.execute({ body: JSON.stringify(notification) } as any)
    expect(sendMessage).toHaveBeenCalledWith(notification)
    expectPrivate(diag)
  })

  it('keeps SQS body/receipt handle and response while excluding diagnostic identifiers', async () => {
    const diag = diagnostics()
    const result = { MessageId: canary }
    const send = jest.fn().mockResolvedValue(result)
    const service = new (SqsService as any)(
      { getClient: () => ({ send }) },
      diag,
    ) as SqsService
    expect(await service.sendMessage(canary, canary)).toBe(result)
    expect(send.mock.calls[0][0].input).toMatchObject({
      QueueUrl: canary,
      MessageBody: canary,
    })
    await service.deleteMessage(canary, canary)
    expect(send.mock.calls[1][0].input).toMatchObject({
      QueueUrl: canary,
      ReceiptHandle: canary,
    })
    expectPrivate(diag)
  })

  it('retains legacy logging when the optional policy is disabled', async () => {
    const diag = diagnostics(false)
    const service = new (SqsService as any)(
      {
        getClient: () => ({
          send: jest.fn().mockResolvedValue({ MessageId: canary }),
        }),
      },
      diag,
    ) as SqsService
    await service.sendMessage(canary, canary)
    expect(diag.emit).not.toHaveBeenCalled()
    expect(
      loggers
        .flatMap((spy) => spy.mock.calls)
        .some((args) => JSON.stringify(args).includes(canary)),
    ).toBe(true)
  })
})
