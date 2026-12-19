const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')
const { runInNewContext } = require('node:vm')

async function main() {
  const project = resolve(process.argv[2] || '.')
  const projectRequire = createRequire(resolve(project, 'package.json'))
  const nestRequire = createRequire(
    projectRequire.resolve('@nestjs/cli/package.json'),
  )
  const webpackRequire = createRequire(nestRequire.resolve('webpack'))
  const webpack = nestRequire('webpack')
  const compiler = webpack({
    context: project,
    mode: 'none',
    target: 'browserslist:chrome 100',
  })
  try {
    const { optionalChaining, document, nodePrefixForCoreModules } =
      compiler.options.output.environment
    assert.equal(optionalChaining, true)
    assert.equal(document, true)
    assert.equal(nodePrefixForCoreModules, false)
  } finally {
    await new Promise((resolve, reject) => {
      compiler.close((error) => (error ? reject(error) : resolve()))
    })
  }
  const checkerRequire = createRequire(
    nestRequire.resolve('fork-ts-checker-webpack-plugin'),
  )
  const schema = {
    $id: 'https://example.invalid/options.json',
    definitions: { name: { type: 'string', minLength: 1 } },
    type: 'object',
    properties: { name: { $ref: 'options.json#/definitions/name' } },
    required: ['name'],
  }
  for (const consumer of [webpackRequire, checkerRequire]) {
    const { validate } = consumer('schema-utils')
    validate(schema, { name: 'fixture' })
    assert.throws(() => validate(schema, { name: '' }), {
      name: 'ValidationError',
    })
  }

  const { terserMinify } = webpackRequire('terser-webpack-plugin')
  const source = `
    // Mock bundle emitted before minification.
    function calculate(value) { return value * 2; }
    globalThis.result = calculate(3);
  `
  const output = await terserMinify({ 'bundle.js': source }, undefined, {})
  assert.ok(output.code.length < source.length)
  const context = {}
  runInNewContext(output.code, context, { timeout: 1000 })
  assert.equal(context.result, 6)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
