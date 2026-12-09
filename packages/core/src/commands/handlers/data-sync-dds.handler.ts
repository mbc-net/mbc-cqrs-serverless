import { Injectable, Logger, Optional } from '@nestjs/common'

import { DiagnosticLogService } from '../../diagnostics/diagnostic-log.service'
import { CommandModel, IDataSyncHandler } from '../../interfaces'
import { DataService } from '../data.service'

@Injectable()
export class DataSyncDdsHandler implements IDataSyncHandler {
  private readonly logger = new Logger(DataSyncDdsHandler.name)

  readonly type = 'dynamodb'

  constructor(
    private readonly dataService: DataService,
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
  ) {}

  async up(cmd: CommandModel): Promise<any> {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'projection',
        operation: 'synchronize',
        outcome: 'started',
      })
    } else {
      this.logger.debug('dds up => ' + this.dataService.tableName, cmd)
    }
    return await this.dataService.publish(cmd)
  }

  async down(cmd: CommandModel): Promise<any> {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'projection',
        operation: 'synchronize',
        outcome: 'started',
      })
    } else {
      this.logger.debug('dds down::', cmd)
    }
  }
}
