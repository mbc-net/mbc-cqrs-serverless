const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

const projectRequire = createRequire(
  resolve(process.argv[2] || '.', 'package.json'),
)
const { FileTypeValidator } = projectRequire('@nestjs/common')
const JSZip = projectRequire('jszip')

async function main() {
  const archive = new JSZip()
  archive.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
  )
  archive.file(
    'word/document.xml',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>',
  )
  const buffer = await archive.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
  })
  // The first local file header records DEFLATE in its compression field.
  assert.equal(buffer.readUInt16LE(8), 8)
  const mimetype =
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  const file = { buffer, mimetype: 'image/png' }
  const word = new FileTypeValidator({ fileType: mimetype })
  const png = new FileTypeValidator({ fileType: 'image/png' })
  assert.equal(await word.isValid(file), true)
  assert.equal(await png.isValid(file), false)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
