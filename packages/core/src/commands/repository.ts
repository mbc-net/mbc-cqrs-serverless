import { Inject, Injectable, Logger, Optional } from '@nestjs/common'

import { KEY_SEPARATOR } from '../constants'
import { getUserContext } from '../context/user'
import { SessionService } from '../data-store/session.service'
import { DiagnosticLogService } from '../diagnostics/diagnostic-log.service'
import {
  addSortKeyVersion,
  generateId,
  getTenantCode,
  parseTwoSegmentPkSkFromId,
  removeSortKeyVersion,
  sortKeyBaseFromId,
} from '../helpers/key'
import { transformCommandToData } from '../helpers/transform'
import {
  CommandModel,
  CommandModuleOptions,
  DataEntity,
  DataListEntity,
  DataModel,
  DetailKey,
  ICommandOptions,
} from '../interfaces'
import { MODULE_OPTIONS_TOKEN } from './command.module-definition'
import { CommandService } from './command.service'
import { DataService } from './data.service'

export interface IMergeOptions<TItem extends { id: string }> {
  /** * Set true to merge pending async commands into the result.
   * If false/undefined -> acts as a simple passthrough.
   */
  latestFlg?: boolean

  /**
   * Optional: Extract version from the query result item (e.g. RDS row).
   * If the provided version is >= session.version, the DynamoDB Data Table
   * check is skipped to reduce latency.
   */
  getVersion?: (item: TItem) => number | undefined

  /**
   * Transform a CommandModel into the same shape as a TItem returned by the query.
   * The `existing` parameter is provided for update cases to merge unchanged fields.
   */
  transformCommand: (cmd: CommandModel, existing?: TItem) => TItem

  /**
   * Optional filter applied AFTER transformCommand for "create-new" rows.
   * Prevents newly created items from appearing in lists where they don't match the current search criteria.
   */
  matchesFilter?: (item: TItem) => boolean
}

@Injectable()
export class Repository {
  private readonly logger = new Logger(Repository.name)
  private readonly moduleTableName: string

  constructor(
    @Inject(MODULE_OPTIONS_TOKEN)
    private readonly options: CommandModuleOptions,
    private readonly dataService: DataService,
    private readonly commandService: CommandService,
    private readonly sessionService: SessionService,
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
  ) {
    this.moduleTableName = this.options.tableName
  }

  /**
   * Get a single data item, merging a pending async command when a session exists.
   */
  async getItem(key: DetailKey, options: ICommandOptions): Promise<DataModel> {
    const userContext = getUserContext(options.invokeContext)
    const userId = userContext?.userId
    const tenantCode = getTenantCode(key.pk)

    if (userId && tenantCode) {
      const itemId = generateId(key.pk, key.sk)

      const session = await this.sessionService.get(
        userId,
        tenantCode,
        this.moduleTableName,
        itemId,
      )

      if (session) {
        if (this.diagnosticLog?.enabled === true) {
          this.diagnosticLog.emit('debug', {
            component: 'projection',
            operation: 'read',
            outcome: 'started',
          })
        } else {
          this.logger.debug(
            `getItem session merge — version ${session.version}`,
            key,
          )
        }

        // Fetch existing data FIRST to check if the session is stale
        const existing = await this.dataService.getItem(key)

        /**
         * If the data table version is greater than or equal to the session version,
         * the read model has already absorbed the user's specific write (or a newer one).
         * We purge the stale session in the background and return the persisted data.
         */
        if (existing && existing.version >= session.version) {
          this.sessionService
            .delete(userId, tenantCode, this.moduleTableName, itemId)
            .catch(() => {}) // Fire-and-forget: do not block the critical read path
          return existing
        }

        // Otherwise, data is still lagging. Fetch the command to project it.
        const cmd = await this.commandService.getItem({
          pk: key.pk,
          sk: addSortKeyVersion(key.sk, session.version),
        })

        if (cmd) {
          return transformCommandToData(cmd, existing)
        }
      }
    }

    return this.dataService.getItem(key)
  }

