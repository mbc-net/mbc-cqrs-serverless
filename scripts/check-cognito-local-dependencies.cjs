const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { generateKeyPairSync } = require('node:crypto')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

const project = process.argv[2]
assert.ok(project, 'Pass the path to a Cognito Local npm project.')

const projectRequire = createRequire(resolve(project, 'package.json'))
const cognitoRequire = createRequire(
  projectRequire.resolve('cognito-local/package.json'),
)

const patchPackage = projectRequire.resolve('patch-package')
const patchPackageRequire = createRequire(patchPackage)
const { spawnSafeSync } = patchPackageRequire('./spawnSafe')
const message = 'argument with spaces'
const result = spawnSafeSync(
  process.execPath,
  ['-p', 'process.argv[1]', '--', message],
  { cwd: project, encoding: 'utf8', timeout: 5000 },
)
assert.equal(result.stdout.trim(), message)
assert.throws(
  () =>
    spawnSafeSync(process.execPath, ['-e', 'process.exit(2)'], {
      cwd: project,
      logStdErrOnError: false,
      timeout: 5000,
    }),
  (error) => error.status === 2,
)

execFileSync(process.execPath, [patchPackage, '--error-on-fail'], {
  cwd: project,
  stdio: 'inherit',
})
assert.equal(
  typeof cognitoRequire('./lib/errors').UserDisableException,
  'function',
)

const jwt = cognitoRequire('jsonwebtoken')
const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
})
const claims = { sub: 'local-user', token_use: 'id' }
const token = jwt.sign(claims, privateKey, {
  algorithm: 'RS256',
  noTimestamp: true,
})
assert.deepEqual(
  jwt.verify(token, publicKey, { algorithms: ['RS256'] }),
  claims,
)
