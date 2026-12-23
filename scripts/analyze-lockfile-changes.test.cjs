'use strict'

// Run with: node --test scripts/analyze-lockfile-changes.test.cjs
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

const {
  analyzeLockfiles,
  breakingKey,
  parseVersion,
  resolveDependency,
} = require('./analyze-lockfile-changes.cjs')

const SCRIPT = path.join(__dirname, 'analyze-lockfile-changes.cjs')

// root: dependencies declared by the root project; packages: lockfile entries.
function lock(root, packages = {}) {
  return {
    name: 'fixture',
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: 'fixture', ...root }, ...packages },
  }
}

const pkg = (version, dependencies) => ({
  version,
  resolved: `https://example.test/${version}.tgz`,
  ...(dependencies ? { dependencies } : {}),
})

test('identical lockfiles report no changes', () => {
  const base = lock(
    { dependencies: { a: '^1.2.3' } },
    { 'node_modules/a': pkg('1.2.3') },
  )
  assert.deepEqual(analyzeLockfiles(base, structuredClone(base)), {
    changedPackages: 0,
    hasMajorUpdates: false,
    majorUpdates: [],
  })
})

test('patch and minor updates are changes but not major updates', () => {
  const root = { dependencies: { a: '^1.2.3', b: '^4.0.0' } }
  const base = lock(root, {
    'node_modules/a': pkg('1.2.3'),
    'node_modules/b': pkg('4.0.0'),
  })
  const head = lock(root, {
    'node_modules/a': pkg('1.2.4'),
    'node_modules/b': pkg('4.5.0'),
  })
  const result = analyzeLockfiles(base, head)
  assert.equal(result.changedPackages, 2)
  assert.equal(result.hasMajorUpdates, false)
})

test('a major update of a root development dependency is reported', () => {
  const base = lock(
    { devDependencies: { jest: '^29.7.0' } },
    { 'node_modules/jest': pkg('29.7.0') },
  )
  const head = lock(
    { devDependencies: { jest: '^30.5.2' } },
    { 'node_modules/jest': pkg('30.5.2') },
  )
  const result = analyzeLockfiles(base, head)
  assert.equal(result.hasMajorUpdates, true)
  assert.deepEqual(result.majorUpdates, [
    { dependent: '(root)', name: 'jest', from: '29.7.0', to: '30.5.2' },
  ])
})

test('breaking boundaries follow caret ranges below 1.0.0', () => {
  const check = (from, to) =>
    analyzeLockfiles(
      lock({ dependencies: { a: '*' } }, { 'node_modules/a': pkg(from) }),
      lock({ dependencies: { a: '*' } }, { 'node_modules/a': pkg(to) }),
    ).hasMajorUpdates
  assert.equal(check('0.3.9', '0.4.0'), true)
  assert.equal(check('0.0.3', '0.0.4'), true)
  assert.equal(check('0.3.1', '0.3.2'), false)
  assert.equal(check('1.9.0', '2.0.0-beta.1'), true)
  assert.equal(check('5.0.0', '4.9.0'), true)
})

test('a nested copy updated in place across a major is reported for its dependent', () => {
  const base = lock(
    { dependencies: { glob: '^13.0.0', '@nestjs/cli': '^11.0.0' } },
    {
      'node_modules/glob': pkg('13.0.6'),
      'node_modules/@nestjs/cli': pkg('11.0.12', { glob: '^12.0.0' }),
      'node_modules/@nestjs/cli/node_modules/glob': pkg('12.0.0'),
    },
  )
  const head = lock(
    { dependencies: { glob: '^13.0.0', '@nestjs/cli': '^11.0.0' } },
    {
      'node_modules/glob': pkg('13.0.6'),
      'node_modules/@nestjs/cli': pkg('11.0.24', { glob: '^13.0.0' }),
      'node_modules/@nestjs/cli/node_modules/glob': pkg('13.0.6'),
    },
  )
  assert.deepEqual(analyzeLockfiles(base, head).majorUpdates, [
    { dependent: '@nestjs/cli', name: 'glob', from: '12.0.0', to: '13.0.6' },
  ])
})

