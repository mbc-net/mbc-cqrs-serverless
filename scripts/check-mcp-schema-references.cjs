const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

const workspace = resolve(process.argv[2] || '.')
const mcpRequire = createRequire(
  resolve(workspace, 'packages/mcp-server/package.json'),
)
const { AjvJsonSchemaValidator } = mcpRequire(
  '@modelcontextprotocol/sdk/validation/ajv',
)
const validator = new AjvJsonSchemaValidator()

const id = 'https://example.invalid/schema/request.json'
const validate = validator.getValidator({
  $id: id,
  $defs: { name: { type: 'string', minLength: 1 } },
  type: 'object',
  properties: { name: { $ref: 'request.json#/$defs/name' } },
  required: ['name'],
})
const input = { name: 'sample' }
assert.deepEqual(validate(input), {
  valid: true,
  data: input,
  errorMessage: undefined,
})
assert.equal(validate({ name: '' }).valid, false)
