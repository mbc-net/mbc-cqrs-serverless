const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const {
  createECDH,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
} = require('node:crypto')
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} = require('node:fs')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

const project = process.argv[2]
assert.ok(project, 'Pass the path to a Cognito Local npm project.')

const projectRequire = createRequire(resolve(project, 'package.json'))
const cognitoRequire = createRequire(
  projectRequire.resolve('cognito-local/package.json'),
)

const patchPackage = projectRequire.resolve('patch-package')
const patchPackageRequire = createRequire(patchPackage)
const { getPackageResolution } = patchPackageRequire('./getPackageResolution')
const fixture = mkdtempSync(join(tmpdir(), 'patch-resolution-test-'))
const originalDirectory = process.cwd()
try {
  const member = join(fixture, 'packages', 'sample')
  const path = 'node_modules/example'
  mkdirSync(join(member, path), { recursive: true })
  writeFileSync(join(member, path, 'package.json'), '{"version":"1.2.3"}')
  writeFileSync(join(fixture, 'package.json'), '{"workspaces":["packages/*"]}')
  writeFileSync(
    join(fixture, 'yarn.lock'),
    '"example@npm:1.2.3":\n  version: 1.2.3\n',
  )
  process.chdir(member)
  assert.equal(
    getPackageResolution({
      packageDetails: { name: 'example', path },
      packageManager: 'yarn',
      appPath: member,
    }),
    '1.2.3',
  )
  if (patchPackageRequire('../package.json').dependencies.rimraf) {
    const rimraf = patchPackageRequire('rimraf')
    writeFileSync(join(member, 'temporary.txt'), 'Cleanup fixture')
    rimraf.sync(join(member, 'temporary.{txt,log}'))
    assert.equal(existsSync(join(member, 'temporary.txt')), false)
    assert.equal(existsSync(join(member, path, 'package.json')), true)
  }
} finally {
  process.chdir(originalDirectory)
  rmSync(fixture, { recursive: true, force: true })
}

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

const cryptoClientRequire = createRequire(
  cognitoRequire.resolve('@aws-crypto/client-node'),
)
const materialsRequire = createRequire(
  cryptoClientRequire.resolve('@aws-crypto/material-management-node'),
)
const { SignatureKey, VerificationKey } = materialsRequire(
  '@aws-crypto/material-management',
)
const ec = createECDH('prime256v1')
ec.setPrivateKey(Buffer.alloc(32, 1))
const point = ec.getPublicKey()
const suite = { signatureCurve: 'prime256v1' }
const compressed = SignatureKey.encodeCompressPoint(point, suite)
assert.deepEqual(
  Buffer.from(compressed),
  ec.getPublicKey(undefined, 'compressed'),
)
assert.deepEqual(
  Buffer.from(VerificationKey.decodeCompressPoint(compressed, suite)),
  point,
)
const verificationKey = new VerificationKey(point, suite)
const jwk = createPublicKey(verificationKey.publicKey).export({ format: 'jwk' })
assert.equal(jwk.x, point.subarray(1, 33).toString('base64url'))
assert.equal(jwk.y, point.subarray(33).toString('base64url'))
const signingKey = new SignatureKey(ec.getPrivateKey(), compressed, suite)
const exported = createPrivateKey(signingKey.privateKey).export({
  format: 'jwk',
})
assert.equal(exported.x, jwk.x)
assert.equal(exported.y, jwk.y)
