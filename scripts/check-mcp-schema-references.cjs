const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

const workspace = resolve(process.argv[2] || '.')
const mcpRequire = createRequire(
  resolve(workspace, 'packages/mcp-server/package.json'),
)
const { AjvJsonSchemaValidator } = mcpRequire(
  '@modelcontextprotocol/sdk/validation/ajv',
)
const validator = new AjvJsonSchemaValidator()

const id = 'https://example.invalid/schema/request.json'
const validate = validator.getValidator({
  $id: id,
  $defs: { name: { type: 'string', minLength: 1 } },
  type: 'object',
  properties: { name: { $ref: 'request.json#/$defs/name' } },
  required: ['name'],
})
const input = { name: 'sample' }
assert.deepEqual(validate(input), {
  valid: true,
  data: input,
  errorMessage: undefined,
})
assert.equal(validate({ name: '' }).valid, false)

const serverInfo = { name: 'fixture', version: '1.0.0' }

async function verifyInitialize(request) {
  const protocolVersion = '2025-03-26'
  const response = await request({
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: 'fixture-client', version: '1.0.0' },
      },
    }),
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.id, 1)
  assert.equal(body.result.protocolVersion, protocolVersion)
  assert.deepEqual(body.result.serverInfo, serverInfo)
}

async function checkSdkHttpAdapter() {
  const sdkRequire = createRequire(
    mcpRequire.resolve('@modelcontextprotocol/sdk/server/stdio.js'),
  )
  const { Hono } = sdkRequire('hono')
  const { McpServer } = mcpRequire('@modelcontextprotocol/sdk/server/mcp.js')
  const { WebStandardStreamableHTTPServerTransport } = mcpRequire(
    '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js',
  )
  const app = new Hono()
  const server = new McpServer(serverInfo)
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  })
  try {
    await server.connect(transport)
    app.post('/mcp', (context) => transport.handleRequest(context.req.raw))
    await verifyInitialize((options) => app.request('/mcp', options))
  } finally {
    await server.close()
  }
}

async function checkSdkNodeHttpAdapter() {
  const { McpServer } = mcpRequire('@modelcontextprotocol/sdk/server/mcp.js')
  const { StreamableHTTPServerTransport } = mcpRequire(
    '@modelcontextprotocol/sdk/server/streamableHttp.js',
  )
  const server = new McpServer(serverInfo)
  const transport = new StreamableHTTPServerTransport({
    enableJsonResponse: true,
  })
  const httpServer = createServer((request, response) => {
    transport.handleRequest(request, response).catch((error) => {
      console.error(error)
      response.destroy(error)
    })
  })
  try {
    await server.connect(transport)
    httpServer.listen(0, '127.0.0.1')
    await once(httpServer, 'listening')
    const { port } = httpServer.address()
    await verifyInitialize((options) =>
      fetch(`http://127.0.0.1:${port}/mcp`, {
        ...options,
        signal: AbortSignal.timeout(5000),
      }),
    )
  } finally {
    httpServer.close()
    await server.close()
  }
}

checkSdkHttpAdapter()
  .then(checkSdkNodeHttpAdapter)
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
