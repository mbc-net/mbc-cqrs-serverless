const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

const workspace = resolve(process.argv[2] || '.')
const workspaceRequire = createRequire(resolve(workspace, 'package.json'))
const stepFunctionsRequire = createRequire(
  workspaceRequire.resolve('serverless-step-functions/package.json'),
)
const validate = stepFunctionsRequire('asl-validator')

const definition = (output) => ({
  QueryLanguage: 'JSONata',
  StartAt: 'ReadName',
  States: { ReadName: { Type: 'Pass', Output: output, End: true } },
})
const valid = validate(definition('{% $states.input.name %}'))
assert.equal(valid.isValid, true, valid.errorsText())

const invalid = validate(definition('{% $sum( %}'))
assert.equal(invalid.isValid, false)
assert.ok(
  invalid.errors.some(
    (error) => error['Error code'] === 'INVALID_JSONATA_SYNTAX',
  ),
)