test('a dependent that switches to an existing copy of another major is reported', () => {
  const root = { dependencies: { a: '^2.0.0', x: '^1.0.0' } }
  const base = lock(root, {
    'node_modules/a': pkg('2.1.0'),
    'node_modules/x': pkg('1.0.0', { a: '^1.0.0' }),
    'node_modules/x/node_modules/a': pkg('1.4.0'),
  })
  const head = lock(root, {
    'node_modules/a': pkg('2.1.0'),
    'node_modules/x': pkg('1.1.0', { a: '^2.0.0' }),
  })
  assert.deepEqual(analyzeLockfiles(base, head).majorUpdates, [
    { dependent: 'x', name: 'a', from: '1.4.0', to: '2.1.0' },
  ])
})

test('re-hoisting a lower major after its higher copy is removed is not reported', () => {
  const base = lock(
    { dependencies: { sdk: '^3.0.0', legacy: '^1.0.0' } },
    {
      'node_modules/sdk': pkg('3.0.0', { 'fast-xml-parser': '^5.0.0' }),
      'node_modules/fast-xml-parser': pkg('5.12.1'),
      'node_modules/legacy': pkg('1.0.0', { 'fast-xml-parser': '^3.0.0' }),
      'node_modules/legacy/node_modules/fast-xml-parser': pkg('3.21.1'),
    },
  )
  const head = lock(
    { dependencies: { sdk: '^3.1.0', legacy: '^1.0.0' } },
    {
      'node_modules/sdk': pkg('3.1.0'),
      'node_modules/fast-xml-parser': pkg('3.21.1'),
      'node_modules/legacy': pkg('1.0.0', { 'fast-xml-parser': '^3.0.0' }),
    },
  )
  const result = analyzeLockfiles(base, head)
  assert.equal(result.hasMajorUpdates, false)
  assert.ok(result.changedPackages > 0)
})

test('re-hoisting a higher major after a direct dependency is removed is not reported', () => {
  const base = lock(
    { dependencies: { a: '^1.0.0', x: '^1.0.0' } },
    {
      'node_modules/a': pkg('1.0.0'),
      'node_modules/x': pkg('1.0.0', { a: '^2.0.0' }),
      'node_modules/x/node_modules/a': pkg('2.0.0'),
    },
  )
  const head = lock(
    { dependencies: { x: '^1.0.0' } },
    {
      'node_modules/a': pkg('2.0.0'),
      'node_modules/x': pkg('1.0.0', { a: '^2.0.0' }),
    },
  )
  assert.equal(analyzeLockfiles(base, head).hasMajorUpdates, false)
})

test('re-hoisting two levels of copies after removing one user is not reported', () => {
  const base = lock(
    { dependencies: { a: '*', b: '*' } },
    {
      'node_modules/a': pkg('1.0.0', { x: '^1.0.0' }),
      'node_modules/x': pkg('1.0.0', { y: '^1.0.0' }),
      'node_modules/y': pkg('1.0.0'),
      'node_modules/b': pkg('1.0.0', { x: '^2.0.0' }),
      'node_modules/b/node_modules/x': pkg('2.0.0', { y: '^2.0.0' }),
      'node_modules/b/node_modules/y': pkg('2.0.0'),
    },
  )
  const head = lock(
    { dependencies: { b: '*' } },
    {
      'node_modules/b': pkg('1.0.0', { x: '^2.0.0' }),
      'node_modules/x': pkg('2.0.0', { y: '^2.0.0' }),
      'node_modules/y': pkg('2.0.0'),
    },
  )
  assert.equal(analyzeLockfiles(base, head).hasMajorUpdates, false)
})

