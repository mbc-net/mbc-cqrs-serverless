import { Logger, OnModuleInit, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { ModuleRef } from '@nestjs/core'

import { EventHandler, NOTIFICATION_TRANSPORT_METADATA } from '../../decorators'
import { DiagnosticLogService } from '../../diagnostics/diagnostic-log.service'
import { IEventHandler, INotification } from '../../interfaces'
import { parseNotificationTransports } from '../../notification-env.validation'
import { ExplorerService } from '../../services'
import { INotificationTransport } from '../interfaces/notification-transport.interface'
import { NotificationEvent } from './notification.event'

@EventHandler(NotificationEvent)
export class NotificationEventHandler
  implements IEventHandler<NotificationEvent>, OnModuleInit
{
  private readonly logger = new Logger(NotificationEventHandler.name)
  private readonly transports = new Map<string, INotificationTransport>()
  private readonly activeTransportNames: string[]

  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly explorerService: ExplorerService,
    private readonly config: ConfigService,
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
  ) {
    this.activeTransportNames = parseNotificationTransports(
      this.config.get<string>('NOTIFICATION_TRANSPORTS'),
    )
  }

  onModuleInit() {
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'notification',
        operation: 'dispatch',
        outcome: 'started',
      })
    } else {
      this.logger.debug('Finding notification transports from decorators')
    }

    const { notificationTransports } =
      this.explorerService.exploreNotificationTransports()

    for (const TransportClass of notificationTransports) {
      const name = Reflect.getMetadata(
        NOTIFICATION_TRANSPORT_METADATA,
        TransportClass,
      )

      if (this.activeTransportNames.includes(name)) {
        const instance = this.moduleRef.get<INotificationTransport>(
          TransportClass,
          { strict: false },
        )

        // Give the instance its decorator name automatically if it isn't set
        if (!instance.name) {
          instance.name = name
        }

        this.transports.set(name, instance)
      }
    }

    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'notification',
        operation: 'dispatch',
        outcome: 'completed',
      })
    } else {
      this.logger.debug(
        `Initialized active transports: [${[...this.transports.keys()].join(', ')}]`,
      )
    }
  }

  async execute(event: NotificationEvent): Promise<void> {
    const body: INotification = JSON.parse(event.body)

    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'notification',
        operation: 'dispatch',
        outcome: 'started',
      })
    } else {
      this.logger.debug(
        `execute:: broadcasting via ${this.transports.size} transport(s)`,
      )
    }

    await Promise.all(
      [...this.transports.values()].map((t) => t.sendMessage(body)),
    )
  }
}
