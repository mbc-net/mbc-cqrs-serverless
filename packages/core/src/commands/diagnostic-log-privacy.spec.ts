import { Logger } from '@nestjs/common'

import * as userContext from '../context/user'
import { CommandEventHandler } from './command.event.handler'
import { CommandService } from './command.service'
import { DataService } from './data.service'
import { Repository } from './repository'
import { DataSyncDdsHandler } from './handlers/data-sync-dds.handler'
import { HistoryService } from './history.service'
import { TtlService } from './ttl.service'

const canary = 'synthetic-private-command-marker'
function diagnostics(enabled = true) {
  return { enabled, emit: jest.fn() }
}

describe('command diagnostic privacy', () => {
  afterEach(() => jest.restoreAllMocks())

  it('keeps DDS projection behavior while emitting only metadata', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {})
    const diagnostic = diagnostics()
    const data = {
      tableName: canary,
      publish: jest.fn().mockResolvedValue('written'),
    }
    const handler = new (DataSyncDdsHandler as any)(data, diagnostic)
    const command = { attributes: { secret: canary } }
    await expect(handler.up(command)).resolves.toBe('written')
    await expect(handler.down(command)).resolves.toBeUndefined()
    expect(data.publish).toHaveBeenCalledTimes(1)
    expect(data.publish).toHaveBeenCalledWith(command)
    expect(log).not.toHaveBeenCalled()
    expect(diagnostic.emit).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(diagnostic.emit.mock.calls)).not.toContain(canary)
  })

  it('keeps task-token storage intact without logging keys or tokens', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {})
    const diagnostic = diagnostics()
    const dynamo = {
      getTableName: () => 'command',
      updateItem: jest.fn().mockResolvedValue('saved'),
    }
    const service = new (CommandService as any)(
      { tableName: 'fixture' },
      dynamo,
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      diagnostic,
    )
    const key = { pk: 'TENANT#' + canary, sk: 'CONFIG#' + canary + '@1' }
    await expect(service.updateTaskToken(key, canary)).resolves.toBe('saved')
    expect(dynamo.updateItem).toHaveBeenCalledWith('command', key, {
      set: { taskToken: canary },
    })
    expect(log).not.toHaveBeenCalled()
    expect(diagnostic.emit).toHaveBeenCalled()
    expect(JSON.stringify(diagnostic.emit.mock.calls)).not.toContain(canary)
  })

  it('preserves alarm wire payload while protecting diagnostic output', async () => {
    const debug = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {})
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {})
    const diagnostic = diagnostics()
    const sns = { publish: jest.fn().mockResolvedValue(undefined) }
    const handler = new (CommandEventHandler as any)(
      { tableName: 'fixture' },
      {},
      {},
      {},
      {},
      sns,
      { get: () => 'synthetic-topic' },
      {},
      diagnostic,
    )
    const event = {
      commandKey: { pk: 'TENANT#' + canary, sk: 'CONFIG#' + canary },
      context: { Execution: { Id: canary } },
    }
    await expect(handler.publishAlarm(event, canary)).resolves.toBeUndefined()
    expect(sns.publish).toHaveBeenCalledTimes(1)
    expect(sns.publish.mock.calls[0][0]).toMatchObject({
      pk: event.commandKey.pk,
      sk: event.commandKey.sk,
      content: { errorMessage: canary, sfnId: canary },
    })
    expect(debug).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(JSON.stringify(diagnostic.emit.mock.calls)).not.toContain(canary)
  })

  it('preserves data projection and native write without logging attributes', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {})
    const diagnostic = diagnostics()
    const dynamo = {
      getTableName: () => 'data',
      getItem: jest.fn().mockResolvedValue(undefined),
      putItem: jest.fn().mockResolvedValue(undefined),
    }
    const service = new (DataService as any)(
      { tableName: 'fixture' },
      dynamo,
      diagnostic,
    )
    const command = {
      pk: 'TENANT#fixture',
      sk: 'CONFIG#fixture@1',
      version: 1,
      attributes: { secret: canary },
    }
    const result = await service.publish(command)
    expect(dynamo.putItem).toHaveBeenCalledWith('data', result)
    expect(result.attributes).toEqual(command.attributes)
    expect(log).not.toHaveBeenCalled()
    expect(JSON.stringify(diagnostic.emit.mock.calls)).not.toContain(canary)
  })

  it('keeps repository session merge and background purge behavior', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {})
    jest
      .spyOn(userContext, 'getUserContext')
      .mockReturnValue({ userId: canary } as any)
    const diagnostic = diagnostics()
    const existing = { version: 2, attributes: { secret: canary } }
    const data = { getItem: jest.fn().mockResolvedValue(existing) }
    const command = { getItem: jest.fn() }
    const session = {
      get: jest.fn().mockResolvedValue({ version: 1 }),
      delete: jest.fn().mockResolvedValue(undefined),
    }
    const repository = new (Repository as any)(
      { tableName: 'fixture' },
      data,
      command,
      session,
      diagnostic,
    )
    await expect(
      repository.getItem({ pk: 'TENANT#fixture', sk: 'CONFIG#fixture' }, {}),
    ).resolves.toBe(existing)
    expect(session.delete).toHaveBeenCalledTimes(1)
    expect(command.getItem).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
    expect(diagnostic.emit).toHaveBeenCalled()
    expect(JSON.stringify(diagnostic.emit.mock.calls)).not.toContain(canary)
  })

  it('does not treat a deep-mock enabled function as privacy opt-in', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {})
    const diagnostic = { enabled: jest.fn(), emit: jest.fn() }
    const command = { attributes: { secret: canary } }
    const handler = new (DataSyncDdsHandler as any)(
      { tableName: canary, publish: jest.fn() },
      diagnostic,
    )
    await handler.up(command)
    expect(log).toHaveBeenCalledWith('dds up => ' + canary, command)
    expect(diagnostic.emit).not.toHaveBeenCalled()
    expect(diagnostic.enabled).not.toHaveBeenCalled()
  })

  it('preserves legacy DDS log arguments when privacy is absent', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {})
    const command = { attributes: { secret: canary } }
    const handler = new DataSyncDdsHandler({
      tableName: canary,
      publish: jest.fn(),
    } as any)
    await handler.up(command as any)
    expect(log).toHaveBeenCalledWith('dds up => ' + canary, command)
  })

  it('preserves history writes and TTL while suppressing raw history logs', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {})
    const diagnostic = diagnostics()
    const data = {
      pk: 'TENANT#fixture',
      sk: 'CONFIG#fixture',
      version: 1,
      attributes: { secret: canary },
    }
    const dynamo = {
      getTableName: () => 'history',
      putItem: jest.fn().mockResolvedValue('stored'),
    }
    const ttl = { calculateTtl: jest.fn().mockResolvedValue(123) }
    const history = new (HistoryService as any)(
      { tableName: 'fixture' },
      dynamo,
      { getItem: jest.fn().mockResolvedValue(data) },
      ttl,
      diagnostic,
    )
    await expect(history.publish({ pk: data.pk, sk: data.sk })).resolves.toBe(
      'stored',
    )
    expect(dynamo.putItem).toHaveBeenCalledWith('history', {
      ...data,
      sk: 'CONFIG#fixture@1',
      ttl: 123,
    })
    expect(ttl.calculateTtl).toHaveBeenCalledTimes(1)
    expect(log).not.toHaveBeenCalled()
    expect(diagnostic.emit).toHaveBeenCalled()
    expect(JSON.stringify(diagnostic.emit.mock.calls)).not.toContain(canary)
  })

  it('preserves normal TTL failure semantics while suppressing raw errors', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {})
    const diagnostic = diagnostics()
    const error = new Error(canary)
    const ttl = new (TtlService as any)(
      { tableName: 'fixture' },
      {
        getTableName: () => 'master',
        getItem: jest.fn().mockRejectedValue(error),
      },
      diagnostic,
    )
    await expect(ttl.getTtlConfiguration('command')).resolves.toBeNull()
    expect(log).not.toHaveBeenCalled()
    expect(diagnostic.emit).toHaveBeenCalled()
    expect(JSON.stringify(diagnostic.emit.mock.calls)).not.toContain(canary)
  })
})
