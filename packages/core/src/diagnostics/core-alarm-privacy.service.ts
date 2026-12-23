import { Inject, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import {
  CoreCommandAlarmReason,
  CoreCommandAlarmV1,
} from '../interfaces/core-command-alarm.interface'
import {
  ImportAlarmReason,
  ImportDiagnosticAlarmPublisher,
  ImportDiagnosticAlarmV1,
} from '../interfaces/import-diagnostic-alarm.interface'
import {
  TaskAlarmReason,
  TaskDiagnosticAlarmPublisher,
  TaskDiagnosticAlarmV1,
} from '../interfaces/task-diagnostic-alarm.interface'
import { SnsService } from '../queue/sns.service'
import {
  CORE_ALARM_PRIVACY_POLICY,
  CoreAlarmPrivacyPolicy,
} from './core-alarm-privacy-policy'

const reasons: readonly CoreCommandAlarmReason[] = [
  'step-failed',
  'version-mismatch',
  'predecessor-read-failed',
  'next-command-read-failed',
  'self-resume-failed',
  'push-resume-failed',
  'unknown',
]
function invalidTopic(): never {
  throw new Error('Invalid core command alarm topic configuration')
}
function standardTopic(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match =
    /^arn:(aws|aws-cn|aws-us-gov):sns:([a-z]{2,}(?:-[a-z0-9]+)+-\d+):\d{12}:[A-Za-z0-9_-]{1,256}$/.exec(
      value,
    )
  if (!match) return false
  const [, partition, region] = match
  if (partition === 'aws-cn') return region.startsWith('cn-')
  if (partition === 'aws-us-gov') return region.startsWith('us-gov-')
  return !/^(?:cn-|us-gov-|us-iso)/.test(region)
}
/** No command, event, exception or free-form alarm details enter this boundary. */
@Injectable()
export class CoreAlarmPrivacyService
  implements TaskDiagnosticAlarmPublisher, ImportDiagnosticAlarmPublisher
{
  readonly enabled: boolean
  private readonly topicArn?: string
  constructor(
    @Inject(CORE_ALARM_PRIVACY_POLICY) policy: CoreAlarmPrivacyPolicy,
    config: ConfigService,
    private readonly sns: SnsService,
  ) {
    this.enabled = policy.enabled === true
    Object.defineProperty(this, 'enabled', {
      writable: false,
      configurable: false,
    })
    if (!this.enabled) return
    const topic: unknown = config.get('SNS_ALARM_TOPIC_ARN')
    const main: unknown = config.get('SNS_TOPIC_ARN')
    if (!standardTopic(topic) || topic === main) invalidTopic()
    this.topicArn = topic
  }
  async publish(reason?: CoreCommandAlarmReason): Promise<void> {
    if (this.enabled !== true) return
    const safeReason: CoreCommandAlarmReason =
      typeof reason === 'string' && reasons.includes(reason)
        ? reason
        : 'unknown'
    const alarm: CoreCommandAlarmV1 = Object.freeze({
      action: 'sfn-alarm',
      schemaVersion: 1,
      component: 'core-command',
      reason: safeReason,
      outcome: 'failed',
      count: 1,
      occurredAt: new Date().toISOString(),
    })
    await this.sns.publish(alarm, this.topicArn)
  }
  async publishTaskAlarm(reason?: TaskAlarmReason): Promise<void> {
    if (this.enabled !== true) return
    const allowed: readonly TaskAlarmReason[] = [
      'task-queue-failed',
      'task-sfn-start-failed',
      'task-subtask-failed',
      'unknown',
    ]
    const safeReason: TaskAlarmReason =
      typeof reason === 'string' && allowed.includes(reason)
        ? reason
        : 'unknown'
    const alarm: TaskDiagnosticAlarmV1 = Object.freeze({
      action: 'sfn-alarm',
      schemaVersion: 1,
      component: 'task',
      reason: safeReason,
      outcome: 'failed',
      count: 1,
      occurredAt: new Date().toISOString(),
    })
    await this.sns.publish(alarm, this.topicArn)
  }
  async publishImportAlarm(reason?: ImportAlarmReason): Promise<void> {
    if (this.enabled !== true) return
    const allowed: readonly ImportAlarmReason[] = [
      'import-single-failed',
      'unknown',
    ]
    const safeReason: ImportAlarmReason =
      typeof reason === 'string' && allowed.includes(reason)
        ? reason
        : 'unknown'
    const alarm: ImportDiagnosticAlarmV1 = Object.freeze({
      action: 'sfn-alarm',
      schemaVersion: 1,
      component: 'import',
      reason: safeReason,
      outcome: 'failed',
      count: 1,
      occurredAt: new Date().toISOString(),
    })
    await this.sns.publish(alarm, this.topicArn)
  }
}
