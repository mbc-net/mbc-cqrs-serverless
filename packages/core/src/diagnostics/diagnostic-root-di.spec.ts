import { Global, Module } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { ModulesContainer } from '@nestjs/core'
import { Test } from '@nestjs/testing'

import { CommandModule } from '../commands/command.module'
import { CommandService } from '../commands/command.service'
import { DataService } from '../commands/data.service'
import { HistoryService } from '../commands/history.service'
import { DataSyncDdsHandler } from '../commands/handlers/data-sync-dds.handler'
import { TtlService } from '../commands/ttl.service'
import { DynamoDbService } from '../data-store/dynamodb.service'
import { S3Service } from '../data-store/s3.service'
import { SessionService } from '../data-store/session.service'
import { SnsService } from '../queue/sns.service'
import { DiagnosticLogModule } from './diagnostic-log.module'
import { DiagnosticLogPolicy } from './diagnostic-log-policy'
import { DiagnosticLogService } from './diagnostic-log.service'

@Global()
@Module({
  providers: [
    {
      provide: ConfigService,
      useValue: new ConfigService({
        NODE_ENV: 'test',
        APP_NAME: 'fixture',
        DYNAMODB_ENDPOINT: 'http://127.0.0.1:1',
        DYNAMODB_REGION: 'us-east-1',
      }),
    },
    { provide: S3Service, useValue: {} },
    { provide: SnsService, useValue: {} },
  ],
  exports: [ConfigService, S3Service, SnsService],
})
class Shared {}

describe('root diagnostics reach explicit service factories', () => {
  it('passes the app policy into the existing standalone strict transport and session graph', async () => {
    const consoleSpy = jest.spyOn(console, 'info').mockImplementation(() => {})
    const module = CommandModule.register({
      tableName: 'standalone',
      safety: { profile: 'strict-inline-v1' },
      strictDataStoreToken: Symbol(),
    })
    const app = await Test.createTestingModule({
      imports: [
        Shared,
        DiagnosticLogModule.register(
          new DiagnosticLogPolicy('metadata-only-v1'),
        ),
        module,
      ],
    }).compile()
    try {
      const expected = app.get(DiagnosticLogService)
      const classes = [
        DynamoDbService,
        SessionService,
        CommandService,
        DataService,
        HistoryService,
        TtlService,
        DataSyncDdsHandler,
      ]
      const instances = [...app.get(ModulesContainer).values()]
        .flatMap((entry) =>
          [...entry.providers.values()].map((provider) => provider.instance),
        )
        .filter((instance) => classes.some((type) => instance instanceof type))
      expect(instances.length).toBeGreaterThanOrEqual(7)
      for (const instance of instances)
        expect((instance as any).diagnosticLog).toBe(expected)
    } finally {
      await app.close()
      consoleSpy.mockRestore()
    }
  })
})
