const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { dirname, join, resolve } = require('node:path')

async function main() {
  const project = process.argv[2]
  assert.ok(project, 'Pass the path to the CLI application template.')
  const projectRequire = createRequire(resolve(project, 'package.json'))
  const concurrentlyRoot = dirname(
    projectRequire.resolve('concurrently/package.json'),
  )
  const { ExpandArguments } = projectRequire(
    join(concurrentlyRoot, 'dist/src/command-parser/expand-arguments.js'),
  )
  const parsed = new ExpandArguments(['argument with spaces', 'second']).parse({
    command: 'npm run trigger-ddb:win32 -- {@}',
  })
  assert.equal(
    parsed.command,
    "npm run trigger-ddb:win32 -- 'argument with spaces' second",
  )
  const tsNode = projectRequire('ts-node')
  const repl = tsNode.createRepl()
  const service = tsNode.create({
    ...repl.evalAwarePartialHost,
    skipProject: true,
    compilerOptions: { module: 'CommonJS', target: 'ES2022' },
  })
  repl.setService(service)
  repl.evalCode('const name: string = "example";\n')
  assert.equal(repl.evalCode('name.toUpperCase()\n'), 'EXAMPLE')
  const serverlessRequire = createRequire(
    projectRequire.resolve('serverless/package.json'),
  )
  const dashboardRequire = createRequire(
    serverlessRequire.resolve('@serverless/dashboard-plugin'),
  )
  for (const consumer of [serverlessRequire, dashboardRequire]) {
    const spawn = consumer('child-process-ext/spawn')
    const argument = 'argument with spaces'
    const result = await spawn(
      process.execPath,
      ['-p', 'process.argv[1]', '--', argument],
      { timeout: 5000 },
    )
    assert.equal(result.code, 0)
    assert.equal(result.stdoutBuffer.toString().trim(), argument)
    await assert.rejects(
      spawn(process.execPath, ['-e', 'process.exit(2)'], { timeout: 5000 }),
      { code: 2 },
    )
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
