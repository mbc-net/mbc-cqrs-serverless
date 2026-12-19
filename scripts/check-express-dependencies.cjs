const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

async function main() {
  const [, , project, consumer] = process.argv
  assert.ok(project, 'Pass the path to the npm project under test.')
  assert.ok(consumer, 'Pass the package that uses Express.')
  const projectRequire = createRequire(resolve(project, 'package.json'))
  const consumerRequire = createRequire(projectRequire.resolve(consumer))
  const express = consumerRequire('express')
  const app = express()
  const isAppSync = consumer === '@aws-amplify/amplify-appsync-simulator'
  const isCognito = consumer === 'cognito-local'
  const parser = isAppSync ? express : consumerRequire('body-parser')
  const contentType = isCognito
    ? 'application/x-amz-json-1.1'
    : 'application/json'
  const echoBody = (request, response) => response.json(request.body)
  app.post('/json', parser.json({ type: contentType }), echoBody)
  const document = {
    openapi: '3.0.0',
    info: { title: 'Example API', version: '1' },
    paths: {},
  }
  if (!isAppSync && !isCognito) {
    app.post('/form', parser.urlencoded({ extended: true }), echoBody)
    const { SwaggerModule } = projectRequire('@nestjs/swagger')
    SwaggerModule.setup('docs', { getHttpAdapter: () => app }, document, {
      swaggerUiEnabled: false,
    })
  }
  app.get('/', (request, response) => {
    response.json({ ip: request.ip, ips: request.ips })
  })
  app.get('/query', (request, response) => response.json(request.query))
  app.get('/items/:category/:id', (request, response) => {
    response.json(request.params)
  })

  const server = app.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const url = `http://127.0.0.1:${server.address().port}/`
    const clientAddress = '192.0.2.10'
    const getClientAddress = async () => {
      const response = await fetch(url, {
        headers: { 'x-forwarded-for': clientAddress },
        signal: AbortSignal.timeout(5000),
      })
      assert.equal(response.status, 200)
      return response.json()
    }

    assert.deepEqual(await getClientAddress(), { ip: '127.0.0.1', ips: [] })
    const route = await fetch(new URL('/items/books/24', url), {
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(route.status, 200)
    assert.deepEqual(await route.json(), { category: 'books', id: '24' })
    const unmatched = await fetch(new URL('/items/books', url), {
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(unmatched.status, 404)
    await unmatched.text()
    const queryUrl = new URL('/query', url)
    queryUrl.searchParams.set('filter[name]', 'example')
    queryUrl.searchParams.append('tag', 'first')
    queryUrl.searchParams.append('tag', 'second')
    const query = await fetch(queryUrl, { signal: AbortSignal.timeout(5000) })
    assert.equal(query.status, 200)
    assert.deepEqual(await query.json(), {
      filter: { name: 'example' },
      tag: ['first', 'second'],
    })

    const post = (path, type, body) =>
      fetch(new URL(path, url), {
        method: 'POST',
        headers: { 'content-type': type },
        body,
        signal: AbortSignal.timeout(5000),
      })
    const json = await post('/json', contentType, '{"name":"example"}')
    assert.equal(json.status, 200)
    assert.deepEqual(await json.json(), { name: 'example' })
    if (!isAppSync && !isCognito) {
      const form = await post(
        '/form',
        'application/x-www-form-urlencoded',
        'person%5Bname%5D=example',
      )
      assert.equal(form.status, 200)
      assert.deepEqual(await form.json(), { person: { name: 'example' } })

      const yaml = await fetch(new URL('/docs-yaml', url), {
        signal: AbortSignal.timeout(5000),
      })
      assert.equal(yaml.status, 200)
      assert.match(yaml.headers.get('content-type'), /^text\/yaml\b/)
      const swaggerRequire = createRequire(
        projectRequire.resolve('@nestjs/swagger'),
      )
      assert.deepEqual(
        swaggerRequire('js-yaml').load(await yaml.text()),
        document,
      )
    }

    app.set('trust proxy', 'loopback')
    assert.deepEqual(await getClientAddress(), {
      ip: clientAddress,
      ips: [clientAddress],
    })
  } finally {
    server.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
