import {
  ConditionalCheckFailedException,
  ConditionCheck,
} from '@aws-sdk/client-dynamodb'
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
  Type,
} from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { isDeepStrictEqual } from 'util'

import { VER_SEPARATOR, VERSION_FIRST, VERSION_LATEST } from '../constants'
import { getUserContext } from '../context/user'
import { DynamoDbService } from '../data-store/dynamodb.service'
import { SessionService } from '../data-store/session.service'
import { validateStrictInlineOptions } from '../data-store/strict-inline-options'
import { DATA_SYNC_HANDLER_METADATA } from '../decorators'
import { DiagnosticLogService } from '../diagnostics/diagnostic-log.service'
import {
  CommandAdmissionContentionException,
  CommandAdmissionRejectedException,
} from '../exceptions'
import { mergeDeep, pickKeys } from '../helpers'
import {
  addSortKeyVersion,
  getSortKeyVersion,
  getTenantCode,
  removeSortKeyVersion,
} from '../helpers/key'
import {
  CommandInputModel,
  CommandModel,
  CommandModuleOptions,
  CommandPartialInputModel,
  DetailKey,
  ICommandService,
  INotification,
} from '../interfaces'
import { ICommandOptions } from '../interfaces/command.options.interface'
import { IDataSyncHandler } from '../interfaces/data-sync-handler.interface'
import { SnsService } from '../queue/sns.service'
import { ExplorerService } from '../services'
import { MODULE_OPTIONS_TOKEN } from './command.module-definition'
import { COMMAND_ADMISSION_SOURCE } from './command-admission-source'
import { DataService } from './data.service'
import { TableType } from './enums'
import { CommandSyncMode } from './enums/command-sync-mode.enum'
import { CommandStatus, getCommandStatus } from './enums/status.enum'
import { DataSyncDdsHandler } from './handlers/data-sync-dds.handler'
import { HistoryService } from './history.service'
import { TtlService } from './ttl.service'

class StrictInlineCommandRejected extends BadRequestException {
  constructor() {
    super('Invalid strict inline command request')
  }
}

const DYNAMODB_PARTITION_KEY_BYTES = 2048
const DYNAMODB_SORT_KEY_BYTES = 1024

const TABLE_NAME = Symbol('command')

/**
 * The class name from the prototype chain only: an error's own properties can
 * carry caller data, so its own `constructor` is never read. Accessors are not
 * invoked, and any failure yields a fixed name so the original error survives.
 */
function errorClassName(error: unknown): string {
  try {
    if (!(error instanceof Error)) return 'NonError'
    const proto = Object.getPrototypeOf(error)
    const ctor = proto
      ? Object.getOwnPropertyDescriptor(proto, 'constructor')?.value
      : undefined
    const name =
      typeof ctor === 'function'
        ? Object.getOwnPropertyDescriptor(ctor, 'name')?.value
        : undefined
    return typeof name === 'string' && /^[A-Za-z_$][\w$]{0,63}$/.test(name)
      ? name
      : 'Error'
  } catch {
    return 'Error'
  }
}

/**
 * Classifies a strict admission hook error once. The four kinds whose status
 * strict publication keeps are rebuilt by the framework, so later handling
 * never inspects the hook's own value; anything else, including a value whose
 * classification throws, returns undefined and becomes the generic 503.
 * Keep this list in step with the publishAsync catch.
 */
function rebuildStrictHookError(error: unknown): Error | undefined {
  try {
    if (error instanceof CommandAdmissionRejectedException)
      return new CommandAdmissionRejectedException()
    if (error instanceof CommandAdmissionContentionException)
      return new CommandAdmissionContentionException()
    if (error instanceof BadRequestException) return new BadRequestException()
    if (error instanceof ConditionalCheckFailedException)
      return new ConditionalCheckFailedException({
        message: 'The conditional request failed',
        $metadata: {},
      })
  } catch {
    // Unclassifiable: treated as generic below.
  }
  return undefined
}

const DATA_SYNC_HANDLER = Symbol(DATA_SYNC_HANDLER_METADATA)

export type DataSyncHandlerType = Type<IDataSyncHandler>

