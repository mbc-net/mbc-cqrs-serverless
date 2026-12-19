const assert = require('node:assert/strict')
const { generateKeyPairSync, sign, verify } = require('node:crypto')
const { createRequire } = require('node:module')
const { dirname, join, resolve } = require('node:path')

const projectRequire = createRequire(
  resolve(process.argv[2] || '.', 'package.json'),
)
const lernaRequire = createRequire(projectRequire.resolve('lerna/cli'))
const pacoteRequire = createRequire(lernaRequire.resolve('pacote'))
const sigstoreEntry = pacoteRequire.resolve('sigstore')
const sigstoreRequire = createRequire(sigstoreEntry)
const { createVerificationPolicy } = sigstoreRequire(
  join(dirname(sigstoreEntry), 'config.js'),
)
const { DSSEBundleBuilder } = sigstoreRequire('@sigstore/sign')
const { toSignedEntity, Verifier } = sigstoreRequire('@sigstore/verify')

async function main() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const builder = new DSSEBundleBuilder({
    witnesses: [],
    signer: {
      async sign(data) {
        return {
          signature: sign(null, data, privateKey),
          key: { $case: 'publicKey', hint: 'test-key' },
        }
      },
    },
  })
  const type = 'application/vnd.in-toto+json'
  const payload = Buffer.from('{"artifact":"example"}')
  const bundle = await builder.create({ type, data: payload })
  const { content } = bundle
  assert.equal(content.$case, 'dsseEnvelope')
  const { payloadType, payload: actual, signatures } = content.dsseEnvelope
  assert.equal(payloadType, type)
  assert.deepEqual(actual, payload)
  const encoded = Buffer.concat([
    Buffer.from(`DSSEv1 ${Buffer.byteLength(type)} ${type} ${payload.length} `),
    payload,
  ])
  assert.equal(signatures.length, 1)
  assert.equal(verify(null, encoded, publicKey, signatures[0].sig), true)

  // This fixture uses a local trust key and has no external witnesses.
  const verifyWith = (key) =>
    new Verifier(
      {
        certificateAuthorities: [],
        timestampAuthorities: [],
        tlogs: [],
        ctlogs: [],
        publicKey(hint) {
          assert.equal(hint, 'test-key')
          return { publicKey: key, validFor: () => true }
        },
      },
      { timestampThreshold: 0, tlogThreshold: 0 },
    ).verify(toSignedEntity(bundle))
  assert.equal(verifyWith(publicKey).key, publicKey)
  const unrelated = generateKeyPairSync('ed25519').publicKey
  assert.throws(() => verifyWith(unrelated), { code: 'SIGNATURE_ERROR' })

  const issuer = 'https://issuer.example.invalid'
  const subject = 'release@example.invalid'
  const policy = createVerificationPolicy({
    certificateIdentityEmail: subject,
    certificateIssuer: issuer,
  })
  assert.equal(policy.subjectAlternativeName, subject)
  assert.equal(policy.extensions.issuer, issuer)
  const verifier = new Verifier({})
  const identity = { subjectAlternativeName: subject, extensions: { issuer } }
  assert.doesNotThrow(() => verifier.verifyPolicy(policy, identity))
  assert.throws(
    () => verifier.verifyPolicy(policy, { ...identity, extensions: {} }),
    { name: 'PolicyError' },
  )
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
