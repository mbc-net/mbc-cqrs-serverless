const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

const workspace = resolve(process.argv[2] || '.')
const workspaceRequire = createRequire(resolve(workspace, 'package.json'))
const lernaRequire = createRequire(workspaceRequire.resolve('lerna/cli'))
const nxCli = lernaRequire.resolve('nx/bin/nx.js')
const output = execFileSync(
  process.execPath,
  [nxCli, 'show', 'project', '@mbc-cqrs-serverless/core', '--json'],
  {
    cwd: workspace,
    encoding: 'utf8',
    env: { ...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true' },
    timeout: 30_000,
  },
)
const project = JSON.parse(output)
assert.equal(project.root, 'packages/core')
assert.equal(project.targets.build.options.script, 'build')

async function checkWorkspaceQuery() {
  const Arborist = lernaRequire('@npmcli/arborist')
  const tree = await new Arborist({ path: workspace }).loadVirtual()
  const matches = await tree.querySelectorAll(
    '.workspace[name="@mbc-cqrs-serverless/core"]',
  )
  assert.ok(matches.length > 0)
  assert.ok(
    matches.every(
      (node) =>
        node.location === project.root ||
        node.target?.location === project.root,
    ),
  )
  assert.deepEqual(
    await tree.querySelectorAll(
      '.workspace[name="@mbc-cqrs-serverless/missing"]',
    ),
    [],
  )

  const arboristRequire = createRequire(
    lernaRequire.resolve('@npmcli/arborist'),
  )
  const pacoteRequire = createRequire(lernaRequire.resolve('pacote'))
  const { c: createTar } = pacoteRequire('tar')
  const fixture = mkdtempSync(join(tmpdir(), 'pacote-check-'))
  try {
    const manifest = { name: 'registry-fixture', version: '1.2.3' }
    const archive = join(fixture, 'fixture.tgz')
    writeFileSync(join(fixture, 'package.json'), JSON.stringify(manifest))
    await createTar(
      { cwd: fixture, file: archive, gzip: true, prefix: 'package' },
      ['package.json'],
    )
    for (const [index, consumer] of [lernaRequire, arboristRequire].entries()) {
      const pacote = consumer('pacote')
      const options = { cache: join(fixture, 'cache'), offline: true }
      const result = await pacote.manifest(archive, options)
      assert.equal(result.name, manifest.name)
      assert.equal(result.version, manifest.version)
      const output = join(fixture, `extracted-${index}`)
      await pacote.extract(archive, output, options)
      assert.deepEqual(
        JSON.parse(readFileSync(join(output, 'package.json'), 'utf8')),
        manifest,
      )
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true })
  }
}

checkWorkspaceQuery().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
