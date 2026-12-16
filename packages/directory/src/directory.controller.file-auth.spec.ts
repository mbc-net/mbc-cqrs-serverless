import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common'
import { getUserContext, IInvoke } from '@mbc-cqrs-serverless/core'

import { DirectoryController } from './directory.controller'
import { DirectoryService } from './directory.service'
import { DirectoryFileService } from './directory-file.service'

jest.mock('@mbc-cqrs-serverless/core', () => ({
  ...jest.requireActual('@mbc-cqrs-serverless/core'),
  getUserContext: jest.fn(),
}))

describe('DirectoryController file endpoints authorization', () => {
  const invokeContext = {} as IInvoke
  let directoryService: { findOne: jest.Mock; copy: jest.Mock }
  let fileService: { genViewUrl: jest.Mock; genUploadDirectoryUrl: jest.Mock }
  let controller: DirectoryController

  beforeEach(() => {
    ;(getUserContext as jest.Mock).mockReturnValue({ tenantCode: 'mine' })
    directoryService = { findOne: jest.fn(), copy: jest.fn() }
    fileService = {
      genViewUrl: jest.fn().mockResolvedValue({ url: 'signed' }),
      genUploadDirectoryUrl: jest.fn().mockResolvedValue({ url: 'signed' }),
    }
    controller = new DirectoryController(
      directoryService as unknown as DirectoryService,
      fileService as unknown as DirectoryFileService,
    )
  })

  describe('POST /file/view', () => {
    it('signs the S3 key stored on the item, ignoring a client-supplied key', async () => {
      directoryService.findOne.mockResolvedValue({
        name: 'a.pdf',
        attributes: { s3Key: 'mine/dev/files/a.pdf' },
      })

      await controller.genViewUrl(invokeContext, {
        id: 'DIRECTORY#mine#01ABC',
        key: 'victim/dev/files/secret.pdf',
      })

      expect(directoryService.findOne).toHaveBeenCalledWith(
        { pk: 'DIRECTORY#mine', sk: '01ABC' },
        { invokeContext },
      )
      expect(fileService.genViewUrl).toHaveBeenCalledWith(
        'mine/dev/files/a.pdf',
        'a.pdf',
      )
    })

    it('does not sign anything when the caller cannot read the item', async () => {
      directoryService.findOne.mockRejectedValue(new ForbiddenException())

      await expect(
        controller.genViewUrl(invokeContext, { id: 'DIRECTORY#mine#01ABC' }),
      ).rejects.toThrow(ForbiddenException)
      expect(fileService.genViewUrl).not.toHaveBeenCalled()
    })

    it('rejects a malformed id without touching the store', async () => {
      await expect(
        controller.genViewUrl(invokeContext, { id: 'nohash' }),
      ).rejects.toThrow(BadRequestException)
      expect(directoryService.findOne).not.toHaveBeenCalled()
    })

    it('returns 404 for an item without a file', async () => {
      directoryService.findOne.mockResolvedValue({ attributes: {} })

      await expect(
        controller.genViewUrl(invokeContext, { id: 'DIRECTORY#mine#folder' }),
      ).rejects.toThrow(NotFoundException)
      expect(fileService.genViewUrl).not.toHaveBeenCalled()
    })
  })

  describe('POST /file', () => {
    it('uses the JWT tenant, not the body tenant', async () => {
      await controller.genUploadDirectoryUrl(invokeContext, {
        tenant: 'victim',
        path: 'docs',
        filename: 'x.pdf',
      })

      expect(fileService.genUploadDirectoryUrl).toHaveBeenCalledWith({
        tenant: 'mine',
        path: 'docs',
        filename: 'x.pdf',
      })
    })
  })
})
