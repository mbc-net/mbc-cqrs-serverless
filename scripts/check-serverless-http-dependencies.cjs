const assert = require('node:assert/strict')
const { once } = require('node:events')
const {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('node:fs')
const { createServer } = require('node:http')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')

async function checkOfflineRequestParsing(projectRequire) {
  const offlinePath = projectRequire.resolve('serverless-offline')
  const { default: renderMapping } = await import(
    pathToFileURL(
      join(
        dirname(offlinePath),
        'events/http/lambda-events/renderVelocityTemplateObject.js',
      ),
    ).href
  )
  assert.deepEqual(
    renderMapping(
      { route: '$context.resourcePath', body: { quantity: '$order.quantity' } },
      { context: { resourcePath: '/orders' }, order: { quantity: 2 } },
    ),
    { route: '/orders', body: { quantity: 2 } },
  )
  const offlineRequire = createRequire(offlinePath)
  const { Server } = offlineRequire('@hapi/hapi')
  const server = new Server()
  server.route({
    method: 'POST',
    path: '/payload',
    options: { payload: { multipart: true } },
    handler: (request) => request.payload,
  })
  try {
    const json = await server.inject({
      method: 'POST',
      url: '/payload',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      payload: '{"name":"example"}',
    })
    assert.equal(json.statusCode, 200)
    assert.deepEqual(json.result, { name: 'example' })
    const multipart = await server.inject({
      method: 'POST',
      url: '/payload',
      headers: { 'content-type': 'multipart/form-data; boundary=fixture' },
      payload:
        '--fixture\r\nContent-Disposition: form-data; name="name"\r\n\r\nexample\r\n--fixture--\r\n',
    })
    assert.equal(multipart.statusCode, 200)
    assert.deepEqual({ ...multipart.result }, { name: 'example' })
  } finally {
    await server.stop()
  }
}

async function main() {
  const workspace = resolve(process.argv[2] || '.')
  const templateManifest = process.argv[3]
  const projectRequire = createRequire(
    resolve(workspace, templateManifest || 'packages/core/package.json'),
  )
  await checkOfflineRequestParsing(projectRequire)
  const serverlessRequire = createRequire(
    projectRequire.resolve('serverless/package.json'),
  )
  const { cache, request, unzip } = serverlessRequire(
    '@serverless/platform-client/src/utils',
  )
  let cachedArchive
  const server = createServer((incoming, response) => {
    if (incoming.url === '/preCache') {
      incoming.resume()
      response.setHeader('Content-Type', 'application/json')
      response.end(
        JSON.stringify({
          changesUploadUrl: `http://127.0.0.1:${server.address().port}/cache-upload`,
        }),
      )
      return
    }
    if (incoming.url === '/cache-upload') {
      const chunks = []
      incoming.on('data', (chunk) => chunks.push(chunk))
      incoming.on('end', () => {
        cachedArchive = Buffer.concat(chunks)
        response.writeHead(204).end()
      })
      return
    }
    if (incoming.url === '/multipart') {
      response.setHeader(
        'Content-Type',
        'multipart/form-data; boundary=fixture',
      )
      response.end(
        '--fixture\r\nContent-Disposition: form-data; name="name"\r\n\r\nexample\r\n--fixture--\r\n',
      )
      return
    }
    if (incoming.url === '/redirect') {
      incoming.resume()
      response.writeHead(307, { Location: '/result' }).end()
      return
    }
    if (incoming.url === '/invalid') {
      incoming.resume()
      response.writeHead(422, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ message: 'Invalid request' }))
      return
    }
    let body = ''
    incoming.setEncoding('utf8')
    incoming.on('data', (chunk) => {
      body += chunk
    })
    incoming.on('end', () => {
      response.setHeader('Content-Type', 'application/json')
      response.end(
        JSON.stringify({ method: incoming.method, path: incoming.url, body }),
      )
    })
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const base = `http://127.0.0.1:${server.address().port}`
    const archiveFixture = mkdtempSync(join(tmpdir(), 'serverless-cache-'))
    let extracted
    try {
      const source = join(archiveFixture, 'source')
      const content = 'cache fixture\n'
      mkdirSync(join(source, 'nested'), { recursive: true })
      writeFileSync(join(source, 'nested', 'file.txt'), content)
      const { bytes } = await cache(
        { getDomain: () => base },
        { inputs: { src: source } },
        { force: true },
      )
      assert.equal(bytes, Buffer.byteLength(content))
      assert.ok(cachedArchive?.length)
      const archivePath = join(archiveFixture, 'cache.zip')
      writeFileSync(archivePath, cachedArchive)
      extracted = await unzip(archivePath, false)
      assert.equal(
        readFileSync(join(extracted, 'nested', 'file.txt'), 'utf8'),
        content,
      )
      assert.equal(
        typeof JSON.parse(readFileSync(join(extracted, 'src.map'), 'utf8'))[
          'nested/file.txt'
        ],
        'string',
      )
    } finally {
      rmSync(archiveFixture, { recursive: true, force: true })
      if (extracted) rmSync(extracted, { recursive: true, force: true })
    }
    const data = { name: 'example' }
    const result = await request({
      endpoint: `${base}/redirect`,
      method: 'POST',
      data,
    })
    assert.deepEqual(result, {
      method: 'POST',
      path: '/result',
      body: JSON.stringify(data),
    })
    await assert.rejects(request({ endpoint: `${base}/invalid`, data }), {
      statusCode: 422,
      message: 'Invalid request',
    })

    if (templateManifest) {
      const supertest = projectRequire('supertest')
      const multipart = await supertest(base)
        .post('/result')
        .field('name', 'example')
        .timeout(5000)
        .expect(200)
      assert.match(multipart.body.body, /name="name"\r\n\r\nexample\r\n/)
      const parsed = await supertest(base)
        .get('/multipart')
        .timeout(5000)
        .expect(200)
      assert.deepEqual(parsed.body, { name: 'example' })
      return
    }

    const workspaceRequire = createRequire(resolve(workspace, 'package.json'))
    const lernaRequire = createRequire(workspaceRequire.resolve('lerna/cli'))
    const nxRequire = createRequire(lernaRequire.resolve('nx/bin/nx.js'))
    const { createApiAxiosInstance } = nxRequire(
      '../src/nx-cloud/utilities/axios',
    )
    const originalCloudApi = process.env.NX_CLOUD_API
    try {
      process.env.NX_CLOUD_API = base
      const nxClient = createApiAxiosInstance({ url: base })
      const response = await nxClient.post('/redirect', data)
      assert.deepEqual(response.data, result)
    } finally {
      if (originalCloudApi === undefined) delete process.env.NX_CLOUD_API
      else process.env.NX_CLOUD_API = originalCloudApi
    }
  } finally {
    server.close()
  }
}

setTimeout(() => {
  console.error('Serverless HTTP smoke test did not finish within 15 seconds.')
  process.exit(1)
}, 15_000).unref()

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
