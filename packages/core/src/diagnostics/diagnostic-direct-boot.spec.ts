import { ConsoleLogger, Injectable, Logger, Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'

import { AppModule } from '../app.module'

// Building the dynamic module must not depend on the process environment.
jest.mock('@nestjs/config', () => {
  const actual = jest.requireActual('@nestjs/config')
  return {
    ...actual,
    ConfigModule: { forRoot: jest.fn(() => ({ module: class Config {} })) },
  }
})

const CANARY = 'SYNTHETIC_DIRECT_BOOT_CANARY'

@Injectable()
class LogsDuringInit {
  constructor() {
    new Logger('Fixture').error(`message ${CANARY}`, `stack ${CANARY}`)
  }
}

@Module({ providers: [LogsDuringInit] })
class LoggingModule {}

@Module({})
class EmptyRootModule {}

function captureOutput() {
  const written: string[] = []
  const spies = [
    jest
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: any) => (written.push(String(chunk)), true)),
    jest
      .spyOn(process.stderr, 'write')
      .mockImplementation((chunk: any) => (written.push(String(chunk)), true)),
    ...(['error', 'warn', 'debug', 'info', 'log', 'trace'] as const).map(
      (method) =>
        jest
          .spyOn(console, method)
          .mockImplementation((...args: unknown[]) =>
            written.push(JSON.stringify(args)),
          ),
    ),
  ]
  return { written, spies }
}

describe('diagnostic log privacy when Nest is started directly', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    Logger.overrideLogger(new ConsoleLogger())
  })

  it('redacts Nest logs once the privacy AppModule is built, without createHandler', async () => {
    const { written } = captureOutput()
    AppModule.forRoot({
      rootModule: EmptyRootModule,
      diagnosticLogPrivacy: 'metadata-only-v1',
    })
    const app = await NestFactory.createApplicationContext(LoggingModule)
    await app.close()

    expect(written.join('\n')).not.toContain(CANARY)
    expect(written.join('\n')).toContain('application')
  })

  it('leaves the Nest logger untouched when privacy is not enabled', () => {
    const before = (Logger as any).staticInstanceRef
    AppModule.forRoot({ rootModule: EmptyRootModule })
    expect((Logger as any).staticInstanceRef).toBe(before)
  })
})
