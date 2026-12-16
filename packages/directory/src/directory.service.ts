import { CopyObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'
import {
  CommandPartialInputModel,
  CommandService,
  DataService,
  DetailDto,
  DynamoDbService,
  generateId,
  getAuthorizerClaims,
  getUserContext,
  ICommandOptions,
  ROLE_SYSTEM_ADMIN,
  S3Service,
  TableType,
  VER_SEPARATOR,
  VERSION_FIRST,
} from '@mbc-cqrs-serverless/core'
import { KEY_SEPARATOR } from '@mbc-cqrs-serverless/core'
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common'
import { ulid } from 'ulid'

import {
  DEFAULT_DIRECTORY_PK_PREFIX,
  DEFAULT_DIRECTORY_PRISMA_MODEL,
  DEFAULT_DIRECTORY_TABLE_NAME,
  DirectoryStorageModuleOptions,
  MODULE_OPTIONS_TOKEN,
  PRISMA_SERVICE,
} from './directory.module-definition'
import {
  DirectoryAttributes,
  FilePermission,
  FileRole,
  PermissionDto,
} from './dto/directory-attributes.dto'
import { DirectoryCommandDto } from './dto/directory-command.dto'
import { DirectoryCopyDto } from './dto/directory-copy.dto'
import { DirectoryCreateDto } from './dto/directory-create.dto'
import { DirectoryDetailDto } from './dto/directory-detail.dto'
import { DirectoryMoveDto } from './dto/directory-move.dto'
import { DirectoryRenameDto } from './dto/directory-rename.dto'
import {
  DirectoryUpdateDto,
  DirectoryUpdatePermissionAttributes,
  DirectoryUpdatePermissionDto,
} from './dto/directory-update.dto'
import { DynamoService } from './dynamodb.service'
import { DirectoryDataEntity } from './entity/directory-data.entity'
import { DirectoryDataListEntity } from './entity/directory-data-list.entity'
import { parsePk } from './helpers'

@Injectable()
export class DirectoryService {
  private readonly logger = new Logger(DirectoryService.name)
  private readonly tableName: string
  private readonly pkPrefix: string
  private readonly prismaModelName: string

  constructor(
    @Inject(MODULE_OPTIONS_TOKEN)
    private readonly moduleOptions: DirectoryStorageModuleOptions,
    @Inject(PRISMA_SERVICE)
    private readonly prismaService: any,
    private readonly commandService: CommandService,
    private readonly dataService: DataService,
    private readonly s3Service: S3Service,
    private readonly customDynamoService: DynamoService,
    private readonly dynamoDbService: DynamoDbService,
  ) {
    this.tableName = moduleOptions.tableName ?? DEFAULT_DIRECTORY_TABLE_NAME
    this.pkPrefix = moduleOptions.pkPrefix ?? DEFAULT_DIRECTORY_PK_PREFIX
    this.prismaModelName =
      moduleOptions.prismaModelName ?? DEFAULT_DIRECTORY_PRISMA_MODEL
  }

  /**
   * Caller identity for permission checks, taken from the JWT only.
   * Rejects items whose pk belongs to another tenant.
   * Client-supplied `email` fields on DTOs are ignored.
   */
  private getCaller(
    pk: string,
    opts: ICommandOptions,
  ): { email?: string; tenant: string } {
    const { tenantCode } = getUserContext(opts.invokeContext)
    let itemTenant: string
    try {
      itemTenant = parsePk(pk).tenantCode
    } catch {
      throw new BadRequestException('Invalid tenant code')
    }
    if (itemTenant !== tenantCode) {
      throw new BadRequestException('Invalid tenant code')
    }
    const { email } = getAuthorizerClaims(opts.invokeContext)
    return { email, tenant: tenantCode }
  }

  async create(createDto: DirectoryCreateDto, opts: ICommandOptions) {
    const { tenantCode } = getUserContext(opts.invokeContext)
    const pk = `${this.pkPrefix}${KEY_SEPARATOR}${tenantCode}`
    const sk = ulid()

    const attrs = createDto.attributes as DirectoryAttributes

    const parentId = attrs.parentId
    const ancestors = attrs.ancestors

    const isRoot = !parentId && ancestors.length === 0
    let newAncestors = []

    if (!isRoot) {
      const parenDto = { pk, sk: parentId }
      const allowPermissions = [
        FileRole.WRITE,
        FileRole.CHANGE_PERMISSION,
        FileRole.TAKE_OWNERSHIP,
      ]
      const user = this.getCaller(pk, opts)

      const canWrite = await this.hasPermission(
        parenDto,
        allowPermissions,
        user,
      )

      if (!canWrite) {
        throw new ForbiddenException(
          'You do not have permission to create items in this folder.',
        )
      }

      const parentAttrs = await this.getItemAttributes(parenDto)
      const parentAncestors = parentAttrs.ancestors || []
      newAncestors = [...parentAncestors, parentId]
    }

    const directory = new DirectoryCommandDto({
      pk,
      sk,
      id: generateId(pk, sk),
      tenantCode,
      code: sk,
      type: createDto.type,
      version: VERSION_FIRST,
      name: createDto.name,
      attributes: { ...createDto.attributes, ancestors: newAncestors },
    })
    const item = await this.commandService.publishAsync(directory, opts)

    return new DirectoryDataEntity(item as DirectoryDataEntity)
  }

  /**
   * File count and total file size grouped by tenant.
   *
   * A `system_admin` caller receives every tenant. Any other caller receives
   * only their own tenant (taken from the JWT); a caller without a resolved
   * tenant is rejected. A tenant-wide `system_admin` (a `custom:roles` entry
   * without a tenant) needs no home tenant.
   */
  async getTenantFileSizeSummary(opts: ICommandOptions) {
    if (!opts?.invokeContext) {
      throw new ForbiddenException(
        'You do not have permission to read the file size summary.',
      )
    }
    const { tenantCode, tenantRoles } = getUserContext(opts.invokeContext)
    // getUserContext resolves no roles without a tenant, so a system_admin
    // with no home tenant is recognised from the claim's tenant-wide entries.
    const isSystemAdmin = tenantCode
      ? (tenantRoles ?? []).includes(ROLE_SYSTEM_ADMIN)
      : this.hasTenantWideSystemAdminRole(opts)
    if (!isSystemAdmin && !tenantCode) {
      throw new ForbiddenException(
        'You do not have permission to read the file size summary.',
      )
    }

    const fileSizeSummary = await this.prismaService[
      this.prismaModelName
    ].groupBy({
      by: ['tenantCode'],

      ...(isSystemAdmin ? {} : { where: { tenantCode } }),

      _sum: {
        fileSize: true,
      },

      _count: {
        _all: true,
      },

      orderBy: {
        _sum: {
          fileSize: 'desc',
        },
      },
    })

    return fileSizeSummary
  }

  /**
   * Whether the JWT's `custom:roles` grants `system_admin` without a tenant.
   * A tenant-scoped `system_admin` entry is not counted here; it applies once
   * that tenant is resolved.
   */
  private hasTenantWideSystemAdminRole(opts: ICommandOptions): boolean {
    const raw = getAuthorizerClaims(opts.invokeContext)?.['custom:roles']
    let roles: unknown
    try {
      roles = JSON.parse(raw || '[]')
    } catch {
      return false
    }
    return (
      Array.isArray(roles) &&
      roles.some(
        (entry) =>
          entry?.role === ROLE_SYSTEM_ADMIN &&
          !(typeof entry.tenant === 'string' && entry.tenant.trim()),
      )
    )
  }

  async copy(
    detailDto: DetailDto,
    copyDto: DirectoryCopyDto,
    opts: ICommandOptions,
  ) {
    const user = this.getCaller(detailDto.pk, opts)
    const { tenantCode, userId } = getUserContext(opts.invokeContext)
    const { path, parentId } = copyDto

    const data = (await this.dataService.getItem(
      detailDto,
    )) as DirectoryDataEntity

    if (!data) {
      throw new NotFoundException('Directory not found!')
    }

    const canRead = await this.hasPermission(
      { pk: data.pk, sk: data.sk },
      [
        FileRole.READ,
        FileRole.WRITE,
        FileRole.CHANGE_PERMISSION,
        FileRole.TAKE_OWNERSHIP,
      ],
      user,
    )
    if (!canRead) {
      throw new ForbiddenException(
        'You do not have permission to read this item.',
      )
    }

    const pk = `${this.pkPrefix}${KEY_SEPARATOR}${tenantCode}`
    const sk = ulid()
    const attrs = data.attributes as DirectoryAttributes
    let newAncestors = []

    if (parentId) {
      const parenDto = { pk, sk: parentId }
      const parentAttrs = await this.getItemAttributes(parenDto)
      const parentAncestors = parentAttrs.ancestors || []
      newAncestors = [...parentAncestors, parentId]
    }

    // Copy target must stay under the caller's tenant prefix.
    if (!path?.toLowerCase().startsWith(`${tenantCode.toLowerCase()}/`)) {
      throw new BadRequestException('Invalid path')
    }

    const oldKey = data.attributes.s3Key
    const s3Key = `${path}/${data.name}`

    await this.s3Service.client.send(
      new CopyObjectCommand({
        Bucket: this.s3Service.privateBucket,
        CopySource: encodeURIComponent(
          `${this.s3Service.privateBucket}/${oldKey}`,
        ),
        Key: s3Key,
      }),
    )

    const directory = new DirectoryCommandDto({
      pk,
      sk,
      id: generateId(pk, sk),
      tenantCode,
      code: sk,
      type: data.type,
      version: VERSION_FIRST,
      name: data.name,
      attributes: {
        ...attrs,
        s3Key: s3Key,
        ancestors: newAncestors,
        parentId: parentId,

        owner: { email: user.email, ownerId: userId },
      },
    })
    const item = await this.commandService.publishAsync(directory, opts)

    return new DirectoryDataEntity(item as DirectoryDataEntity)
  }

  async move(
    detailDto: DetailDto,
    copyDto: DirectoryMoveDto,
    opts: ICommandOptions,
  ) {
    const user = this.getCaller(detailDto.pk, opts)
    const { tenant: tenantCode } = user
    const { parentId } = copyDto

    const data = (await this.dataService.getItem(
      detailDto,
    )) as DirectoryDataEntity

    if (!data) {
      throw new NotFoundException('Directory not found!')
    }

    const allowPermissions = [
      FileRole.WRITE,
      FileRole.CHANGE_PERMISSION,
      FileRole.TAKE_OWNERSHIP,
    ]
    const itemDto = { pk: data.pk, sk: data.sk }
    const canModify = await this.hasPermission(itemDto, allowPermissions, user)

    if (!canModify) {
      throw new ForbiddenException(
        'You do not have permission to modify this item.',
      )
    }

    const pk = `${this.pkPrefix}${KEY_SEPARATOR}${tenantCode}`
    const sk = ulid()
    const attrs = data.attributes as DirectoryAttributes
    let newAncestors = []

    if (parentId) {
      const parenDto = { pk, sk: parentId }
      const parentAttrs = await this.getItemAttributes(parenDto)
      const parentAncestors = parentAttrs.ancestors || []
      newAncestors = [...parentAncestors, parentId]
    }

    if (newAncestors.includes(data.sk)) {
      throw new BadRequestException(
        'Cannot move a folder into one of its subfolders.',
      )
    }

    const directory = new DirectoryCommandDto({
      pk,
      sk,
      id: generateId(pk, sk),
      tenantCode,
      code: sk,
      type: data.type,
      version: VERSION_FIRST,
      name: data.name,
      attributes: { ...attrs, ancestors: newAncestors, parentId: parentId },
    })
    const item = await this.commandService.publishAsync(directory, opts)

    return new DirectoryDataEntity(item as DirectoryDataEntity)
  }

  async getItemAttributes(detailDto: DetailDto): Promise<DirectoryAttributes> {
    const item = await this.dataService.getItem(detailDto)
    if (!item) {
      throw new NotFoundException('Directory not found!')
    }
    this.logger.debug('item:', item)

    return item.attributes as DirectoryAttributes
  }

  async getItem(detailDto: DetailDto): Promise<DirectoryDataEntity> {
    const item = await this.dataService.getItem(detailDto)
    if (!item) {
      throw new NotFoundException('Directory not found!')
    }
    this.logger.debug('item:', item)

    return item as DirectoryDataEntity
  }

  async hasPermission(
    itemId: DetailDto,
    requiredRole: FileRole[],
    user?: { email?: string; tenant?: string },
  ): Promise<boolean> {
    const effectiveRole = await this.getEffectiveRole(itemId, user)
    if (!effectiveRole) {
      return false // No permission found
    }

    return requiredRole.includes(effectiveRole)
  }

  async getEffectiveRole(
    itemId: DetailDto,
    user?: { email?: string; tenant?: string },
  ): Promise<FileRole | null> {
    let attributes: DirectoryAttributes
    let item: DirectoryDataEntity
    try {
      item = await this.getItem(itemId)
      attributes = item.attributes as DirectoryAttributes
    } catch {
      return null
    }

    const { permission, parentId, inheritance, expirationTime } = attributes

    if (permission) {
      const now = Date.now()
      const expirationDate = new Date(expirationTime)
      const expirationTimestamp = expirationDate.getTime()
      const isExpired = expirationTimestamp <= now
      if (isExpired) {
        return null
      }

      const role = this.checkPermissionObject(permission, item.tenantCode, user)
      if (role) {
        return role
      }
    }

    if (inheritance === false) {
      return null
    }

    if (!parentId) {
      return null
    }

    const parentDto = { pk: itemId.pk, sk: parentId }

    return this.getEffectiveRole(parentDto, user)
  }

  checkPermissionObject(
    permission: PermissionDto,
    tenantCode: string,
    user?: { email?: string; tenant?: string },
  ): FileRole | null {
    switch (permission.type) {
      case FilePermission.GENERAL:
        return permission.role

      case FilePermission.DOMAIN:
        const requiredDomain = permission.domain?.email
        const userDomain = user?.email?.split('@')[1]
        if (requiredDomain && userDomain === requiredDomain) {
          return permission.role
        }
        break

      case FilePermission.RESTRICTED:
        const permUser = permission.users.find(
          (item) => !!user?.email && item.email === user.email,
        )
        if (permUser) {
          return permUser.role
        }
        break

      case FilePermission.TENANT:
        if (user?.tenant && tenantCode === user.tenant) {
          return permission.role
        }
        break
    }

    return null
  }

  async findOne(
    detailDto: DetailDto,
    opts: ICommandOptions,
    // Kept for API compatibility; caller email now comes from the JWT.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    queryDto?: DirectoryDetailDto,
  ): Promise<DirectoryDataEntity> {
    const user = this.getCaller(detailDto.pk, opts)
    const allowPermissions = [
      FileRole.READ,
      FileRole.WRITE,
      FileRole.CHANGE_PERMISSION,
      FileRole.TAKE_OWNERSHIP,
    ]

    const canRead = await this.hasPermission(detailDto, allowPermissions, user)

    if (!canRead) {
      throw new ForbiddenException(
        'You do not have permission to read this item.',
      )
    }

    const item = await this.dataService.getItem(detailDto)
    if (!item) {
      throw new NotFoundException('Directory not found!')
    }
    this.logger.debug('item:', item)

    return new DirectoryDataEntity(item as DirectoryDataEntity)
  }

  async findHistory(
    detailDto: DetailDto,
    opts: ICommandOptions,
    // Kept for API compatibility; caller email now comes from the JWT.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    queryDto?: DirectoryDetailDto,
  ): Promise<DirectoryDataListEntity> {
    const user = this.getCaller(detailDto.pk, opts)
    const allowPermissions = [
      FileRole.READ,
      FileRole.WRITE,
      FileRole.CHANGE_PERMISSION,
      FileRole.TAKE_OWNERSHIP,
    ]

    const canRead = await this.hasPermission(detailDto, allowPermissions, user)

    if (!canRead) {
      throw new ForbiddenException(
        'You do not have permission to read this item.',
      )
    }

    const item = await this.dataService.getItem(detailDto)
    if (!item) {
      throw new NotFoundException('Directory not found!')
    }

    this.logger.debug('item:', item)

    const query = {
      skExpression: 'begins_with(sk, :typeCode)',
      skAttributeValues: { ':typeCode': `${item.code}${VER_SEPARATOR}` },
    }

    const table = this.dynamoDbService.getTableName(
      this.tableName,
      TableType.HISTORY,
    )
    const directoryHistories = await this.customDynamoService.listItemsByPk(
      table,
      item.pk,
      query,
    )

    const directoryHistory = directoryHistories.items?.sort(
      (a, b) => b.version - a.version,
    )
    const result = [item, ...directoryHistory]

    return new DirectoryDataListEntity({
      total: result.length,
      items: result.map(
        (item) => new DirectoryDataEntity(item as DirectoryDataEntity),
      ),
    })
  }

  async restoreHistoryItem(
    detailDto: DetailDto,
    version: string,
    queryDto: DirectoryDetailDto,
    opts: ICommandOptions,
  ): Promise<DirectoryDataEntity> {
    const user = this.getCaller(detailDto.pk, opts)
    const item = await this.commandService.getItem({
      pk: detailDto.pk,
      sk: `${detailDto.sk}${VER_SEPARATOR}${version}`,
    })
    if (!item) {
      throw new NotFoundException('Directory version not found')
    }

    const latestItem = await this.dataService.getItem(detailDto)

    const allowPermissions = [
      FileRole.WRITE,
      FileRole.CHANGE_PERMISSION,
      FileRole.TAKE_OWNERSHIP,
    ]

    const canWrite = await this.hasPermission(detailDto, allowPermissions, user)

    if (!canWrite) {
      throw new ForbiddenException(
        'You do not have permission to write this item.',
      )
    }

    const cmdDto: DirectoryCommandDto = {
      pk: detailDto.pk,
      sk: detailDto.sk,
      version: latestItem.version,
      name: item.name,
      id: item.id,
      tenantCode: item.tenantCode,
      code: item.code,
      type: item.type,
      attributes: {
        ...item.attributes,
        owner: {
          email: item.attributes.owner.email,
          ownerId: item.attributes.owner.ownerId,
        },
      },
    }
    const command = await this.commandService.publishAsync(cmdDto, opts)

    return new DirectoryDataEntity(command as DirectoryDataEntity)
  }

  async restoreTemporary(
    detailDto: DetailDto,
    queryDto: DirectoryDetailDto,
    opts: ICommandOptions,
  ): Promise<DirectoryDataEntity> {
    const user = this.getCaller(detailDto.pk, opts)
    const data = (await this.dataService.getItem(
      detailDto,
    )) as DirectoryDataEntity

    if (!data) {
      throw new NotFoundException('Directory not found!')
    }

    if (!data.isDeleted) {
      throw new BadRequestException('Directory is not deleted!')
    }

    const allowPermissions = [
      FileRole.WRITE,
      FileRole.CHANGE_PERMISSION,
      FileRole.TAKE_OWNERSHIP,
    ]

    const canWrite = await this.hasPermission(detailDto, allowPermissions, user)
    if (!canWrite) {
      throw new ForbiddenException(
        'You do not have permission to write this item.',
      )
    }

    const cmdDto = new DirectoryCommandDto({
      pk: data.pk,
      sk: data.sk,
      version: data.version,
      name: data.name,
      isDeleted: false,
      attributes: {
        ...data.attributes,
      },
      code: data.code,
      tenantCode: data.tenantCode,
      type: data.type,
    })

    const item = await this.commandService.publishPartialUpdateAsync(
      cmdDto,
      opts,
    )

    return new DirectoryDataEntity(item as DirectoryDataEntity)
  }

  async update(
    detailDto: DetailDto,
    updateDto: DirectoryUpdateDto,
    opts: ICommandOptions,
  ): Promise<DirectoryDataEntity> {
    const user = this.getCaller(detailDto.pk, opts)

    const data = (await this.dataService.getItem(
      detailDto,
    )) as DirectoryDataEntity

    if (!data) {
      throw new NotFoundException('Directory not found!')
    }

    const allowPermissions = [
      FileRole.CHANGE_PERMISSION,
      FileRole.TAKE_OWNERSHIP,
    ]

    if (!updateDto.attributes?.permission) {
      allowPermissions.push(FileRole.WRITE)
    }

    const itemDto = { pk: data.pk, sk: data.sk }
    const attrs = updateDto.attributes as DirectoryAttributes
    const canModify = await this.hasPermission(itemDto, allowPermissions, user)

    if (!canModify) {
      throw new ForbiddenException(
        'You do not have permission to modify this item.',
      )
    }

    if (attrs && attrs.parentId !== data.attributes.parentId) {
      throw new BadRequestException(
        'Cannot change parentId with this API. Please use the /move endpoint.',
      )
    }

    const commandDto = new DirectoryCommandDto({
      pk: data.pk,
      sk: data.sk,
      version: data.version,
      name: updateDto.name ?? data.name,
      isDeleted: updateDto.isDeleted ?? data.isDeleted,
      attributes: { ...data.attributes, ...attrs },
    })

    const item = await this.commandService.publishPartialUpdateAsync(
      commandDto,
      opts,
    )

    return new DirectoryDataEntity(item as DirectoryDataEntity)
  }

  async updatePermission(
    detailDto: DetailDto,
    updateDto: DirectoryUpdatePermissionDto,
    opts: ICommandOptions,
  ): Promise<DirectoryDataEntity> {
    const user = this.getCaller(detailDto.pk, opts)

    const data = (await this.dataService.getItem(
      detailDto,
    )) as DirectoryDataEntity

    if (!data) {
      throw new NotFoundException('Directory not found!')
    }

    const allowPermissions = [
      FileRole.CHANGE_PERMISSION,
      FileRole.TAKE_OWNERSHIP,
    ]

    if (!updateDto.attributes?.permission) {
      allowPermissions.push(FileRole.WRITE)
    }

    const itemDto = {
      pk: data.pk,
      sk: data.sk,
    }

    const attrs = updateDto.attributes as DirectoryUpdatePermissionAttributes
    const canModify = await this.hasPermission(itemDto, allowPermissions, user)

    if (!canModify) {
      throw new ForbiddenException(
        'You do not have permission to modify this item.',
      )
    }

    const commandDto = new DirectoryCommandDto({
      pk: data.pk,
      sk: data.sk,
      version: data.version,
      name: data.name,
      attributes: {
        ...data.attributes,
        inheritance: attrs.inheritance,
        permission: attrs.permission,
      },
    })

    const item = await this.commandService.publishPartialUpdateAsync(
      commandDto,
      opts,
    )
    return new DirectoryDataEntity(item as DirectoryDataEntity)
  }

  async rename(
    detailDto: DetailDto,
    updateDto: DirectoryRenameDto,
    opts: ICommandOptions,
  ): Promise<DirectoryDataEntity> {
    const user = this.getCaller(detailDto.pk, opts)

    const data = (await this.dataService.getItem(
      detailDto,
    )) as DirectoryDataEntity

    if (!data) {
      throw new NotFoundException('Directory not found!')
    }

    const allowPermissions = [
      FileRole.WRITE,
      FileRole.CHANGE_PERMISSION,
      FileRole.TAKE_OWNERSHIP,
    ]
    const itemDto = { pk: data.pk, sk: data.sk }
    const canModify = await this.hasPermission(itemDto, allowPermissions, user)

    if (!canModify) {
      throw new ForbiddenException(
        'You do not have permission to modify this item.',
      )
    }

    const commandDto = new DirectoryCommandDto({
      pk: data.pk,
      sk: data.sk,
      version: data.version,
      name: updateDto.name ?? data.name,
      attributes: { ...data.attributes },
    })

    const item = await this.commandService.publishPartialUpdateAsync(
      commandDto,
      opts,
    )

    return new DirectoryDataEntity(item as DirectoryDataEntity)
  }

  async remove(
    key: DetailDto,
    opts: ICommandOptions,
    // Kept for API compatibility; caller email now comes from the JWT.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    queryDto?: DirectoryDetailDto,
  ) {
    const user = this.getCaller(key.pk, opts)

    const data = (await this.dataService.getItem(key)) as DirectoryDataEntity
    if (!data) {
      throw new NotFoundException('Directory item not found')
    }

    const allowPermissions = [FileRole.DELETE, FileRole.TAKE_OWNERSHIP]
    const itemDto = { pk: data.pk, sk: data.sk }
    const canModify = await this.hasPermission(itemDto, allowPermissions, user)

    if (!canModify) {
      throw new ForbiddenException(
        'You do not have permission to modify this item.',
      )
    }

    const commandDto: CommandPartialInputModel = {
      pk: data.pk,
      sk: data.sk,
      version: data.version,
      isDeleted: true,
    }
    const item = await this.commandService.publishPartialUpdateAsync(
      commandDto,
      opts,
    )

    return new DirectoryDataEntity(item as any)
  }

  async removeFile(
    key: DetailDto,
    opts: ICommandOptions,
    // Kept for API compatibility; caller email now comes from the JWT.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    queryDto?: DirectoryDetailDto,
  ) {
    const user = this.getCaller(key.pk, opts)

    const data = (await this.dataService.getItem(key)) as DirectoryDataEntity
    if (!data) {
      throw new NotFoundException('File not found')
    }

    const allowPermissions = [FileRole.DELETE, FileRole.TAKE_OWNERSHIP]
    const itemDto = {
      pk: data.pk,
      sk: data.sk,
    }
    const canModify = await this.hasPermission(itemDto, allowPermissions, user)
    if (!canModify) {
      throw new ForbiddenException(
        'You do not have permission to modify this item.',
      )
    }

    if (data.attributes.s3Key) {
      await this.s3Service.client.send(
        new DeleteObjectCommand({
          Bucket: this.s3Service.privateBucket,
          Key: data.attributes.s3Key,
        }),
      )
    }

    const commandDto: CommandPartialInputModel = {
      pk: data.pk,
      sk: data.sk,
      version: data.version,
      isDeleted: true,
      attributes: {
        s3Key: null,
      },
    }
    const item = await this.commandService.publishPartialUpdateAsync(
      commandDto,
      opts,
    )

    return new DirectoryDataEntity(item as any)
  }
}
