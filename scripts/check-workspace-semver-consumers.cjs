const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

const workspace = resolve(process.argv[2] || '.')
const workspaceRequire = createRequire(resolve(workspace, 'package.json'))
const output = execFileSync(
  process.execPath,
  [workspaceRequire.resolve('lerna/cli'), 'list', '--json'],
  {
    cwd: workspace,
    encoding: 'utf8',
    timeout: 30_000,
  },
)
const packages = JSON.parse(output)
const core = workspaceRequire('./packages/core/package.json')
assert.equal(
  packages.find(({ name }) => name === core.name)?.version,
  core.version,
)

const lernaRequire = createRequire(
  workspaceRequire.resolve('lerna/commands/version/command'),
)
const semver = lernaRequire('semver')
assert.deepEqual(semver.prerelease('0.1.74-beta.0'), ['beta', 0])
assert.equal(semver.inc('0.1.74-beta.0', 'prerelease', 'beta'), '0.1.74-beta.1')
assert.equal(semver.inc('0.1.74-beta.0', 'patch'), '0.1.74')
assert.equal(semver.satisfies('0.1.74', '^0.1.73'), true)
