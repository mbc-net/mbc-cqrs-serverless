const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')
const { runInNewContext } = require('node:vm')

const project = resolve(process.argv[2] || '.')
const projectRequire = createRequire(resolve(project, 'package.json'))
const jestRequire = createRequire(projectRequire.resolve('jest'))
const jestCoreRequire = createRequire(jestRequire.resolve('@jest/core'))
const jestConfigRequire = createRequire(jestCoreRequire.resolve('jest-config'))
const { createTransformer } = jestConfigRequire('babel-jest')
const filename = resolve(project, 'fixture.js')
let browserTargets
const output = createTransformer({
  babelrc: false,
  configFile: false,
  browserslistConfigFile: false,
  targets: 'baseline widely available',
  plugins: [
    (api) => {
      browserTargets = api.targets()
      return { visitor: {} }
    },
  ],
}).process(
  'globalThis.answer = [1, 2, 3].reduce((sum, value) => sum + value, 0)',
  filename,
  { config: { cwd: project, rootDir: project }, instrument: true },
)
assert.ok(browserTargets)
assert.match(browserTargets.chrome, /^\d+\.\d+\.\d+$/)
assert.match(browserTargets.firefox, /^\d+\.\d+\.\d+$/)
const context = {}
runInNewContext(output.code, context, { timeout: 1000 })
assert.equal(context.answer, 6)
const counts = Object.values(context.__coverage__[filename].s)
assert.ok(counts.length > 0)
assert.ok(counts.every((count) => count > 0))
