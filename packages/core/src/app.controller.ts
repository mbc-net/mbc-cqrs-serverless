import { Controller, Get, Logger, Optional } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'

import { AppService } from './app.service'
import { IInvoke } from './context'
import { INVOKE_CONTEXT } from './decorators'
import { DiagnosticLogService } from './diagnostics/diagnostic-log.service'

@Controller()
@ApiTags('main')
export class AppController {
  private readonly logger = new Logger(AppController.name)

  constructor(
    private readonly appService: AppService,
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
  ) {}

  @Get('/')
  getHello(@INVOKE_CONTEXT() ctx: IInvoke): string {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'http',
        operation: 'receive',
        outcome: 'started',
      })
    } else {
      this.logger.debug('ctx::', JSON.stringify(ctx, null, 2))
    }
    return this.appService.getHello()
  }
}
