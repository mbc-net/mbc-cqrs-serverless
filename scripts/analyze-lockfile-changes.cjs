#!/usr/bin/env node
'use strict'

// Compares two npm lockfiles (lockfileVersion 2 or 3) and reports:
// - how many installed packages changed, and
// - which dependencies now resolve across a breaking version boundary (a
//   major change, or a minor change while the major is 0, as npm's caret
//   ranges treat them).
//
// Both dependency graphs are walked together from the root project and each
// workspace, following only the dependency edges present in both. At every
// edge, the version the dependent resolves through Node.js module resolution
// is compared, so npm moving copies between node_modules folders is not
// mistaken for an update.
//
// Usage:
//   node scripts/analyze-lockfile-changes.cjs <base-lock> <head-lock> [--github-output <file>]

const fs = require('fs')

const SEMVER = /^(\d+)\.(\d+)\.(\d+)/
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
]
const ROOT = '(root)'

function parseVersion(version) {
  const match = typeof version === 'string' ? SEMVER.exec(version) : null
  return match ? match.slice(1, 4).map(Number) : null
}

// The part of a version that npm's caret ranges treat as breaking:
// 2.3.4 -> [2], 0.3.4 -> [0, 3], 0.0.4 -> [0, 0, 4].
function breakingKey(parts) {
  if (parts[0] > 0) return [parts[0]]
  if (parts[1] > 0) return [0, parts[1]]
  return [0, 0, parts[2]]
}

function sameKey(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function packageName(path) {
  const index = path.lastIndexOf('node_modules/')
  return index === -1 ? path : path.slice(index + 'node_modules/'.length)
}

function packagesOf(lock, label) {
  if (
    !lock ||
    typeof lock !== 'object' ||
    !lock.packages ||
    typeof lock.packages !== 'object'
  ) {
    throw new Error(
      `${label} is not an npm lockfile with a "packages" section (lockfileVersion 2 or 3)`,
    )
  }
  return lock.packages
}

// The lockfile path `name` resolves to when required from the package at
// `fromPath`: <fromPath>/node_modules/<name>, then each parent node_modules
// folder up to the root, as Node.js does. Workspace folders resolve from the
// root node_modules.
function resolvePath(packages, fromPath, name) {
  let dir = fromPath
  for (;;) {
    const candidate = `${dir ? `${dir}/` : ''}node_modules/${name}`
    if (packages[candidate]) return candidate
    if (!dir) return undefined
    const index = dir.lastIndexOf('/node_modules/')
    dir = index === -1 ? '' : dir.slice(0, index)
  }
}

function resolveDependency(packages, fromPath, name) {
  const path = resolvePath(packages, fromPath, name)
  return path === undefined ? undefined : packages[path]
}

function dependencyNames(entry) {
  const names = new Set()
  for (const field of DEPENDENCY_FIELDS) {
    for (const name of Object.keys(entry[field] || {})) names.add(name)
  }
  return names
}

function dependentLabel(path, entry) {
  if (path === '') return ROOT
  if (!path.includes('node_modules/')) return entry.name || path
  return packageName(path)
}

function isWorkspaceFolder(path, entry) {
  return (
    Boolean(path) && !path.includes('node_modules/') && entry && !entry.link
  )
}

// Pairs of [base path, head path] to start from: the root project, and each
// workspace present on both sides, matched first by package name (when that
// name is unique on both sides, so a moved workspace is still matched), then,
// for workspaces left unmatched, by folder.
function startingPairs(base, head) {
  const pairs = [['', '']]
  const byName = (packages) => {
    const result = new Map()
    for (const [path, entry] of Object.entries(packages)) {
      if (!isWorkspaceFolder(path, entry) || !entry.name) continue
      result.set(entry.name, result.has(entry.name) ? null : path)
    }
    return result
  }
  const baseByName = byName(base)
  const headByName = byName(head)
  const matchedBase = new Set()
  const matchedHead = new Set()
  for (const [name, headPath] of headByName) {
    const basePath = baseByName.get(name)
    if (!headPath || !basePath) continue
    pairs.push([basePath, headPath])
    matchedBase.add(basePath)
    matchedHead.add(headPath)
  }
  for (const [path, entry] of Object.entries(head)) {
    if (!isWorkspaceFolder(path, entry) || matchedHead.has(path)) continue
    if (isWorkspaceFolder(path, base[path]) && !matchedBase.has(path)) {
      pairs.push([path, path])
    }
  }
  return pairs
}

// The real package name of an installed entry: npm records `name` for
// aliases (`"tool": "npm:undici@6"`); otherwise it is the install folder.
function realName(path, entry) {
  return entry.name || packageName(path)
}

// Lockfile paths reachable from the given starting paths.
function reachable(packages, starts) {
  const seen = new Set()
  const queue = [...starts]
  while (queue.length > 0) {
    const path = queue.shift()
    if (seen.has(path)) continue
    seen.add(path)
    const entry = packages[path]
    if (!entry || entry.link) continue
    for (const name of dependencyNames(entry)) {
      const target = resolvePath(packages, path, name)
      if (target !== undefined) queue.push(target)
    }
  }
  return seen
}

function crossesBreakingBoundary(from, to) {
  const fromParts = parseVersion(from)
  const toParts = parseVersion(to)
  return Boolean(
    fromParts &&
      toParts &&
      !sameKey(breakingKey(fromParts), breakingKey(toParts)),
  )
}

function sameCopy(path, before, after) {
  return (
    realName(path, before) === realName(path, after) &&
    before.version === after.version &&
    before.resolved === after.resolved &&
    before.integrity === after.integrity
  )
}

// Walks both graphs together from the queued [base path, head path] pairs,
// following only dependency edges present on both sides, and records each
// edge whose resolved version crossed a breaking boundary.
function walk(base, head, queue, state) {
  while (queue.length > 0) {
    const [basePath, headPath] = queue.shift()
    const pair = `${basePath}\0${headPath}`
    if (state.seen.has(pair)) continue
    state.seen.add(pair)
    state.pairedBase.add(basePath)
    state.pairedHead.add(headPath)

    const baseEntry = base[basePath]
    const headEntry = head[headPath]
    if (!baseEntry || !headEntry || baseEntry.link || headEntry.link) continue
    const baseNames = dependencyNames(baseEntry)
    for (const name of dependencyNames(headEntry)) {
      if (!baseNames.has(name)) continue
      const fromPath = resolvePath(base, basePath, name)
      const toPath = resolvePath(head, headPath, name)
      if (fromPath === undefined || toPath === undefined) continue
      const from = base[fromPath]
      const to = head[toPath]
      // Workspace links point at workspaces, which are starting points.
      if (from.link || to.link) continue
      // An alias now pointing at another package is a replacement, not an update.
      if (realName(fromPath, from) !== realName(toPath, to)) continue
      if (crossesBreakingBoundary(from.version, to.version)) {
        state.majorUpdates.push({
          dependent: dependentLabel(headPath, headEntry),
          name,
          from: from.version,
          to: to.version,
        })
      }
      queue.push([fromPath, toPath])
    }
  }
}

function findMajorUpdates(base, head) {
  const state = {
    majorUpdates: [],
    seen: new Set(),
    pairedBase: new Set(),
    pairedHead: new Set(),
  }
  const starts = startingPairs(base, head)
  walk(
    base,
    head,
    starts.map((pair) => [...pair]),
    state,
  )

  // Then installed packages the walk did not match on either side, because
  // the route to them changed (an intermediate dependency was replaced), but
  // that are the very same copy on both sides: same path, package, version
  // and source. A copy that changed at a path the walk did not match may be
  // another copy re-hoisted there, so it is not compared.
  const baseReachable = reachable(
    base,
    starts.map(([b]) => b),
  )
  const headReachable = reachable(
    head,
    starts.map(([, h]) => h),
  )
  const kept = []
  for (const path of headReachable) {
    if (!path.includes('node_modules/') || !baseReachable.has(path)) continue
    if (state.pairedBase.has(path) || state.pairedHead.has(path)) continue
    const before = base[path]
    const after = head[path]
    if (!before || !after || before.link || after.link) continue
    if (sameCopy(path, before, after)) kept.push([path, path])
  }
  walk(base, head, kept, state)

  return state.majorUpdates.sort(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      a.dependent.localeCompare(b.dependent) ||
      a.to.localeCompare(b.to),
  )
}

// Installed third-party packages only: workspace folders and their links are
// versioned by the release process, not by dependency updates. A package
// counts as changed when its version, source or integrity changed.
function countChangedPackages(base, head) {
  const installed = (packages) => {
    const result = new Map()
    for (const [path, entry] of Object.entries(packages)) {
      if (path.includes('node_modules/') && entry && !entry.link) {
        result.set(
          path,
          JSON.stringify([entry.version, entry.resolved, entry.integrity]),
        )
      }
    }
    return result
  }
  const before = installed(base)
  const after = installed(head)
  let changed = 0
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(path) !== after.get(path)) changed += 1
  }
  return changed
}

