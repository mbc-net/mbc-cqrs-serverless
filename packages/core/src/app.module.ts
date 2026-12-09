import { DynamicModule, Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { RouterModule, Routes } from '@nestjs/core'

import { AppController } from './app.controller'
import { ConfigurableModuleClass, OPTIONS_TYPE } from './app.module-definition'
import { AppService } from './app.service'
import { AuthModule } from './auth'
import { DataSyncModule } from './command-events/data-sync.module'
import { DataStoreModule } from './data-store/data-store.module'
import { CoreAlarmPrivacyModule } from './diagnostics/core-alarm-privacy.module'
import { snapshotCoreAlarmPrivacyOptions } from './diagnostics/core-alarm-privacy-policy'
import { DiagnosticLogModule } from './diagnostics/diagnostic-log.module'
import { getValidateConfig } from './env.validation'
import { EventModule } from './events'
import { NotificationModule } from './notifications/notification.module'
import { QueueModule } from './queue/queue.module'
import { ExplorerService } from './services/explorer.service'
import { StepFunctionModule } from './step-func/step-function.module'

@Module({
  imports: [
    AuthModule,
    NotificationModule,
    DataStoreModule,
    DataSyncModule,
    StepFunctionModule,
    QueueModule,
  ],
  controllers: [AppController],
  providers: [AppService, ExplorerService],
})
export class AppModule extends ConfigurableModuleClass {
  static forRoot(options: typeof OPTIONS_TYPE): DynamicModule {
    const snapshot = snapshotCoreAlarmPrivacyOptions(options)
    options = snapshot.options
    const enableEventSourceModule = process.env.EVENT_SOURCE_DISABLED !== 'true'
    const routers: Routes = [
      {
        path: 'api',
        module: options.rootModule,
      },
    ]
    // disable event route for API GW
    if (enableEventSourceModule) {
      routers.push({
        path: 'event',
        module: EventModule,
      })
    }

    const module = super.forRoot(options)
    const imports = [...(module.imports ?? [])]
    if (snapshot.policy.enabled) {
      imports.push(DiagnosticLogModule.register(snapshot.policy))
    }
    if (snapshot.alarmPolicy.enabled)
      imports.push(CoreAlarmPrivacyModule.register(snapshot.alarmPolicy))
    imports.push(
      ConfigModule.forRoot({
        isGlobal: true,
        cache: true,
        expandVariables: true,
        validationOptions: {
          allowUnknown: false,
          abortEarly: true,
        },
        validate: getValidateConfig(options.envCls),
      }),
    )
    imports.push(options.rootModule)
    if (enableEventSourceModule) {
      imports.push(EventModule)
    }
    imports.push(RouterModule.register(routers))

    return {
      ...module,
      imports,
    }
  }
}
