import { Inject, Injectable, Logger, Optional } from '@nestjs/common'

import { DynamoDbService } from '../data-store/dynamodb.service'
import { DiagnosticLogService } from '../diagnostics/diagnostic-log.service'
import { removeSortKeyVersion } from '../helpers/key'
import { transformCommandToData } from '../helpers/transform'
import {
  CommandModel,
  CommandModuleOptions,
  DataEntity,
  DataListEntity,
  DataModel,
  DetailKey,
} from '../interfaces'
import { MODULE_OPTIONS_TOKEN } from './command.module-definition'
import { TableType } from './enums'

const TABLE_NAME = Symbol('data')

/**
 * Service for reading data from DynamoDB.
 * Provides query operations for the read side of CQRS.
 *
 * @example
 * ```typescript
 * @Injectable()
 * export class OrderService {
 *   constructor(
 *     @InjectDataService() private readonly dataService: DataService
 *   ) {}
 *
 *   async getOrder(pk: string, sk: string) {
 *     return this.dataService.getItem({ pk, sk });
 *   }
 * }
 * ```
 */
@Injectable()
export class DataService {
  private logger: Logger
  private [TABLE_NAME]: string

  constructor(
    @Inject(MODULE_OPTIONS_TOKEN)
    private readonly options: CommandModuleOptions,
    private readonly dynamoDbService: DynamoDbService,
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
  ) {
    this.tableName = this.dynamoDbService.getTableName(
      this.options.tableName,
      TableType.DATA,
    )
    this.logger = new Logger(`${DataService.name}:${this.tableName}`)
  }

  set tableName(name: string) {
    this[TABLE_NAME] = name
  }

  get tableName(): string {
    return this[TABLE_NAME]
  }

  /**
   * Publishes command data to the data table.
   * Updates or creates the data record based on the command.
   *
   * @param cmd - The command model to publish
   * @returns The published data model
   */
  async publish(cmd: CommandModel) {
    const sk = removeSortKeyVersion(cmd.sk)
    const existing = await this.getItem({ pk: cmd.pk, sk })
    const dataModel = transformCommandToData(cmd, existing)

    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'projection',
        operation: 'publish',
        outcome: 'started',
      })
    } else {
      this.logger.debug('publish::', dataModel)
    }
    await this.dynamoDbService.putItem(this.tableName, dataModel)

    return dataModel
  }

  /**
   * Retrieves a single item from the data table.
   *
   * @param key - The partition key and sort key
   * @param options - Set consistentRead to true for a strongly consistent read
   * @returns The data model or undefined if not found
   */
  async getItem(
    key: DetailKey,
    options?: { consistentRead?: boolean },
  ): Promise<DataModel> {
    return await this.dynamoDbService.getItem(this.tableName, key, options)
  }

  /**
   * Lists items by partition key with optional filtering and pagination.
   *
   * @param pk - The partition key to query
   * @param opts - Optional query parameters
   * @param opts.sk - Sort key filter expression
   * @param opts.startFromSk - Start key for pagination
   * @param opts.limit - Maximum number of items to return
   * @param opts.order - Sort order ('asc' or 'desc')
   * @returns List of data entities with pagination info
   */
  async listItemsByPk(
    pk: string,
    opts?: {
      sk?: {
        skExpression: string
        skAttributeValues: Record<string, string>
        skAttributeNames?: Record<string, string>
      }
      startFromSk?: string
      limit?: number
      order?: 'asc' | 'desc'
    },
  ): Promise<DataListEntity> {
    const { lastSk, items } = await this.dynamoDbService.listItemsByPk(
      this.tableName,
      pk,
      opts?.sk,
      opts?.startFromSk,
      opts?.limit,
      opts?.order,
    )

    return new DataListEntity({
      lastSk,
      items: items.map((item) => new DataEntity(item)),
    })
  }
}
