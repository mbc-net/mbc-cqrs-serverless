import { ArgumentsHost, Catch, Optional } from '@nestjs/common'
import { ExternalExceptionFilter } from '@nestjs/core/exceptions/external-exception-filter'

import { DiagnosticLogService } from '../diagnostics/diagnostic-log.service'
import { EventSourceException } from '../exceptions'

@Catch(EventSourceException)
export class EventSourceExceptionFilter extends ExternalExceptionFilter<EventSourceException> {
  constructor(
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
  ) {
    super()
  }

  catch(exception: EventSourceException, host: ArgumentsHost) {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('error', {
        component: 'event',
        operation: 'dispatch',
        outcome: 'failed',
        errorCategory: 'unexpected',
      })
      throw new EventSourceException(new Error('Event processing failed'))
    }
    return super.catch(exception, host)
  }
}
