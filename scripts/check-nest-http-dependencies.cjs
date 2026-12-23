const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

async function main() {
  const project = process.argv[2]
  assert.ok(project, 'Pass the path to the Nest application project.')
  const projectRequire = createRequire(resolve(project, 'package.json'))
  projectRequire('reflect-metadata')
  const {
    Controller,
    Get,
    Module,
    ParseIntPipe,
    Post,
    Query,
    UploadedFile,
    UseInterceptors,
    ValidationPipe,
  } = projectRequire('@nestjs/common')
  const { NestFactory } = projectRequire('@nestjs/core')
  const { FileInterceptor } = projectRequire('@nestjs/platform-express')

  const nestCommonRequire = createRequire(
    projectRequire.resolve('@nestjs/common'),
  )
  const { IsUrl } = nestCommonRequire('class-validator')
  class LinkDto {}
  IsUrl({ require_protocol: true })(LinkDto.prototype, 'url')
  const pipe = new ValidationPipe({ transform: true })
  const metadata = { type: 'body', metatype: LinkDto }
  const url = 'https://example.invalid/docs'
  assert.equal((await pipe.transform({ url }, metadata)).url, url)
  await assert.rejects(
    pipe.transform({ url: 'not-a-url' }, metadata),
    (error) => error.getStatus() === 400,
  )

  class CountController {
    read(count) {
      return { count }
    }

    filters(query) {
      return query
    }

    upload(file) {
      return { name: file.originalname, text: file.buffer.toString('utf8') }
    }
  }
  const controller = CountController.prototype
  Query('count', ParseIntPipe)(controller, 'read', 0)
  Get('count')(
    controller,
    'read',
    Object.getOwnPropertyDescriptor(controller, 'read'),
  )
  Query()(controller, 'filters', 0)
  Get('filters')(
    controller,
    'filters',
    Object.getOwnPropertyDescriptor(controller, 'filters'),
  )
  const upload = Object.getOwnPropertyDescriptor(controller, 'upload')
  UploadedFile()(controller, 'upload', 0)
  Post('upload')(controller, 'upload', upload)
  UseInterceptors(FileInterceptor('sample'))(controller, 'upload', upload)
  Controller('fixture')(CountController)
  class SampleModule {}
  Module({ controllers: [CountController] })(SampleModule)

  const app = await NestFactory.create(SampleModule, {
    logger: false,
    abortOnError: false,
  })
  try {
    app.set('query parser', 'extended')
    await app.listen(0, '127.0.0.1')
    const base = await app.getUrl()
    const get = (count) =>
      fetch(`${base}/fixture/count?count=${count}`, {
        signal: AbortSignal.timeout(5000),
      })
    const valid = await get('3')
    assert.equal(valid.status, 200)
    assert.deepEqual(await valid.json(), { count: 3 })
    const invalid = await get('not-an-integer')
    assert.equal(invalid.status, 400)
    assert.equal((await invalid.json()).statusCode, 400)
    const filters = await fetch(
      `${base}/fixture/filters?filter[name]=sample&ids[]=1&ids[]=2`,
      { signal: AbortSignal.timeout(5000) },
    )
    assert.equal(filters.status, 200)
    assert.deepEqual(await filters.json(), {
      filter: { name: 'sample' },
      ids: ['1', '2'],
    })

    const form = new FormData()
    form.append('sample', new Blob(['upload fixture']), 'sample.txt')
    const uploaded = await fetch(`${base}/fixture/upload`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(uploaded.status, 201)
    assert.deepEqual(await uploaded.json(), {
      name: 'sample.txt',
      text: 'upload fixture',
    })
  } finally {
    await app.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
