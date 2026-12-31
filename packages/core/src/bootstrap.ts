// enable this for local debugging
// import 'source-map-support/register'

import serverlessExpress from '@codegenie/serverless-express'
import { ClassSerializerInterceptor, ValidationPipe } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { HttpAdapterHost, NestFactory, Reflector } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { Context, Handler } from 'aws-lambda'
import * as express from 'express'
import { firstValueFrom, ReplaySubject } from 'rxjs'

import { AppModule } from './app.module'
import { HEADER_TENANT_CODE } from './constants'
import { snapshotCoreAlarmPrivacyOptions } from './diagnostics/core-alarm-privacy-policy'
import { DiagnosticLogService } from './diagnostics/diagnostic-log.service'
import { createDiagnosticAdapterLog } from './diagnostics/diagnostic-log-adapter'
import { Environment } from './env.validation'
import { DynamoDBExceptionFilter } from './filters'
import { IS_LAMBDA_RUNNING } from './helpers'
import { AppModuleOptions, CoreHandler } from './interfaces'
import { AppLogLevel, createRequestLogger } from './services'
import { writeSwaggerDocument } from './swagger/write-swagger-document'

async function bootstrap(
  opts: AppModuleOptions,
  diagnosticLog?: DiagnosticLogService,
) {
  const logLevel: AppLogLevel =
    (process.env.LOG_LEVEL as AppLogLevel) ?? 'verbose'
  const logger = createRequestLogger(diagnosticLog)

  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.forRoot(opts),
    {
      cors: true,
      logger,
      ...(diagnosticLog?.enabled === true ? { abortOnError: false } : {}),
    },
  )

  const configure = async () => {
    const configService = app.get(ConfigService)
    const bodySizeLimit =
      configService.get<string>('REQUEST_BODY_SIZE_LIMIT') || '100kb'

    app.set('query parser', 'extended')
    app.use(express.json({ limit: bodySizeLimit }))
    app.use(express.urlencoded({ limit: bodySizeLimit, extended: true }))

    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
      }),
    )

    app.useGlobalInterceptors(
      new ClassSerializerInterceptor(app.get(Reflector)),
    )

    const { httpAdapter } = app.get(HttpAdapterHost)
    app.useGlobalFilters(
      new DynamoDBExceptionFilter(httpAdapter, diagnosticLog),
    )

    //swagger init
    if (configService.get<Environment>('NODE_ENV') === Environment.Local) {
      const { DocumentBuilder, SwaggerModule } = await import('@nestjs/swagger')

      const swgConfig = new DocumentBuilder()
        .setTitle('serverless')
        .setDescription('The serverless API')
        .addServer('http://localhost:3000/', Environment.Local)
        .addApiKey(
          { type: 'apiKey', name: 'Authorization', in: 'header' },
          'Api-Key',
        )
        .addSecurityRequirements('Api-Key')
        .addGlobalParameters({
          in: 'header',
          required: false,
          name: HEADER_TENANT_CODE,
        })
        .build()
      const document = SwaggerModule.createDocument(app, swgConfig, {
        deepScanRoutes: true,
      })
      SwaggerModule.setup('/swagger-ui', app, document)
      if (opts.writeSwaggerFile !== false) {
        // Not awaited, so a write failure does not fail bootstrap.
        void writeSwaggerDocument(document)
      }

      // const { SpelunkerModule } = await import('nestjs-spelunker')

      // const tree = SpelunkerModule.explore(app)
      // const root = SpelunkerModule.graph(tree)
      // const edges = SpelunkerModule.findGraphEdges(root)
      // // eslint-disable-next-line no-console
      // console.log('graph LR')
      // const mermaidEdges = edges.map(
      //   ({ from, to }) => `  ${from.module.name}-->${to.module.name}`,
      // )
      // // eslint-disable-next-line no-console
      // console.log(mermaidEdges.join('\n'))
    }

    if (!IS_LAMBDA_RUNNING) {
      await app.listen(configService.get<number>('APP_PORT') || 3000)
      return null
    }

    await app.init()

    const expressApp = app.getHttpAdapter().getInstance()

    return serverlessExpress({
      app: expressApp,
      resolutionMode: 'PROMISE',
      eventSourceRoutes: {
        AWS_SNS: '/event/sns',
        AWS_SQS: '/event/sqs',
        AWS_DYNAMODB: '/event/dynamodb',
        AWS_EVENTBRIDGE: '/event/event-bridge',
        AWS_STEP_FUNCTIONS: '/event/step-functions',
        AWS_S3: '/event/s3',
        AWS_KINESIS_DATA_STREAM: '/event/kinesis-data-stream',
      },
      logSettings: {
        level: logLevel,
      },
      ...(diagnosticLog?.enabled === true
        ? {
            log: createDiagnosticAdapterLog(diagnosticLog),
            respondWithErrors: false,
          }
        : {}),
    })
  }
  if (diagnosticLog?.enabled !== true) return configure()
  try {
    return await configure()
  } catch (error) {
    // Release a partially initialized app before the handler retries, so its
    // hooks, listeners and clients do not accumulate across attempts.
    await app.close().catch(() => undefined)
    throw error
  }
}

