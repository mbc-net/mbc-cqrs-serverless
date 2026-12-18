const assert = require('node:assert/strict')
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('node:fs')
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
  const { time } = simulatorRequire('./velocity/util/time')
  const timestamp = Date.UTC(2026, 0, 1)
  assert.equal(
    time().epochMilliSecondsToFormatted(
      timestamp,
      'yyyy-MM-dd HH:mm',
      'Asia/Tokyo',
    ),
    '2026-01-01 09:00',
  )

  const amplifyRequire = createRequire(
    simulatorRequire.resolve('@aws-amplify/amplify-cli-core/package.json'),
  )
  const execa = amplifyRequire('execa')
  const argument = 'argument with spaces'
  const child = await execa(
    process.execPath,
    ['-p', 'process.argv[1]', '--', argument],
    { timeout: 5000 },
  )
  assert.equal(child.stdout, argument)
  await assert.rejects(
    execa(process.execPath, ['-e', 'process.exit(2)'], { timeout: 5000 }),
    { exitCode: 2 },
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

  const { Yarn2LockParser } = amplifyRequire(
    './lib/amplify-node-pkg-detector/yarn2-lock-parser',
  )
  const yarnLock = new Yarn2LockParser().parseLockFile(
    '__metadata:\n  version: 6\n"example@npm:1.2.3":\n  version: 1.2.3\n',
  )
  assert.deepEqual(yarnLock.dependencies, {
    'example@1.2.3': { version: '1.2.3' },
  })

  const cdkRequire = createRequire(
    amplifyRequire.resolve('aws-cdk-lib/package.json'),
  )
  const { Manifest } = cdkRequire('@aws-cdk/cloud-assembly-schema')
  const dir = mkdtempSync(join(tmpdir(), 'appsync-dependency-check-'))
  try {
    const JSZip = require('jszip')
    const extractZip = amplifyRequire('./lib/extractZip')
    const archive = new JSZip()
    archive.file('data/config.json', '{"enabled":true}')
    archive.file('metadata/readme.txt', 'Skipped metadata')
    const archivePath = join(dir, 'package.zip')
    const archiveOutput = join(dir, 'extracted')
    writeFileSync(
      archivePath,
      await archive.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
      }),
    )
    await extractZip(archivePath, {
      dir: archiveOutput,
      skipEntryPrefixes: ['metadata'],
    })
    assert.deepEqual(
      JSON.parse(readFileSync(join(archiveOutput, 'data/config.json'), 'utf8')),
      { enabled: true },
    )
    assert.equal(existsSync(join(archiveOutput, 'metadata')), false)

    const { CLIInputSchemaValidator } = amplifyRequire(
      './lib/category-interfaces/category-base-schema-generator',
    )
    const schemaDirectory = join(dir, 'resources', 'schemas', 'fixture')
    mkdirSync(schemaDirectory, { recursive: true })
    writeFileSync(
      join(schemaDirectory, 'request.schema.json'),
      JSON.stringify({
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string' } },
      }),
    )
    const validator = new CLIInputSchemaValidator(
      {
        amplify: { getCategoryPluginInfo: () => ({ packageLocation: dir }) },
      },
      'fixture',
      'api',
      'request',
    )
    assert.equal(await validator.validateInput('{"name":"example"}'), true)
    await assert.rejects(
      validator.validateInput('{"name":1}'),
      /did not validate/,
    )

    writeFileSync(join(dir, 'schema.graphql'), 'type Query { status: String }')
    writeFileSync(
      join(dir, 'README.txt'),
      'Ignored by the GraphQL file filter.',
    )
    const globby = amplifyRequire('globby')
    assert.deepEqual(await globby('**/*.graphql', { cwd: dir }), [
      'schema.graphql',
    ])

    const ejsRequire = createRequire(amplifyRequire.resolve('ejs'))
    const jakeRequire = createRequire(ejsRequire.resolve('jake'))
    const { FileList } = jakeRequire('filelist')
    const fileList = new FileList()
    fileList.include(join(dir, '*.{graphql,txt}'))
    fileList.exclude(join(dir, 'README.txt'))
    assert.deepEqual(fileList.toArray(), [join(dir, 'schema.graphql')])

    const tsNodeDevRequire = createRequire(
      projectRequire.resolve('ts-node-dev'),
    )
    const rimrafRequire = createRequire(tsNodeDevRequire.resolve('rimraf'))
    assert.deepEqual(rimrafRequire('glob').sync('*.graphql', { cwd: dir }), [
      'schema.graphql',
    ])
    const watcherRequire = createRequire(tsNodeDevRequire.resolve('chokidar'))
    const anymatch = watcherRequire('anymatch')
    assert.equal(anymatch('**/*.graphql', 'schema.graphql'), true)
    assert.equal(anymatch('**/*.graphql', 'README.txt'), false)
    const readdirp = watcherRequire('readdirp')
    const files = await readdirp.promise(dir, { fileFilter: '*.graphql' })
    assert.deepEqual(
      files.map((file) => file.basename),
      ['schema.graphql'],
    )

    const { CFNTemplateFormat, readCFNTemplate, writeCFNTemplate } =
      amplifyRequire('./lib/cfnUtilities')
    const templatePath = join(dir, 'template.yaml')
    writeFileSync(
      templatePath,
      'Outputs:\n  Region:\n    Value: !Ref AWS::Region\n',
    )
    const template = { Outputs: { Region: { Value: { Ref: 'AWS::Region' } } } }
    assert.deepEqual(readCFNTemplate(templatePath), {
      templateFormat: CFNTemplateFormat.YAML,
      cfnTemplate: template,
    })
    const outputPath = join(dir, 'output.yaml')
    await writeCFNTemplate(template, outputPath, {
      templateFormat: CFNTemplateFormat.YAML,
    })
    assert.deepEqual(readCFNTemplate(outputPath), {
      templateFormat: CFNTemplateFormat.YAML,
      cfnTemplate: template,
    })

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
