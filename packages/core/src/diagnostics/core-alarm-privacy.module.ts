import { DynamicModule, Global, Module } from '@nestjs/common'

import { ImportDiagnosticAlarmPublisher } from '../interfaces/import-diagnostic-alarm.interface'
import { TaskDiagnosticAlarmPublisher } from '../interfaces/task-diagnostic-alarm.interface'
import { CoreAlarmPrivacyService } from './core-alarm-privacy.service'
import {
  CORE_ALARM_PRIVACY_POLICY,
  CoreAlarmPrivacyPolicy,
} from './core-alarm-privacy-policy'

@Global()
@Module({})
export class CoreAlarmPrivacyModule {
  static register(policy: CoreAlarmPrivacyPolicy): DynamicModule {
    return {
      module: CoreAlarmPrivacyModule,
      providers: [
        { provide: CORE_ALARM_PRIVACY_POLICY, useValue: policy },
        CoreAlarmPrivacyService,
        {
          provide: ImportDiagnosticAlarmPublisher,
          useExisting: CoreAlarmPrivacyService,
        },
        {
          provide: TaskDiagnosticAlarmPublisher,
          useExisting: CoreAlarmPrivacyService,
        },
      ],
      exports: [
        CoreAlarmPrivacyService,
        TaskDiagnosticAlarmPublisher,
        ImportDiagnosticAlarmPublisher,
      ],
    }
  }
}
