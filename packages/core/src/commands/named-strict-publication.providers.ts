import { Provider } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { ModuleRef } from '@nestjs/core'
import { randomUUID } from 'crypto'

import { DynamoDbService } from '../data-store/dynamodb.service'
import { S3Service } from '../data-store/s3.service'
import { SessionService } from '../data-store/session.service'
import { DiagnosticLogService } from '../diagnostics/diagnostic-log.service'
import { CommandModuleOptions } from '../interfaces/command-module-options.interface'
import {
  StrictPublicationPort,
  StrictPublicationRegistration,
} from '../interfaces/strict-publication-port.interface'
import { SnsService } from '../queue/sns.service'
import { ExplorerService } from '../services/explorer.service'
import { CommandService } from './command.service'
import { markAdmissionSourceRequired } from './command-admission-source'
import { DataService } from './data.service'
import { DataSyncDdsHandler } from './handlers/data-sync-dds.handler'
import { HistoryService } from './history.service'
import {
  guardNamedStrictTransport,
  NamedStrictPublicationAdmission,
} from './named-strict-publication.admission'
import {
  NAMED_STRICT_PUBLICATION_DECLARATION,
  NamedStrictPublicationDeclaration,
  NamedStrictPublicationGuard,
} from './named-strict-publication.guard'
import { TtlService } from './ttl.service'

function invalidRegistration(): never {
  throw new Error('Invalid named strict publication registration')
}

/** Snapshot only the new mode; preserve all existing registration semantics. */
export function snapshotNamedStrictPublication(
  options: CommandModuleOptions,
): CommandModuleOptions | undefined {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(
      options,
      'strictPublication',
    )
    if (!descriptor) return undefined
    if (!('value' in descriptor)) invalidRegistration()
    if (descriptor.value === undefined) return undefined
    // Read caller-owned accessors once, then validate only captured values.
    // A property lost by object spread must fail validation, not become a
    // different table after validation has already succeeded.
    const snapshot = { ...options, strictPublication: descriptor.value }
    const supplied: unknown = descriptor.value
    if (
      !supplied ||
      typeof supplied !== 'object' ||
      Reflect.ownKeys(supplied).length !== 2
    )
      invalidRegistration()
    const publisher = Object.getOwnPropertyDescriptor(
      supplied,
      'publisherToken',
    )
    const store = Object.getOwnPropertyDescriptor(supplied, 'dataStoreToken')
    if (
      !publisher ||
      !('value' in publisher) ||
      !store ||
      !('value' in store) ||
      typeof publisher.value !== 'symbol' ||
      typeof store.value !== 'symbol' ||
      publisher.value === store.value ||
      publisher.value === NAMED_STRICT_PUBLICATION_DECLARATION ||
      store.value === NAMED_STRICT_PUBLICATION_DECLARATION ||
      typeof snapshot.tableName !== 'string' ||
      snapshot.tableName.trim().length === 0 ||
      snapshot.safety !== undefined ||
      snapshot.strictDataStoreToken !== undefined ||
      snapshot.registerEventHandlerAlias === false ||
      (snapshot.dataSyncHandlers !== undefined &&
        !Array.isArray(snapshot.dataSyncHandlers))
    )
      invalidRegistration()
    const registration: StrictPublicationRegistration = Object.freeze({
      publisherToken: publisher.value,
      dataStoreToken: store.value,
    })
    const handlers =
      snapshot.dataSyncHandlers === undefined
        ? undefined
        : [...snapshot.dataSyncHandlers]
    if (handlers) Object.freeze(handlers)
    return Object.freeze({
      ...snapshot,
      ...(handlers === undefined ? {} : { dataSyncHandlers: handlers }),
      strictPublication: registration,
    })
  } catch {
    return invalidRegistration()
  }
}