test('packages kept on both sides are compared when the path to them changed', () => {
  const lockFor = (wrapperDeps, extra, innerVersion) =>
    lock(
      { dependencies: { wrapper: '*' } },
      {
        'node_modules/wrapper': pkg('1.0.0', wrapperDeps),
        ...extra,
        'node_modules/shared': pkg('1.0.0', { inner: '*' }),
        'node_modules/inner': pkg(innerVersion),
      },
    )
  const base = lockFor(
    { old: '*' },
    { 'node_modules/old': pkg('1.0.0', { shared: '*' }) },
    '1.0.0',
  )
  const head = lockFor(
    { fresh: '*' },
    { 'node_modules/fresh': pkg('1.0.0', { shared: '*' }) },
    '2.0.0',
  )
  assert.deepEqual(analyzeLockfiles(base, head).majorUpdates, [
    { dependent: 'shared', name: 'inner', from: '1.0.0', to: '2.0.0' },
  ])
})

test('an alias that points at another package is not compared by version', () => {
  const lockFor = (entry) =>
    lock({ dependencies: { tool: '*' } }, { 'node_modules/tool': entry })
  const base = lockFor({ name: 'node-fetch', ...pkg('2.7.0') })
  const head = lockFor({ name: 'undici', ...pkg('6.0.0') })
  assert.equal(analyzeLockfiles(base, head).hasMajorUpdates, false)
  const sameTarget = lockFor({ name: 'node-fetch', ...pkg('3.0.0') })
  assert.equal(analyzeLockfiles(base, sameTarget).hasMajorUpdates, true)
})

test('a copy moved at the same major is compared through its dependent, not its old path', () => {
  const base = lock(
    { dependencies: { a: '*', b: '*' } },
    {
      'node_modules/a': pkg('1.0.0', { x: '^1.0.0' }),
      'node_modules/x': pkg('1.0.0', { y: '^1.0.0' }),
      'node_modules/y': pkg('1.0.0'),
      'node_modules/b': pkg('1.0.0', { x: '^1.1.0' }),
      'node_modules/b/node_modules/x': pkg('1.1.0', { y: '^2.0.0' }),
      'node_modules/b/node_modules/y': pkg('2.0.0'),
    },
  )
  const head = lock(
    { dependencies: { b: '*' } },
    {
      'node_modules/b': pkg('1.0.0', { x: '^1.1.0' }),
      'node_modules/x': pkg('1.1.0', { y: '^2.0.0' }),
      'node_modules/y': pkg('2.0.0'),
    },
  )
  assert.equal(analyzeLockfiles(base, head).hasMajorUpdates, false)
})

test('a workspace whose folder was renamed is matched by its package name', () => {
  const lockFor = (folder, version) =>
    lock(
      { workspaces: ['packages/*'] },
      {
        [folder]: {
          name: '@scope/core',
          version: '1.0.0',
          dependencies: { only: '*' },
        },
        'node_modules/@scope/core': { resolved: folder, link: true },
        'node_modules/only': pkg(version),
      },
    )
  assert.deepEqual(
    analyzeLockfiles(
      lockFor('packages/core', '1.0.0'),
      lockFor('packages/core-lib', '2.0.0'),
    ).majorUpdates,
    [{ dependent: '@scope/core', name: 'only', from: '1.0.0', to: '2.0.0' }],
  )
})

test('re-hoisting after all users were replaced is not reported', () => {
  const base = lock(
    { dependencies: { a: '*', b: '*' } },
    {
      'node_modules/a': pkg('1.0.0', { x: '^1.0.0' }),
      'node_modules/x': pkg('1.0.0', { y: '^1.0.0' }),
      'node_modules/y': pkg('1.0.0'),
      'node_modules/b': pkg('1.0.0', { x: '^1.1.0' }),
      'node_modules/b/node_modules/x': pkg('1.1.0', { y: '^2.0.0' }),
      'node_modules/b/node_modules/y': pkg('2.0.0'),
    },
  )
  const head = lock(
    { dependencies: { c: '*' } },
    {
      'node_modules/c': pkg('1.0.0', { x: '^1.1.0' }),
      'node_modules/x': pkg('1.1.0', { y: '^2.0.0' }),
      'node_modules/y': pkg('2.0.0'),
    },
  )
  assert.equal(analyzeLockfiles(base, head).hasMajorUpdates, false)
})

