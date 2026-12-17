import {
  ConditionalCheckFailedException,
  DynamoDBServiceException,
} from '@aws-sdk/client-dynamodb'
import { ConsoleLogger, Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { DiagnosticLogModule } from './diagnostic-log.module'
import { DiagnosticLogPolicy } from './diagnostic-log-policy'
import { DiagnosticLogService } from './diagnostic-log.service'
import { EventModule } from '../events/event.module'

import { DataSyncNewCommandEventHandler } from '../command-events/data-sync.new.event.handler'
import { DataSyncCommandSfnEventHandler } from '../command-events/data-sync.sfn.event.handler'
import { AppController } from '../app.controller'
import { EventController } from '../events/event.controller'
import { EventService } from '../events/event.services'
import { DynamoDBExceptionFilter } from '../filters/dynamodb-exception.filter'
import { EventSourceExceptionFilter } from '../filters/event-source-exception.filter'
import { RolesGuard } from '../guard/roles.guard'
import { EventSourceException } from '../exceptions'

const routes = [
  ['handleSnsEvent', 'transformSns'],
  ['handleSqsEvent', 'transformSqs'],
  ['handleDynamoDBEvent', 'transformDynamodbStream'],
  ['handleEventBridgeEvent', 'transformEventBridge'],
  ['handleStepFunctionsEvent', 'transformStepFunction'],
  ['handleS3Event', 'transformS3'],
] as const

describe('Core diagnostic ingress privacy', () => {
  const diagnostic = () => ({ enabled: true, emit: jest.fn() })
  let debug: jest.SpyInstance
  let error: jest.SpyInstance
  beforeEach(() => {
    debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation()
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation()
  })
  afterEach(() => jest.restoreAllMocks())

  it.each(routes)(
    '%s keeps dispatch and bypasses raw logging',
    async (method, transform) => {
      const diag = diagnostic()
      const bus = { execute: jest.fn().mockResolvedValue('ok') }
      const service = Reflect.construct(EventService, [bus, diag])
      const raw = { secret: 'SYNTHETIC_CANARY' }
      const converted = { type: 'synthetic' }
      service.eventFactory = {
        [transform]: jest.fn().mockResolvedValue([converted]),
      }
      await expect(service[method](raw)).resolves.toEqual(['ok'])
      expect(service.eventFactory[transform]).toHaveBeenCalledWith(raw)
      expect(bus.execute).toHaveBeenCalledWith(converted)
      expect(debug).not.toHaveBeenCalled()
      expect(diag.emit).toHaveBeenCalled()
      expect(JSON.stringify(diag.emit.mock.calls)).not.toContain(
        'SYNTHETIC_CANARY',
      )
    },
  )

  it.each(routes)('%s rejects with a fixed event exception', async (method) => {
    const diag = diagnostic()
    const original = new Error('SYNTHETIC_CANARY')
    const controller = Reflect.construct(EventController, [
      { [method]: jest.fn().mockRejectedValue(original) },
      diag,
    ])
    const result = await controller[method]({}).catch((e: Error) => e)
    expect(result).toBeInstanceOf(EventSourceException)
    expect(result.message).toBe('Event processing failed')
    expect(result.cause).toBeUndefined()
    expect(result.stack).not.toContain('SYNTHETIC_CANARY')
    expect(error).not.toHaveBeenCalled()
    expect(diag.emit).toHaveBeenCalled()
  })

  it('event filter avoids the global legacy logger and rethrows fixed failure', () => {
    const diag = diagnostic()
    const filter = Reflect.construct(EventSourceExceptionFilter, [diag])
    expect(() =>
      filter.catch(new EventSourceException(new Error('SYNTHETIC_CANARY')), {}),
    ).toThrow('Event processing failed')
    expect(error).not.toHaveBeenCalled()
    // EventController already emitted the failure before throwing; emitting
    // again here would double-count every dispatch failure.
    expect(diag.emit).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'Dynamo filter returns fixed response without static logging (conflict=%s)',
    (conflict) => {
      const diag = diagnostic()
      const response = { status: jest.fn().mockReturnThis(), json: jest.fn() }
      const host = { switchToHttp: () => ({ getResponse: () => response }) }
      const filter = Reflect.construct(DynamoDBExceptionFilter, [{}, diag])
      const opts = { message: 'SYNTHETIC_CANARY', $metadata: {} }
      const exception = conflict
        ? new ConditionalCheckFailedException(opts)
        : new DynamoDBServiceException({
            ...opts,
            name: 'Synthetic',
            $fault: 'server',
          })
      filter.catch(exception, host)
      expect(response.status).toHaveBeenCalledWith(conflict ? 409 : 500)
      expect(JSON.stringify(response.json.mock.calls)).not.toContain(
        'SYNTHETIC_CANARY',
      )
      expect(error).not.toHaveBeenCalled()
      expect(diag.emit).toHaveBeenCalled()
    },
  )

  it('AppController does not stringify invoke context in privacy mode', () => {
    const diag = diagnostic()
    const ctx = {
      toJSON: jest.fn(() => {
        throw new Error('SYNTHETIC_CANARY')
      }),
    }
    const controller = Reflect.construct(AppController, [
      { getHello: () => 'hello' },
      diag,
    ])
    expect(controller.getHello(ctx)).toBe('hello')
    expect(ctx.toJSON).not.toHaveBeenCalled()
    expect(debug).not.toHaveBeenCalled()
    expect(diag.emit).toHaveBeenCalled()
  })
  it('new command handler preserves SFN wire while suppressing event logs', async () => {
    const diag = diagnostic()
    const sfn = { startExecution: jest.fn().mockResolvedValue('execution') }
    const handler = Reflect.construct(DataSyncNewCommandEventHandler, [
      { get: () => 'synthetic-arn' },
      sfn,
      { getModuleName: () => 'synthetic' },
      diag,
    ])
    const event = {
      tableName: 'synthetic',
      dynamodb: { Keys: { pk: { S: 'pk' }, sk: { S: 'sk' } } },
      secret: 'SYNTHETIC_CANARY',
    }
    await expect(handler.execute(event)).resolves.toBe('execution')
    expect(sfn.startExecution.mock.calls[0][1]).toBe(event)
    expect(debug).not.toHaveBeenCalled()
    expect(diag.emit).toHaveBeenCalled()
  })

  it('SFN event handler preserves ordinary handler dispatch without raw logging', async () => {
    const diag = diagnostic()
    const target = { execute: jest.fn().mockResolvedValue('result') }
    const moduleRef = { get: jest.fn().mockReturnValue(target) }
    const handler = Reflect.construct(DataSyncCommandSfnEventHandler, [
      { getModuleName: () => 'synthetic' },
      moduleRef,
      diag,
    ])
    const event = { commandTableName: 'synthetic', secret: 'SYNTHETIC_CANARY' }
    await expect(handler.execute(event)).resolves.toBe('result')
    expect(target.execute).toHaveBeenCalledWith(event)
    expect(debug).not.toHaveBeenCalled()
    expect(diag.emit).toHaveBeenCalled()
  })

  it('legacy ingress retains its original logger and error message', async () => {
    const raw = { Records: [] }
    const bus = { execute: jest.fn() }
    const service = new EventService(bus as any)
    service.eventFactory = {
      transformSns: jest.fn().mockResolvedValue([]),
    } as any
    await service.handleSnsEvent(raw)
    expect(debug).toHaveBeenCalledWith('handleSnsEvent::', raw)
    const controller = new EventController({
      handleSnsEvent: jest.fn().mockRejectedValue(new Error('legacy-message')),
    } as any)
    await expect(controller.handleSnsEvent(raw)).rejects.toThrow(
      'legacy-message',
    )
    expect(error).toHaveBeenCalled()
  })
  it.each([
    ['catchUniqueConstraint', 409],
    ['catchValueTooLong', 400],
    ['catchNotFound', 404],
  ])('Dynamo helper %s keeps status and hides error', (method, status) => {
    const diag = diagnostic()
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() }
    const exception = new DynamoDBServiceException({
      name: 'Synthetic',
      $fault: 'client',
      $metadata: {},
      message: 'SYNTHETIC_CANARY',
    })
    const stringify = jest.fn(() => {
      throw new Error('must not stringify')
    })
    Object.defineProperty(exception, 'toString', { value: stringify })
    const filter = Reflect.construct(DynamoDBExceptionFilter, [{}, diag])
    filter[method](exception, response)
    expect(response.status).toHaveBeenCalledWith(status)
    expect(JSON.stringify(response.json.mock.calls)).not.toContain(
      'SYNTHETIC_CANARY',
    )
    expect(stringify).not.toHaveBeenCalled()
  })

  it('role resolver failure remains a failure without diagnostic error contents', async () => {
    const diag = diagnostic()
    const original = new Error('SYNTHETIC_CANARY')
    const resolver = { resolveRoles: jest.fn().mockRejectedValue(original) }
    const guard = Reflect.construct(RolesGuard, [
      {},
      { get: () => resolver },
      diag,
    ])
    guard.getAuthorizerClaims = () => ({})
    const context = {
      event: {
        requestContext: {
          authorizer: { jwt: { claims: { 'custom:tenant': 'synthetic' } } },
        },
      },
    }
    await expect(guard.resolveGroupRoles(context, ['group'])).rejects.toBe(
      original,
    )
    expect(error).not.toHaveBeenCalled()
    expect(diag.emit).toHaveBeenCalled()
    expect(JSON.stringify(diag.emit.mock.calls)).not.toContain(
      'SYNTHETIC_CANARY',
    )
  })
  it('real EventModule injects privacy into ingress and class filter after global logger replacement', async () => {
    const module = await Test.createTestingModule({
      imports: [
        DiagnosticLogModule.register(
          new DiagnosticLogPolicy('metadata-only-v1'),
        ),
        EventModule,
      ],
    }).compile()
    const consoleError = jest.spyOn(console, 'error').mockImplementation()
    const consoleDebug = jest.spyOn(console, 'debug').mockImplementation()
    try {
      const sink = module.get(DiagnosticLogService)
      const emitted = jest.spyOn(sink, 'emit')
      const service = module.get(EventService)
      service.eventFactory = {
        transformSns: jest
          .fn()
          .mockRejectedValue(new Error('SYNTHETIC_CANARY')),
      } as any
      const legacyGlobal = {
        log: jest.fn(),
        error: jest.fn(),
        warn: jest.fn(),
        debug: jest.fn(),
        verbose: jest.fn(),
        fatal: jest.fn(),
      }
      Logger.overrideLogger(legacyGlobal)
      const exception = await module
        .get(EventController)
        .handleSnsEvent({ Records: [] })
        .catch((e) => e)
      expect(exception.message).toBe('Event processing failed')
      expect(() =>
        module.get(EventSourceExceptionFilter).catch(exception, {} as any),
      ).toThrow('Event processing failed')
      expect(emitted).toHaveBeenCalledTimes(2)
      expect(legacyGlobal.error).not.toHaveBeenCalled()
      expect(legacyGlobal.debug).not.toHaveBeenCalled()
      expect(
        JSON.stringify([
          ...consoleError.mock.calls,
          ...consoleDebug.mock.calls,
        ]),
      ).not.toContain('SYNTHETIC_CANARY')
    } finally {
      Logger.overrideLogger(new ConsoleLogger())
      await module.close()
    }
  })
})
