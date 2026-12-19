import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

const nestPackages = [
  '@nestjs/common',
  '@nestjs/core',
  '@nestjs/platform-express',
  '@nestjs/swagger',
] as const

export function alignTemplateNestDependencies(
  directory: string,
  devDependencies: Record<string, string>,
  coreDependencies: Record<string, string>,
) {
  const coreRange = coreDependencies['@nestjs/core']
  if (!/^\^?11\./.test(coreRange ?? '')) return

  const tooling = {
    '@nestjs/testing': coreRange,
    '@nestjs/schematics': '^11.1.0',
    '@types/express': '^5.0.6',
  }
  const updated = Object.fromEntries(
    nestPackages.map((name) => {
      if (!coreDependencies[name]) {
        throw new Error(`Missing ${name} in the selected MBC core package`)
      }
      return [name, coreDependencies[name]]
    }),
  )
  Object.assign(updated, tooling)
  const changed = Object.keys(updated).some(
    (name) => devDependencies[name] !== updated[name],
  )
  Object.assign(devDependencies, updated)
  if (!changed) return

  const lockPath = join(directory, 'package-lock.json')
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
  const names = [
    ...Object.keys(updated),
    '@mbc-cqrs-serverless/core',
    '@mbc-cqrs-serverless/cli',
  ]
  for (const entry of Object.keys(lock.packages)) {
    if (
      names.some(
        (name) =>
          entry === `node_modules/${name}` ||
          entry.startsWith(`node_modules/${name}/`),
      )
    ) {
      delete lock.packages[entry]
    }
  }
  writeFileSync(lockPath, JSON.stringify(lock, null, 2))
}