test('a moved workspace is matched by name even when another workspace took its folder', () => {
  const lockFor = (packages, version) =>
    lock(
      { workspaces: ['packages/*'] },
      { ...packages, 'node_modules/dep': pkg(version) },
    )
  const base = lockFor(
    {
      'packages/core': {
        name: 'core',
        version: '1.0.0',
        dependencies: { dep: '*' },
      },
    },
    '1.0.0',
  )
  const head = lockFor(
    {
      'packages/moved': {
        name: 'core',
        version: '1.0.0',
        dependencies: { dep: '*' },
      },
      'packages/core': { name: 'other', version: '1.0.0' },
    },
    '2.0.0',
  )
  assert.deepEqual(analyzeLockfiles(base, head).majorUpdates, [
    { dependent: 'core', name: 'dep', from: '1.0.0', to: '2.0.0' },
  ])
})

test('packages that are not reachable from the root or a workspace are ignored', () => {
  const base = lock(
    {},
    {
      'node_modules/orphan': pkg('1.0.0', { a: '*' }),
      'node_modules/a': pkg('1.0.0'),
    },
  )
  const head = lock(
    {},
    {
      'node_modules/orphan': pkg('1.0.0', { a: '*' }),
      'node_modules/a': pkg('2.0.0'),
    },
  )
  assert.equal(analyzeLockfiles(base, head).hasMajorUpdates, false)
})

test('dependency cycles are walked once', () => {
  const lockFor = (version) =>
    lock(
      { dependencies: { p: '*' } },
      {
        'node_modules/p': pkg('1.0.0', { q: '*' }),
        'node_modules/q': pkg('1.0.0', { p: '*', r: '*' }),
        'node_modules/r': pkg(version),
      },
    )
  assert.deepEqual(
    analyzeLockfiles(lockFor('1.0.0'), lockFor('2.0.0')).majorUpdates,
    [{ dependent: 'q', name: 'r', from: '1.0.0', to: '2.0.0' }],
  )
})

test('a git dependency moved to another commit at the same version is counted as a change', () => {
  const entry = (commit) => ({
    version: '1.0.0',
    resolved: `git+ssh://git@example.test/a.git#${commit}`,
  })
  const result = analyzeLockfiles(
    lock({ dependencies: { a: '*' } }, { 'node_modules/a': entry('abc') }),
    lock({ dependencies: { a: '*' } }, { 'node_modules/a': entry('def') }),
  )
  assert.equal(result.changedPackages, 1)
  assert.equal(result.hasMajorUpdates, false)
})

test('moving a package to another path at the same version is not a major update', () => {
  const base = lock(
    { dependencies: { x: '*' } },
    {
      'node_modules/x': pkg('1.0.0', { a: '^2.0.0' }),
      'node_modules/x/node_modules/a': pkg('2.0.0'),
    },
  )
  const head = lock(
    { dependencies: { x: '*' } },
    {
      'node_modules/x': pkg('1.0.0', { a: '^2.0.0' }),
      'node_modules/a': pkg('2.0.0'),
    },
  )
  const result = analyzeLockfiles(base, head)
  assert.equal(result.changedPackages, 2)
  assert.equal(result.hasMajorUpdates, false)
})

test('added dependencies, removed dependencies and new packages are not major updates', () => {
  const base = lock(
    { dependencies: { old: '^1.0.0' } },
    { 'node_modules/old': pkg('1.0.0') },
  )
  const head = lock(
    { dependencies: { fresh: '^5.0.0' } },
    {
      'node_modules/fresh': pkg('5.0.0', { dep: '^9.0.0' }),
      'node_modules/dep': pkg('9.0.0'),
    },
  )
  const result = analyzeLockfiles(base, head)
  assert.equal(result.changedPackages, 3)
  assert.equal(result.hasMajorUpdates, false)
})

test('a dependent that moved to another path is still compared by name', () => {
  const base = lock(
    { dependencies: { y: '*' } },
    {
      'node_modules/y': pkg('1.0.0', { x: '*' }),
      'node_modules/y/node_modules/x': pkg('1.0.0', { a: '^1.0.0' }),
      'node_modules/a': pkg('1.2.0'),
    },
  )
  const head = lock(
    { dependencies: { y: '*' } },
    {
      'node_modules/y': pkg('1.0.0', { x: '*' }),
      'node_modules/x': pkg('1.1.0', { a: '^2.0.0' }),
      'node_modules/a': pkg('2.0.0'),
    },
  )
  assert.deepEqual(analyzeLockfiles(base, head).majorUpdates, [
    { dependent: 'x', name: 'a', from: '1.2.0', to: '2.0.0' },
  ])
})