/** One private graph per normal module; no bare strict service providers. */
export function namedStrictPublicationProviders(
  options: CommandModuleOptions,
): {
  providers: Provider[]
  exports: symbol[]
} {
  const registration = options.strictPublication
  const diagnosticDependency = { token: DiagnosticLogService, optional: true }
  const admissionToken = Symbol('namedStrictAdmission')
  const commandToken = Symbol('namedStrictCommand')
  const ttlToken = Symbol('namedStrictTtl')
  const sessionToken = Symbol('namedStrictSession')
  const dataToken = Symbol('namedStrictData')
  const historyToken = Symbol('namedStrictHistory')
  const ddsToken = Symbol('namedStrictDds')
  const strictOptions: CommandModuleOptions = Object.freeze({
    tableName: options.tableName,
    safety: Object.freeze({ profile: 'strict-inline-v1' as const }),
    disableDefaultHandler: true,
    registerEventHandlerAlias: false,
  })
  const declaration: NamedStrictPublicationDeclaration = Object.freeze({
    tableName: options.tableName,
    publisherToken: registration.publisherToken,
    dataStoreToken: registration.dataStoreToken,
    commandToken,
    admissionToken,
    // Nest hashes symbol descriptions, so fresh symbols alone do not ensure
    // distinct dynamic-module identity. This is metadata, not a global registry.
    registrationId: randomUUID(),
  })
  const providers: Provider[] = [
    { provide: NAMED_STRICT_PUBLICATION_DECLARATION, useValue: declaration },
    NamedStrictPublicationGuard,
    { provide: admissionToken, useClass: NamedStrictPublicationAdmission },
    {
      provide: registration.dataStoreToken,
      inject: [ConfigService, S3Service, admissionToken, diagnosticDependency],
      useFactory: (
        config: ConfigService,
        s3: S3Service,
        admission: NamedStrictPublicationAdmission,
        diagnosticLog?: DiagnosticLogService,
      ) => {
        const store = new DynamoDbService(
          config,
          s3,
          strictOptions.safety,
          diagnosticLog,
        )
        guardNamedStrictTransport(store, admission)
        return store
      },
    },
    {
      provide: ttlToken,
      inject: [registration.dataStoreToken, diagnosticDependency],
      useFactory: (
        store: DynamoDbService,
        diagnosticLog?: DiagnosticLogService,
      ) => new TtlService(strictOptions, store, diagnosticLog),
    },
    {
      provide: sessionToken,
      inject: [
        registration.dataStoreToken,
        ConfigService,
        diagnosticDependency,
      ],
      useFactory: (
        store: DynamoDbService,
        config: ConfigService,
        diagnosticLog?: DiagnosticLogService,
      ) => new SessionService(store, config, diagnosticLog),
    },
    {
      provide: dataToken,
      inject: [registration.dataStoreToken, diagnosticDependency],
      useFactory: (
        store: DynamoDbService,
        diagnosticLog?: DiagnosticLogService,
      ) => new DataService(strictOptions, store, diagnosticLog),
    },
    {
      provide: historyToken,
      inject: [
        registration.dataStoreToken,
        dataToken,
        ttlToken,
        diagnosticDependency,
      ],
      useFactory: (
        store: DynamoDbService,
        data: DataService,
        ttl: TtlService,
        diagnosticLog?: DiagnosticLogService,
      ) => new HistoryService(strictOptions, store, data, ttl, diagnosticLog),
    },
    {
      provide: ddsToken,
      inject: [dataToken, diagnosticDependency],
      useFactory: (data: DataService, diagnosticLog?: DiagnosticLogService) =>
        new DataSyncDdsHandler(data, diagnosticLog),
    },
    {
      provide: commandToken,
      inject: [
        registration.dataStoreToken,
        ExplorerService,
        ModuleRef,
        SnsService,
        ddsToken,
        dataToken,
        ttlToken,
        historyToken,
        sessionToken,
        diagnosticDependency,
      ],
      useFactory: (
        store: DynamoDbService,
        explorer: ExplorerService,
        moduleRef: ModuleRef,
        sns: SnsService,
        dds: DataSyncDdsHandler,
        data: DataService,
        ttl: TtlService,
        history: HistoryService,
        session: SessionService,
        diagnosticLog?: DiagnosticLogService,
      ) => {
        const strict = new CommandService(
          strictOptions,
          store,
          explorer,
          moduleRef,
          sns,
          dds,
          data,
          ttl,
          history,
          session,
          diagnosticLog,
        )
        // The guard binds the module's CommandService (an application subclass
        // when one replaces it) before activation: same admission fence.
        markAdmissionSourceRequired(strict)
        return strict
      },
    },
    {
      provide: registration.publisherToken,
      inject: [commandToken, admissionToken],
      useFactory: (
        command: CommandService,
        admission: NamedStrictPublicationAdmission,
      ): StrictPublicationPort =>
        Object.freeze(
          Object.defineProperties(Object.create(null), {
            tableName: { value: command.tableName, enumerable: true },
            publishAsync: {
              enumerable: true,
              value: async (
                ...args: Parameters<StrictPublicationPort['publishAsync']>
              ) => {
                admission.assertActive()
                return command.publishAsync(...args)
              },
            },
            getItem: {
              enumerable: true,
              value: async (
                key: Parameters<StrictPublicationPort['getItem']>[0],
              ) => {
                admission.assertActive()
                return command.getItem(key, { consistentRead: true })
              },
            },
          }),
        ),
    },
  ]
  return {
    providers,
    exports: [registration.publisherToken, registration.dataStoreToken],
  }
}
