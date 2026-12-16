import { Test, TestingModule } from '@nestjs/testing'
import { createMock } from '@golevelup/ts-jest'
import { BadRequestException, ForbiddenException } from '@nestjs/common'
import {
  CommandService,
  DataService,
  DynamoDbService,
  IInvoke,
  S3Service,
  getUserContext,
} from '@mbc-cqrs-serverless/core'

import { DirectoryService } from './directory.service'
import { DynamoService } from './dynamodb.service'
import {
  MODULE_OPTIONS_TOKEN,
  PRISMA_SERVICE,
} from './directory.module-definition'
import { FilePermission, FileRole } from './dto/directory-attributes.dto'
import { DirectoryDataEntity } from './entity/directory-data.entity'

jest.mock('@mbc-cqrs-serverless/core', () => ({
  ...jest.requireActual('@mbc-cqrs-serverless/core'),
  getUserContext: jest.fn(),
}))

// Caller is tenant "mine", JWT email attacker@evil.com.
const ctx = (email?: string): IInvoke =>
  ({
    event: {
      requestContext: { authorizer: { jwt: { claims: { sub: 'u1', email } } } },
    },
  }) as any

const OWN_PK = 'DIRECTORY#mine'
const OTHER_PK = 'DIRECTORY#victim'

// Item readable only by victim@corp.com.
const restrictedItem = (pk = OWN_PK) =>
  ({
    pk,
    sk: 'item',
    id: `${pk}#item`,
    code: 'item',
    name: 'secret.pdf',
    version: 1,
    type: 'file',
    tenantCode: pk.split('#')[1],
    isDeleted: true,
    attributes: {
      parentId: null,
      ancestors: [],
      s3Key: 'mine/secret.pdf',
      owner: { email: 'victim@corp.com', ownerId: 'v1' },
      permission: {
        type: FilePermission.RESTRICTED,
        role: FileRole.TAKE_OWNERSHIP,
        users: [
          {
            email: 'victim@corp.com',
            role: FileRole.TAKE_OWNERSHIP,
            id: 'v1',
            type: 'EMAIL' as any,
          },
        ],
      },
      expirationTime: new Date(Date.now() + 86400000).toISOString(),
    },
  }) as unknown as DirectoryDataEntity

describe('DirectoryService tenant isolation & caller identity', () => {
  let service: DirectoryService
  let dataService: jest.Mocked<DataService>
  let commandService: jest.Mocked<CommandService>

  beforeEach(async () => {
    ;(getUserContext as jest.Mock).mockReturnValue({
      tenantCode: 'mine',
      userId: 'u1',
    })
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DirectoryService,
        { provide: CommandService, useValue: createMock<CommandService>() },
        { provide: DataService, useValue: createMock<DataService>() },
        {
          provide: S3Service,
          useValue: { client: { send: jest.fn() }, privateBucket: 'b' },
        },
        { provide: DynamoService, useValue: createMock<DynamoService>() },
        { provide: DynamoDbService, useValue: createMock<DynamoDbService>() },
        { provide: PRISMA_SERVICE, useValue: {} },
        { provide: MODULE_OPTIONS_TOKEN, useValue: {} },
      ],
    }).compile()
    service = module.get(DirectoryService)
    dataService = module.get(DataService)
    commandService = module.get(CommandService)
    dataService.getItem.mockResolvedValue(restrictedItem())
    commandService.getItem.mockResolvedValue(restrictedItem() as any)
  })

  const key = (pk: string) => ({ pk, sk: 'item' })
  const spoof = { email: 'victim@corp.com' }

  const calls: Record<string, (pk: string, o: any) => Promise<unknown>> = {
    findOne: (pk, o) => service.findOne(key(pk), o, spoof),
    findHistory: (pk, o) => service.findHistory(key(pk), o, spoof),
    restoreHistoryItem: (pk, o) =>
      service.restoreHistoryItem(key(pk), '1', spoof, o),
    restoreTemporary: (pk, o) => service.restoreTemporary(key(pk), spoof, o),
    rename: (pk, o) => service.rename(key(pk), { name: 'x', ...spoof }, o),
    move: (pk, o) => service.move(key(pk), { ...spoof }, o),
    copy: (pk, o) => service.copy(key(pk), { path: 'mine/x', ...spoof }, o),
    update: (pk, o) => service.update(key(pk), { name: 'x', ...spoof }, o),
    updatePermission: (pk, o) =>
      service.updatePermission(key(pk), { ...spoof }, o),
    remove: (pk, o) => service.remove(key(pk), o, spoof),
    removeFile: (pk, o) => service.removeFile(key(pk), o, spoof),
  }

  describe.each(Object.keys(calls))('%s', (name) => {
    it('rejects an item from another tenant before reading it', async () => {
      dataService.getItem.mockResolvedValue(restrictedItem(OTHER_PK))
      await expect(
        calls[name](OTHER_PK, { invokeContext: ctx('attacker@evil.com') }),
      ).rejects.toThrow(BadRequestException)
      expect(dataService.getItem).not.toHaveBeenCalled()
    })

    it('ignores the client-supplied email and uses the JWT email', async () => {
      await expect(
        calls[name](OWN_PK, { invokeContext: ctx('attacker@evil.com') }),
      ).rejects.toThrow(ForbiddenException)
    })
  })

  it('grants access when the JWT email itself is allowed', async () => {
    const res = await service.findOne(
      key(OWN_PK),
      { invokeContext: ctx('victim@corp.com') },
      { email: 'anything@else.com' },
    )
    expect(res.name).toBe('secret.pdf')
  })

  it('create checks parent write permission with the JWT email, not owner.email', async () => {
    await expect(
      service.create(
        {
          name: 'child',
          type: 'folder',
          attributes: {
            parentId: 'item',
            ancestors: ['item'],
            owner: { email: 'victim@corp.com', ownerId: 'v1' },
          },
        } as any,
        { invokeContext: ctx('attacker@evil.com') },
      ),
    ).rejects.toThrow(ForbiddenException)
  })

  it('copy refuses an S3 path outside the caller tenant prefix', async () => {
    await expect(
      service.copy(
        key(OWN_PK),
        { path: 'victim/dev/files' },
        { invokeContext: ctx('victim@corp.com') },
      ),
    ).rejects.toThrow(BadRequestException)
  })

  it('denies DOMAIN/RESTRICTED instead of crashing when the JWT has no email', () => {
    const user = { tenant: 'mine' }
    expect(
      service.checkPermissionObject(
        {
          type: FilePermission.DOMAIN,
          role: FileRole.READ,
          domain: { email: 'corp.com' },
        } as any,
        'mine',
        user,
      ),
    ).toBeNull()
    expect(
      service.checkPermissionObject(
        restrictedItem().attributes.permission as any,
        'mine',
        user,
      ),
    ).toBeNull()
  })
})
