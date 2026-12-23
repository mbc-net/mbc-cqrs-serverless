import { DataService, CommandService, IInvoke } from '@mbc-cqrs-serverless/core'
import { BadRequestException } from '@nestjs/common'

import { MasterBulkController } from '../controllers/master-bulk.controller'
import { MasterDataEntity } from '../entities'
import { MasterDataService } from './master-data.service'
import { MasterSettingService } from './master-setting.service'

type WriteKey = Readonly<{
  settingCode: string
  code?: string
  tenantCode?: string
}>

const invoke = {
  event: {
    requestContext: {
      authorizer: {
        jwt: { claims: { sub: 'actor', 'custom:tenant': 'tenant' } },
      },
    },
  },
} as IInvoke

/** A server-owned namespace policy; no request flag selects this subclass. */
class ScopedDataService extends MasterDataService {
  readonly validations: { item: WriteKey; context: IInvoke }[] = []

  protected validateDataWriteKey(
    item: WriteKey,
    context: IInvoke,
    validateDefault: () => void,
  ): void {
    this.validations.push({ item: { ...item }, context })
    if (item.settingCode === 'SCOPED' && item.code === 'group#item') return
    validateDefault()
  }
}

const methods = [
  'create',
  'upsert',
  'createSetting',
  'upsertSetting',
  'createBulk',
  'upsertBulk',
] as const
type Method = (typeof methods)[number]
const dto = (overrides: Record<string, unknown> = {}) => ({
  tenantCode: 'tenant',
  settingCode: 'SCOPED',
  code: 'group#item',
  name: 'Synthetic record',
  seq: 1,
  attributes: { value: 'synthetic' },
  ...overrides,
})

function fixture(Scoped = true) {
  const data = { getItem: jest.fn().mockResolvedValue(null) }
  const commands = {
    publishAsync: jest.fn(async (command) => ({
      ...command,
      version: 1,
      createdAt: new Date('2026-11-27T00:00:00Z'),
    })),
  }
  const prisma = {
    master: {
      aggregate: jest.fn().mockResolvedValue({ _max: { seq: 4 } }),
    },
  }
  const service = Scoped
    ? new ScopedDataService(
        prisma,
        commands as unknown as CommandService,
        data as unknown as DataService,
      )
    : new MasterDataService(
        prisma,
        commands as unknown as CommandService,
        data as unknown as DataService,
      )
  return { service, data, commands, prisma }
}

function run(service: MasterDataService, method: Method, input = dto()) {
  if (method === 'create' || method === 'upsert')
    return service[method](input, { invokeContext: invoke })
  if (method === 'createBulk' || method === 'upsertBulk')
    return service[method]({ items: [input] }, invoke)
  return service[method](input, invoke)
}

