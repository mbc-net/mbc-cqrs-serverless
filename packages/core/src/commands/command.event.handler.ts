import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import {
  DataSyncCommandSfnEvent,
  StepFunctionStateInput,
} from '../command-events/data-sync.sfn.event'
import { DataSyncCommandSfnName } from '../command-events/sfn-name.enum'
import { S3Service } from '../data-store'
import { CoreAlarmPrivacyService } from '../diagnostics/core-alarm-privacy.service'
import { DiagnosticLogService } from '../diagnostics/diagnostic-log.service'
import { addSortKeyVersion, removeSortKeyVersion } from '../helpers/key'
import {
  CommandModel,
  CommandModuleOptions,
  DetailKey,
  INotification,
} from '../interfaces'
import { CoreCommandAlarmReason } from '../interfaces/core-command-alarm.interface'
import { SnsService } from '../queue'
import { StepFunctionService } from '../step-func/step-function.service'
import { MODULE_OPTIONS_TOKEN } from './command.module-definition'
import { CommandService } from './command.service'
import { DataService } from './data.service'
import { CommandStatus, getCommandStatus } from './enums/status.enum'
import { HistoryService } from './history.service'

@Injectable()
export class CommandEventHandler {
  private readonly logger: Logger
  private readonly alarmTopicArn: string

  constructor(
    @Inject(MODULE_OPTIONS_TOKEN)
    private readonly options: CommandModuleOptions,
    private readonly commandService: CommandService,
    private readonly dataService: DataService,
    private readonly historyService: HistoryService,
    private readonly s3Service: S3Service,
    private readonly snsService: SnsService,
    private readonly config: ConfigService,
    private readonly sfnService: StepFunctionService,
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
    @Optional() private readonly coreAlarmPrivacy?: CoreAlarmPrivacyService,
  ) {
    this.logger = new Logger(
      `${CommandEventHandler.name}:${this.options.tableName}`,
    )
    this.alarmTopicArn = this.config.get<string>('SNS_ALARM_TOPIC_ARN')
  }

