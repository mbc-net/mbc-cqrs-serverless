/**
 * CommandService Test Suite
 *
 * Tests the core CQRS command handling functionality including:
 * - Retrieving the latest versioned item from command store
 * - Publishing partial updates (async and sync modes)
 * - Dirty checking for command deduplication
 * - TTL (Time-To-Live) management for command records
 *
 * Key concepts tested:
 * - Optimistic locking via version numbers
 * - Sort key versioning (sk@version format)
 * - Command deduplication to prevent redundant writes
 * - syncMode='SYNC' marker written by publishSync to prevent SFN re-trigger
 * - publishSync writes command table, updateTtl (SET_TTL_COMMAND), history then data, handlers
 * - publishPartialUpdateAsync strips syncMode before delegating to publishAsync
 */
import { createMock } from '@golevelup/ts-jest'
import { Test } from '@nestjs/testing'
import { MockMetadata, ModuleMocker } from 'jest-mock'

import { IInvoke } from '../context'
import { DynamoDbService } from '../data-store/dynamodb.service'
import { SessionService } from '../data-store/session.service'
import { CommandModel, DataModel, DetailKey } from '../interfaces'
import { CommandSyncMode } from './enums/command-sync-mode.enum'
import { CommandService } from './command.service'
import { DataService } from './data.service'
import { HistoryService } from './history.service'
import { addSortKeyVersion } from '../helpers/key'
import { BadRequestException } from '@nestjs/common'
import { TtlService } from './ttl.service'
import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb'
import { MODULE_OPTIONS_TOKEN } from './command.module-definition'
import { ConfigService } from '@nestjs/config'
import { SnsService } from '../queue/sns.service'
import 'aws-sdk-client-mock-jest'
import { mockClient } from 'aws-sdk-client-mock'

const moduleMocker = new ModuleMocker(global)

function buildItem(key: DetailKey, version = 0, attributes = {}) {
  return {
    ...key,
    id: key.pk + '#' + key.sk,
    code: '',
    name: '',
    version,
    tenantCode: '',
    type: '',
    attributes,
  }
}

const config = {
  DYNAMODB_ENDPOINT: 'http://localhost:8000',
  DYNAMODB_REGION: 'ap-northeast-1',
  AWS_ACCESS_KEY_ID: 'local',
  AWS_SECRET_ACCESS_KEY: 'local',
  AWS_DEFAULT_REGION: 'ap-northeast-1',
  NODE_ENV: 'local',
  APP_NAME: 'demo',
}

