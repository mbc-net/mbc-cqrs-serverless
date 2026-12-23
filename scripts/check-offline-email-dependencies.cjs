const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

const workspace = resolve(process.argv[2] || '.')
const projectRequire = createRequire(
  resolve(workspace, process.argv[3] || 'packages/core/package.json'),
)
const pluginRequire = createRequire(
  projectRequire.resolve('serverless-offline-ses-v2'),
)
const sesRequire = createRequire(pluginRequire.resolve('aws-ses-v2-local'))
const { simpleParser } = sesRequire('mailparser')

async function main() {
  const message = await simpleParser(
    [
      'From: sender@example.com',
      'To: receiver@example.com',
      'Subject: Dependency test',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Contact receiver@example.com or https://example.com/docs.',
    ].join('\r\n'),
  )
  assert.equal(message.subject, 'Dependency test')
  assert.match(message.textAsHtml, /href="mailto:receiver@example\.com"/)
  assert.match(message.textAsHtml, /href="https:\/\/example\.com\/docs"/)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
