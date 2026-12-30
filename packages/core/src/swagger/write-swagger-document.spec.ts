import * as fs from 'fs'
import * as prettier from 'prettier'

import { writeSwaggerDocument } from './write-swagger-document'

jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  writeFileSync: jest.fn(),
}))
// prettier 3 loads its formatters with a dynamic ESM import, which Jest cannot
// run without --experimental-vm-modules.
jest.mock('prettier', () => ({
  format: jest.fn().mockResolvedValue('FORMATTED\n'),
}))

describe('writeSwaggerDocument', () => {
  it('formats the document as JSON and writes it to swagger.json', async () => {
    const document = { openapi: '3.0.0', paths: { '/notes': {} } }
    await writeSwaggerDocument(document)
    expect(prettier.format).toHaveBeenCalledWith(JSON.stringify(document), {
      parser: 'json',
    })
    expect(fs.writeFileSync).toHaveBeenCalledTimes(1)
    expect(fs.writeFileSync).toHaveBeenCalledWith('swagger.json', 'FORMATTED\n')
  })

  it('rejects when formatting fails, without writing', async () => {
    ;(fs.writeFileSync as jest.Mock).mockClear()
    ;(prettier.format as jest.Mock).mockRejectedValueOnce(new Error('bad'))
    await expect(writeSwaggerDocument({})).rejects.toThrow('bad')
    expect(fs.writeFileSync).not.toHaveBeenCalled()
  })
})