/** Privacy-mode bootstrap attempts per execution environment. */
const MAX_BOOTSTRAP_ATTEMPTS = 3

/**
 * Create Lambda handler
 *
 * Node.js 24 compatibility:
 * - Handler signature is (event, context) only
 * - callback parameter is not used (not supported in Node.js 24)
 *
 * The returned handler also has `ready()`, which resolves once this
 * handler's Nest application has bootstrapped and never starts a new
 * bootstrap attempt. See `CoreHandler` for how it behaves when bootstrap
 * fails.
 *
 * @see https://docs.aws.amazon.com/lambda/latest/dg/nodejs-handler.html
 */
export function createHandler(opts: AppModuleOptions): CoreHandler {
  const snapshot = snapshotCoreAlarmPrivacyOptions(opts)
  if (snapshot.policy.enabled) {
    const diagnosticLog = new DiagnosticLogService(snapshot.policy)
    // Observe failure immediately without retaining the original error or
    // creating an unhandled rejection while no invocation is waiting yet.
    // The cause is intentionally discarded, so it is reported as unexpected.
    const start = () =>
      bootstrap(snapshot.options, diagnosticLog).then(
        (server) => ({ server }),
        () => {
          diagnosticLog.emit('error', {
            component: 'bootstrap',
            operation: 'initialize',
            outcome: 'failed',
            errorCategory: 'unexpected',
          })
          return { server: undefined }
        },
      )
    let attempts = 1
    let ready = start()
    const handlerFn = async (event: any, context: Context) => {
      const attempt = ready
      let { server } = await attempt
      if (!server && (ready !== attempt || attempts < MAX_BOOTSTRAP_ATTEMPTS)) {
        // Retry once per invocation so a transient cold-start failure does
        // not pin this execution environment in a permanently failed state.
        // Attempts are bounded because resources acquired inside a failing
        // NestFactory.create cannot be released by the caller.
        if (ready === attempt) {
          attempts++
          ready = start()
        }
        ;({ server } = await ready)
      }
      if (!server) throw new Error('Core application bootstrap failed')
      try {
        return await server(event, context, null)
      } catch {
        diagnosticLog.emit('error', {
          component: 'event',
          operation: 'dispatch',
          outcome: 'failed',
          errorCategory: 'unexpected',
        })
        throw new Error('Event processing failed')
      }
    }
    return Object.assign(handlerFn, {
      // Wait for the current attempt only; retries stay in the handler.
      ready: async () => {
        // `null` means the app is listening on a port (not on Lambda), which
        // is a successful bootstrap; `undefined` means the attempt failed.
        const { server } = await ready
        if (server === undefined)
          throw new Error('Core application bootstrap failed')
      },
    })
  }
  // One subject per handler, so that each handler serves its own app.
  const serverSubject = new ReplaySubject<Handler>(1)
  // Do not wait for lambdaHandler to be called before bootstrapping Nest.
  const boot = bootstrap(opts)
  boot.then((server) => serverSubject.next(server))

  /**
   * Async handler type for Node.js 24 compatibility
   *
   * Node.js 24 does not support callback-based handlers.
   * This type represents an async handler that returns a Promise.
   */
  const handlerFn = async (event: any, context: Context) => {
    // Wait for bootstrap to finish, then start handling requests.
    const server = await firstValueFrom(serverSubject)
    return server(event, context, null)
  }
  return Object.assign(handlerFn, {
    ready: () => boot.then(() => undefined),
  })
}
