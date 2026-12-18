const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

async function main() {
  const workspace = resolve(process.argv[2] || '.')
  const projectRequire = createRequire(
    resolve(workspace, process.argv[3] || 'packages/core/package.json'),
  )
  const serverlessRequire = createRequire(
    projectRequire.resolve('serverless/package.json'),
  )
  const parsePath = serverlessRequire.resolve(
    '@serverless/dashboard-plugin/lib/deployment/parse',
  )
  const repo = mkdtempSync(join(tmpdir(), 'dashboard-git-'))
  const originalDirectory = process.cwd()
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  }
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: repo,
      env: gitEnv,
      encoding: 'utf8',
    }).trim()

  try {
    git('init', '--quiet', '--initial-branch=dashboard-test')
    git('config', 'user.name', 'Dashboard Test')
    git('config', 'user.email', 'dashboard@example.test')
    git('remote', 'add', 'origin', 'https://example.test/dashboard.git')
    git('config', 'branch.dashboard-test.remote', 'origin')
    const serviceDir = join(repo, 'service')
    mkdirSync(serviceDir)
    writeFileSync(
      join(serviceDir, 'serverless.yml'),
      'service: dashboard-test\n',
    )
    git('add', 'service/serverless.yml')
    git('commit', '--quiet', '-m', 'Dashboard fixture')
    const commit = git('rev-parse', 'HEAD')

    process.chdir(serviceDir)
    delete process.env.SERVERLESS_CI_CD
    const parseDeployment = require(parsePath)
    const deployment = await parseDeployment({
      sls: {
        service: { service: 'dashboard-test', functions: {} },
        serviceDir,
        configurationFilename: 'serverless.yml',
      },
      provider: {
        getAccountId: async () => '123456789012',
        getStage: () => 'test',
        getRegion: () => 'us-east-1',
        naming: { getStackName: () => 'dashboard-test' },
        request: async () => ({ Stacks: [{ Outputs: [] }] }),
      },
      state: { secretsUsed: new Set() },
    })

    assert.deepEqual(deployment.data.vcs, {
      type: 'git',
      originUrl: 'https://example.test/dashboard.git',
      branch: 'dashboard-test',
      commit,
      commitMessage: 'Dashboard fixture',
      committerEmail: 'dashboard@example.test',
      relativePath: 'service/',
    })
  } finally {
    process.chdir(originalDirectory)
    rmSync(repo, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