describe('CommandService', () => {
  let commandService: CommandService
  let dataService: DataService
  let dynamoDbService: DynamoDbService
  let sessionPut: jest.Mock

  /**
   * In-memory dataset simulating DynamoDB tables.
   * command: 11 versioned records for pk=master sk=max_value
   * data:    current projected state at version 5
   * history: initially empty, populated by historyService.publish mock
   */
  let dataSet: {
    command: CommandModel[]
    data: DataModel[]
    history: DataModel[]
  }

  beforeEach(async () => {
    sessionPut = jest.fn().mockResolvedValue(undefined)
    dataSet = {
      command: [
        buildItem({ pk: 'master', sk: 'max_value@1' }, 1),
        buildItem({ pk: 'master', sk: 'max_value@2' }, 2),
        buildItem({ pk: 'master', sk: 'max_value@3' }, 3),
        buildItem({ pk: 'master', sk: 'max_value@4' }, 3),
        buildItem({ pk: 'master', sk: 'max_value@5' }, 5),
        buildItem({ pk: 'master', sk: 'max_value@6' }, 6),
        buildItem({ pk: 'master', sk: 'max_value@7' }, 7),
        buildItem({ pk: 'master', sk: 'max_value@8' }, 8),
        buildItem({ pk: 'master', sk: 'max_value@9' }, 9),
        buildItem({ pk: 'master', sk: 'max_value@10' }, 10),
        buildItem({ pk: 'master', sk: 'max_value@11' }, 11),
      ],
      data: [buildItem({ pk: 'master', sk: 'max_value' }, 5)],
      history: [],
    }

    let dynamoDbMock: object
    const moduleRef = await Test.createTestingModule({
      providers: [CommandService, DataService],
    })
      .useMocker((token) => {
        if (typeof token === 'string') {
          // CONFIGURABLE_MODULE_OPTIONS[...]
          return { tableName: '' }
        }

        if (token === DynamoDbService) {
          if (dynamoDbMock) return dynamoDbMock
          dynamoDbMock = {
            getTableName: jest.fn((_: string, type: string) => type),
            getItem: jest.fn((tableName: string, key: DetailKey) => {
              console.log('DynamoDbService.getItem', tableName, key)
              const table = dataSet[tableName] as any[]
              if (!table) return undefined
              return table.find(({ pk, sk }) => pk === key.pk && sk === key.sk)
            }),
            putItemWithConditions: jest.fn(function (
              tableName: string,
              item: any,
              condition: string,
            ) {
              return this.putItem(tableName, item, condition)
            }),
            putItem: jest.fn((tableName: string, item: any) => {
              console.log('DynamoDbService.putItem', tableName, item)
              const table = dataSet[tableName] as any[]
              if (!table) return { ...item }
              const index = table.findIndex(
                ({ pk, sk }) => pk === item.pk && sk === item.sk,
              )
              if (index === -1) {
                table.push(item)
              } else {
                table[index] = item
              }
              return { ...item }
            }),
            updateTtlAttribute: jest.fn(
              (tableName: string, key: DetailKey, ttl: number | null) => {
                const table = dataSet[tableName] as any[]
                const item = table?.find(
                  ({ pk, sk }) => pk === key.pk && sk === key.sk,
                )
                if (!item) return false
                item.ttl = ttl
                return true
              },
            ),
            updateItem: jest.fn(
              (tableName: string, key: DetailKey, update: any) => {
                console.log(
                  'DynamoDbService.updateItem',
                  tableName,
                  key,
                  update,
                )
                const table = dataSet[tableName] as any[]
                if (!table) return undefined
                const item = table.find(
                  ({ pk, sk }) => pk === key.pk && sk === key.sk,
                )
                if (!item) return undefined
                Object.assign(item, update.set || {})
                return { ...item }
              },
            ),
          }
          return dynamoDbMock
        }

        if (token === HistoryService) {
          return {
            publish: jest.fn((key: DetailKey) => {
              const dataItem = dataSet.data.find(
                ({ pk, sk }) => pk === key.pk && sk === key.sk,
              )
              if (dataItem) {
                dataSet.history.push({ ...dataItem })
              }
              return Promise.resolve(dataItem || null)
            }),
          }
        }

        // SnsService must be explicitly mocked so updateStatus does not throw
        // when snsService.publish is called at the end of publishSync
        if (token === SnsService) {
          return {
            publish: jest.fn().mockResolvedValue(undefined),
          }
        }

        if (token === SessionService) {
          return {
            put: sessionPut,
          }
        }

        if (typeof token === 'function') {
          const mockMetadata = moduleMocker.getMetadata(token) as MockMetadata<
            any,
            any
          >
          const Mock = moduleMocker.generateFromMetadata(mockMetadata)
          return new Mock()
        }
      })
      .compile()

    commandService = moduleRef.get<CommandService>(CommandService)
    dataService = moduleRef.get<DataService>(DataService)
    dynamoDbService = moduleRef.get<DynamoDbService>(DynamoDbService)
  })

  describe('getItem read consistency', () => {
    it('should use consistent reads for every lookup when calling getLatestItem directly', async () => {
      const key = { pk: 'master', sk: 'max_value' }
      const options = { consistentRead: true }
      const dataGetItem = jest.spyOn(dataService, 'getItem')

      const item = await commandService.getLatestItem(key, options)

      expect(item?.sk).toBe('max_value@11')
      expect(dataGetItem).toHaveBeenCalledWith(key, options)
      expect(dynamoDbService.getItem).toHaveBeenCalledWith('data', key, options)
      const commandReads = jest
        .mocked(dynamoDbService.getItem)
        .mock.calls.filter(([table]) => table === 'command')
      expect(commandReads.length).toBeGreaterThan(1)
      expect(commandReads.some(([, key]) => key.sk === 'max_value@15')).toBe(
        true,
      )
      expect(commandReads.some(([, key]) => key.sk === 'max_value@11')).toBe(
        true,
      )
      for (const [, , readOptions] of commandReads) {
        expect(readOptions).toEqual(options)
      }
    })

    it('should return null with consistent reads when no version exists', async () => {
      const key = { pk: 'master', sk: 'missing_item' }
      const options = { consistentRead: true }
      const dataGetItem = jest.spyOn(dataService, 'getItem')
      const getItem = jest.mocked(dynamoDbService.getItem)
      const mockGetItem = getItem.getMockImplementation()
      // Stop a regressed lookup loop before it can run indefinitely.
      getItem.mockImplementation((...args) => {
        if (getItem.mock.calls.length > 6) {
          throw new Error('Missing-item lookup exceeded the read limit')
        }
        return mockGetItem(...args)
      })

      const item = await commandService.getItem(key, options)

      expect(item).toBeNull()
      expect(dataGetItem).toHaveBeenCalledTimes(1)
      expect(dataGetItem).toHaveBeenCalledWith(key, options)
      expect(getItem).toHaveBeenCalledWith('data', key, options)
      const reads = getItem.mock.calls
      expect(reads.filter(([table]) => table === 'command')).toHaveLength(5)
      expect(getItem).toHaveBeenCalledTimes(6)
      for (const [, , readOptions] of reads) {
        expect(readOptions).toEqual(options)
      }
    })

    it.each([
      ['an existing projection', false],
      ['no projection', true],
    ])(
      'should use consistent reads for every latest-version lookup with %s',
      async (_, withoutProjection) => {
        if (withoutProjection) dataSet.data = []
        const key = { pk: 'master', sk: 'max_value' }
        const options = { consistentRead: true }
        const dataGetItem = jest.spyOn(dataService, 'getItem')

        const item = await commandService.getItem(key, options)

        expect(item?.sk).toBe('max_value@11')
        expect(dataGetItem).toHaveBeenCalledWith(key, options)
        expect(dynamoDbService.getItem).toHaveBeenCalledWith(
          'data',
          key,
          options,
        )
        const commandReads = jest
          .mocked(dynamoDbService.getItem)
          .mock.calls.filter(([table]) => table === 'command')
        // Both successful probes and missing versions must use the option.
        expect(commandReads.length).toBeGreaterThan(1)
        expect(commandReads.some(([, key]) => key.sk === 'max_value@15')).toBe(
          true,
        )
        expect(commandReads.some(([, key]) => key.sk === 'max_value@11')).toBe(
          true,
        )
        for (const [, , readOptions] of commandReads) {
          expect(readOptions).toEqual(options)
        }
      },
    )

    it.each(['getItem', 'getLatestItem'] as const)(
      'should leave consistency unspecified when calling %s without options',
      async (method) => {
        const item = await commandService[method]({
          pk: 'master',
          sk: 'max_value',
        })

        expect(item?.sk).toBe('max_value@11')
        const reads = jest.mocked(dynamoDbService.getItem).mock.calls
        expect(reads.some(([table]) => table === 'data')).toBe(true)
        expect(reads.some(([table]) => table === 'command')).toBe(true)
        for (const [, , options] of reads) {
          expect(options).toBeUndefined()
        }
      },
    )

    it('should preserve consistent reads for a versioned key', async () => {
      const key = { pk: 'master', sk: 'max_value@7' }
      const options = { consistentRead: true }
      const dataGetItem = jest.spyOn(dataService, 'getItem')

      const item = await commandService.getItem(key, options)

      expect(item?.sk).toBe(key.sk)
      expect(dynamoDbService.getItem).toHaveBeenCalledTimes(1)
      expect(dynamoDbService.getItem).toHaveBeenCalledWith(
        'command',
        key,
        options,
      )
      expect(dataGetItem).not.toHaveBeenCalled()
    })
  })

  /**
   * Tests for getLatestItem method
   * Scenario: Retrieves the most recent versioned item by scanning sort keys
   */
  describe('getLatestItem', () => {
    /** Verifies that the item with highest version number is returned */
    it('should return latest item', async () => {
      const key = {
        pk: 'master',
        sk: 'max_value',
      }
      const item = await commandService.getLatestItem(key)
      expect(item).toBeDefined()
      expect(item?.sk).toBe(addSortKeyVersion(key.sk, 11))
    })

    /** Returns null when no item exists with the given key */
    it('should return null when data not have key', async () => {
      const key = {
        pk: 'master',
        sk: 'max_value_',
      }
      const item = await commandService.getLatestItem(key)
      expect(item).toBeNull()
    })
  })

  /**
   * Tests for publishAsync method
   * Scenario: Async publish that creates or updates a command record
   * Use case: Primary method for publishing commands asynchronously
   */
  describe('publishAsync', () => {
    /** Successfully creates a new item with version 1 */
    it('should create new item with version 1', async () => {
      const key = {
        pk: 'master',
        sk: 'new_item',
      }
      const inputItem = buildItem(key, 0)
      const item = await commandService.publishAsync(inputItem, {
        invokeContext: {},
      })
      expect(item).toBeDefined()
      expect(item?.version).toBe(1)
      expect(item?.sk).toBe('new_item@1')
    })

    /** Successfully updates with version=-1 (auto-fetch latest) */
    it('should update with the latest version when version is -1', async () => {
      const key = {
        pk: 'master',
        sk: 'max_value',
      }
      const inputItem = {
        ...buildItem(key, -1),
        name: 'updated',
      }
      const latestItem = await commandService.getLatestItem(key)
      const item = await commandService.publishAsync(inputItem, {
        invokeContext: {},
      })
      expect(item).toBeDefined()
      expect(item?.version).toBe(latestItem.version + 1)
    })

    /** Throws error when specified version doesn't match existing item */
    it('should raise error with invalid version', async () => {
      const key = {
        pk: 'master',
        sk: 'max_value',
      }
      const inputItem = buildItem(key, 99) // non-existent version
      const call = commandService.publishAsync(inputItem, {
        invokeContext: {},
      })
      expect(call).rejects.toThrow(
        new BadRequestException(
          'Invalid input version. The input version must be equal to the latest version',
        ),
      )
    })

    /** Returns null when command data is not dirty (no changes) */
    it('should return null when command is not dirty', async () => {
      const key = {
        pk: 'master',
        sk: 'max_value',
      }
      const latestItem = await commandService.getLatestItem(key)
      // Use same data as latest item
      const inputItem = {
        ...latestItem,
        version: -1,
      }
      const item = await commandService.publishAsync(inputItem, {
        invokeContext: {},
      })
      expect(item).toBeNull()
    })

    /** publishAsync must NOT set syncMode — field must remain absent */
    it('should not set syncMode on the command record', async () => {
      const key = { pk: 'master', sk: 'new_item_async' }
      const inputItem = buildItem(key, 0)
      const item = await commandService.publishAsync(inputItem, {
        invokeContext: {},
      })
      expect(item?.syncMode).toBeUndefined()
    })

    /** RYW: writes session row after async publish when user and tenant are present */
    it('should call SessionService.put after successful publishAsync', async () => {
      const key = { pk: 'AGG#tenant-x', sk: 'ryw_item' }
      const inputItem = buildItem(key, 0)
      const invokeContext = {
        event: {
          requestContext: {
            authorizer: {
              jwt: {
                claims: {
                  sub: 'user-1',
                  'custom:roles': '[]',
                },
              },
            },
          },
          headers: {},
        },
        context: {},
      } as IInvoke
      await commandService.publishAsync(inputItem, { invokeContext })
      expect(sessionPut).toHaveBeenCalledWith(
        'user-1',
        'tenant-x',
        '',
        inputItem.id,
        1,
      )
    })
  })

  /**
   * Tests for publishPartialUpdateAsync method
   * Scenario: Async partial update that auto-fetches latest version (version=-1)
   * Use case: Client wants to update without knowing current version
   */
  describe('publishPartialUpdateAsync', () => {
    /** Successfully updates when version=-1 triggers auto-fetch of latest */
    it('should update with the latest item', async () => {
      const key = {
        pk: 'master',
        sk: 'max_value',
      }
      const inputItem = {
        ...key,
        version: -1,
        name: '-1',
      }
      const latestItem = await commandService.getLatestItem(key)
      const item = await commandService.publishPartialUpdateAsync(inputItem, {
        invokeContext: {},
      })
      expect(item).toBeDefined()
      expect(item?.version).toBe(latestItem.version + 1)
    })

    /** Throws BadRequestException when trying to update non-existent item */
    it('should raise error with the non-existent item', async () => {
      const key = {
        pk: 'master',
        sk: 'max_value_',
      }
      const inputItem = {
        ...key,
        version: -1,
        name: '-1',
      }
      const call = commandService.publishPartialUpdateAsync(inputItem, {
        invokeContext: {},
      })
      expect(call).rejects.toThrow(
        new BadRequestException('Invalid input key: item not found'),
      )
    })

    /**
     * syncMode must be stripped before delegating to publishAsync.
     * If a previous publishSync wrote syncMode='SYNC' onto the command record
     * and that record is used as the base for a partial update, syncMode must
     * not carry forward — the new async record must be visible to the SFN.
     */
    it('should strip syncMode before delegating to publishAsync', async () => {
      // Seed a command record that has syncMode='SYNC' (as written by publishSync)
      dataSet.command.push({
        ...buildItem({ pk: 'master', sk: 'max_value@12' }, 12),
        syncMode: CommandSyncMode.SYNC,
      } as any)
      // Advance the data table so getLatestItem resolves to @12
      dataSet.data[0] = buildItem({ pk: 'master', sk: 'max_value' }, 12)

      const key = { pk: 'master', sk: 'max_value' }
      const inputItem = {
        ...key,
        version: -1,
        name: 'should not carry syncMode',
      }
      const item = await commandService.publishPartialUpdateAsync(inputItem, {
        invokeContext: {},
      })
      expect(item).toBeDefined()
      expect(item?.syncMode).toBeUndefined()
    })
  })

  /**
   * Tests for isNotCommandDirty method
   * Scenario: Checks if command data has changed to prevent redundant writes
   * Purpose: Optimization to skip database writes when data is unchanged
   */
  describe('isNotCommandDirty', () => {
    /** Helper class to test attribute comparison with class instances */
    class MasterAttributes {
      constructor(public name: string) {
        this.name = name
      }
    }

    /** Returns true when comparing identical objects (no changes) */
    it('should return true if command is not dirty', () => {
      const item = buildItem({ pk: 'master', sk: 'max_value@5' }, 5)
      expect(commandService.isNotCommandDirty(item, item)).toBe(true)
    })

    /** Returns false when name property differs (data changed) */
    it('should return false if command is dirty', () => {
      const item = buildItem({ pk: 'master', sk: 'max_value@5' }, 5)
      expect(
        commandService.isNotCommandDirty(item, { ...item, name: 'test' }),
      ).toBe(false)
    })

    /** Handles class instance attributes - returns true when values match */
    it('should return true if input attributes is class instance', () => {
      const item = buildItem({ pk: 'master', sk: 'max_value@5' }, 5, {
        name: 'test',
      })
      const input = { ...item, attributes: new MasterAttributes('test') }
      expect(commandService.isNotCommandDirty(item, input)).toBe(true)
    })

    /** Handles class instance attributes - returns false when values differ */
    it('should return false if input attributes is class instance and not dirty', () => {
      const item = buildItem({ pk: 'master', sk: 'max_value@5' }, 5, {
        name: 'test',
      })

      const input = { ...item, attributes: new MasterAttributes('abcdd') }
      expect(commandService.isNotCommandDirty(item, input)).toBe(false)
    })

    /**
     * syncMode is infrastructure metadata, not domain data.
     * It must not affect the dirty check regardless of its value.
     */
    it('should ignore syncMode when checking dirty state', () => {
      const item = buildItem({ pk: 'master', sk: 'max_value@5' }, 5)
      const inputWithSyncMode = { ...item, syncMode: CommandSyncMode.SYNC }
      expect(commandService.isNotCommandDirty(item, inputWithSyncMode)).toBe(
        true,
      )
    })
  })

  /**
   * Tests for publishPartialUpdateSync method
   * Scenario: Synchronous update requiring exact version match (optimistic locking)
   * Use case: Client has read the current version and wants safe concurrent update
   */
  describe('publishPartialUpdateSync', () => {
    /** Successfully updates when provided version matches current version */
    it('should update with the latest version item', async () => {
      const key = {
        pk: 'master',
        sk: 'max_value',
      }
      const inputItem = {
        ...key,
        version: 5,
        name: '-1',
      }
      const item = await commandService.publishPartialUpdateSync(inputItem, {
        invokeContext: {},
      })
      expect(item).toBeDefined()
      expect(item).toMatchObject({
        ...inputItem,
        version: 6,
        sk: addSortKeyVersion(inputItem.sk, 6),
      })
    })

    /** Carries syncMode=SYNC and status=finish:FINISHED from publishSync delegation */
    it('should carry syncMode=SYNC and status=finish:FINISHED from publishSync', async () => {
      const key = { pk: 'master', sk: 'max_value' }
      const inputItem = { ...key, version: 5, name: 'partial sync' }
      const item = await commandService.publishPartialUpdateSync(inputItem, {
        invokeContext: {},
      })
      expect(item?.syncMode).toBe('SYNC')
      expect(item?.status).toBe('finish:FINISHED')
    })

    /** Throws error when version doesn't match - prevents stale writes */
    it('should raise error with invalid version', async () => {
      const key = {
        pk: 'master',
        sk: 'max_value',
      }
      const inputItem = {
        ...key,
        version: 4,
        name: '4',
      }
      const res = commandService.publishPartialUpdateSync(inputItem, {
        invokeContext: {},
      })
      expect(res).rejects.toThrow(
        new BadRequestException(
          'Invalid input: item not found or version mismatch',
        ),
      )
    })

    /** Throws error when trying to update non-existent item */
    it('should raise error with item not found', async () => {
      const key = {
        pk: 'master',
        sk: 'max_value_',
      }
      const inputItem = {
        ...key,
        version: 4,
        name: '4',
      }
      const res = commandService.publishPartialUpdateSync(inputItem, {
        invokeContext: {},
      })
      expect(res).rejects.toThrow(
        new BadRequestException(
          'Invalid input: item not found or version mismatch',
        ),
      )
    })
  })

  /**
   * Tests for publishSync method
   * Scenario: Full synchronous pipeline — writes command table, snapshots history
   * before data (matching SFN), then data table, handlers, and SNS notification.
   *
   * Key invariants:
   * - syncMode='SYNC' must be present on the command record so
   *   DefaultEventFactory filters it out and does NOT create a
   *   DataSyncNewCommandEvent (preventing duplicate SFN execution).
   * - Initial status publish_sync:STARTED on insert; finish:FINISHED on return.
   * - The versioned sk (sk@version) is written to the command table.
   * - Returns null when the command is not dirty.
   */
  describe('publishSync', () => {
    const maxValueKey = { pk: 'master', sk: 'max_value' }
    /**
     * Seeded data row uses empty `name`; any change makes isNotCommandDirty false.
     * Matches the pattern in publishAsync ("should update with the latest version when version is -1").
     */
    const dirtyPublishSyncInput = () => ({
      ...buildItem(maxValueKey, -1),
      name: 'updated',
    })

    /** Successfully publishes with version=-1 (auto-increment) */
    it('should update with the latest version item', async () => {
      const inputItem = dirtyPublishSyncInput()

      const item = await commandService.publishSync(inputItem, {
        invokeContext: {},
      })
      expect(item).toBeDefined()
      expect(item).toMatchObject({
        ...inputItem,
        version: 6,
        sk: addSortKeyVersion(inputItem.sk, 6),
      })
    })

    /** Throws error when version doesn't match latest - optimistic lock failure */
    it('should raise error with invalid input version', async () => {
      const inputItem = buildItem({ pk: 'master', sk: 'max_value' }, 4)
      const res = commandService.publishSync(inputItem, {
        invokeContext: {},
      })
      expect(res).rejects.toThrow(
        new BadRequestException(
          'Invalid input version. The input version must be equal to the latest version',
        ),
      )
    })

    /** Writes command record with syncMode=SYNC to block SFN re-trigger */
    it('should set syncMode=SYNC on the command record', async () => {
      const inputItem = dirtyPublishSyncInput()
      const item = await commandService.publishSync(inputItem, {
        invokeContext: {},
      })
      expect(item).toBeDefined()
      expect(item?.syncMode).toBe('SYNC')
    })

    /** Returns status=finish:FINISHED matching the SFN terminal state */
    it('should set status=finish:FINISHED on the returned command', async () => {
      const inputItem = dirtyPublishSyncInput()
      const item = await commandService.publishSync(inputItem, {
        invokeContext: {},
      })
      expect(item?.status).toBe('finish:FINISHED')
    })

    /** Versioned sk (sk@version) must be written to the command table */
    it('should write versioned sk to the command table', async () => {
      const inputItem = dirtyPublishSyncInput()
      const item = await commandService.publishSync(inputItem, {
        invokeContext: {},
      })
      // data table was at version 5, so next version is 6
      expect(item?.sk).toBe(addSortKeyVersion('max_value', 6))
      expect(item?.version).toBe(6)

      // the versioned record in the command table must carry syncMode=SYNC
      const commandRecord = dataSet.command.find(
        (r) => r.pk === 'master' && r.sk === 'max_value@6',
      )
      expect(commandRecord).toBeDefined()
      expect((commandRecord as any)?.syncMode).toBe('SYNC')
    })

    /** Creates a new item at version 1 when none exists yet */
    it('should create new item at version 1 when item does not exist', async () => {
      const key = { pk: 'master', sk: 'brand_new_item' }
      const inputItem = buildItem(key, 0)
      const item = await commandService.publishSync(inputItem, {
        invokeContext: {},
      })
      expect(item).toBeDefined()
      expect(item?.version).toBe(1)
      expect(item?.syncMode).toBe('SYNC')
      expect(item?.status).toBe('finish:FINISHED')
    })

    /** Returns null when the command data has not changed (dirty check) */
    it('should return null when command is not dirty', async () => {
      const inputItem = dirtyPublishSyncInput()
      await commandService.publishSync(inputItem, { invokeContext: {} })
      // Reuse the persisted data row so optional fields (e.g. seq) match
      // explicit `undefined` vs missing — same pattern as publishAsync not-dirty test.
      const dataRow = dataSet.data.find(
        (d) => d.pk === 'master' && d.sk === 'max_value',
      )!
      const second = await commandService.publishSync(
        { ...dataRow, version: -1 },
        { invokeContext: {} },
      )
      expect(second).toBeNull()
    })

    /** historyService.publish is called so history table receives a copy */
    it('should copy the record to the history table', async () => {
      const inputItem = dirtyPublishSyncInput()
      await commandService.publishSync(inputItem, { invokeContext: {} })
      expect(dataSet.history.length).toBeGreaterThan(0)
    })

    /** RYW: synchronous publish does not write session (data is updated in-request) */
    it('should not call SessionService.put', async () => {
      sessionPut.mockClear()
      const inputItem = dirtyPublishSyncInput()
      await commandService.publishSync(inputItem, { invokeContext: {} })
      expect(sessionPut).not.toHaveBeenCalled()
    })

    /** H1: dataSyncHandlers must receive the versioned sk, not the raw sk */
    it('should pass versioned sk to dataSyncHandlers at the time of handler.up() call', async () => {
      let capturedSk: string | undefined
      const mockHandler = {
        type: 'rds',
        up: jest.fn().mockImplementation((cmd: CommandModel) => {
          capturedSk = cmd.sk
          return Promise.resolve()
        }),
        down: jest.fn(),
      }

      const handlerSym = Object.getOwnPropertySymbols(commandService).find(
        (s) => String(s).includes('__dataSyncHandler__'),
      )
      ;(commandService as any)[handlerSym] = [mockHandler]

      await commandService.publishSync(dirtyPublishSyncInput(), {
        invokeContext: {},
      })

      expect(mockHandler.up).toHaveBeenCalledTimes(1)
      // handler must receive the versioned sk (max_value@6), not the raw sk (max_value)
      expect(capturedSk).toBe(addSortKeyVersion('max_value', 6))
    })

    /** M1/M2: original pipeline error must not be masked by updateStatus failure */
    it('should propagate original pipeline error even if updateStatus throws in catch block', async () => {
      jest
        .spyOn((commandService as any).historyService, 'publish')
        .mockRejectedValueOnce(new Error('pipeline error'))

      jest
        .spyOn((commandService as any).snsService, 'publish')
        .mockRejectedValueOnce(new Error('status update failed'))

      await expect(
        commandService.publishSync(dirtyPublishSyncInput(), {
          invokeContext: {},
        }),
      ).rejects.toThrow('pipeline error')
    })
  })
})