  async execute(
    event: DataSyncCommandSfnEvent,
  ): Promise<StepFunctionStateInput | StepFunctionStateInput[]> {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'workflow',
        operation: 'write',
        outcome: 'started',
      })
    } else {
      this.logger.debug('executing::', event)
    }
    await this.commandService.updateStatus(
      event.commandKey,
      getCommandStatus(event.stepStateName, CommandStatus.STATUS_STARTED),
      event.commandRecord.requestId,
    )
    try {
      const ret = await this.handleStepState(event)
      await this.commandService.updateStatus(
        event.commandKey,
        getCommandStatus(event.stepStateName, CommandStatus.STATUS_FINISHED),
        event.commandRecord.requestId,
      )

      return ret
    } catch (error) {
      await this.commandService.updateStatus(
        event.commandKey,
        getCommandStatus(event.stepStateName, CommandStatus.STATUS_FAILED),
        event.commandRecord.requestId,
      )
      if (this.coreAlarmPrivacy?.enabled === true) {
        await this.publishAlarmSafely(event, undefined, 'step-failed')
      } else {
        await this.publishAlarmSafely(event, (error as Error).stack)
      }
      throw error
    }
  }

  protected async handleStepState(
    event: DataSyncCommandSfnEvent,
  ): Promise<StepFunctionStateInput | StepFunctionStateInput[]> {
    switch (event.stepStateName) {
      case DataSyncCommandSfnName.CHECK_VERSION:
        return await this.checkVersion(event)

      case DataSyncCommandSfnName.WAIT_PREV_COMMAND:
        return await this.waitConfirmToken(event)

      case DataSyncCommandSfnName.SET_TTL_COMMAND:
        return await this.setTtlCommand(event)

      case DataSyncCommandSfnName.HISTORY_COPY:
        return await this.historyCopy(event)

      case DataSyncCommandSfnName.TRANSFORM_DATA:
        return await this.transformData(event)

      case DataSyncCommandSfnName.SYNC_DATA:
        return await this.syncData(event)

      case DataSyncCommandSfnName.FINISH:
        return await this.checkNextToken(event)

      default:
        throw new Error('step function state not found!')
    }
  }

  protected async waitConfirmToken(
    event: DataSyncCommandSfnEvent,
  ): Promise<StepFunctionStateInput> {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'workflow',
        operation: 'resume',
        outcome: 'started',
      })
    } else {
      this.logger.debug('waitConfirmToken::', event)
    }

    await this.commandService.updateTaskToken(event.commandKey, event.taskToken)

    if (event.commandRecord.version > 1) {
      const prevSk = addSortKeyVersion(
        removeSortKeyVersion(event.commandRecord.sk),
        event.commandRecord.version - 1,
      )

      let prevCommand: CommandModel | undefined
      let prevReadFailed = false
      try {
        // consistentRead: true — predecessor status across independent SFN
        // executions must not be a stale eventually-consistent read.
        //
        // Bounded retry (3 attempts, exponential backoff baseDelayMs * 2^(n-1)):
        // best-effort check — updateTaskToken already succeeded; checkNextToken
        // on the predecessor remains the primary resume path.
        prevCommand = await this.getItemWithRetry(
          { pk: event.commandRecord.pk, sk: prevSk },
          { consistentRead: true },
          3,
          100,
        )
      } catch (e) {
        // After app + SDK retries, treat as persistent degradation of the
        // self-resume backstop — do not fail the step (token already stored).
        prevReadFailed = true
        if (this.diagnosticLog?.enabled === true) {
          this.diagnosticLog.emit('error', {
            component: 'workflow',
            operation: 'resume',
            outcome: 'failed',
          })
        } else {
          this.logger.error(
            `[${event.commandKey.pk}] Could not read predecessor status for command v${event.commandRecord.version} after retries, self-resume backstop degraded: ` +
              `${e instanceof Error ? e.message : 'Unknown error'}`,
            e instanceof Error ? e.stack : undefined,
          )
        }
        if (this.coreAlarmPrivacy?.enabled === true) {
          await this.publishAlarmSafely(
            event,
            undefined,
            'predecessor-read-failed',
          )
        } else {
          await this.publishAlarmSafely(event, {
            self_resume_predecessor_read_failed: true,
            cause: e instanceof Error ? e.message : String(e),
          })
        }
      }

      // A successful read that returns no row is not the same as "predecessor
      // has not reached finish yet" — the command chain is append-only, so for
      // version > 1 the predecessor row must exist. Surface it instead of
      // letting it fall through the same silent path as normal waiting.
      if (!prevReadFailed && !prevCommand) {
        if (this.diagnosticLog?.enabled === true) {
          this.diagnosticLog.emit('warn', {
            component: 'workflow',
            operation: 'resume',
            outcome: 'unknown',
          })
        } else {
          this.logger.warn(
            `[${event.commandKey.pk}] Predecessor command v${event.commandRecord.version - 1} not found (sk: ${prevSk}) — ` +
              `self-resume backstop cannot evaluate predecessor status`,
          )
        }
      }

      // Limitation: self-resume only when predecessor status is finish:STARTED
      // or finish:FINISHED. Any predecessor exit before FINISH (wait_prev_command
      // 24h timeout Pass→Fail with no Lambda/DDB update, version-mismatch fail,
      // or *:FAILED mid-pipeline) leaves a non-finish status (often with a stale
      // taskToken), so this check will not self-resume and this version may wait
      // out its own 24h timeout (cascade).
      const finishStarted = getCommandStatus(
        DataSyncCommandSfnName.FINISH,
        CommandStatus.STATUS_STARTED,
      )
      const finishFinished = getCommandStatus(
        DataSyncCommandSfnName.FINISH,
        CommandStatus.STATUS_FINISHED,
      )
      const prevEnteredFinish =
        prevCommand?.status === finishStarted ||
        prevCommand?.status === finishFinished

      if (prevEnteredFinish) {
        if (this.diagnosticLog?.enabled === true) {
          this.diagnosticLog.emit('log', {
            component: 'workflow',
            operation: 'resume',
            outcome: 'started',
          })
        } else {
          this.logger.log(
            `[${event.commandKey.pk}] Prev command already in finish step — self-resuming v${event.commandRecord.version}`,
          )
        }
        try {
          await this.sfnService.resumeExecution(event.taskToken, {
            result: 'resumed_by_prev_version',
            prevVersion: event.commandRecord.version - 1,
          })
        } catch (e) {
          if (this.coreAlarmPrivacy?.enabled === true) {
            await this.handleResumeExecutionError(
              event,
              e,
              {
                benignNames: new Set(['TaskDoesNotExist', 'TaskTimedOut']),
              },
              'self-resume-failed',
            )
          } else {
            await this.handleResumeExecutionError(event, e, {
              benignNames: new Set(['TaskDoesNotExist', 'TaskTimedOut']),
              logContext: `[${event.commandKey.pk}] Self-resume for v${event.commandRecord.version}`,
              alarmPayload: { self_resume_failed: true },
            })
          }
        }
      }
    }

    return {
      result: {
        token: event.taskToken,
      },
    }
  }

  /**
   * Retry wrapper around commandService.getItem for the cross-execution
   * predecessor-status check in waitConfirmToken. Bounded and short —
   * smooths a single transient DDB failure; does not wait out an outage.
   */
  protected async getItemWithRetry(
    key: DetailKey,
    options: { consistentRead: boolean },
    maxAttempts: number,
    baseDelayMs: number,
  ): Promise<CommandModel> {
    return await this.withRetry(
      () => this.commandService.getItem(key, options),
      maxAttempts,
      baseDelayMs,
    )
  }

  /**
   * Bounded retry with exponential backoff (baseDelayMs * 2^(attempt - 1)),
   * rethrowing the last error once every attempt is exhausted. Shared by both
   * sides of the version handshake so the pull path (waitConfirmToken) and the
   * push path (checkNextToken) tolerate transient DynamoDB failures equally.
   */
  protected async withRetry<T>(
    fn: () => Promise<T>,
    maxAttempts: number,
    baseDelayMs: number,
  ): Promise<T> {
    let lastError: unknown
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn()
      } catch (e) {
        lastError = e
        if (attempt < maxAttempts) {
          const delayMs = baseDelayMs * Math.pow(2, attempt - 1)
          await new Promise((resolve) => setTimeout(resolve, delayMs))
        }
      }
    }
    throw lastError
  }

  protected async checkVersion(
    event: DataSyncCommandSfnEvent,
  ): Promise<StepFunctionStateInput> {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'workflow',
        operation: 'read',
        outcome: 'started',
      })
    } else {
      this.logger.debug('Checking version::', event.commandRecord)
    }
    const sk = removeSortKeyVersion(event.commandRecord.sk)
    const data = await this.dataService.getItem({
      pk: event.commandRecord.pk,
      sk,
    })
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'workflow',
        operation: 'read',
        outcome: 'started',
      })
    } else {
      this.logger.debug('Checking version for data::', data)
    }
    const commandVersion = event.commandRecord.version
    const nextVersion = 1 + (data?.version || 0)
    // consistentRead: true — the predecessor row is written by an independent
    // SFN execution. A stale eventually-consistent miss makes oldCommand look
    // absent, which returns result: 0 and routes straight to set_ttl_command,
    // skipping wait_prev_command and letting a later version's sync_data land
    // out of order. Matches the predecessor reads in waitConfirmToken and
    // getNextCommand.
    const oldCommand = await this.commandService.getItem(
      {
        pk: event.commandRecord.pk,
        sk: addSortKeyVersion(sk, commandVersion - 1),
      },
      { consistentRead: true },
    )

    if (nextVersion === commandVersion) {
      return {
        result: 0,
      }
    }

    if (nextVersion < commandVersion) {
      if (!oldCommand) {
        return {
          result: 0,
        }
      }
      // wait for previous version is stable
      return {
        result: 1,
      }
    }

    const errorDetails = {
      result: -1,
      error: 'version is not match',
      cause:
        'next version must be ' + nextVersion + ' but got ' + commandVersion,
    }

    if (this.coreAlarmPrivacy?.enabled === true) {
      await this.publishAlarmSafely(event, undefined, 'version-mismatch')
    } else {
      await this.publishAlarmSafely(event, errorDetails)
    }
    return errorDetails
  }

  protected async setTtlCommand(
    event: DataSyncCommandSfnEvent,
  ): Promise<StepFunctionStateInput> {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'workflow',
        operation: 'write',
        outcome: 'started',
      })
    } else {
      this.logger.debug('setTtlCommand:: ', event.commandRecord)
    }

    await this.commandService.updateTtl({
      pk: event.commandRecord.pk,
      sk: event.commandRecord.sk,
    })

    return {
      result: 'ok',
    }
  }

  protected async historyCopy(
    event: DataSyncCommandSfnEvent,
  ): Promise<StepFunctionStateInput> {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'workflow',
        operation: 'write',
        outcome: 'started',
      })
    } else {
      this.logger.debug('historyCopy:: ', event.commandRecord)
    }
    await this.historyService.publish({
      pk: event.commandRecord.pk,
      sk: removeSortKeyVersion(event.commandRecord.sk),
    })

    return {
      result: 'ok',
    }
  }

  protected async transformData(
    event: DataSyncCommandSfnEvent,
  ): Promise<StepFunctionStateInput[]> {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'workflow',
        operation: 'synchronize',
        outcome: 'started',
      })
    } else {
      this.logger.debug('transformData:: ', event.commandRecord)
    }

    const handlers = this.commandService.dataSyncHandlers
    if (handlers.length === 0) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('warn', {
          component: 'workflow',
          operation: 'synchronize',
          outcome: 'unknown',
        })
      } else {
        this.logger.warn(
          `[${this.options.tableName}] transformData: no DataSyncHandlers registered — ` +
            `no sync will occur for ${this.options.tableName}`,
        )
      }
    }
    return handlers.map((cls) => ({
      prevStateName: event.stepStateName,
      result: cls.constructor.name,
    }))
  }

  protected async syncData(
    event: DataSyncCommandSfnEvent,
  ): Promise<StepFunctionStateInput> {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'workflow',
        operation: 'synchronize',
        outcome: 'started',
      })
    } else {
      this.logger.debug('syncData:: ', event.commandRecord)
    }

    const handlerName = event.input?.result as string
    if (!handlerName) {
      throw new Error('SyncDataHandler not found!')
    }
    const handler = this.commandService.getDataSyncHandler(handlerName)
    if (!handler) {
      throw new Error('SyncDataHandler empty!')
    }
    const commandModel = await event.getFullCommandRecord(this.s3Service)

    return handler.up(commandModel)
  }

  protected async checkNextToken(
    event: DataSyncCommandSfnEvent,
  ): Promise<StepFunctionStateInput> {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'workflow',
        operation: 'resume',
        outcome: 'started',
      })
    } else {
      this.logger.debug('checkNextToken:: ', event.commandRecord)
    }

    let nextCommand: CommandModel | undefined
    try {
      // Same bounded retry as the pull-side predecessor read in
      // waitConfirmToken — without it a transient DDB failure here takes out
      // both halves of the handshake at once.
      nextCommand = await this.withRetry(
        () => this.commandService.getNextCommand(event.commandKey),
        3,
        100,
      )
    } catch (e) {
      // Deliberately does not rethrow. Failing this step makes execute() write
      // finish:FAILED, and the successor's self-resume backstop only reacts to
      // finish:STARTED|FINISHED — so the push path and the pull path would
      // collapse together and the chain would stall until the 24h timeout.
      // Returning normally lets execute() write finish:FINISHED, keeping the
      // successor's self-resume armed for its own token-store pass. The step is
      // reported as finished even though the push resume never ran; the alarm
      // below is what records that, and the successor is the recovery path.
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('error', {
          component: 'workflow',
          operation: 'resume',
          outcome: 'failed',
        })
      } else {
        this.logger.error(
          `[${event.commandKey.pk}] Could not read next command after retries, ` +
            `push resume skipped (successor self-resume remains armed): ` +
            `${e instanceof Error ? e.message : 'Unknown error'}`,
          e instanceof Error ? e.stack : undefined,
        )
      }
      if (this.coreAlarmPrivacy?.enabled === true) {
        await this.publishAlarmSafely(
          event,
          undefined,
          'next-command-read-failed',
        )
      } else {
        await this.publishAlarmSafely(event, {
          next_command_read_failed: true,
          cause: e instanceof Error ? e.message : String(e),
        })
      }
      return null
    }

    if (!nextCommand) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('debug', {
          component: 'workflow',
          operation: 'resume',
          outcome: 'started',
        })
      } else {
        this.logger.debug('No next command version found. Chain ends.')
      }
      return null
    }

    if (nextCommand.taskToken) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('log', {
          component: 'workflow',
          operation: 'resume',
          outcome: 'started',
        })
      } else {
        this.logger.log(
          `Found waiting command v${nextCommand.version}. Resuming...`,
        )
      }

      try {
        await this.sfnService.resumeExecution(nextCommand.taskToken, {
          result: 'resumed_by_prev_version',
          prevVersion: event.commandRecord.version,
        })
      } catch (e) {
        if (this.coreAlarmPrivacy?.enabled === true) {
          await this.handleResumeExecutionError(
            event,
            e,
            {
              benignNames: new Set(['TaskDoesNotExist']),
            },
            'push-resume-failed',
          )
        } else {
          await this.handleResumeExecutionError(event, e, {
            benignNames: new Set(['TaskDoesNotExist']),
            logContext: `[${event.commandKey.pk}] Resume for v${nextCommand.version} (sk: ${nextCommand.sk})`,
            alarmPayload: {
              push_resume_failed: true,
              nextVersion: nextCommand.version,
              nextSk: nextCommand.sk,
            },
          })
        }
      }
    } else {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('warn', {
          component: 'workflow',
          operation: 'resume',
          outcome: 'unknown',
        })
      } else {
        this.logger.warn(
          `Next command v${nextCommand.version} found but no token. Status: ${nextCommand.status}`,
        )
      }
    }

    return null
  }

  protected async handleResumeExecutionError(
    event: DataSyncCommandSfnEvent,
    e: unknown,
    options: {
      benignNames: ReadonlySet<string>
      logContext?: string
      alarmPayload?: Record<string, unknown>
    },
    reason?: CoreCommandAlarmReason,
  ): Promise<void> {
    const name = e instanceof Error ? e.name : undefined
    if (this.coreAlarmPrivacy?.enabled === true) {
      const benign = name && options.benignNames.has(name)
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit(benign ? 'warn' : 'error', {
          component: 'workflow',
          operation: 'resume',
          outcome: benign ? 'unknown' : 'failed',
        })
      }
      if (!benign) await this.publishAlarmSafely(event, undefined, reason)
      return
    }
    if (name && options.benignNames.has(name)) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('warn', {
          component: 'workflow',
          operation: 'resume',
          outcome: 'unknown',
        })
      } else {
        this.logger.warn(`${options.logContext} already consumed (${name})`)
      }
      return
    }

    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('error', {
        component: 'workflow',
        operation: 'resume',
        outcome: 'failed',
      })
    } else {
      this.logger.error(
        `${options.logContext} failed unexpectedly (${name ?? 'unknown'}): ` +
          `${e instanceof Error ? e.message : 'Unknown error'}`,
        e instanceof Error ? e.stack : undefined,
      )
    }
    await this.publishAlarmSafely(event, {
      ...options.alarmPayload,
      errorName: name ?? 'unknown',
      cause: e instanceof Error ? e.message : String(e),
    })
  }

  /**
   * Best-effort alarm publish — SNS failure must not fail the SFN step
   * (e.g. after updateTaskToken already succeeded).
   */
  protected async publishAlarmSafely(
    event: DataSyncCommandSfnEvent,
    errorDetails: any,
    reason?: CoreCommandAlarmReason,
  ): Promise<void> {
    // Diagnostic mode writes one error-level record per alarm on both publish
    // paths, so it survives LOG_LEVEL=error and tells delivery from failure.
    let outcome: 'completed' | 'failed' = 'completed'
    try {
      if (this.coreAlarmPrivacy?.enabled === true) {
        await this.publishAlarm(event, undefined, reason)
      } else {
        await this.publishAlarm(event, errorDetails)
      }
    } catch (alarmError) {
      outcome = 'failed'
      if (this.diagnosticLog?.enabled !== true) {
        this.logger.error(
          `[${event.commandKey.pk}] publishAlarm failed: ` +
            `${alarmError instanceof Error ? alarmError.message : 'Unknown error'}`,
          alarmError instanceof Error ? alarmError.stack : undefined,
        )
      }
    }
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('error', {
        component: 'workflow',
        operation: 'notify',
        outcome,
      })
    }
  }

  protected async publishAlarm(
    event: DataSyncCommandSfnEvent,
    errorDetails: any,
    reason?: CoreCommandAlarmReason,
  ): Promise<void> {
    if (this.coreAlarmPrivacy?.enabled === true) {
      await this.coreAlarmPrivacy.publish(reason || 'unknown')
      return
    }
    if (this.diagnosticLog?.enabled !== true) {
      this.logger.debug('event', event)
    }
    const alarm: INotification = {
      action: 'sfn-alarm',
      id: `${event.commandKey.pk}#${event.commandKey.sk}`,
      table: this.options.tableName,
      pk: event.commandKey.pk,
      sk: event.commandKey.sk,
      tenantCode: event.commandKey.pk.substring(
        event.commandKey.pk.indexOf('#') + 1,
      ),
      content: {
        errorMessage: errorDetails,
        sfnId: event.context.Execution.Id,
      },
    }
    // Diagnostic mode records the outcome in publishAlarmSafely instead.
    if (this.diagnosticLog?.enabled !== true) {
      this.logger.error('alarm:::', alarm)
    }
    await this.snsService.publish<INotification>(alarm, this.alarmTopicArn)
  }
}
