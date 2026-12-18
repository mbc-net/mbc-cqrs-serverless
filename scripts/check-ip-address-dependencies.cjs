const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

const project = resolve(process.argv[2] || '.')
const projectRequire = createRequire(resolve(project, 'package.json'))
const from = (importer, packageName) =>
  createRequire(importer.resolve(packageName))
let proxyRequire

if (process.argv[3] === 'appsync') {
  const simulatorRequire = from(
    projectRequire,
    '@aws-amplify/amplify-appsync-simulator',
  )
  const amplifyRequire = from(
    simulatorRequire,
    '@aws-amplify/amplify-cli-core/package.json',
  )
  proxyRequire = from(amplifyRequire, 'proxy-agent')
} else {
  const lernaRequire = from(projectRequire, 'lerna/cli')
  const pacoteRequire = from(lernaRequire, 'pacote')
  proxyRequire = from(pacoteRequire, '@npmcli/agent')

  const mcpRequire = createRequire(
    resolve(project, 'packages/mcp-server/package.json'),
  )
  const authRequire = from(
    mcpRequire,
    '@modelcontextprotocol/sdk/server/auth/router.js',
  )
  const { ipKeyGenerator } = authRequire('express-rate-limit')
  assert.equal(ipKeyGenerator('192.0.2.10'), '192.0.2.10')
  assert.equal(
    ipKeyGenerator('2001:db8:1234:5678::1', 56),
    '2001:db8:1234:5600::/56',
  )
}

const socksAgentRequire = from(proxyRequire, 'socks-proxy-agent')
const socksRequire = from(socksAgentRequire, 'socks/package.json')
const { ipToBuffer } = socksRequire('./build/common/helpers')
assert.equal(ipToBuffer('192.0.2.10').toString('hex'), 'c000020a')
assert.equal(
  ipToBuffer('2001:db8::1').toString('hex'),
  '20010db8000000000000000000000001',
)
