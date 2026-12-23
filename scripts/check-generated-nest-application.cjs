const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('node:fs')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { dirname, join, relative, resolve } = require('node:path')

const root = resolve(__dirname, '..')
const template = 'packages/cli/templates'
const fixture = mkdtempSync(join(tmpdir(), 'mbc-generated-nest-'))
const app = join(fixture, 'app')

function run(command, args, cwd, env = process.env) {
  execFileSync(command, args, { cwd, env, stdio: 'inherit', timeout: 240_000 })
}

function copyTracked(source, target) {
  const files = execFileSync('git', ['ls-files', '-z', '--', source], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean)
  for (const file of files) {
    const destination = join(target, relative(source, file))
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(join(root, file), destination)
  }
}

function verifyNestCore(directory) {
  const appRequire = createRequire(join(directory, 'package.json'))
  const coreRequire = createRequire(
    appRequire.resolve('@mbc-cqrs-serverless/core'),
  )
  const { version } = coreRequire('@nestjs/core/package.json')
  assert.match(version, /^11\./)
  assert.equal(
    coreRequire.resolve('@nestjs/core'),
    appRequire.resolve('@nestjs/core'),
  )
  return version
}

function verifyLambda(directory) {
  verifyNestCore(directory)
  run(
    process.execPath,
    [
      `--env-file=${join(app, '.env.local')}`,
      '-e',
      `
    const assert = require('node:assert/strict')
    const { handler } = require('./dist/main')
    const path = '/missing'
    const event = {
      version: '2.0', routeKey: '$default', rawPath: path, rawQueryString: '',
      headers: { host: 'example.invalid' },
      requestContext: {
        http: { method: 'GET', path, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'fixture' },
        requestId: 'fixture', routeKey: '$default', stage: '$default',
      },
      isBase64Encoded: false,
    }
    handler(event, { awsRequestId: 'fixture', getRemainingTimeInMillis: () => 5000 })
      .then((result) => {
        assert.equal(result.statusCode, 404)
        assert.equal(JSON.parse(result.body).statusCode, 404)
      })
      .catch((error) => { console.error(error); process.exitCode = 1 })
  `,
    ],
    directory,
    {
      ...process.env,
      NODE_ENV: 'dev',
      LOG_LEVEL: 'error',
      EVENT_SOURCE_DISABLED: 'true',
      APPSYNC_ENDPOINT: 'http://127.0.0.1:4001/graphql',
      AWS_REGION: 'ap-northeast-1',
      AWS_ACCESS_KEY_ID: 'fixture',
      AWS_SECRET_ACCESS_KEY: 'fixture',
      AWS_LAMBDA_FUNCTION_NAME: 'fixture',
      AWS_LAMBDA_FUNCTION_VERSION: '$LATEST',
      AWS_LAMBDA_FUNCTION_MEMORY_SIZE: '128',
    },
  )
}

try {
  copyTracked(template, app)
  const manifestFile = join(app, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestFile))
  const core = require('../packages/core/package.json')
  const {
    alignTemplateNestDependencies,
  } = require('../packages/cli/dist/actions/template-nest-dependencies')
  const cliName = '@mbc-cqrs-serverless/cli'
  const sequenceName = '@mbc-cqrs-serverless/sequence'
  const artifacts = {}
  // Capture only the filename rather than the full JSON inventory of each tarball.
  for (const name of [core.name, cliName, sequenceName]) {
    const filename = execFileSync(
      'npm',
      [
        'pack',
        '--silent',
        '--ignore-scripts',
        '--pack-destination',
        fixture,
        '--workspace',
        name,
      ],
      { cwd: root, encoding: 'utf8', timeout: 90_000 },
    ).trim()
    artifacts[name] = `file:${join(fixture, filename)}`
  }
  manifest.dependencies[core.name] = artifacts[core.name]
  manifest.devDependencies[cliName] = artifacts[cliName]
  alignTemplateNestDependencies(
    app,
    manifest.devDependencies,
    core.dependencies,
  )
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 2))

  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], app)
  run(process.execPath, ['node_modules/prisma/build/index.js', 'generate'], app)
  run('npm', ['run', 'build:prod'], app)
  run(
    process.execPath,
    [join(__dirname, 'check-nest-http-dependencies.cjs'), app],
    app,
  )
  verifyLambda(app)
  console.log('Checking the generated application with production dependencies')
  run(
    'npm',
    ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
    app,
  )
  console.log(
    `Generated application resolves @nestjs/core@${verifyNestCore(app)}`,
  )
  run('npm', ['audit', '--omit=dev', '--audit-level=high'], app)

  for (const example of ['master', 'seq']) {
    const directory = join(fixture, example)
    copyTracked(`examples/${example}`, directory)
    const packageFile = join(directory, 'package.json')
    const sample = JSON.parse(readFileSync(packageFile))
    for (const name of Object.keys(sample.dependencies)) {
      if (artifacts[name]) sample.dependencies[name] = artifacts[name]
    }
    writeFileSync(packageFile, JSON.stringify(sample, null, 2))
    run(
      'npm',
      ['install', '--ignore-scripts', '--no-audit', '--no-fund'],
      directory,
    )
    run(
      process.execPath,
      [join(root, 'node_modules/typescript/bin/tsc'), '--pretty', 'false'],
      directory,
    )
    run(
      process.execPath,
      [join(__dirname, 'check-nest-http-dependencies.cjs'), directory],
      directory,
    )
    verifyLambda(directory)
  }
} finally {
  rmSync(fixture, { recursive: true, force: true })
}
