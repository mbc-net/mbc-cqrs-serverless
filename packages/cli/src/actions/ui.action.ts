import { execSync } from 'child_process'
import { Command } from 'commander'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { rm } from 'fs/promises'
import path from 'path'

import { logger } from '../ui'

const repoUrl = 'https://gitlab.com/mbc-net/common/mbc-cqrs-ui-common.git'

const componentOptions = ['all', 'appsync', 'component']

// Like `rm -rf`: removes files and folders, and ignores a missing path.
// Retries transient errors such as EBUSY on Windows, as rimraf did. The
// promise API retries the whole removal; rmSync does not retry every step.
async function removePath(target: string) {
  await rm(target, { recursive: true, force: true, maxRetries: 10 })
}

/* eslint-disable no-console */
export default async function uiAction(options: object, command: Command) {
  logger.info(
    `Executing command '${command.name()}' for application with options '${JSON.stringify(
      options,
    )}'`,
  )

  const { branch, auth, component, pathDir, token = '' } = options as any

  if (
    componentOptions.findIndex((optionName) => optionName === component) === -1
  ) {
    logger.error(
      `Please choose the correct component options: ${componentOptions.join(', ')}`,
    )
  }

  // Check command run in base src
  if (!existsSync(path.join(process.cwd(), 'tsconfig.json'))) {
    logger.error('Please run command in base folder')
    return
  }

  // Check tsconfig.json contains path @ms
  const tsconfig = JSON.parse(
    readFileSync(path.join(process.cwd(), 'tsconfig.json'), 'utf8'),
  )

  if (
    tsconfig?.compilerOptions &&
    tsconfig?.compilerOptions?.paths &&
    tsconfig?.compilerOptions?.paths.hasOwnProperty('@ms/*')
  ) {
    logger.error('The project already contains mbc-cqrs-ui-common')
    return
  }

  // Copy source
  await installTemplate({
    auth,
    token,
    pathDir,
    branch,
    component,
  })

  // Modify tsconfig path alias
  if (!tsconfig?.compilerOptions) {
    tsconfig.compilerOptions = {}
  }

  if (!tsconfig?.compilerOptions?.paths) {
    tsconfig.compilerOptions.paths = {}
  }

  tsconfig.compilerOptions.paths['@ms/*'] = [`./${pathDir}/*`]

  writeFileSync(
    path.join(process.cwd(), 'tsconfig.json'),
    JSON.stringify(tsconfig, null, 2),
    {
      encoding: 'utf8',
    },
  )

  // Modify package.json
  await modifyDependencies({ pathDir, component })

  // npm install
  logger.title('deps', `Installing dependencies`)
  const logs = execSync('npm i')
  console.log(logs.toString())
  logger.success(`Dependencies installed`)
}

const installTemplate = async ({
  auth,
  token,
  pathDir,
  branch,
  component,
}: {
  auth: string
  token: string
  pathDir: string
  branch: string
  component: string
}) => {
  let gitUrl = repoUrl

  if (auth === 'SSH') {
    gitUrl = 'git@gitlab.com:mbc-net/common/mbc-cqrs-ui-common.git'
  } else if (auth === 'HTTPS - Token') {
    gitUrl = repoUrl.replace(/^https:\/\//, `https://${token}@`)
  }

  // Copy source
  const destDir = path.join(process.cwd(), pathDir)
  console.log('Adding MBC common ui in', destDir)
  mkdirSync(destDir, { recursive: true })
  const logs = execSync(`git clone --branch ${branch} ${gitUrl} ${destDir}`)
  console.log(logs.toString())

  // remove .git
  await removePath(`${destDir}/.git`)

  if (component === 'component') {
    await removePath(`${destDir}/appsync`)
  } else if (component === 'appsync') {
    for (const name of ['components', 'lib', 'modules', 'styles', 'types']) {
      await removePath(`${destDir}/${name}`)
    }
  }
}

const modifyDependencies = async ({
  pathDir,
  component,
}: {
  pathDir: string
  component: string
}) => {
  const destDir = path.join(process.cwd(), pathDir)
  const srcPackage = JSON.parse(readFileSync(`${destDir}/package.json`, 'utf8'))

  const destPackage = JSON.parse(
    readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'),
  )

  const modifiedPackage = getModifyPackage({
    srcPackage,
    destPackage,
    component,
  })

  writeFileSync(
    path.join(process.cwd(), 'package.json'),
    JSON.stringify(modifiedPackage, null, 2),
    {
      encoding: 'utf8',
    },
  )

  await removePath(`${destDir}/package.json`)
}

const getModifyPackage = ({
  srcPackage,
  destPackage,
  component,
}: {
  srcPackage: any
  destPackage: any
  component: string
}) => {
  // modify dependencies
  if (srcPackage?.dependencies) {
    if (!destPackage.dependencies) {
      destPackage.dependencies = {}
    }
    for (const key of Object.keys(srcPackage.dependencies)) {
      if (!destPackage.dependencies[key]) {
        if (component === 'component' && key === 'aws-amplify') continue
        if (component === 'appsync' && key !== 'aws-amplify') continue
        destPackage.dependencies[key] = srcPackage.dependencies[key]
      }
    }
  }
  return destPackage
}
