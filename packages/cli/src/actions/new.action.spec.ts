import { execSync } from 'child_process'
import { Command } from 'commander'
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'fs'
import path from 'path'

import newAction, { exportsForTesting } from './new.action'

jest.mock('child_process', () => ({
  execSync: jest.fn(),
}))

jest.mock('fs', () => ({
  copyFileSync: jest.fn(),
  cpSync: jest.fn(),
  mkdirSync: jest.fn(),
  unlinkSync: jest.fn(),
  writeFileSync: jest.fn(),
  readFileSync: jest.fn(() =>
    JSON.stringify({ version: '1.2.3', dependencies: {}, devDependencies: {} }),
  ),
}))

describe('newAction', () => {
  const mockExecSync = execSync as jest.MockedFunction<typeof execSync>
  const mockCommand = new Command().name('new') // Mock command with name 'new'

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('should generate a project with the latest version when version is not specified', async () => {
    const projectName = 'test-project'
    const latestVersion = '1.2.3'
    mockExecSync
      .mockReturnValueOnce(Buffer.from(latestVersion)) // latest core
      .mockReturnValueOnce(Buffer.from(latestVersion)) // latest cli
      .mockReturnValue(Buffer.from(''))

    await newAction(`${projectName}`, {}, mockCommand)

    expect(execSync).toHaveBeenCalledWith(
      'npm view @mbc-cqrs-serverless/core dist-tags.latest',
    )
    expect(mkdirSync).toHaveBeenCalledWith(
      path.join(process.cwd(), projectName),
      { recursive: true },
    )
    expect(cpSync).toHaveBeenCalledWith(
      path.join(__dirname, '../../templates'),
      path.join(process.cwd(), projectName),
      { recursive: true },
    )
    expect(copyFileSync).toHaveBeenCalledTimes(3) // For .gitignore, infra/.gitignore and .env.local
    expect(mockExecSync).toHaveBeenCalledWith('git init', {
      cwd: path.join(process.cwd(), projectName),
    })
    expect(mockExecSync).toHaveBeenCalledWith('npm i --ignore-scripts', {
      cwd: path.join(process.cwd(), projectName),
    })
    expect(mockExecSync).toHaveBeenCalledWith('npx prisma generate', {
      cwd: path.join(process.cwd(), projectName),
    })
  })

  it('should use a specific version if specified', async () => {
    const projectName = 'test-project'
    const version = '1.0.0'
    const mockVersions = ['1.0.0', '1.1.0', '1.2.0']
    mockExecSync
      .mockReturnValueOnce(Buffer.from(JSON.stringify(mockVersions))) // list version core
      .mockReturnValueOnce(Buffer.from('1.2.3')) // latest cli
      .mockReturnValue(Buffer.from(''))

    await newAction(`${projectName}@${version}`, {}, mockCommand)

    expect(execSync).toHaveBeenCalledWith(
      'npm view @mbc-cqrs-serverless/core versions --json',
    )
    expect(mkdirSync).toHaveBeenCalledWith(
      path.join(process.cwd(), projectName),
      { recursive: true },
    )
    expect(cpSync).toHaveBeenCalledWith(
      path.join(__dirname, '../../templates'),
      path.join(process.cwd(), projectName),
      { recursive: true },
    )
    expect(copyFileSync).toHaveBeenCalledTimes(3) // For .gitignore, infra/.gitignore and .env.local
    expect(mockExecSync).toHaveBeenCalledWith('git init', {
      cwd: path.join(process.cwd(), projectName),
    })
    expect(mockExecSync).toHaveBeenCalledWith('npm i --ignore-scripts', {
      cwd: path.join(process.cwd(), projectName),
    })
    expect(mockExecSync).toHaveBeenCalledWith('npx prisma generate', {
      cwd: path.join(process.cwd(), projectName),
    })
  })

  it.each([10, 11])(
    'aligns a generated app to Nest %i from the selected Core',
    async (major) => {
      const coreVersion = '1.2.3'
      const range = `^${major}.2.14`
      const directory = path.join(process.cwd(), 'nest-fixture')
      const templateDependencies = {
        '@nestjs/core': '^10.3.0',
        '@nestjs/testing': '^10.3.0',
      }
      const dependencyLookup = {
        '@nestjs/core': range,
        '@nestjs/common': range,
        '@nestjs/platform-express': range,
        '@nestjs/swagger': '^11.4.8',
      }
      mockExecSync.mockImplementation((command) => {
        if (command.includes('dependencies --json'))
          return Buffer.from(JSON.stringify(dependencyLookup))
        return Buffer.from(coreVersion)
      })
      const fileReader = jest.mocked(readFileSync)
      fileReader
        .mockImplementationOnce(() => JSON.stringify({ version: coreVersion }))
        .mockImplementationOnce(() => JSON.stringify({ version: coreVersion }))
        .mockImplementationOnce(() =>
          JSON.stringify({
            dependencies: {},
            devDependencies: templateDependencies,
          }),
        )
      if (major === 11) {
        fileReader.mockImplementationOnce(() =>
          JSON.stringify({
            packages: {
              'node_modules/@nestjs/core': { version: '10.4.4' },
              'node_modules/jest': { version: '29.7.0' },
            },
          }),
        )
      }

      await newAction('nest-fixture', {}, mockCommand)

      expect(mockExecSync).toHaveBeenCalledWith(
        `npm view @mbc-cqrs-serverless/core@${coreVersion} dependencies --json`,
        { encoding: 'utf8' },
      )
      const writes = jest.mocked(writeFileSync).mock.calls
      const manifest = JSON.parse(
        String(
          writes.find(
            ([file]) => file === path.join(directory, 'package.json'),
          )?.[1],
        ),
      )
      expect(manifest.dependencies['@mbc-cqrs-serverless/core']).toBe(
        coreVersion,
      )
      const lockWrite = writes.find(
        ([file]) => file === path.join(directory, 'package-lock.json'),
      )
      if (major === 11) {
        expect(manifest.devDependencies).toMatchObject({
          ...dependencyLookup,
          '@nestjs/testing': range,
          '@types/express': '^5.0.6',
        })
        expect(JSON.parse(String(lockWrite?.[1])).packages).toEqual({
          'node_modules/jest': { version: '29.7.0' },
        })
      } else {
        expect(manifest.devDependencies).toMatchObject(templateDependencies)
        expect(lockWrite).toBeUndefined()
      }
    },
  )

  it('should throw an error for an invalid version', async () => {
    const projectName = 'test-project'
    const invalidVersion = '2.0.0'
    const mockVersions = ['1.0.0', '1.1.0', '1.2.0']
    mockExecSync.mockReturnValueOnce(Buffer.from(JSON.stringify(mockVersions)))

    const consoleSpy = jest.spyOn(console, 'error').mockImplementation()

    await newAction(`${projectName}@${invalidVersion}`, {}, mockCommand)

    expect(execSync).toHaveBeenCalledWith(
      'npm view @mbc-cqrs-serverless/core versions --json',
    )
    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining('The specified package version does not exist'),
    )
    consoleSpy.mockRestore()
  })
})
