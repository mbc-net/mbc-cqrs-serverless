import {
  SendTaskSuccessCommand,
  SFNClient,
  StartExecutionCommand,
} from '@aws-sdk/client-sfn'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { DiagnosticLogService } from '../diagnostics/diagnostic-log.service'

const CLIENT_INSTANCE = Symbol('step-func')

@Injectable()
export class StepFunctionService {
  private readonly logger: Logger
  private [CLIENT_INSTANCE]: SFNClient

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
  ) {
    this.logger = new Logger(StepFunctionService.name)
    this[CLIENT_INSTANCE] = new SFNClient({
      endpoint: config.get<string>('SFN_ENDPOINT'),
      region: config.get<string>('SFN_REGION'),
    })
  }

  get client(): SFNClient {
    return this[CLIENT_INSTANCE]
  }

  startExecution(arn: string, input: any, name?: string) {
    return this.client.send(
      new StartExecutionCommand({
        stateMachineArn: arn,
        name: name && name.length <= 80 ? name : undefined,
        input: JSON.stringify(input),
      }),
    )
  }

  async resumeExecution(taskToken: string, output: any = {}) {
    try {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('debug', {
          component: 'workflow',
          operation: 'resume',
          outcome: 'started',
        })
      } else {
        this.logger.debug(
          `Resuming execution with token: ${taskToken.substring(0, 10)}...`,
        )
      }

      const wrappedOutput = {
        Payload: [[output]],
      }

      return await this.client.send(
        new SendTaskSuccessCommand({
          taskToken: taskToken,
          output: JSON.stringify(wrappedOutput),
        }),
      )
    } catch (error) {
      // Log at debug and rethrow — the caller owns the level. On the
      // bidirectional version handshake a duplicate resume (TaskDoesNotExist /
      // TaskTimedOut) is by design, so an unconditional ERROR here would page
      // on an expected outcome and cancel out the benign classification the
      // caller applies (see CommandEventHandler.handleResumeExecutionError).
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('debug', {
          component: 'workflow',
          operation: 'resume',
          outcome: 'failed',
        })
      } else {
        this.logger.debug(
          `Failed to resume execution: ${error instanceof Error ? error.message : 'Unknown error'}`,
        )
      }
      throw error
    }
  }
}
