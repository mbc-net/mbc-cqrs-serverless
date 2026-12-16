// End-to-end scoping of GET /api/directory/summary through the real
// getUserContext (JWT claims -> tenant and roles), not a mocked context.
import { createMock } from '@golevelup/ts-jest'
import {
  CommandService,
  DataService,
  DynamoDbService,
  IInvoke,
  S3Service,
} from '@mbc-cqrs-serverless/core'
import { ForbiddenException } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import { DirectoryController } from './directory.controller'
import {
  MODULE_OPTIONS_TOKEN,
  PRISMA_SERVICE,
} from './directory.module-definition'
import { DirectoryService } from './directory.service'
import { DirectoryFileService } from './directory-file.service'
import { DynamoService } from './dynamodb.service'

const ctx = (
  claims: Record<string, string>,
  headers: Record<string, string> = {},
): IInvoke =>
  ({
    event: {
      headers,
      requestContext: {
        authorizer: { jwt: { claims: { sub: 'u1', ...claims } } },
      },
    },
  }) as any

describe('DirectoryController GET /summary tenant scoping', () => {
  let controller: DirectoryController
  let groupBy: jest.Mock

  beforeEach(async () => {
    groupBy = jest.fn().mockResolvedValue([])
    const module = await Test.createTestingModule({
      controllers: [DirectoryController],
      providers: [
        DirectoryService,
        { provide: DirectoryFileService, useValue: {} },
        { provide: CommandService, useValue: createMock<CommandService>() },
        { provide: DataService, useValue: createMock<DataService>() },
        { provide: S3Service, useValue: { client: {}, privateBucket: 'b' } },
        { provide: DynamoService, useValue: createMock<DynamoService>() },
        { provide: DynamoDbService, useValue: createMock<DynamoDbService>() },
        { provide: PRISMA_SERVICE, useValue: { directory: { groupBy } } },
        { provide: MODULE_OPTIONS_TOKEN, useValue: {} },
      ],
    }).compile()
    controller = module.get(DirectoryController)
  })

  it('returns only the caller tenant for an ordinary user', async () => {
    await controller.getTenantFileSizeSummary(
      ctx({
        'custom:tenant': 'tenanta',
        'custom:roles': JSON.stringify([{ tenant: 'tenanta', role: 'user' }]),
      }),
    )
    expect(groupBy.mock.calls[0][0].where).toEqual({ tenantCode: 'tenanta' })
  })

  it('returns every tenant for a system_admin', async () => {
    await controller.getTenantFileSizeSummary(
      ctx({
        'custom:tenant': 'tenanta',
        'custom:roles': JSON.stringify([{ tenant: '', role: 'system_admin' }]),
      }),
    )
    expect(groupBy.mock.calls[0][0].where).toBeUndefined()
  })

  it('returns every tenant for a tenant-wide system_admin with no home tenant', async () => {
    await controller.getTenantFileSizeSummary(
      ctx({
        'custom:roles': JSON.stringify([{ role: 'system_admin' }]),
      }),
    )
    expect(groupBy).toHaveBeenCalledTimes(1)
    expect(groupBy.mock.calls[0][0].where).toBeUndefined()
  })

  it('rejects a tenant-scoped system_admin when no tenant is resolved', async () => {
    await expect(
      controller.getTenantFileSizeSummary(
        ctx({
          'custom:roles': JSON.stringify([
            { tenant: 'tenanta', role: 'system_admin' },
          ]),
        }),
      ),
    ).rejects.toThrow(ForbiddenException)
    expect(groupBy).not.toHaveBeenCalled()
  })

  it('does not widen the scope through the x-tenant-code header', async () => {
    await controller.getTenantFileSizeSummary(
      ctx(
        {
          'custom:tenant': 'tenanta',
          'custom:roles': JSON.stringify([{ tenant: 'tenanta', role: 'user' }]),
        },
        { 'x-tenant-code': 'tenantb' },
      ),
    )
    expect(groupBy.mock.calls[0][0].where).toEqual({ tenantCode: 'tenanta' })
  })

  it('rejects a caller with no tenant and no admin role', async () => {
    await expect(controller.getTenantFileSizeSummary(ctx({}))).rejects.toThrow(
      ForbiddenException,
    )
    expect(groupBy).not.toHaveBeenCalled()
  })
})