describe('MasterDataService server-owned key validation hook', () => {
  it.each(methods)(
    'uses the scoped policy on %s without changing the stored key',
    async (method) => {
      const f = fixture()
      await run(f.service, method)
      expect(f.commands.publishAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          sk: 'SCOPED#group#item',
          code: 'group#item',
        }),
        { invokeContext: invoke },
      )
      expect(
        (f.service as ScopedDataService).validations.length,
      ).toBeGreaterThan(0)
      expect(
        (f.service as ScopedDataService).validations.every(
          (call) => call.context === invoke,
        ),
      ).toBe(true)
    },
  )

  it.each(methods)(
    'keeps default # rejection before I/O on %s',
    async (method) => {
      const f = fixture(false)
      await expect(run(f.service, method)).rejects.toBeInstanceOf(
        BadRequestException,
      )
      expect(f.data.getItem).not.toHaveBeenCalled()
      expect(f.prisma.master.aggregate).not.toHaveBeenCalled()
      expect(f.commands.publishAsync).not.toHaveBeenCalled()
    },
  )

  it.each(['createBulk', 'upsertBulk'] as const)(
    'preflights every %s item before any I/O',
    async (method) => {
      const f = fixture()
      await expect(
        f.service[method](
          { items: [dto(), dto({ settingCode: 'OTHER', code: 'bad@1' })] },
          invoke,
        ),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect((f.service as ScopedDataService).validations).toHaveLength(2)
      expect(f.data.getItem).not.toHaveBeenCalled()
      expect(f.prisma.master.aggregate).not.toHaveBeenCalled()
      expect(f.commands.publishAsync).not.toHaveBeenCalled()
    },
  )

  it.each(['', 'OTHER#NAMESPACE', 'MASTER_SETTING'])(
    'does not waive default validation for settingCode %p',
    async (settingCode) => {
      const f = fixture()
      await expect(
        run(f.service, 'create', dto({ settingCode, code: 'item' })),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect((f.service as ScopedDataService).validations).toHaveLength(1)
      expect(f.data.getItem).not.toHaveBeenCalled()
      expect(f.commands.publishAsync).not.toHaveBeenCalled()
    },
  )

  it('preserves SDK seq preparation and entity/date return values', async () => {
    const f = fixture()
    const result = await run(
      f.service,
      'createSetting',
      dto({ seq: undefined }),
    )
    expect(f.prisma.master.aggregate).toHaveBeenCalledWith({
      _max: { seq: true },
      where: {
        tenantCode: 'tenant',
        masterType: 'MASTER_DATA',
        masterTypeCode: 'SCOPED',
      },
    })
    expect(f.commands.publishAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        seq: 5,
        attributes: { value: 'synthetic', seq: 5 },
      }),
      { invokeContext: invoke },
    )
    expect(result).toBeInstanceOf(MasterDataEntity)
    expect((result as MasterDataEntity).createdAt).toEqual(
      new Date('2026-11-27T00:00:00Z'),
    )
  })

  it('preserves optional server owner preparation and hides reserved attributes', async () => {
    const f = fixture()
    const access = {
      prepareDataOwner: jest.fn().mockResolvedValue('server-owner'),
    }
    Object.defineProperty(f.service, 'access', { value: access })
    const result = await f.service.create(
      dto({
        systemId: 'forged',
        attributes: { value: 'synthetic', __systemId: 'forged' },
      }),
      { invokeContext: invoke },
    )
    expect(access.prepareDataOwner).toHaveBeenCalledWith(
      { tenantCode: 'tenant', settingCode: 'SCOPED', existing: null },
      { invokeContext: invoke },
    )
    expect(f.commands.publishAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        attributes: { value: 'synthetic', __systemId: 'server-owner' },
      }),
      { invokeContext: invoke },
    )
    expect(f.commands.publishAsync.mock.calls[0][0]).not.toHaveProperty(
      'systemId',
    )
    expect(result).toMatchObject({
      systemId: 'server-owner',
      attributes: { value: 'synthetic' },
    })
  })

  it('preserves no-op results without requestId and create duplicate rejection', async () => {
    const f = fixture()
    const existing = {
      ...dto(),
      pk: 'MASTER#tenant',
      sk: 'SCOPED#group#item',
      version: 3,
      requestId: 'old-request',
      isDeleted: false,
    }
    f.data.getItem.mockResolvedValue(existing)
    f.commands.publishAsync.mockResolvedValue(null)
    const result = await run(f.service, 'upsert')
    expect(result).toBeInstanceOf(MasterDataEntity)
    expect(result).toMatchObject({ version: 3 })
    expect(result).not.toHaveProperty('requestId')
    f.commands.publishAsync.mockClear()
    await expect(run(f.service, 'create')).rejects.toThrow(
      'Master data already exists',
    )
    expect(f.commands.publishAsync).not.toHaveBeenCalled()
  })

  it('keeps default code generation for a bulk item without code', async () => {
    const f = fixture()
    await run(
      f.service,
      'createBulk',
      dto({ settingCode: 'OTHER', code: undefined }),
    )
    const command = f.commands.publishAsync.mock.calls[0][0]
    expect(command.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/)
    expect(command.sk).toBe('OTHER#' + command.code)
  })

  it.each(methods)(
    'rejects an asynchronous override on %s before any write',
    async (method) => {
      class AsyncPolicy extends MasterDataService {
        protected validateDataWriteKey(): void {
          // Violates the synchronous contract; the rejection must not be lost.
          return Promise.reject(
            new BadRequestException('denied'),
          ) as unknown as void
        }
      }
      const f = fixture(false)
      const service = new AsyncPolicy(
        f.prisma,
        f.commands as unknown as CommandService,
        f.data as unknown as DataService,
      )
      const unhandled = jest.fn()
      process.on('unhandledRejection', unhandled)
      try {
        await expect(run(service, method)).rejects.toThrow(
          'validateDataWriteKey must be synchronous',
        )
        await new Promise((resolve) => setImmediate(resolve))
        expect(f.commands.publishAsync).not.toHaveBeenCalled()
        expect(unhandled).not.toHaveBeenCalled()
      } finally {
        process.removeListener('unhandledRejection', unhandled)
      }
    },
  )
})

it.each(['createBulk', 'upsertBulk'] as const)(
  '%s rejects an invalid generated key before publishing any rows',
  async (method) => {
    const f = fixture()
    jest
      .spyOn(f.service as any, 'validateDataWriteKey')
      .mockImplementation((value: unknown) => {
        const item = value as WriteKey
        if (item.settingCode === 'GENERATED' && item.code !== undefined) {
          throw new BadRequestException(
            'Generated code is outside the allowed namespace',
          )
        }
      })
    await expect(
      f.service[method](
        {
          items: [
            dto({ seq: undefined }),
            dto({ settingCode: 'GENERATED', code: undefined }),
          ],
        },
        invoke,
      ),
    ).rejects.toThrow('Generated code is outside the allowed namespace')
    expect(f.commands.publishAsync).not.toHaveBeenCalled()
    expect(f.data.getItem).not.toHaveBeenCalled()
    expect(f.prisma.master.aggregate).not.toHaveBeenCalled()
  },
)

