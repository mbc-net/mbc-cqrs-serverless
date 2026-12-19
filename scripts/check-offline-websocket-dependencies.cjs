const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { createRequire } = require('node:module')
const { dirname, join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')

async function main() {
  const workspace = resolve(process.argv[2] || '.')
  const projectRequire = createRequire(
    resolve(workspace, process.argv[3] || 'packages/core/package.json'),
  )
  const offlineSource = dirname(projectRequire.resolve('serverless-offline'))
  const { default: OfflineWebSocketServer } = await import(
    pathToFileURL(join(offlineSource, 'events/websocket/WebSocketServer.js'))
      .href
  )
  const eventBridgeRequire = createRequire(
    projectRequire.resolve('serverless-offline-aws-eventbridge'),
  )
  const EventBridge = projectRequire('serverless-offline-aws-eventbridge')
  const match = EventBridge.prototype.verifyIfValueMatchesEventBridgePattern
  const event = { detail: { tags: ['order', 'payment'] } }
  const logger = { logDebug() {} }
  assert.equal(match.call(logger, event, 'detail.tags', 'payment'), true)
  assert.equal(match.call(logger, event, 'detail.tags', 'refund'), false)
  assert.deepEqual(
    eventBridgeRequire('jsonpath').query(event, '$.detail.tags[0,0,1]'),
    ['order', 'payment'],
  )
  const connect = eventBridgeRequire('mqtt/lib/connect/ws')
  const http = createServer()
  let stream
  let socket
  let protocol
  const offline = new OfflineWebSocketServer(
    {},
    {
      verifyClient: async () => ({ verified: true }),
      addClient(client) {
        socket = client
        protocol = client.protocol
        client.once('message', (data, binary) => client.send(data, { binary }))
      },
    },
    http,
  )

  try {
    await offline.createServer()
    http.listen(0, '127.0.0.1')
    await once(http, 'listening')
    stream = connect(null, {
      protocol: 'ws',
      hostname: '127.0.0.1',
      port: http.address().port,
    })
    const reply = once(stream, 'data', { signal: AbortSignal.timeout(5000) })
    const message = Buffer.from('dependency smoke test')
    stream.write(message)
    assert.deepEqual((await reply)[0], message)
    assert.equal(protocol, 'mqtt')
  } finally {
    stream?.destroy()
    socket?.terminate()
    http.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
