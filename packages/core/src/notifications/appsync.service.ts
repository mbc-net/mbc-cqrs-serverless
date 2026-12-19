import { Sha256 } from '@aws-crypto/sha256-js'
import { defaultProvider } from '@aws-sdk/credential-provider-node'
import { SignatureV4 } from '@aws-sdk/signature-v4'
import { Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import fetch, { Response } from 'node-fetch'

import { NotificationTransport } from '../decorators'
import { DiagnosticLogService } from '../diagnostics/diagnostic-log.service'
import { INotification } from '../interfaces'
import { NotificationTransports } from './enums'
import { INotificationTransport } from './interfaces'
const query = /* GraphQL */ `
  mutation SEND_MESSAGE($message: AWSJSON!) {
    sendMessage(message: $message) {
      id
      table
      pk
      sk
      tenantCode
      action
      content
    }
  }
`

@NotificationTransport(NotificationTransports.APPSYNC_GRAPHQL)
export class AppSyncService implements INotificationTransport {
  private readonly logger = new Logger(AppSyncService.name)

  private readonly endpoint: string
  private readonly hostname: string
  private readonly apiKey: string
  private readonly region: string
  private readonly signer: SignatureV4

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly diagnosticLog?: DiagnosticLogService,
  ) {
    this.endpoint = config.get<string>('APPSYNC_ENDPOINT') ?? ''
    this.apiKey = config.get<string>('APPSYNC_API_KEY') ?? ''
    this.region = 'ap-northeast-1'

    if (this.endpoint) {
      this.hostname = new URL(this.endpoint).hostname
      this.signer = new SignatureV4({
        credentials: defaultProvider(),
        region: this.region,
        service: 'appsync',
        sha256: Sha256,
      })
    }
  }

  async sendMessage(notification: INotification): Promise<void> {
    if (!this.endpoint?.trim() || !this.hostname) {
      if (this.diagnosticLog?.enabled === true) {
        this.diagnosticLog.emit('warn', {
          component: 'notification',
          operation: 'notify',
          outcome: 'skipped',
        })
      } else {
        this.logger.warn('APPSYNC_ENDPOINT is not set, skipping.')
      }
      return
    }

    const headers = {
      'Content-Type': 'application/json',
      host: this.hostname,
    }
    const body = JSON.stringify({
      query,
      variables: {
        message: JSON.stringify(notification),
      },
    })
    const method = 'POST'
    let res: Response
    if (this.apiKey) {
      headers['x-api-key'] = this.apiKey
      res = await fetch(this.endpoint, {
        method,
        headers,
        body,
      })
    } else {
      const request = {
        method,
        headers,
        protocol: 'https:',
        hostname: this.hostname,
        path: '/graphql',
        body,
        region: this.region,
        service: 'appsync',
      }
      const signedRequest = await this.signer.sign(request, {
        signingDate: new Date(),
      })
      res = await fetch(this.endpoint, {
        method: signedRequest.method,
        headers: signedRequest.headers,
        body: signedRequest.body,
      })
    }
    const data = await res.json()
    if (this.diagnosticLog?.enabled === true) {
      this.diagnosticLog.emit('debug', {
        component: 'notification',
        operation: 'notify',
        outcome: 'completed',
      })
    } else {
      this.logger.debug('appsync send message successfully:: ', data)
    }

    return data
  }
}
