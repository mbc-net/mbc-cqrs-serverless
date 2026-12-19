const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { Readable } = require('node:stream')

async function main() {
  const workspace = resolve(process.argv[2] || '.')
  const workspaceRequire = createRequire(resolve(workspace, 'package.json'))
  const directory = mkdtempSync(join(tmpdir(), 'jest-config-smoke-test-'))
  try {
    execFileSync(
      process.execPath,
      [workspaceRequire.resolve('ts-jest/cli.js'), 'config:init'],
      { cwd: directory, timeout: 10_000 },
    )
    const config = readFileSync(join(directory, 'jest.config.js'), 'utf8')
    assert.match(config, /createDefaultPreset/)
    assert.match(config, /testEnvironment: "node"/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }

  const lernaRequire = createRequire(
    workspaceRequire.resolve('lerna/commands/version/command'),
  )
  const changelogRequire = createRequire(
    lernaRequire.resolve('conventional-changelog-core'),
  )
  const changelogWriter = changelogRequire('conventional-changelog-writer')
  const commits = [
    {
      type: 'fix',
      header: 'fix: preserve the release note',
      notes: [],
      references: [],
    },
  ]
  const changelog = Readable.from(commits).pipe(
    changelogWriter({
      version: '0.1.74',
      date: '2026-12-18',
    }),
  )
  let markdown = ''
  for await (const chunk of changelog) markdown += chunk
  assert.match(markdown, /0\.1\.74/)
  assert.match(markdown, /fix: preserve the release note/)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
