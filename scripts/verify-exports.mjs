#!/usr/bin/env node
// Verify that every entry declared in package.json#exports has a real file in dist/.
// Run after `pnpm build`; fails the publish if entries are missing.
// Condition entries may nest (e.g. "import": { "types": ..., "default": ... }),
// so each subpath's conditions are walked recursively rather than assuming one
// level; the string shorthand ("./package.json": "./package.json") is a leaf.

import { access, readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'))

const failures = []
let entryCount = 0

async function walk(subpath, node, trail) {
  if (typeof node === 'string') {
    entryCount += 1
    try {
      await access(resolve(root, node))
    } catch {
      failures.push(`${[subpath, ...trail].join(' → ')} → ${node} (missing)`)
    }
    return
  }
  if (!node || typeof node !== 'object') {
    failures.push(`${[subpath, ...trail].join(' → ')}: unsupported exports value (${typeof node})`)
    return
  }
  for (const [condition, value] of Object.entries(node)) {
    await walk(subpath, value, [...trail, condition])
  }
}

for (const [subpath, conditions] of Object.entries(pkg.exports)) {
  await walk(subpath, conditions, [])
}

if (failures.length > 0) {
  console.error('verify-exports: missing files declared in package.json#exports:')
  for (const f of failures) console.error(`  - ${f}`)
  process.exit(1)
}

// Check the symbols editors see after tsup bundles each root declaration.
for (const { types } of [pkg.exports['.'].import, pkg.exports['.'].require]) {
  const file = resolve(root, types)
  const program = ts.createProgram([file], { noLib: true, types: [] })
  const checker = program.getTypeChecker()
  const rootSymbol = checker.getSymbolAtLocation(program.getSourceFile(file))
  const exports = checker.getExportsOfModule(rootSymbol)
  if (exports.some((symbol) => symbol.name === 'destroyWorld')) throw new Error(`${types}: destroyWorld was removed in 1.0`)
  const entry = exports.find((symbol) => symbol.name === 'disposeWorld')
  if (!entry) throw new Error(`${types}: missing disposeWorld`)
  const symbol = entry.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(entry) : entry
  if ([entry, symbol].some((s) => s.getJsDocTags(checker).some((t) => t.name === 'deprecated')))
    throw new Error(`${types}: disposeWorld is marked @deprecated`)
}

console.log(
  `verify-exports: all ${entryCount} condition entries across ${Object.keys(pkg.exports).length} subpaths resolved.`,
)