test('optional and peer dependencies are compared', () => {
  const base = lock(
    { dependencies: { x: '*' } },
    {
      'node_modules/x': {
        ...pkg('1.0.0'),
        optionalDependencies: { o: '*' },
        peerDependencies: { p: '*' },
      },
      'node_modules/o': pkg('1.0.0'),
      'node_modules/p': pkg('2.0.0'),
    },
  )
  const head = structuredClone(base)
  head.packages['node_modules/o'] = pkg('2.0.0')
  head.packages['node_modules/p'] = pkg('3.0.0')
  assert.deepEqual(
    analyzeLockfiles(base, head).majorUpdates.map((u) => u.name),
    ['o', 'p'],
  )
})

test('workspaces are dependents, while workspace links and workspace versions are ignored', () => {
  const lockFor = (coreVersion, lodashVersion) =>
    lock(
      { workspaces: ['packages/*'] },
      {
        'packages/core': {
          name: '@scope/core',
          version: coreVersion,
          dependencies: { lodash: '*' },
        },
        'packages/app': {
          name: '@scope/app',
          version: coreVersion,
          dependencies: { '@scope/core': '*' },
        },
        'node_modules/@scope/core': { resolved: 'packages/core', link: true },
        'node_modules/@scope/app': { resolved: 'packages/app', link: true },
        'node_modules/lodash': pkg(lodashVersion),
      },
    )
  assert.deepEqual(
    analyzeLockfiles(lockFor('1.8.0', '4.17.0'), lockFor('2.0.0', '4.17.0')),
    {
      changedPackages: 0,
      hasMajorUpdates: false,
      majorUpdates: [],
    },
  )
  assert.deepEqual(
    analyzeLockfiles(lockFor('1.8.0', '3.10.0'), lockFor('1.8.0', '4.17.0'))
      .majorUpdates,
    [
      {
        dependent: '@scope/core',
        name: 'lodash',
        from: '3.10.0',
        to: '4.17.0',
      },
    ],
  )
})

test('the same update seen from several dependents is listed per dependent', () => {
  const lockFor = (version) =>
    lock(
      { dependencies: { x: '*', y: '*' } },
      {
        'node_modules/x': pkg('1.0.0', { a: '*' }),
        'node_modules/y': pkg('1.0.0', { a: '*' }),
        'node_modules/a': pkg(version),
      },
    )
  assert.deepEqual(
    analyzeLockfiles(lockFor('1.0.0'), lockFor('2.0.0')).majorUpdates.map(
      (u) => u.dependent,
    ),
    ['x', 'y'],
  )
})

test('versions that are not semver are counted as changes but never as major updates', () => {
  const result = analyzeLockfiles(
    lock(
      { dependencies: { a: '*' } },
      { 'node_modules/a': pkg('git+https://example.test/a.git#abc') },
    ),
    lock(
      { dependencies: { a: '*' } },
      { 'node_modules/a': pkg('git+https://example.test/a.git#def') },
    ),
  )
  assert.equal(result.changedPackages, 1)
  assert.equal(result.hasMajorUpdates, false)
})

test('a lockfile without a packages section is rejected', () => {
  assert.throws(
    () => analyzeLockfiles({ lockfileVersion: 1, dependencies: {} }, lock({})),
    /base lockfile/,
  )
  assert.throws(() => analyzeLockfiles(lock({}), null), /head lockfile/)
})