@Injectable()
export class CommandService implements OnModuleInit, ICommandService {
  private readonly strictInline: boolean
  private logger: Logger
  private [TABLE_NAME]: string
  private [DATA_SYNC_HANDLER]: IDataSyncHandler[] = []
  // Only on a named strict publication writer: null until bootstrap binds it.
  private readonly [COMMAND_ADMISSION_SOURCE]?: CommandService | null

  constructor(
    @Inject(MODULE_OPTIONS_TOKEN)
    private readonly options: CommandModuleOptions,
    private readonly dynamoDbService: DynamoDbService,
    private readonly explorerService: ExplorerService,
    private readonly moduleRef: ModuleRef,
    private readonly snsService: SnsService,
    private readonly dataSyncDdsHandler: DataSyncDdsHandler,
    private readonly dataService: DataService,
    private readonly ttlService: TtlService,
    private readonly historyService: HistoryService,
    private readonly sessionService: SessionService,
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
  ) {
    validateStrictInlineOptions(this.options.safety)
    this.strictInline = this.options.safety !== undefined
    if (this.strictInline && this.dynamoDbService.isStrictInline !== true) {
      throw new Error('Strict inline transport is required')
    }
    this.tableName = this.dynamoDbService.getTableName(
      this.options.tableName,
      TableType.COMMAND,
    )
    this.logger = new Logger(
      this.strictInline
        ? 'CommandService:strict-inline'
        : `${CommandService.name}:${this.tableName}`,
    )
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  publishItem(key: DetailKey): Promise<any | null> {
    throw new Error('Method not implemented.')
  }

  private requireLegacyMethod(): void {
    if (this.strictInline)
      throw new BadRequestException(
        'Method is not supported by strict inline profile',
      )
  }

  onModuleInit() {
    if (this.strictInline) return

    // Detect how many CommandModule instances own this table's
    // `<tableName>_CommandEventHandler` alias. The Step Functions data-sync
    // pipeline resolves the alias non-strictly, so a duplicate can shadow one
    // module's data-sync handlers depending on import order.
    const aliasCount = this.explorerService.countCommandEventHandlerAliases?.(
      this.options.tableName,
    )
    if (typeof aliasCount === 'number') {
      if (aliasCount > 1) {
        // Warn (not throw) to preserve backward compatibility for existing
        // MasterModule + SettingModule deployments that already share a table.
        // Set `registerEventHandlerAlias: false` on the non-owning module for
        // deterministic single-owner behavior.
        if (this.diagnosticLog?.enabled === true) {
          this.diagnosticLog.emit('warn', {
            component: 'command',
            operation: 'initialize',
            outcome: 'unknown',
          })
        } else {
          this.logger.warn(
            `[${this.options.tableName}] ${aliasCount} CommandModule registrations own the ` +
              `'${this.options.tableName}_CommandEventHandler' alias. The Step Functions data-sync ` +
              `pipeline resolves it non-strictly, so which module's data-sync handlers run is ` +
              `import-order dependent. When MasterModule and ui-setting's SettingModule share this ` +
              `table, set 'registerEventHandlerAlias: false' on SettingModule so MasterModule owns ` +
              `the alias.`,
          )
        }
      }
      // This module deferred the alias but no other module owns it — the Step
      // Functions data-sync pipeline would fail at runtime on the first async
      // command. Fail fast at startup instead.
      if (
        aliasCount === 0 &&
        this.options.registerEventHandlerAlias === false
      ) {
        throw new Error(
          `[${this.options.tableName}] registerEventHandlerAlias:false was set, but no other ` +
            `CommandModule owns the '${this.options.tableName}_CommandEventHandler' alias for ` +
            `this table. Import the owning module (e.g. MasterModule) with a matching tableName, ` +
            `or remove registerEventHandlerAlias:false so this module owns the alias.`,
        )
      }
    }

    if (!this.options.disableDefaultHandler) {
      this[DATA_SYNC_HANDLER] = [this.dataSyncDdsHandler]
    }
    if (this.options.dataSyncHandlers?.length) {
      this[DATA_SYNC_HANDLER].push(
        ...this.options.dataSyncHandlers
          .map((HandlerClass) =>
            this.moduleRef.get(HandlerClass, { strict: false }),
          )
          .filter((handler) => !!handler),
      )
    }
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'command',
        operation: 'initialize',
        outcome: 'started',
      })
    } else {
      this.logger.debug('find data sync handlers from decorator')
    }
    const { dataSyncHandlers } = this.explorerService.exploreDataSyncHandlers(
      this.options.tableName,
    )

    this[DATA_SYNC_HANDLER].push(
      ...dataSyncHandlers
        .map((handler) => this.moduleRef.get(handler, { strict: false }))
        .filter((handler) => !!handler),
    )

    const allHandlers = this[DATA_SYNC_HANDLER]
    const seen = new Map<string, IDataSyncHandler>()
    const dupNames: string[] = []
    for (const h of allHandlers) {
      const name = h.constructor.name
      if (seen.has(name)) {
        dupNames.push(name)
      } else {
        seen.set(name, h)
      }
    }
    if (dupNames.length > 0) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('warn', {
          component: 'command',
          operation: 'initialize',
          outcome: 'unknown',
        })
      } else {
        this.logger.warn(
          `[${this.options.tableName}] Duplicate DataSyncHandler instances detected ` +
            `(${allHandlers.length} registered, ${seen.size} unique, ` +
            `duplicates: ${[...new Set(dupNames)].join(', ')}). ` +
            `Each @DataSyncHandler class must be registered as a provider in exactly one module.`,
        )
      }
    }
    this[DATA_SYNC_HANDLER] = [...seen.values()]
  }

  set tableName(name: string) {
    this[TABLE_NAME] = name
  }

  get tableName(): string {
    return this[TABLE_NAME]
  }

  get dataSyncHandlers() {
    // this.logger.debug(
    //   'dataSyncHandlers size:: ' + this[DATA_SYNC_HANDLER].length,
    // )
    return this[DATA_SYNC_HANDLER]
  }

  getDataSyncHandler(name: string): IDataSyncHandler {
    return this.dataSyncHandlers.find(
      (handler) => handler.constructor.name === name,
    )
  }

  async publishPartialUpdateSync(
    input: CommandPartialInputModel,
    options: ICommandOptions,
  ): Promise<CommandModel | null> {
    this.requireLegacyMethod()
    const item: CommandModel = await this.dataService.getItem({
      pk: input.pk,
      sk: input.sk,
    })

    if (!item || item.version !== input.version) {
      throw new BadRequestException(
        'Invalid input: item not found or version mismatch',
      )
    }
    if (!Object.keys(input).includes('ttl')) {
      delete item.ttl
    }
    const fullInput = mergeDeep({}, item, input, { version: item.version })

    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'command',
        operation: 'publish',
        outcome: 'started',
      })
    } else {
      this.logger.debug('publishPartialUpdateSync::', fullInput)
    }
    return await this.publishSync(fullInput, options)
  }

  async publishPartialUpdateAsync(
    input: CommandPartialInputModel,
    options: ICommandOptions,
  ): Promise<CommandModel | null> {
    this.requireLegacyMethod()
    let item: CommandModel
    if (input.version > VERSION_FIRST) {
      item = await this.getItem({
        pk: input.pk,
        sk: addSortKeyVersion(input.sk, input.version),
      })
    } else {
      item = await this.getLatestItem({
        pk: input.pk,
        sk: removeSortKeyVersion(input.sk),
      })
    }
    if (!item) {
      throw new BadRequestException('Invalid input key: item not found')
    }
    if (!Object.keys(input).includes('ttl')) {
      delete item.ttl
    }
    const fullInput = mergeDeep({}, item, input, { version: item.version })

    delete fullInput['syncMode']

    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'command',
        operation: 'publish',
        outcome: 'started',
      })
    } else {
      this.logger.debug('publishPartialUpdate::', fullInput)
    }
    return await this.publishAsync(fullInput, options)
  }

  /**
   * Override in a server-owned subclass to fence initial command acceptance.
   *
   * A named strict publication writer (`strictPublication`) calls the hook of
   * the module's resolved `CommandService`, so a subclass registered as that
   * module's `CommandService` also fences `StrictPublicationPort.publishAsync`.
   * Register such a subclass as a singleton. It may inject the publication
   * port, which accepts calls once its registration guard has run during
   * application bootstrap. On a
   * strict inline writer a hook error is classified like other publication
   * errors: `BadRequestException` is 400, `CommandAdmissionRejectedException`
   * and `ConditionalCheckFailedException` 409,
   * `CommandAdmissionContentionException` keeps its status, and any other error
   * becomes a generic 503 that is logged without its message. Nothing is
   * written.
   */
  protected async getCommandAdmissionConditions(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    command: Readonly<CommandModel>,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    options: ICommandOptions,
  ): Promise<ConditionCheck[]> {
    return []
  }

  /**
   * Strict publication reports an untyped hook error as a bare 503. Record that
   * it came from the hook, without its message, keys or stack.
   */
  private reportStrictAdmissionFailure(error: unknown): void {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('warn', {
        component: 'command',
        operation: 'validate',
        outcome: 'failed',
        errorCategory: 'unexpected',
      })
      return
    }
    // One string: a second string argument would become the logger context.
    this.logger.warn(
      `strict_inline_admission_hook_failed errorClass=${errorClassName(error)}`,
    )
  }

  /**
   * A strict read reports any store failure as a bare 503. Record that it
   * failed, without its message, keys or stack. The strict store has already
   * replaced the native error, so the class only tells a rejected stored item
   * (`StrictInlineDataRejected`) from an unavailable store
   * (`ServiceUnavailableException`); the native cause is not recoverable here.
   */
  private reportStrictReadFailure(error: unknown): void {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('warn', {
        component: 'command',
        operation: 'read',
        outcome: 'failed',
        errorCategory: 'unexpected',
      })
      return
    }
    // One string: a second string argument would become the logger context.
    this.logger.warn(
      `strict_inline_read_failed errorClass=${errorClassName(error)}`,
    )
  }

  private async persistInitialCommand(
    command: CommandModel,
    options: ICommandOptions,
  ): Promise<void> {
    let conditions: ConditionCheck[]
    try {
      const bound = this[COMMAND_ADMISSION_SOURCE]
      // Fail closed: an unbound strict writer must not fall back to the base hook.
      if (bound === null) throw new Error('Command admission source is unbound')
      const source = bound ?? this
      conditions = await source.getCommandAdmissionConditions(command, options)
    } catch (error) {
      if (this.strictInline) {
        // The hook's value is classified here only, then replaced.
        const rebuilt = rebuildStrictHookError(error)
        if (rebuilt) throw rebuilt
        try {
          this.reportStrictAdmissionFailure(error)
        } catch {
          // The generic 503 below is returned either way.
        }
        throw new ServiceUnavailableException(
          'Strict inline publication is unavailable',
        )
      }
      throw error
    }
    await this.dynamoDbService.putItemWithConditions(
      this.tableName,
      command,
      'attribute_not_exists(pk) AND attribute_not_exists(sk)',
      conditions,
    )
  }

  async publishSync(
    input: CommandInputModel,
    options: ICommandOptions,
  ): Promise<CommandModel | null> {
    this.requireLegacyMethod()
    const item = await this.dataService.getItem({ pk: input.pk, sk: input.sk })

    let inputVersion = input.version ?? VERSION_FIRST

    if (inputVersion === VERSION_LATEST) {
      inputVersion = item?.version ?? VERSION_FIRST
    } else if ((item?.version ?? 0) !== inputVersion) {
      throw new BadRequestException(
        'Invalid input version. The input version must be equal to the latest version',
      )
    }

    if (item && this.isNotCommandDirty(item, input)) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('debug', {
          component: 'command',
          operation: 'publish',
          outcome: 'started',
        })
      } else {
        this.logger.debug('publishSync:: command is not dirty, skipping update')
      }
      return null
    }

    const userContext = getUserContext(options.invokeContext)
    const requestId =
      options?.requestId || options.invokeContext?.context?.awsRequestId
    const sourceIp =
      options.invokeContext?.event?.requestContext?.http?.sourceIp
    const version = (item?.version ?? inputVersion) + 1

    const versionedSk = addSortKeyVersion(input.sk, version)

    const command: CommandModel = {
      ttl: await this.ttlService.calculateTtl(
        TableType.DATA,
        getTenantCode(input.pk),
      ),
      ...input,
      version,
      status: getCommandStatus('publish_sync', CommandStatus.STATUS_STARTED),
      syncMode: CommandSyncMode.SYNC,
      source: options?.source,
      requestId,
      createdAt: new Date(),
      updatedAt: item?.updatedAt ?? new Date(),
      createdBy: userContext.userId,
      updatedBy: item?.updatedBy ?? userContext.userId,
      createdIp: sourceIp,
      updatedIp: item?.updatedIp ?? sourceIp,
    }
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'command',
        operation: 'publish',
        outcome: 'started',
      })
    } else {
      this.logger.debug('publishSync::', command)
    }

    // 1. Write to Command table first (Immutable Audit Log)
    await this.persistInitialCommand({ ...command, sk: versionedSk }, options)

    try {
      // 2. SET_TTL_COMMAND: set TTL on the previous command version (matches SFN)
      await this.updateTtl({ pk: command.pk, sk: versionedSk })

      // 3. Write to History table before Data (matches SFN: HISTORY_COPY → SYNC_DATA).
      //    historyService.publish reads the current data row; it must run before
      //    dataService.publish so the snapshot is the pre-transition state.
      await this.historyService.publish({
        pk: command.pk,
        sk: removeSortKeyVersion(input.sk),
      })

      // 4. Write to Data table (same role as DataSyncDdsHandler in SYNC_DATA)
      await this.dataService.publish(command)

      // 5. Execute custom data sync handlers.
      //    Set versioned sk on command before calling handlers so they receive
      //    the same sk that the SFN path provides (sk@version, not raw sk).
      command.sk = versionedSk
      const targetSyncHandlers = this.dataSyncHandlers?.filter(
        (handler) => handler.type !== 'dynamodb',
      )
      await Promise.all(
        targetSyncHandlers.map((handler) => handler.up(command)),
      )

      // 6. Update Status to FINISHED and broadcast SNS notification
      await this.updateStatus(
        { pk: command.pk, sk: versionedSk },
        getCommandStatus('finish', CommandStatus.STATUS_FINISHED),
        requestId,
      )

      command.status = getCommandStatus('finish', CommandStatus.STATUS_FINISHED)
      return command
    } catch (error) {
      // Mark as failed if the synchronous pipeline breaks.
      // Wrap updateStatus so its own failure cannot mask the original error.
      try {
        await this.updateStatus(
          { pk: command.pk, sk: versionedSk },
          getCommandStatus('publish_sync', CommandStatus.STATUS_FAILED),
          requestId,
        )
      } catch (statusErr) {
        if (this.diagnosticLog?.enabled === true) {
          this.diagnosticLog.emit('warn', {
            component: 'command',
            operation: 'publish',
            outcome: 'unknown',
          })
        } else {
          this.logger.warn(
            `[publishSync] Failed to mark command as FAILED (pk=${command.pk}, sk=${versionedSk}): ` +
              `${statusErr instanceof Error ? statusErr.message : statusErr}`,
          )
        }
      }
      throw error
    }
  }

  async publishAsync(
    input: CommandInputModel,
    options: ICommandOptions,
  ): Promise<CommandModel | null> {
    try {
      if (this.strictInline) {
        const version = Object.getOwnPropertyDescriptor(input, 'version')?.value
        const sk = Object.getOwnPropertyDescriptor(input, 'sk')?.value
        const pk = Object.getOwnPropertyDescriptor(input, 'pk')?.value
        if (
          !Number.isSafeInteger(version) ||
          version < 0 ||
          version >= Number.MAX_SAFE_INTEGER ||
          typeof sk !== 'string' ||
          sk === '' ||
          sk.includes(VER_SEPARATOR) ||
          typeof pk !== 'string' ||
          pk === '' ||
          // DynamoDB key limits, checked on the persisted (versioned) form so
          // an oversized key is a 400 instead of a transport-level 503.
          Buffer.byteLength(pk, 'utf8') > DYNAMODB_PARTITION_KEY_BYTES ||
          Buffer.byteLength(addSortKeyVersion(sk, version + 1), 'utf8') >
            DYNAMODB_SORT_KEY_BYTES
        ) {
          throw new StrictInlineCommandRejected()
        }
        // Retain the validated key across the version and TTL reads.
        const validatedInput = { ...input, pk, sk, version }
        return await this.publishAsyncInternal(validatedInput, options)
      }
      return await this.publishAsyncInternal(input, options)
    } catch (error) {
      // Permanent request errors (including datastore size/shape rejections
      // and an unknown input version) stay 4xx so callers do not retry them.
      if (this.strictInline && error instanceof BadRequestException)
        throw new StrictInlineCommandRejected()
      if (
        this.strictInline &&
        error instanceof ConditionalCheckFailedException
      ) {
        throw new ConditionalCheckFailedException({
          message: 'The conditional request failed',
          $metadata: {},
        })
      }
      if (
        this.strictInline &&
        error instanceof CommandAdmissionRejectedException
      ) {
        throw new CommandAdmissionRejectedException()
      }
      if (
        this.strictInline &&
        error instanceof CommandAdmissionContentionException
      ) {
        throw new CommandAdmissionContentionException()
      }
      // Keep this branch list in step with rebuildStrictHookError.
      if (this.strictInline)
        throw new ServiceUnavailableException(
          'Strict inline publication is unavailable',
        )
      throw error
    }
  }

  private async publishAsyncInternal(
    input: CommandInputModel,
    options: ICommandOptions,
  ): Promise<CommandModel | null> {
    let inputVersion = input.version || VERSION_FIRST
    let item: CommandModel
    if (inputVersion === VERSION_LATEST) {
      item = await this.getLatestItem({
        pk: input.pk,
        sk: removeSortKeyVersion(input.sk),
      })
      inputVersion = item?.version || VERSION_FIRST
    } else if (inputVersion > VERSION_FIRST) {
      // check current version
      item = await this.getItem({
        pk: input.pk,
        sk: addSortKeyVersion(input.sk, inputVersion),
      })
      if (!item) {
        throw new BadRequestException(
          'Invalid input version. The input version must be equal to the latest version',
        )
      }
    }
    if (item && this.isNotCommandDirty(item, input)) {
      // do not update if command is not dirty
      return null
    }

    const userContext = getUserContext(options.invokeContext)
    const requestId =
      options?.requestId || options.invokeContext?.context?.awsRequestId
    const sourceIp =
      options.invokeContext?.event?.requestContext?.http?.sourceIp
    const version = inputVersion + 1

    const command: CommandModel = {
      ttl: await this.ttlService.calculateTtl(
        TableType.DATA,
        getTenantCode(input.pk),
      ),
      ...input,
      sk: addSortKeyVersion(input.sk, version),
      version,
      source: options?.source,
      requestId,
      createdAt: new Date(),
      updatedAt: new Date(),
      createdBy: userContext.userId,
      updatedBy: userContext.userId,
      createdIp: sourceIp,
      updatedIp: sourceIp,
    }
    if (this.strictInline) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('debug', {
          component: 'command',
          operation: 'publish',
          outcome: 'started',
        })
      } else {
        this.logger.debug('strict_inline_command_publish')
      }
    } else {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('debug', {
          component: 'command',
          operation: 'publish',
          outcome: 'started',
        })
      } else {
        this.logger.debug('publish::', command)
      }
    }
    await this.persistInitialCommand(command, options)
    await this.writeRywSessionIfApplicable(command, options)
    return command
  }

  /**
   * Records a short-lived session row so Repository can merge pending async
   * commands before the data table catches up. Only used after publishAsync —
   * publishSync writes data in the same request, so no session is needed.
   */
  private async writeRywSessionIfApplicable(
    command: CommandModel,
    options: ICommandOptions,
  ): Promise<void> {
    let userId: string | undefined
    try {
      userId = getUserContext(options.invokeContext)?.userId
    } catch {
      return
    }
    if (!userId) {
      return
    }

    const tenantCode = getTenantCode(command.pk)
    if (!tenantCode) {
      return
    }

    try {
      await this.sessionService.put(
        userId,
        tenantCode,
        this.options.tableName,
        command.id,
        command.version,
      )
    } catch (err) {
      if (this.strictInline) {
        if (this.diagnosticLog?.enabled === true) {
          this.diagnosticLog.emit('warn', {
            component: 'command',
            operation: 'write',
            outcome: 'unknown',
          })
        } else {
          this.logger.warn('strict_inline_session_unconfirmed')
        }
      } else {
        if (this.diagnosticLog?.enabled === true) {
          this.diagnosticLog.emit('warn', {
            component: 'command',
            operation: 'write',
            outcome: 'unknown',
          })
        } else {
          this.logger.warn('RYW session write failed (non-fatal)', err)
        }
      }
    }
  }

  async duplicate(key: DetailKey, options: ICommandOptions) {
    this.requireLegacyMethod()
    const item = await this.getItem(key)
    if (!item) {
      throw new BadRequestException('Invalid input key: item not found')
    }
    const userContext = getUserContext(options.invokeContext)

    item.version += 1
    item.sk = addSortKeyVersion(item.sk, item.version)
    item.source = 'duplicated'
    item.requestId =
      options?.requestId || options.invokeContext?.context?.awsRequestId
    item.updatedAt = new Date()
    item.updatedBy = userContext.userId
    item.updatedIp =
      options.invokeContext?.event?.requestContext?.http?.sourceIp

    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'command',
        operation: 'publish',
        outcome: 'started',
      })
    } else {
      this.logger.debug('duplicate::', item)
    }
    await this.persistInitialCommand(item, options)

    return item
  }

  async reSyncData() {
    this.requireLegacyMethod()
    const targetSyncHandlers = this.dataSyncHandlers?.filter(
      (handler) => handler.type !== 'dynamodb',
    )

    if (!targetSyncHandlers?.length) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('debug', {
          component: 'command',
          operation: 'write',
          outcome: 'started',
        })
      } else {
        this.logger.debug('no data sync handlers')
      }
      return
    }

    const dataTableName = this.dataService.tableName
    let startKey: DetailKey = undefined
    while (true) {
      const res = await this.dynamoDbService.listAllItems(
        dataTableName,
        startKey,
      )

      if (res?.items?.length) {
        for (const item of res.items) {
          item.sk = addSortKeyVersion(item.sk, item.version)
          for (const handler of targetSyncHandlers) {
            await handler.up(item)
          }
        }
      }

      startKey = res?.lastKey
      if (!startKey) {
        break
      }
    }
  }

  async updateStatus(key: DetailKey, status: string, notifyId?: string) {
    this.requireLegacyMethod()
    const item = await this.dynamoDbService.updateItem(this.tableName, key, {
      set: { status },
    })

    // notification via SNS
    await this.snsService.publish<INotification>({
      action: 'command-status',
      ...key,
      table: this.tableName,
      id: notifyId || `${this.tableName}#${key.pk}#${key.sk}`,
      tenantCode: key.pk.substring(key.pk.indexOf('#') + 1),
      content: { status, source: item?.source },
    })
  }

  /**
   * Retrieves a specific version from the command table, or delegates to
   * getLatestItem when the sort key does not contain VER_SEPARATOR.
   * The consistentRead option is forwarded to either read path.
   * Reads are eventually consistent when the option is omitted.
   *
   * @param key - The partition key and sort key
   * @param options - Set consistentRead to true for a strongly consistent read
   * @returns The command model, undefined if the specified version is not found,
   * or null if no latest version is found
   */
  async getItem(
    key: DetailKey,
    options?: { consistentRead?: boolean },
  ): Promise<CommandModel> {
    if (this.strictInline) {
      let observed: DetailKey
      try {
        const pk = Object.getOwnPropertyDescriptor(key, 'pk')?.value
        const sk = Object.getOwnPropertyDescriptor(key, 'sk')?.value
        const match = typeof sk === 'string' ? /@([1-9][0-9]*)$/.exec(sk) : null
        if (
          typeof pk !== 'string' ||
          !match ||
          !Number.isSafeInteger(Number(match[1]))
        )
          throw new StrictInlineCommandRejected()
        observed = { pk, sk }
      } catch {
        throw new StrictInlineCommandRejected()
      }
      try {
        return await this.dynamoDbService.getItem(this.tableName, observed, {
          consistentRead: true,
        })
      } catch (error) {
        try {
          this.reportStrictReadFailure(error)
        } catch {
          // The generic 503 below is returned either way.
        }
        throw new ServiceUnavailableException(
          'Strict inline command read is unavailable',
        )
      }
    }
    if (!key.sk.includes(VER_SEPARATOR)) {
      return this.getLatestItem(key, options)
    }
    return await this.dynamoDbService.getItem(this.tableName, key, options)
  }

  /**
   * Retrieves the latest command version by searching the command table,
   * starting from the version in the data table (or zero if absent).
   * The consistentRead option applies to the initial data-table read and every
   * command-table read during the search. Reads are eventually consistent when
   * the option is omitted.
   *
   * @param key - The partition key and sort key without a version suffix
   * @param options - Set consistentRead to true for a strongly consistent read
   * @returns The latest command model or null if not found
   */
  async getLatestItem(
    key: DetailKey,
    options?: { consistentRead?: boolean },
  ): Promise<CommandModel> {
    this.requireLegacyMethod()
    const lookUpStep = 5
    const dataItem = await this.dataService.getItem(key, options)
    let ver = (dataItem?.version || 0) + lookUpStep
    let isUp = true
    while (true) {
      if (ver <= VERSION_FIRST) {
        return null
      }

      const item = await this.getItem(
        {
          pk: key.pk,
          sk: addSortKeyVersion(key.sk, ver),
        },
        options,
      )
      if (item) {
        if (!isUp) {
          // look down
          return item
        }
        // continue look up
        ver += lookUpStep
      } else {
        // look down
        ver -= 1
        isUp = false
      }
    }
  }

  isNotCommandDirty(item: CommandModel, input: CommandInputModel) {
    const comparedKeys: (keyof CommandInputModel)[] = [
      'id',
      'code',
      'name',
      'tenantCode',
      'type',
      'isDeleted',
      'seq',
      'ttl',
      'attributes',
    ]

    const itemPicked = structuredClone(pickKeys(item, comparedKeys))
    const inputPicked = structuredClone(pickKeys(input, comparedKeys))
    // Normalize null/undefined: treat missing keys as null for comparison
    for (const key of comparedKeys) {
      if (!(key in itemPicked)) itemPicked[key] = null
      if (!(key in inputPicked)) inputPicked[key] = null
    }

    return isDeepStrictEqual(itemPicked, inputPicked)
  }

  async updateTtl(key: DetailKey) {
    this.requireLegacyMethod()
    const version = getSortKeyVersion(key.sk)
    const sk = removeSortKeyVersion(key.sk)
    if (version <= VERSION_FIRST + 1) {
      return null
    }

    const previousSk = addSortKeyVersion(sk, version - 1)

    const command = await this.dynamoDbService.getItem(this.tableName, {
      pk: key.pk,
      sk: previousSk,
    })
    if (!command) {
      return null
    }
    command.sk = previousSk
    const ttl = await this.ttlService.calculateTtl(
      TableType.COMMAND,
      getTenantCode(key.pk),
    )

    command.ttl = ttl

    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'command',
        operation: 'write',
        outcome: 'started',
      })
    } else {
      this.logger.debug('updateTtl::', command)
    }
    // Update only the TTL. Re-putting the whole row would re-serialize it with
    // this graph's rules and could move inline attributes of a strict-published
    // version to S3, which the strict reader then rejects.
    const updated = await this.dynamoDbService.updateTtlAttribute(
      this.tableName,
      { pk: key.pk, sk: previousSk },
      ttl,
    )
    return updated ? command : null
  }

  async updateTaskToken(key: DetailKey, token: string) {
    this.requireLegacyMethod()
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'command',
        operation: 'write',
        outcome: 'started',
      })
    } else {
      this.logger.debug(`Saving taskToken for ${key.pk}#${key.sk}`)
    }

    return await this.dynamoDbService.updateItem(this.tableName, key, {
      set: { taskToken: token },
    })
  }

  async getNextCommand(currentKey: DetailKey): Promise<CommandModel> {
    this.requireLegacyMethod()
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'command',
        operation: 'read',
        outcome: 'started',
      })
    } else {
      this.logger.debug(
        `Getting next command for ${currentKey.pk}#${currentKey.sk}`,
      )
    }

    const nextKey = {
      pk: currentKey.pk,
      sk: addSortKeyVersion(
        removeSortKeyVersion(currentKey.sk),
        getSortKeyVersion(currentKey.sk) + 1,
      ),
    }
    return await this.dynamoDbService.getItem(this.tableName, nextKey, {
      consistentRead: true,
    })
  }
}
