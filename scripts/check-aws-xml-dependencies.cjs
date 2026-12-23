const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')
const { Readable } = require('node:stream')

const projectRequire = createRequire(
  resolve(process.argv[2] || '.', 'package.json'),
)
const responseXml =
  '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
  '<Name>demo</Name>' +
  '<Contents><Key>orders &amp; quotes.csv</Key><Size>12</Size></Contents>' +
  '<Contents><Key>summary.csv</Key><Size>1</Size></Contents>' +
  '</ListBucketResult>'

async function main() {
  if (process.argv[3] === 'appsync') {
    const simulatorRequire = createRequire(
      projectRequire.resolve('@aws-amplify/amplify-appsync-simulator'),
    )
    const dynamoRequire = createRequire(
      simulatorRequire.resolve('@aws-sdk/client-dynamodb'),
    )
    const sdkRequire = createRequire(dynamoRequire.resolve('@aws-sdk/core'))
    const { parseXML } = sdkRequire('@aws-sdk/xml-builder')
    const { Name, Contents } = parseXML(responseXml).ListBucketResult
    assert.equal(Name, 'demo')
    assert.deepEqual(Contents, [
      { Key: 'orders & quotes.csv', Size: '12' },
      { Key: 'summary.csv', Size: '1' },
    ])
    return
  }

  const consumerRequire =
    process.argv[3] === 'template'
      ? createRequire(projectRequire.resolve('serverless/package.json'))
      : projectRequire
  const { ListObjectsV2Command, S3Client } =
    consumerRequire('@aws-sdk/client-s3')
  const client = new S3Client({
    region: 'us-east-1',
    credentials: { accessKeyId: 'fixture', secretAccessKey: 'fixture' },
    requestHandler: {
      async handle() {
        return {
          response: {
            statusCode: 200,
            headers: { 'content-type': 'application/xml' },
            body: Readable.from([Buffer.from(responseXml)]),
          },
        }
      },
    },
  })
  try {
    const listing = await client.send(
      new ListObjectsV2Command({ Bucket: 'demo' }),
    )
    assert.equal(listing.Name, 'demo')
    assert.deepEqual(listing.Contents, [
      { Key: 'orders & quotes.csv', Size: 12 },
      { Key: 'summary.csv', Size: 1 },
    ])
  } finally {
    client.destroy()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
