import { ConfigurableModuleBuilder } from '@nestjs/common'
import { Type } from '@nestjs/common'

import { ITaskQueueEventFactory } from './event/task.queue.event-factory.interface'

export const TASK_QUEUE_EVENT_FACTORY = 'TaskQueueEventFactoryInjectToken'

export interface TaskModuleOptions {
  alarmMessagePrivacy?: 'metadata-only-v1'
  taskQueueEventFactory: Type<ITaskQueueEventFactory>
  enableController?: boolean
}

export const { ConfigurableModuleClass, MODULE_OPTIONS_TOKEN, OPTIONS_TYPE } =
  new ConfigurableModuleBuilder<TaskModuleOptions>().build()