  /**
   * List items from the DynamoDB data table with an optional merge of pending async commands.
   *
   * When `mergeOptions.latestFlg` is true, the result is augmented with any
   * pending writes the current user has not yet seen reflected in the data table:
   *
   * - **update** — the existing item is replaced in-place, preserving its
   *   position in the list.
   * - **delete** — the item is removed from the result.
   * - **create-new** — the item is prepended to the top of the list, sorted by
   *   `updatedAt` descending when there are multiple pending creates.
   *
   * > **Sort-order note**: Prepended create-new items are not integrated into
   * > the caller's sort order (e.g. by `name` or `code`). They will appear
   * > at the top of the result until the async DynamoDB Stream sync completes and
   * > the next read returns fully sorted data. This is intentional — the
   * > guarantee is visibility, not sort position.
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
    mergeOptions?: { latestFlg?: boolean },
    options?: ICommandOptions,
  ): Promise<DataListEntity> {
    const baseResult = await this.dataService.listItemsByPk(pk, opts)

    if (!mergeOptions?.latestFlg || !options) {
      return baseResult
    }

    const userContext = getUserContext(options.invokeContext)
    const userId = userContext?.userId
    if (!userId) return baseResult

    const tenantCode = getTenantCode(pk)
    if (!tenantCode) {
      return baseResult
    }

    const sessions = await this.sessionService.listByUser(
      userId,
      tenantCode,
      this.moduleTableName,
    )
    if (!sessions.length) return baseResult

    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'projection',
        operation: 'read',
        outcome: 'started',
      })
    } else {
      this.logger.debug(`listItemsByPk merge — ${sessions.length} sessions`, {
        pk,
      })
    }

    // Map preserves insertion order for existing items
    const itemMap = new Map<string, DataEntity>(
      baseResult.items.map((item) => [item.id, item]),
    )

    // Separate array to collect newly created items so they can be prepended
    const newItems: DataEntity[] = []
    const skPrefix = `${this.moduleTableName}${KEY_SEPARATOR}`

    for (const session of sessions) {
      if (!session.sk.startsWith(skPrefix)) {
        continue
      }
      const itemId = session.sk.slice(skPrefix.length)

      const existing = itemMap.get(itemId) as DataModel | undefined

      // If the item in the list already caught up to the session, clear the session and skip merge
      if (existing && existing.version >= session.version) {
        this.sessionService
          .delete(userId, tenantCode, this.moduleTableName, itemId)
          .catch(() => {})
        continue
      }

      const cmdPk = pk
      let skBase: string | undefined

      if (existing?.sk) {
        skBase = removeSortKeyVersion(existing.sk)
      } else {
        // Since we already know the exact PK from the method parameter,
        // we can safely extract the skBase without strict 2-segment assumptions.
        skBase = sortKeyBaseFromId(pk, itemId)
        if (!skBase) {
          continue
        }
      }

      const cmd = await this.commandService.getItem({
        pk: cmdPk,
        sk: addSortKeyVersion(skBase, session.version),
      })
      if (!cmd) continue

      const transformed = transformCommandToData(cmd, existing)

      if (cmd.isDeleted) {
        // Delete the item from the map
        itemMap.delete(itemId)
      } else if (itemMap.has(itemId)) {
        // Update: preserves the original sort order in the Map
        itemMap.set(itemId, new DataEntity(transformed))
      } else {
        // Create-new: push to the newItems array
        newItems.push(new DataEntity(transformed))
      }
    }

    // Sort newly created items by createdAt descending
    if (newItems.length > 1) {
      newItems.sort((a, b) => {
        const timeA = a.updatedAt ? new Date(a.updatedAt).getTime() : 0
        const timeB = b.updatedAt ? new Date(b.updatedAt).getTime() : 0
        return timeB - timeA
      })
    }

    return new DataListEntity({
      lastSk: baseResult.lastSk,
      // Prepend newly created items to the top of the list
      items: [...newItems, ...itemMap.values()],
    })
  }

  /**
   * List items from an external source (e.g., RDS/Elasticsearch) with an
   * optional merge of pending async commands.
   *
   * When `mergeOptions.latestFlg` is true, the result is augmented with any
   * pending writes the current user has not yet seen reflected in the query
   * source:
   *
   * - **update** — the existing item is replaced in-place via `transformCommand`,
   *   preserving its position. `existing` is passed to the transformer so join
   *   data (e.g. related RDS rows) can be carried over.
   * - **delete** — the item is removed and `total` is decremented.
   * - **create-new** — the item is transformed, optionally filtered by
   *   `matchesFilter`, and prepended to the top of the result sorted by
   *   `updatedAt` descending. `total` is incremented.
   *
   * > **Sort-order note**: Prepended create-new items are not integrated into
   * > the caller's sort order (e.g. by `name` or `code`). They will appear
   * > at the top of the result until the async Stream → RDS sync completes and
   * > the next read returns fully sorted data. This is intentional — the
   * > guarantee is visibility, not sort position.
   *
   * > **Pagination note**: `total` reflects the adjusted count after merge.
   * > However, prepended items sit outside the RDS `LIMIT`/`OFFSET` window, so
   * > on page 2+ the caller may see a one-item overlap or gap until sync
   * > completes. For most UX patterns (redirect-after-write, optimistic UI)
   * > this is not noticeable.
   */
  async listItems<TItem extends { id: string }>(
    query: () => Promise<{ total: number; items: TItem[] }>,
    mergeOptions?: IMergeOptions<TItem>,
    options?: ICommandOptions,
  ): Promise<{ total: number; items: TItem[] }> {
    const baseResult = await query()

    if (!mergeOptions?.latestFlg || !options) {
      return baseResult
    }

    const userContext = getUserContext(options.invokeContext)
    const userId = userContext?.userId
    if (!userId) return baseResult

    const tenantCode = userContext.tenantCode
    if (!tenantCode) return baseResult

    const sessions = await this.sessionService.listByUser(
      userId,
      tenantCode,
      this.moduleTableName,
    )
    if (!sessions.length) return baseResult

    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'projection',
        operation: 'read',
        outcome: 'started',
      })
    } else {
      this.logger.debug(`listItems merge — ${sessions.length} sessions`, {
        tenantCode,
      })
    }

    const itemMap = new Map<string, TItem>(
      baseResult.items.map((item) => [item.id, item]),
    )

    const skPrefix = `${this.moduleTableName}${KEY_SEPARATOR}`

    /**
     * Parallelize session checks to avoid N+1 sequential database roundtrips.
     * For each session, we determine if we need to merge a command or skip if synced.
     */
    const sessionResults = await Promise.all(
      sessions.map(async (session) => {
        if (!session.sk.startsWith(skPrefix)) return null
        const itemId = session.sk.slice(skPrefix.length)
        const existing = itemMap.get(itemId)

        let cmdPk: string | undefined
        let skBase: string | undefined

        const existingSk = (existing as unknown as { sk?: string })?.sk
        const existingPk = (existing as unknown as { pk?: string })?.pk

        if (existing && existingSk && existingPk) {
          cmdPk = existingPk
          skBase = removeSortKeyVersion(existingSk)
        } else {
          // Fallback: Strictly parse the ID assuming a 2-segment PK format ({type}#{tenantCode})
          const parsed = parseTwoSegmentPkSkFromId(itemId)
          if (!parsed) return null
          cmdPk = parsed.pk
          skBase = parsed.skBase
        }

        if (!cmdPk || !skBase) return null

        // Optimization: check item version provided by the external source first
        const currentVersion = existing
          ? mergeOptions.getVersion?.(existing)
          : undefined
        if (currentVersion !== undefined && currentVersion >= session.version) {
          this.sessionService
            .delete(userId, tenantCode, this.moduleTableName, itemId)
            .catch(() => {})
          return { type: 'synced', itemId }
        }

        // Verify state against DynamoDB Data Table
        const dataItem = await this.dataService.getItem({
          pk: cmdPk,
          sk: skBase,
        })
        if (dataItem && dataItem.version >= session.version) {
          this.sessionService
            .delete(userId, tenantCode, this.moduleTableName, itemId)
            .catch(() => {})
          return { type: 'synced', itemId }
        }

        const cmd = await this.commandService.getItem({
          pk: cmdPk,
          sk: addSortKeyVersion(skBase, session.version),
        })

        return cmd ? { type: 'command', cmd, existing, itemId } : null
      }),
    )

    const newItems: TItem[] = []
    let adjustedTotal = baseResult.total

    for (const res of sessionResults) {
      if (!res || res.type === 'synced') continue

      const { cmd, existing, itemId } = res as {
        cmd: CommandModel
        existing?: TItem
        itemId: string
      }
      const transformed = mergeOptions.transformCommand(cmd, existing)

      if (cmd.isDeleted) {
        // Delete the item from the map
        if (itemMap.has(itemId)) {
          itemMap.delete(itemId)
          adjustedTotal--
        }
      } else if (itemMap.has(itemId)) {
        // Update: preserves original position
        itemMap.set(itemId, transformed)
      } else {
        // Create-new: check if it satisfies the current query filters
        if (
          !mergeOptions.matchesFilter ||
          mergeOptions.matchesFilter(transformed)
        ) {
          newItems.push(transformed)
          adjustedTotal++
        }
      }
    }

    // Sort newly created items by createdAt descending (safely fallback to 0 if field is missing)
    if (newItems.length > 1) {
      newItems.sort((a: any, b: any) => {
        const timeA = a.updatedAt ? new Date(a.updatedAt).getTime() : 0
        const timeB = b.updatedAt ? new Date(b.updatedAt).getTime() : 0
        return timeB - timeA
      })
    }

    return {
      total: adjustedTotal,
      items: [...newItems, ...itemMap.values()],
    }
  }
}
