import { readFileSync } from 'fs'
import { join } from 'path'

// Read as text: the template's imports only resolve inside a generated application.
describe('template master-rds.handler', () => {
  it('writes systemId on both update and create', () => {
    const src = readFileSync(
      join(__dirname, '../src/templates/master/handler/master-rds.handler.ts'),
      'utf8',
    )
    expect(src.match(/systemId: getSystemId\(cmd\)/g)).toHaveLength(2)
  })

  it('keeps every segment after the setting code in masterCode', () => {
    // A validateDataWriteKey override may admit scoped codes such as
    // SETTING#group#item; projecting only the second segment would truncate
    // them and collide on (tenantCode, masterTypeCode, masterCode).
    const src = readFileSync(
      join(__dirname, '../src/templates/master/handler/master-rds.handler.ts'),
      'utf8',
    )
    expect(src).toContain(
      'const masterCode = skSplit.slice(1).join(KEY_SEPARATOR)',
    )
    expect(src).not.toContain('masterCode: skSplit[1]')
    // Both update and create must write it, so rows projected by an older
    // handler are repaired when the same record is processed again.
    expect(src.match(/^\s+masterCode,$/gm)).toHaveLength(2)
  })
})
