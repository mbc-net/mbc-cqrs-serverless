import { DynamicModule, Global, Module } from '@nestjs/common'

import { DiagnosticLogService } from './diagnostic-log.service'
import {
  DIAGNOSTIC_LOG_LEVELS,
  DIAGNOSTIC_LOG_POLICY,
  diagnosticLogLevels,
  DiagnosticLogPolicy,
} from './diagnostic-log-policy'

@Global()
@Module({})
export class DiagnosticLogModule {
  static register(policy: DiagnosticLogPolicy): DynamicModule {
    return {
      module: DiagnosticLogModule,
      providers: [
        { provide: DIAGNOSTIC_LOG_POLICY, useValue: policy },
        { provide: DIAGNOSTIC_LOG_LEVELS, useValue: diagnosticLogLevels() },
        DiagnosticLogService,
      ],
      exports: [DiagnosticLogService],
    }
  }
}
