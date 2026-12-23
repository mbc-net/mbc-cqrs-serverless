const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

const workspace = resolve(process.argv[2] || '.')
const workspaceRequire = createRequire(
  resolve(workspace, process.argv[3] || 'packages/core/package.json'),
)
const stepFunctionsRequire = createRequire(
  workspaceRequire.resolve('serverless-step-functions/package.json'),
)
const validate = stepFunctionsRequire('asl-validator')
const deploymentSchema = stepFunctionsRequire(
  './lib/deploy/stepFunctions/compileStateMachines.schema',
)

const definition = (output) => ({
  QueryLanguage: 'JSONata',
  StartAt: 'ReadName',
  States: { ReadName: { Type: 'Pass', Output: output, End: true } },
})
const valid = validate(definition('{% $states.input.name %}'))
assert.equal(valid.isValid, true, valid.errorsText())

const deployment = deploymentSchema.validate({
  definition: definition('{% $states.input.name %}'),
  loggingConfig: { level: 'ERROR' },
})
assert.equal(deployment.error, undefined)
assert.equal(deployment.value.type, 'STANDARD')
assert.equal(deployment.value.loggingConfig.includeExecutionData, false)
const badDeployment = deploymentSchema.validate({
  definition: definition('{% $states.input.name %}'),
  loggingConfig: { level: 'VERBOSE' },
})
assert.deepEqual(badDeployment.error?.details[0].path, [
  'loggingConfig',
  'level',
])

const invalid = validate(definition('{% $sum( %}'))
assert.equal(invalid.isValid, false)
assert.ok(
  invalid.errors.some(
    (error) => error['Error code'] === 'INVALID_JSONATA_SYNTAX',
  ),
)