/**
 * CommandService TTL Tests
 *
 * Tests TTL (Time-To-Live) functionality for command records.
 * TTL allows automatic expiration of old command versions in DynamoDB.
 */
describe('CommandService', () => {
  let commandService: CommandService
  let dynamoDbService: DynamoDbService
  let ttlService: TtlService
  const dynamoDBMock = mockClient(DynamoDBClient)

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        CommandService,
        DynamoDbService,
        TtlService,
        {
          provide: MODULE_OPTIONS_TOKEN,
          useValue: {
            tableName: 'master',
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: (key) => config[key],
          },
        },
      ],
    })
      .useMocker(createMock)
      .compile()

    commandService = moduleRef.get<CommandService>(CommandService)
    ttlService = moduleRef.get<TtlService>(TtlService)
  })

  /**
   * Tests for updateTtl method
   * Scenario: Setting TTL values on command records for automatic cleanup
   */
  describe('updateTtl', () => {
    /** Updates TTL when calculateTtl returns -1 (use default) */
    it('should update with default TTL (null)', async () => {
      dynamoDBMock.on(GetItemCommand).resolves({
        Item: {},
      })
      dynamoDBMock.on(UpdateItemCommand).resolves({} as any)
      jest.spyOn(ttlService, 'calculateTtl').mockResolvedValue(-1)
      await commandService.updateTtl({
        pk: 'master',
        sk: 'test_ttl@2',
      })

      expect(dynamoDBMock).toHaveReceivedCommandTimes(PutItemCommand, 0)
      expect(dynamoDBMock).toHaveReceivedCommandWith(UpdateItemCommand, {
        Key: { pk: { S: 'master' }, sk: { S: 'test_ttl@1' } },
        UpdateExpression: 'SET #ttl = :ttl',
        ConditionExpression: 'attribute_exists(pk)',
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':ttl': { N: '-1' } },
      })
    })

    /** Writes only the TTL, so large attributes are never re-serialized */
    it('does not rewrite the previous command when setting its TTL', async () => {
      dynamoDBMock.on(GetItemCommand).resolves({
        Item: {
          pk: { S: 'master' },
          sk: { S: 'test_ttl@1' },
          attributes: { M: { value: { S: 'x'.repeat(4096) } } },
        },
      })
      dynamoDBMock.on(UpdateItemCommand).resolves({} as any)
      jest.spyOn(ttlService, 'calculateTtl').mockResolvedValue(123)
      const result = await commandService.updateTtl({
        pk: 'master',
        sk: 'test_ttl@2',
      })

      expect(result).toMatchObject({ sk: 'test_ttl@1', ttl: 123 })
      expect(dynamoDBMock).toHaveReceivedCommandTimes(PutItemCommand, 0)
      expect(dynamoDBMock).toHaveReceivedCommandTimes(UpdateItemCommand, 1)
    })

    /** A previous command deleted in the meantime is not recreated */
    it('returns null when the previous command disappears before the update', async () => {
      dynamoDBMock.on(GetItemCommand).resolves({
        Item: { pk: { S: 'master' }, sk: { S: 'test_ttl@1' } },
      })
      dynamoDBMock.on(UpdateItemCommand).rejects(
        new ConditionalCheckFailedException({
          message: 'gone',
          $metadata: {},
        }),
      )
      jest.spyOn(ttlService, 'calculateTtl').mockResolvedValue(123)
      await expect(
        commandService.updateTtl({ pk: 'master', sk: 'test_ttl@2' }),
      ).resolves.toBeNull()
      expect(dynamoDBMock).toHaveReceivedCommandTimes(PutItemCommand, 0)
    })

    /** Skips TTL update for version 0 items (initial creation) */
    it('should not update ttl when version is less than 1', async () => {
      dynamoDBMock.on(GetItemCommand).resolves({
        Item: {},
      })
      dynamoDBMock.on(UpdateItemCommand).resolves({} as any)
      jest.spyOn(ttlService, 'calculateTtl').mockResolvedValue(null)
      await commandService.updateTtl({
        pk: 'master',
        sk: 'test_ttl@0',
      })

      expect(dynamoDBMock).toHaveReceivedCommandTimes(UpdateItemCommand, 0)
    })

    afterEach(() => {
      jest.clearAllMocks()
      dynamoDBMock.reset()
    })
  })

  describe('onModuleInit - DataSyncHandler deduplication', () => {
    class FakeHandler {
      type = 'rds'
      up = jest.fn()
      down = jest.fn()
    }

    function buildServiceWithOptions(options: {
      dataSyncHandlers?: any[]
      explorerHandlers?: any[]
      disableDefaultHandler?: boolean
    }) {
      const fakeHandlerInstance = new FakeHandler()
      const moduleRef = {
        get: jest.fn().mockReturnValue(fakeHandlerInstance),
      }
      const explorerService = {
        exploreDataSyncHandlers: jest.fn().mockReturnValue({
          dataSyncHandlers: options.explorerHandlers ?? [],
        }),
      }
      const warnSpy = jest.fn()
      const dataSyncDdsHandler = new FakeHandler() as any

      const svc = new (CommandService as any)(
        {
          tableName: 'test-table',
          disableDefaultHandler: options.disableDefaultHandler ?? true,
          dataSyncHandlers: options.dataSyncHandlers ?? [],
        },
        {
          getTableName: jest.fn().mockReturnValue('test-table'),
          putItem: jest.fn(),
          getItem: jest.fn(),
          updateItem: jest.fn(),
        },
        explorerService,
        moduleRef,
        { publish: jest.fn() },
        dataSyncDdsHandler,
        { getItem: jest.fn(), publish: jest.fn(), tableName: 'data' },
        { calculateTtl: jest.fn() },
        { publish: jest.fn() },
        { put: jest.fn() },
      )
      ;(svc as any).logger = { debug: jest.fn(), warn: warnSpy }

      return { svc, fakeHandlerInstance, warnSpy }
    }

    it('should deduplicate when options and decorator paths register the same handler', () => {
      class MyHandler {}
      const { svc, fakeHandlerInstance } = buildServiceWithOptions({
        dataSyncHandlers: [MyHandler],
        explorerHandlers: [MyHandler],
      })

      svc.onModuleInit()

      // Both paths resolved the same instance; after dedup only one should remain
      const handlers: any[] = (svc as any)[
        Object.getOwnPropertySymbols(svc).find((s) =>
          String(s).includes('__dataSyncHandler__'),
        )
      ]
      expect(handlers).toHaveLength(1)
      expect(handlers[0]).toBe(fakeHandlerInstance)
    })

    it('should emit a warn log including the duplicate class name when duplicates are detected', () => {
      class MyHandler {}
      const { svc, warnSpy } = buildServiceWithOptions({
        dataSyncHandlers: [MyHandler],
        explorerHandlers: [MyHandler],
      })

      svc.onModuleInit()

      expect(warnSpy).toHaveBeenCalledTimes(1)
      const message: string = warnSpy.mock.calls[0][0]
      expect(message).toContain('Duplicate DataSyncHandler')
      // The mock moduleRef.get() always returns FakeHandler instances;
      // the warn log reports the constructor.name of the duplicate instances
      expect(message).toContain('FakeHandler')
    })

    it('should NOT emit a warn log when there are no duplicates', () => {
      class MyHandler {}
      const { svc, warnSpy } = buildServiceWithOptions({
        dataSyncHandlers: [],
        explorerHandlers: [MyHandler],
      })

      svc.onModuleInit()

      expect(warnSpy).not.toHaveBeenCalled()
    })

    it('should call handler.up() exactly once even when same class is registered via both paths (regression for duplicate execution bug)', async () => {
      class MyHandler {}
      const { svc, fakeHandlerInstance } = buildServiceWithOptions({
        dataSyncHandlers: [MyHandler],
        explorerHandlers: [MyHandler],
      })

      svc.onModuleInit()

      // Simulate what publishSync does: call up() on all non-dynamodb handlers
      const handlers: any[] = svc.dataSyncHandlers.filter(
        (h) => h.type !== 'dynamodb',
      )
      await Promise.all(handlers.map((h) => h.up({})))

      expect(fakeHandlerInstance.up).toHaveBeenCalledTimes(1)
    })

    it('should keep both handlers when options [HandlerA] and decorator [HandlerB] are distinct classes', () => {
      class HandlerA {
        type = 'rds'
        up = jest.fn()
        down = jest.fn()
      }
      class HandlerB {
        type = 'rds'
        up = jest.fn()
        down = jest.fn()
      }
      const instanceA = new HandlerA()
      const instanceB = new HandlerB()

      const moduleRef = {
        get: jest
          .fn()
          .mockImplementation((cls: any) =>
            cls === HandlerA ? instanceA : instanceB,
          ),
      }
      const explorerService = {
        exploreDataSyncHandlers: jest.fn().mockReturnValue({
          dataSyncHandlers: [HandlerB],
        }),
      }
      const svc = new (CommandService as any)(
        {
          tableName: 'test-table',
          disableDefaultHandler: true,
          dataSyncHandlers: [HandlerA],
        },
        { getTableName: jest.fn().mockReturnValue('test-table') },
        explorerService,
        moduleRef,
        { publish: jest.fn() },
        new FakeHandler(),
        { getItem: jest.fn(), publish: jest.fn(), tableName: 'data' },
        { calculateTtl: jest.fn() },
        { publish: jest.fn() },
        { put: jest.fn() },
      )
      ;(svc as any).logger = { debug: jest.fn(), warn: jest.fn() }

      svc.onModuleInit()

      const handlers: any[] = svc.dataSyncHandlers
      expect(handlers).toHaveLength(2)
      expect(handlers).toContain(instanceA)
      expect(handlers).toContain(instanceB)
    })

    it('should include both default dds handler and custom handler when disableDefaultHandler is false', () => {
      class DdsHandler {
        type = 'dynamodb'
        up = jest.fn()
        down = jest.fn()
      }
      class CustomHandler {
        type = 'rds'
        up = jest.fn()
        down = jest.fn()
      }
      const ddsInstance = new DdsHandler()
      const customInstance = new CustomHandler()

      const moduleRef = { get: jest.fn().mockReturnValue(customInstance) }
      const explorerService = {
        exploreDataSyncHandlers: jest
          .fn()
          .mockReturnValue({ dataSyncHandlers: [] }),
      }
      const svc = new (CommandService as any)(
        {
          tableName: 'test-table',
          disableDefaultHandler: false,
          dataSyncHandlers: [CustomHandler],
        },
        { getTableName: jest.fn().mockReturnValue('test-table') },
        explorerService,
        moduleRef,
        { publish: jest.fn() },
        ddsInstance,
        { getItem: jest.fn(), publish: jest.fn(), tableName: 'data' },
        { calculateTtl: jest.fn() },
        { publish: jest.fn() },
        { put: jest.fn() },
      )
      ;(svc as any).logger = { debug: jest.fn(), warn: jest.fn() }

      svc.onModuleInit()

      const handlers: any[] = svc.dataSyncHandlers
      expect(handlers).toHaveLength(2)
      expect(handlers).toContain(ddsInstance)
      expect(handlers).toContain(customInstance)
    })

    it('should include registered and unique counts in the warn message', () => {
      class MyHandler {}
      const { svc, warnSpy } = buildServiceWithOptions({
        dataSyncHandlers: [MyHandler],
        explorerHandlers: [MyHandler],
      })

      svc.onModuleInit()

      const message: string = warnSpy.mock.calls[0][0]
      expect(message).toContain('2 registered')
      expect(message).toContain('1 unique')
    })

    it('should not throw when moduleRef.get() returns null for an options handler', () => {
      class UnregisteredHandler {}
      const fakeHandlerInstance = new FakeHandler()
      const moduleRef = {
        // Returns null for UnregisteredHandler, valid instance for others
        get: jest
          .fn()
          .mockImplementation((cls: any) =>
            cls === UnregisteredHandler ? null : fakeHandlerInstance,
          ),
      }
      const explorerService = {
        exploreDataSyncHandlers: jest
          .fn()
          .mockReturnValue({ dataSyncHandlers: [] }),
      }
      const warnSpy = jest.fn()
      const svc = new (CommandService as any)(
        {
          tableName: 'test-table',
          disableDefaultHandler: true,
          dataSyncHandlers: [UnregisteredHandler],
        },
        { getTableName: jest.fn().mockReturnValue('test-table') },
        explorerService,
        moduleRef,
        { publish: jest.fn() },
        new FakeHandler(),
        { getItem: jest.fn(), publish: jest.fn(), tableName: 'data' },
        { calculateTtl: jest.fn() },
        { publish: jest.fn() },
        { put: jest.fn() },
      )
      ;(svc as any).logger = { debug: jest.fn(), warn: warnSpy }

      // Must not throw even though moduleRef.get returns null
      expect(() => svc.onModuleInit()).not.toThrow()

      // The null handler must be silently excluded (no crash on h.constructor.name)
      const handlers: any[] = (svc as any)[
        Object.getOwnPropertySymbols(svc).find((s) =>
          String(s).includes('__dataSyncHandler__'),
        )
      ]
      expect(handlers.every((h) => h !== null && h !== undefined)).toBe(true)
    })
  })
})
