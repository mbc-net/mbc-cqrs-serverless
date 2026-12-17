import {
  ConditionalCheckFailedException,
  DynamoDBServiceException,
} from '@aws-sdk/client-dynamodb'
import {
  ArgumentsHost,
  Catch,
  HttpStatus,
  Logger,
  Optional,
} from '@nestjs/common'
import { HttpServer } from '@nestjs/common'
import { BaseExceptionFilter } from '@nestjs/core'
import { Response } from 'express'

import { DiagnosticLogService } from '../diagnostics/diagnostic-log.service'

/** Service-side failures that mean DynamoDB is unavailable, not a bug here. */
const unavailableErrors = new Set([
  'ProvisionedThroughputExceededException',
  'RequestLimitExceeded',
  'ThrottlingException',
  'InternalServerError',
  'ServiceUnavailable',
])

/** Reads an own data property only, so no getter on the value runs. */
function ownDataString(value: unknown, key: string): string | undefined {
  try {
    if (value === null || typeof value !== 'object') return undefined
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    return descriptor &&
      'value' in descriptor &&
      typeof descriptor.value === 'string'
      ? descriptor.value
      : undefined
  } catch {
    return undefined
  }
}

function exceptionName(exception: unknown): string | undefined {
  return ownDataString(exception, 'name')
}

/**
 * The filter does not know which store call failed, so GET and HEAD requests
 * are recorded as reads and everything else as writes.
 */
function requestOperation(host: ArgumentsHost): 'read' | 'write' {
  try {
    const method = ownDataString(host.switchToHttp().getRequest(), 'method')
    return method === 'GET' || method === 'HEAD' ? 'read' : 'write'
  } catch {
    return 'write'
  }
}

@Catch(DynamoDBServiceException)
export class DynamoDBExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger(DynamoDBExceptionFilter.name)

  // Both parameters must stay optional so the filter can still be applied by
  // class (@UseFilters / APP_FILTER useClass) without a provider for either.
  constructor(
    @Optional() httpAdapter?: HttpServer,
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
  ) {
    super(httpAdapter)
  }

  private safeResponse(response: Response, status: number) {
    return response
      .status(status)
      .json({ statusCode: status, message: 'Database operation failed' })
  }

  catch(
    exception: DynamoDBServiceException,
    host: ArgumentsHost,
  ): Response | void {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('error', {
        component: 'store',
        operation: requestOperation(host),
        outcome: 'failed',
        errorCategory:
          exception instanceof ConditionalCheckFailedException
            ? 'version-conflict'
            : unavailableErrors.has(exceptionName(exception))
              ? 'dependency-unavailable'
              : 'unexpected',
      })
      const response = host.switchToHttp().getResponse<Response>()
      return this.safeResponse(
        response,
        exception instanceof ConditionalCheckFailedException
          ? HttpStatus.CONFLICT
          : HttpStatus.INTERNAL_SERVER_ERROR,
      )
    }
    this.logger.error(exception)
    const ctx = host.switchToHttp()
    const response = ctx.getResponse<Response>()

    if (exception instanceof ConditionalCheckFailedException) {
      return this.catchUniqueConstraint(exception, response)
    }

    this.unhandledException(exception, host)
  }

  catchUniqueConstraint(
    exception: ConditionalCheckFailedException,
    response: Response,
  ) {
    if (this.diagnosticLog?.enabled === true) {
      return this.safeResponse(response, HttpStatus.CONFLICT)
    }
    const status = HttpStatus.CONFLICT
    response.status(status).json({
      statusCode: status,
      message: this.cleanUpException(exception),
    })
  }

  catchValueTooLong(exception: DynamoDBServiceException, response: Response) {
    if (this.diagnosticLog?.enabled === true) {
      return this.safeResponse(response, HttpStatus.BAD_REQUEST)
    }
    const status = HttpStatus.BAD_REQUEST
    response.status(status).json({
      statusCode: status,
      message: this.cleanUpException(exception),
    })
  }

  catchNotFound(exception: DynamoDBServiceException, response: Response) {
    if (this.diagnosticLog?.enabled === true) {
      return this.safeResponse(response, HttpStatus.NOT_FOUND)
    }
    const status = HttpStatus.NOT_FOUND
    response.status(status).json({
      statusCode: status,
      message: this.cleanUpException(exception),
    })
  }

  unhandledException(exception: DynamoDBServiceException, host: ArgumentsHost) {
    if (this.diagnosticLog?.enabled === true) {
      return this.safeResponse(
        host.switchToHttp().getResponse<Response>(),
        HttpStatus.INTERNAL_SERVER_ERROR,
      )
    }
    // default 500 error code
    super.catch(exception, host)
  }

  /**
   *
   * @param exception
   * @returns replace line breaks with empty string
   */
  cleanUpException(exception: DynamoDBServiceException): string {
    return exception.toString().replace(/\n/g, '')
  }
}
