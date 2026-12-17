import {
  ConditionalCheckFailedException,
  DynamoDBServiceException,
  ProvisionedThroughputExceededException,
} from '@aws-sdk/client-dynamodb'
import { Logger } from '@nestjs/common'

import { CommandEventHandler } from '../commands/command.event.handler'
import { DynamoDBExceptionFilter } from '../filters/dynamodb-exception.filter'
import { RequestLogger } from '../services/request-logger.service'
import { DiagnosticLogRecord } from './diagnostic-log.record'

const canary = 'synthetic-private-label-marker'

function diagnostics() {
  return { enabled: true, emit: jest.fn() }
}

describe('diagnostic labels', () => {
  afterEach(() => jest.restoreAllMocks())

  describe('application log messages', () => {
    it.each(['error', 'warn', 'log'] as const)(
      'records an application %s as application/log, not bootstrap',
      (level) => {
        const diag = diagnostics()
        const logger = new RequestLogger('App', {}, diag as any)
        logger[level](canary)
        expect(diag.emit).toHaveBeenCalledWith(level, {
          component: 'application',
          operation: 'log',
          outcome: 'unknown',
        })
        expect(JSON.stringify(diag.emit.mock.calls)).not.toContain(canary)
      },
    )

    it('accepts the application/log label as a valid record', () => {
      const record = DiagnosticLogRecord.create({
        component: 'application',
        operation: 'log',
        outcome: 'unknown',
      } as any)
      expect(DiagnosticLogRecord.read(record)).toEqual({
        component: 'application',
        operation: 'log',
        outcome: 'unknown',
      })
    })

    it('still passes framework records through unchanged', () => {
      const diag = diagnostics()
      const logger = new RequestLogger('App', {}, diag as any)
      logger.log(
        DiagnosticLogRecord.create({
          component: 'bootstrap',
          operation: 'initialize',
          outcome: 'completed',
        }),
      )
      expect(diag.emit).toHaveBeenCalledWith('log', {
        component: 'bootstrap',
        operation: 'initialize',
        outcome: 'completed',
      })
    })
  })

  describe('DynamoDB exception filter', () => {
    function run(exception: DynamoDBServiceException, method?: unknown) {
      const diag = diagnostics()
      const response = { status: jest.fn().mockReturnThis(), json: jest.fn() }
      const host = {
        switchToHttp: () => ({
          getResponse: () => response,
          getRequest: () => (method === undefined ? {} : { method }),
        }),
      }
      const filter = Reflect.construct(DynamoDBExceptionFilter, [{}, diag])
      filter.catch(exception, host)
      return { diag, response }
    }
    const opts = { message: canary, $metadata: {} }
    const server = () =>
      new DynamoDBServiceException({
        ...opts,
        name: 'Synthetic',
        $fault: 'server',
      })

    it.each(['GET', 'HEAD'])('records a %s failure as a read', (method) => {
      const { diag } = run(server(), method)
      expect(diag.emit).toHaveBeenCalledWith('error', {
        component: 'store',
        operation: 'read',
        outcome: 'failed',
        errorCategory: 'unexpected',
      })
    })

    it.each(['POST', 'PUT', 'PATCH', 'DELETE', undefined])(
      'records a %s failure as a write',
      (method) => {
        const { diag } = run(server(), method)
        expect(diag.emit.mock.calls[0][1]).toMatchObject({
          operation: 'write',
        })
      },
    )

    it('classifies throttling as dependency-unavailable', () => {
      const { diag, response } = run(
        new ProvisionedThroughputExceededException(opts),
        'GET',
      )
      expect(diag.emit.mock.calls[0][1]).toMatchObject({
        errorCategory: 'dependency-unavailable',
      })
      expect(response.status).toHaveBeenCalledWith(500)
    })

    it('keeps version conflicts as 409', () => {
      const { diag, response } = run(
        new ConditionalCheckFailedException(opts),
        'PUT',
      )
      expect(diag.emit.mock.calls[0][1]).toMatchObject({
        operation: 'write',
        errorCategory: 'version-conflict',
      })
      expect(response.status).toHaveBeenCalledWith(409)
    })

    it('does not trust a request method getter', () => {
      const getter = jest.fn(() => {
        throw new Error(canary)
      })
      const request = Object.defineProperty({}, 'method', { get: getter })
      const diag = diagnostics()
      const response = { status: jest.fn().mockReturnThis(), json: jest.fn() }
      const host = {
        switchToHttp: () => ({
          getResponse: () => response,
          getRequest: () => request,
        }),
      }
      const filter = Reflect.construct(DynamoDBExceptionFilter, [{}, diag])
      filter.catch(server(), host)
      expect(getter).not.toHaveBeenCalled()
      expect(diag.emit.mock.calls[0][1]).toMatchObject({ operation: 'write' })
      expect(response.status).toHaveBeenCalledWith(500)
    })
  })

  describe('workflow alarm delivery', () => {
    function handler(publish: jest.Mock, privacy?: { publish: jest.Mock }) {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {})
      jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {})
      const diag = diagnostics()
      const instance = new (CommandEventHandler as any)(
        { tableName: 'fixture' },
        {},
        {},
        {},
        {},
        { publish },
        { get: () => 'synthetic-topic' },
        {},
        diag,
        privacy && { enabled: true, publish: privacy.publish },
      )
      return { instance, diag }
    }
    const event = {
      commandKey: { pk: 'TENANT#' + canary, sk: 'CONFIG#' + canary },
      context: { Execution: { Id: canary } },
    }
    const records = (diag: { emit: jest.Mock }) =>
      diag.emit.mock.calls.map(([level, record]) => [level, record.outcome])

    // One error-level record per alarm, so LOG_LEVEL=error still shows it.
    it('records a delivered alarm once as completed', async () => {
      const { instance, diag } = handler(jest.fn().mockResolvedValue({}))
      await instance.publishAlarmSafely(event, canary)
      expect(records(diag)).toEqual([['error', 'completed']])
      expect(JSON.stringify(diag.emit.mock.calls)).not.toContain(canary)
    })

    it('records an undelivered alarm once as failed', async () => {
      const { instance, diag } = handler(
        jest.fn().mockRejectedValue(new Error(canary)),
      )
      await instance.publishAlarmSafely(event, canary)
      expect(records(diag)).toEqual([['error', 'failed']])
      expect(JSON.stringify(diag.emit.mock.calls)).not.toContain(canary)
    })

    it.each([
      ['completed', jest.fn().mockResolvedValue(undefined)],
      ['failed', jest.fn().mockRejectedValue(new Error(canary))],
    ] as const)(
      'records a privacy-mode alarm as %s too',
      async (outcome, publish) => {
        const sns = jest.fn()
        const { instance, diag } = handler(sns, { publish })
        await instance.publishAlarmSafely(event, canary, 'step-failed')
        expect(publish).toHaveBeenCalledWith('step-failed')
        expect(sns).not.toHaveBeenCalled()
        expect(records(diag)).toEqual([['error', outcome]])
      },
    )
  })
})