describe('MasterDataService overrides of public write methods', () => {
  class Overrides extends MasterDataService {
    readonly calls: string[] = []
    async create(...args: Parameters<MasterDataService['create']>) {
      this.calls.push('create')
      return super.create(...args)
    }
    async upsert(...args: Parameters<MasterDataService['upsert']>) {
      this.calls.push('upsert')
      return super.upsert(...args)
    }
    async createSetting(
      ...args: Parameters<MasterDataService['createSetting']>
    ) {
      this.calls.push('createSetting')
      return super.createSetting(...args)
    }
    async upsertSetting(
      ...args: Parameters<MasterDataService['upsertSetting']>
    ) {
      this.calls.push('upsertSetting')
      return super.upsertSetting(...args)
    }
    async upsertBulk(...args: Parameters<MasterDataService['upsertBulk']>) {
      this.calls.push('upsertBulk')
      return super.upsertBulk(...args)
    }
  }
  function overrides() {
    const f = fixture(false)
    const service = new Overrides(
      f.prisma,
      f.commands as unknown as CommandService,
      f.data as unknown as DataService,
    )
    return { ...f, service }
  }
  const plain = () => dto({ settingCode: 'PLAIN', code: 'item' })

  it.each([
    ['createSetting', ['createSetting', 'create']],
    ['upsertSetting', ['upsertSetting', 'upsert']],
    ['createBulk', ['createSetting', 'create']],
    ['upsertBulk', ['upsertBulk', 'upsertSetting', 'upsert']],
  ] as const)('%s writes through %j', async (method, chain) => {
    const f = overrides()
    await run(f.service, method, plain())
    expect(f.service.calls).toEqual(chain)
    expect(f.commands.publishAsync).toHaveBeenCalledTimes(1)
    expect(f.commands.publishAsync.mock.calls[0][0]).toMatchObject({
      sk: 'PLAIN#item',
    })
  })

  it('writes the mixed bulk route through upsertBulk, upsertSetting and upsert', async () => {
    const f = overrides()
    const settings = { upsertBulk: jest.fn().mockResolvedValue([]) }
    const controller = new MasterBulkController(
      settings as unknown as MasterSettingService,
      f.service,
    )
    await controller.upsertBulk(
      { items: [{ code: 'S', name: 'Setting', attributes: {} }, plain()] },
      invoke,
    )
    expect(f.service.calls).toEqual(['upsertBulk', 'upsertSetting', 'upsert'])
    expect(f.commands.publishAsync).toHaveBeenCalledTimes(1)
  })

  it('writes a generated data code exactly as it was checked', async () => {
    const f = overrides()
    const settings = { upsertBulk: jest.fn().mockResolvedValue([]) }
    const controller = new MasterBulkController(
      settings as unknown as MasterSettingService,
      f.service,
    )
    const checked: string[] = []
    const assertKey = (f.service as any).assertDataWriteKey.bind(f.service)
    jest
      .spyOn(f.service as any, 'assertDataWriteKey')
      .mockImplementation((key: any, context: any) => {
        checked.push(key.code)
        return assertKey(key, context)
      })
    await controller.upsertBulk(
      { items: [dto({ settingCode: 'PLAIN', code: undefined })] },
      invoke,
    )
    const written = f.commands.publishAsync.mock.calls[0][0].code
    expect(new Set(checked)).toEqual(new Set([written]))
  })

  it('validates every bulk item before an override runs', async () => {
    const f = overrides()
    await expect(
      f.service.createBulk(
        { items: [plain(), dto({ settingCode: 'PLAIN', code: 'bad@1' })] },
        invoke,
      ),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(f.service.calls).toEqual([])
    expect(f.commands.publishAsync).not.toHaveBeenCalled()
  })
})

it('uses the configured key policy before writing either part of a mixed batch', async () => {
  const f = fixture()
  const settings = { upsertBulk: jest.fn().mockResolvedValue([]) }
  const controller = new MasterBulkController(
    settings as unknown as MasterSettingService,
    f.service,
  )
  const setting = { code: 'SCOPED', name: 'Setting', attributes: {} }
  await expect(
    controller.upsertBulk(
      { items: [setting, dto({ code: 'rejected#item' })] },
      invoke,
    ),
  ).rejects.toThrow(BadRequestException)
  expect(settings.upsertBulk).not.toHaveBeenCalled()
  expect(f.commands.publishAsync).not.toHaveBeenCalled()

  await controller.upsertBulk({ items: [setting, dto()] }, invoke)
  expect(settings.upsertBulk).toHaveBeenCalledTimes(1)
  expect(f.commands.publishAsync).toHaveBeenCalledTimes(1)
  expect(f.commands.publishAsync).toHaveBeenCalledWith(
    expect.objectContaining({ sk: 'SCOPED#group#item' }),
    { invokeContext: invoke },
  )
})
