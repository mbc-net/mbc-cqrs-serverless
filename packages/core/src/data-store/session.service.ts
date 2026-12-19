import { Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { KEY_SEPARATOR } from '../constants'
import { DiagnosticLogService } from '../diagnostics/diagnostic-log.service'
import { DynamoDbService } from './dynamodb.service'
import { SessionItem } from './session.interface'

/**
 * Upper-bound for session entries fetched per user/module in a single query.
 * Sessions are short-lived (RYW_SESSION_TTL_MINUTES) so this stays cheap.
 * Prevents silent truncation from DynamoDbService's default limit of 10.
 */
const MAX_SESSION_ENTRIES = 1000

const SESSION_TABLE_SUFFIX = 'session'

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name)
  private readonly sessionTableName: string
  private readonly ttlSeconds: number
  /** When unset or invalid, session rows are not written (RYW read path still works on empty). */
  private readonly sessionWritesEnabled: boolean

  constructor(
    private readonly dynamoDbService: DynamoDbService,
    private readonly config: ConfigService,
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
  ) {
    const nodeEnv = this.config.get<string>('NODE_ENV')
    const appName = this.config.get<string>('APP_NAME')
    this.sessionTableName = `${nodeEnv}-${appName}-${SESSION_TABLE_SUFFIX}`

    const ttlMinutes = Number(
      this.config.get<string>('RYW_SESSION_TTL_MINUTES'),
    )
    this.sessionWritesEnabled = !Number.isNaN(ttlMinutes) && ttlMinutes > 0
    this.ttlSeconds = this.sessionWritesEnabled ? ttlMinutes * 60 : 0

    if (this.dynamoDbService.isStrictInline) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('log', {
          component: 'session',
          operation: 'write',
          outcome: 'skipped',
        })
      } else {
        this.logger.log(
          this.sessionWritesEnabled ? 'session.enabled' : 'session.disabled',
        )
      }
    } else if (this.sessionWritesEnabled) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('log', {
          component: 'session',
          operation: 'write',
          outcome: 'completed',
        })
      } else {
        this.logger.log(
          `Session table: ${this.sessionTableName}, RYW TTL: ${ttlMinutes}m`,
        )
      }
    } else {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('log', {
          component: 'session',
          operation: 'write',
          outcome: 'skipped',
        })
      } else {
        this.logger.log(
          `Session table: ${this.sessionTableName}, RYW session writes disabled (set RYW_SESSION_TTL_MINUTES to a positive number to enable)`,
        )
      }
    }
  }

  /**
   * Build session pk: {userId}#{tenantCode}
   */
  private buildPk(userId: string, tenantCode: string): string {
    return `${userId}${KEY_SEPARATOR}${tenantCode}`
  }

  /**
   * Build session sk: {moduleTableName}#{itemId}
   */
  private buildSk(moduleTableName: string, itemId: string): string {
    return `${moduleTableName}${KEY_SEPARATOR}${itemId}`
  }

  private calculateTtl(): number {
    return Math.floor(Date.now() / 1000) + this.ttlSeconds
  }

  /**
   * Write a session entry after a successful async command publish.
   * Called by CommandService after publishAsync only.
   * No-ops when RYW session TTL is not configured (`sessionWritesEnabled` is false).
   */
  async put(
    userId: string,
    tenantCode: string,
    moduleTableName: string,
    itemId: string,
    version: number,
  ): Promise<void> {
    if (!this.sessionWritesEnabled) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('debug', {
          component: 'session',
          operation: 'write',
          outcome: 'skipped',
        })
      } else {
        this.logger.debug(
          this.dynamoDbService.isStrictInline
            ? 'session.put.skipped'
            : 'session put skipped: RYW_SESSION_TTL_MINUTES not enabled',
        )
      }
      return
    }
    const item: SessionItem = {
      pk: this.buildPk(userId, tenantCode),
      sk: this.buildSk(moduleTableName, itemId),
      version,
      ttl: this.calculateTtl(),
    }
    if (this.dynamoDbService.isStrictInline) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('debug', {
          component: 'session',
          operation: 'write',
          outcome: 'completed',
        })
      } else {
        this.logger.debug('session.put')
      }
    } else {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('debug', {
          component: 'session',
          operation: 'write',
          outcome: 'completed',
        })
      } else {
        this.logger.debug('session put::', item)
      }
    }
    await this.dynamoDbService.putItem(this.sessionTableName, item)
  }

  /**
   * Get a single session entry for a specific item.
   * Returns `null` without querying DynamoDB when session writes are disabled.
   */
  async get(
    userId: string,
    tenantCode: string,
    moduleTableName: string,
    itemId: string,
  ): Promise<SessionItem | null> {
    if (!this.sessionWritesEnabled) {
      return null
    }
    const result = await this.dynamoDbService.getItem(this.sessionTableName, {
      pk: this.buildPk(userId, tenantCode),
      sk: this.buildSk(moduleTableName, itemId),
    })

    return (result as SessionItem) ?? null
  }

  /**
   * Delete a session entry.
   * Used to clean up the session once the data table has caught up to the command version.
   */
  async delete(
    userId: string,
    tenantCode: string,
    moduleTableName: string,
    itemId: string,
  ): Promise<void> {
    if (!this.sessionWritesEnabled) return

    const key = {
      pk: this.buildPk(userId, tenantCode),
      sk: this.buildSk(moduleTableName, itemId),
    }

    try {
      await this.dynamoDbService.deleteItem(this.sessionTableName, key)
    } catch (error) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('warn', {
          component: 'session',
          operation: 'write',
          outcome: 'failed',
        })
      } else {
        this.logger.warn(
          this.dynamoDbService.isStrictInline
            ? 'session.delete.failed'
            : `Failed to delete RYW session (non-fatal): ${error instanceof Error ? error.message : 'Unknown error'}`,
        )
      }
    }
  }

  /**
   * List session entries for a user scoped to a command module.
   *
   * Queries the session table by `{userId}#{tenantCode}` and filters to entries
   * whose sort key begins with `{moduleTableName}#`, returning only sessions
   * that belong to the given module.
   *
   * @param userId - The ID of the requesting user (from JWT `sub` claim).
   * @param tenantCode - The tenant the user is operating under.
   * @param moduleTableName - The `tableName` from `CommandModuleOptions` — used
   *   as the sort key prefix to scope results to a single command module.
   * @param limit - Maximum number of session entries to fetch. Defaults to
   *   `MAX_SESSION_ENTRIES` to prevent silent truncation from the underlying
   *   DynamoDB query's default limit of 10. Callers should rarely need to
   *   override this.
   * @returns The matching session entries, or an empty array if none exist or
   *   session writes are disabled.
   */
  async listByUser(
    userId: string,
    tenantCode: string,
    moduleTableName: string,
    limit = MAX_SESSION_ENTRIES,
  ): Promise<SessionItem[]> {
    if (!this.sessionWritesEnabled) {
      return []
    }
    const pk = this.buildPk(userId, tenantCode)
    const skPrefix = `${moduleTableName}${KEY_SEPARATOR}`

    const result = await this.dynamoDbService.listItemsByPk(
      this.sessionTableName,
      pk,
      {
        skExpression: 'begins_with(sk, :skPrefix)',
        skAttributeValues: { ':skPrefix': skPrefix },
      },
      undefined,
      limit,
    )

    return (result?.items as SessionItem[]) ?? []
  }
}