test('dependency resolution walks up node_modules like Node.js', () => {
  const packages = lock(
    {},
    {
      'node_modules/a': pkg('1.0.0'),
      'node_modules/x': pkg('1.0.0'),
      'node_modules/x/node_modules/a': pkg('2.0.0'),
      'node_modules/x/node_modules/y': pkg('1.0.0'),
      'node_modules/@s/z': pkg('1.0.0'),
    },
  ).packages
  assert.equal(
    resolveDependency(packages, 'node_modules/x/node_modules/y', 'a').version,
    '2.0.0',
  )
  assert.equal(
    resolveDependency(packages, 'node_modules/@s/z', 'a').version,
    '1.0.0',
  )
  assert.equal(resolveDependency(packages, '', 'a').version, '1.0.0')
  assert.equal(
    resolveDependency(packages, 'packages/core', 'a').version,
    '1.0.0',
  )
  assert.equal(
    resolveDependency(packages, 'node_modules/x', 'missing'),
    undefined,
  )
})

test('version helpers', () => {
  assert.deepEqual(parseVersion('10.2.3-rc.1'), [10, 2, 3])
  assert.equal(parseVersion('latest'), null)
  assert.equal(parseVersion(undefined), null)
  assert.deepEqual(breakingKey([3, 1, 0]), [3])
  assert.deepEqual(breakingKey([0, 2, 9]), [0, 2])
  assert.deepEqual(breakingKey([0, 0, 7]), [0, 0, 7])
})

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyze-lockfile-'))
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('CLI appends outputs to the GitHub output file and prints a warning', () => {
  withTempDir((dir) => {
    const baseFile = path.join(dir, 'base.json')
    const headFile = path.join(dir, 'head.json')
    const outputFile = path.join(dir, 'output')
    fs.writeFileSync(
      baseFile,
      JSON.stringify(
        lock({ dependencies: { a: '*' } }, { 'node_modules/a': pkg('1.0.0') }),
      ),
    )
    fs.writeFileSync(
      headFile,
      JSON.stringify(
        lock({ dependencies: { a: '*' } }, { 'node_modules/a': pkg('2.0.0') }),
      ),
    )
    fs.writeFileSync(outputFile, 'existing=1\n')

    const stdout = execFileSync(
      process.execPath,
      [SCRIPT, baseFile, headFile, '--github-output', outputFile],
      {
        encoding: 'utf8',
      },
    )
    assert.equal(
      fs.readFileSync(outputFile, 'utf8'),
      'existing=1\nchanged_packages=1\nhas_major_updates=true\n',
    )
    assert.match(
      stdout,
      /Major update: a 1\.0\.0 -> 2\.0\.0 \(required by \(root\)\)/,
    )
    assert.match(stdout, /^::warning::Major version updates detected \(1\)/m)
  })
})

test('CLI reports no warning when nothing crossed a major version', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'lock.json')
    const outputFile = path.join(dir, 'output')
    fs.writeFileSync(
      file,
      JSON.stringify(
        lock({ dependencies: { a: '*' } }, { 'node_modules/a': pkg('1.0.0') }),
      ),
    )

    const stdout = execFileSync(
      process.execPath,
      [SCRIPT, file, file, '--github-output', outputFile],
      {
        encoding: 'utf8',
      },
    )
    assert.equal(
      fs.readFileSync(outputFile, 'utf8'),
      'changed_packages=0\nhas_major_updates=false\n',
    )
    assert.doesNotMatch(stdout, /::warning::/)
  })
})

test('CLI exits non-zero without writing outputs when a lockfile is missing or invalid', () => {
  withTempDir((dir) => {
    const valid = path.join(dir, 'lock.json')
    const invalid = path.join(dir, 'invalid.json')
    const outputFile = path.join(dir, 'output')
    fs.writeFileSync(valid, JSON.stringify(lock({})))
    fs.writeFileSync(invalid, '{ not json')

    for (const args of [
      [valid, path.join(dir, 'missing.json'), '--github-output', outputFile],
      [invalid, valid, '--github-output', outputFile],
      [valid, '--github-output', outputFile],
      [valid, valid, '--github-output'],
    ]) {
      assert.throws(
        () =>
          execFileSync(process.execPath, [SCRIPT, ...args], { stdio: 'pipe' }),
        (error) => error.status === 1,
      )
    }
    assert.equal(fs.existsSync(outputFile), false)
  })
})
