const assert = require('node:assert/strict')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { basename, join, resolve } = require('node:path')

const project = resolve(process.argv[2] || '.')
const projectRequire = createRequire(resolve(project, 'package.json'))
const { ESLint } = projectRequire('eslint')

async function main() {
  const fixture = mkdtempSync(join(tmpdir(), 'eslint-glob-check-'))
  try {
    writeFileSync(join(fixture, 'one.js'), '/* lint fixture */\n')
    writeFileSync(join(fixture, 'two.cjs'), '/* lint fixture */\n')
    writeFileSync(join(fixture, 'ignored.txt'), 'not a JavaScript file\n')
    const eslint = new ESLint({ cwd: fixture, useEslintrc: false })
    const results = await eslint.lintFiles(['**/*.{js,cjs}'])
    assert.deepEqual(
      results.map((result) => basename(result.filePath)).sort(),
      ['one.js', 'two.cjs'],
    )
    if (process.argv[3] === 'template') {
      const { Linter } = projectRequire('eslint')
      const linter = new Linter()
      linter.defineParser(
        'typescript',
        projectRequire('@typescript-eslint/parser'),
      )
      linter.defineRule(
        'import/no-duplicates',
        projectRequire('eslint-plugin-import').rules['no-duplicates'],
      )
      const imports = linter.verifyAndFix(
        [
          "import { join } from 'node:path';",
          "import type { ParsedPath } from 'node:path';",
        ].join('\n'),
        {
          parser: 'typescript',
          parserOptions: { sourceType: 'module', ecmaVersion: 2022 },
          rules: {
            'import/no-duplicates': ['error', { 'prefer-inline': true }],
          },
        },
        { filename: join(fixture, 'imports.ts') },
      )
      assert.equal(imports.fixed, true)
      assert.deepEqual(imports.messages, [])
      assert.match(imports.output, /join\s*,\s*type\s+ParsedPath/)
      const invalidRules = new ESLint({
        cwd: fixture,
        useEslintrc: false,
        overrideConfig: { rules: { quotes: ['error', 'invalid-style'] } },
      })
      await assert.rejects(
        invalidRules.lintFiles(['one.js']),
        /Configuration for rule "quotes" is invalid/,
      )
      const { FlatESLint } = projectRequire('eslint/use-at-your-own-risk')
      const flatOptions = { cwd: fixture, overrideConfigFile: true }
      const flatRules = new FlatESLint({
        ...flatOptions,
        overrideConfig: [{ rules: { quotes: ['error', 'single'] } }],
      })
      assert.equal((await flatRules.lintFiles(['one.js']))[0].errorCount, 0)
      const invalidFlatRules = new FlatESLint({
        ...flatOptions,
        overrideConfig: [{ rules: { quotes: ['error', 'invalid-style'] } }],
      })
      await assert.rejects(invalidFlatRules.lintFiles(['one.js']), /quotes/)
      const cliPackageJson = projectRequire.resolve(
        '@mbc-cqrs-serverless/cli/package.json',
      )
      const cliRequire = createRequire(cliPackageJson)
      const consumers = [
        createRequire(projectRequire.resolve('@nestjs/cli/package.json')),
      ]
      // Older CLI releases used rimraf (and through it glob); the
      // template lockfile may still pin one of them.
      if (cliRequire('./package.json').dependencies?.rimraf) {
        consumers.push(createRequire(cliRequire.resolve('rimraf')))
      }
      for (const consumer of consumers) {
        const { globSync } = consumer('glob')
        assert.deepEqual(globSync('**/*.{js,cjs}', { cwd: fixture }).sort(), [
          'one.js',
          'two.cjs',
        ])
      }
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
