const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

async function checkSubscriptionConnection(WebSocket, simulatorUrl, apiKey) {
  const url = new URL('/graphql/realtime', simulatorUrl)
  url.protocol = 'ws:'
  url.searchParams.set(
    'header',
    Buffer.from(
      JSON.stringify({
        host: url.host,
        'x-api-key': apiKey,
      }),
    ).toString('base64'),
  )
  url.searchParams.set('payload', 'e30=')

  const socket = new WebSocket(url, 'graphql-ws')
  const timeout = AbortSignal.timeout(5000)
  try {
    const payload = Buffer.from('dependency-smoke-test')
    const pong = await new Promise((resolve, reject) => {
      socket.once('open', () => socket.ping(payload))
      socket.once('error', reject)
      socket.once('close', () =>
        reject(new Error('WebSocket closed before pong')),
      )
      socket.once('pong', resolve)
      timeout.addEventListener('abort', () => reject(timeout.reason), {
        once: true,
      })
    })
    assert.equal(socket.protocol, 'graphql-ws')
    assert.deepEqual(pong, payload)
  } finally {
    socket.terminate()
  }
}

async function main() {
  const project = process.argv[2]
  assert.ok(project, 'Pass the path to an AppSync simulator npm project.')
  process.env.AMPLIFY_CLI_DISABLE_LOGGING = 'true'

  const projectRequire = createRequire(resolve(project, 'package.json'))
  const simulatorRequire = createRequire(
    projectRequire.resolve('@aws-amplify/amplify-appsync-simulator'),
  )
  const amplifyRequire = createRequire(
    simulatorRequire.resolve('@aws-amplify/amplify-cli-core/package.json'),
  )
  const { BannerMessage } = amplifyRequire('./lib/banner-message')

  const banner = new BannerMessage('2.16.10')
  banner.messages = [
    {
      id: 'test',
      message: 'Unsupported',
      conditions: { cliVersions: '^3.0.0' },
    },
    {
      id: 'test',
      message: 'Supported',
      conditions: { cliVersions: '^2.16.0' },
    },
  ]
  assert.equal(await banner.getMessages('test'), 'Supported')

  const cdkRequire = createRequire(
    amplifyRequire.resolve('aws-cdk-lib/package.json'),
  )
  const { Manifest } = cdkRequire('@aws-cdk/cloud-assembly-schema')
  const dir = mkdtempSync(join(tmpdir(), 'appsync-dependency-check-'))
  try {
    const path = join(dir, 'manifest.json')
    const manifest = { version: Manifest.version(), artifacts: {} }
    Manifest.saveAssemblyManifest(manifest, path)
    assert.deepEqual(Manifest.loadAssemblyManifest(path), {
      ...manifest,
      minimumCliVersion: Manifest.cliVersion(),
    })
    writeFileSync(path, JSON.stringify({ ...manifest, version: 'invalid' }))

    assert.throws(() => Manifest.loadAssemblyManifest(path), /Invalid semver/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  const {
    AmplifyAppSyncSimulator,
    AmplifyAppSyncSimulatorAuthenticationType,
    RESOLVER_KIND,
  } = projectRequire('@aws-amplify/amplify-appsync-simulator')
  const simulator = new AmplifyAppSyncSimulator({})
  const apiKey = 'dependency-smoke-test'
  try {
    await simulator.start()
    await simulator.init({
      appSync: {
        name: 'dependency-smoke-test',
        apiKey,
        defaultAuthenticationType: {
          authenticationType: AmplifyAppSyncSimulatorAuthenticationType.API_KEY,
        },
        additionalAuthenticationProviders: [],
      },
      schema: {
        content: readFileSync(resolve(project, 'src/schema.graphql'), 'utf8'),
      },
      mappingTemplates: ['req', 'res'].map((type) => {
        const path = `sendMessage.${type}.vtl`
        return {
          path,
          content: readFileSync(resolve(project, 'src/vtl', path), 'utf8'),
        }
      }),
      dataSources: [{ type: 'NONE', name: 'NoneDS' }],
      resolvers: [
        {
          kind: RESOLVER_KIND.UNIT,
          typeName: 'Mutation',
          fieldName: 'sendMessage',
          dataSourceName: 'NoneDS',
          requestMappingTemplateLocation: 'sendMessage.req.vtl',
          responseMappingTemplateLocation: 'sendMessage.res.vtl',
        },
      ],
    })
    await checkSubscriptionConnection(
      simulatorRequire('ws'),
      simulator.localhostUrl,
      apiKey,
    )
    const response = await fetch(`${simulator.localhostUrl}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({
        query:
          'mutation Send($message: AWSJSON!) { sendMessage(message: $message) { id } }',
        variables: { message: JSON.stringify({ id: 'smoke-test' }) },
      }),
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      data: { sendMessage: { id: 'smoke-test' } },
    })
  } finally {
    await simulator.stop()
  }
}

setTimeout(() => {
  console.error(
    'AppSync dependency smoke test did not shut down within 20 seconds.',
  )
  process.exit(1)
}, 20_000).unref()

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