function analyzeLockfiles(baseLock, headLock) {
  const base = packagesOf(baseLock, 'base lockfile')
  const head = packagesOf(headLock, 'head lockfile')
  const majorUpdates = findMajorUpdates(base, head)
  return {
    changedPackages: countChangedPackages(base, head),
    hasMajorUpdates: majorUpdates.length > 0,
    majorUpdates,
  }
}

function readLockfile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function main(argv) {
  const args = argv.slice(2)
  const outputIndex = args.indexOf('--github-output')
  let outputFile
  if (outputIndex !== -1) {
    outputFile = args[outputIndex + 1]
    if (!outputFile) throw new Error('--github-output needs a file path')
    args.splice(outputIndex, 2)
  }
  if (args.length !== 2) {
    throw new Error(
      'usage: analyze-lockfile-changes.cjs <base-lock> <head-lock> [--github-output <file>]',
    )
  }

  const result = analyzeLockfiles(readLockfile(args[0]), readLockfile(args[1]))
  const lines = [
    `changed_packages=${result.changedPackages}`,
    `has_major_updates=${result.hasMajorUpdates}`,
  ]
  if (outputFile) fs.appendFileSync(outputFile, `${lines.join('\n')}\n`)

  console.log(`Changed packages: ${result.changedPackages}`)
  for (const update of result.majorUpdates) {
    console.log(
      `Major update: ${update.name} ${update.from} -> ${update.to} (required by ${update.dependent})`,
    )
  }
  if (result.hasMajorUpdates) {
    const names = new Set(result.majorUpdates.map((update) => update.name))
    console.log(
      `::warning::Major version updates detected (${names.size}). Extra caution advised.`,
    )
  }
  return result
}

if (require.main === module) {
  try {
    main(process.argv)
  } catch (error) {
    console.error(`analyze-lockfile-changes: ${error.message}`)
    process.exitCode = 1
  }
}

module.exports = {
  analyzeLockfiles,
  breakingKey,
  parseVersion,
  resolveDependency,
  main,
}
