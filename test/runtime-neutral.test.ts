/**
 * src/ must run unchanged in Cloudflare Workers and Node 22: fetch, Request,
 * Response, URL, AbortController, crypto and timers only. This guard fails on
 * any Node built-in import (with or without the `node:` prefix) and on
 * Node-only globals.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { join, relative } from 'node:path'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const srcDir = join(import.meta.dirname, '..', 'src')
const BUILTINS = new Set(builtinModules.flatMap((m) => [m, m.split('/')[0]]))
const NODE_GLOBALS = new Set(['process', 'Buffer', '__dirname', '__filename', 'require'])

/** A string literal, a no-substitution template, or a `+` chain of them (`'node:' + 'fs'`). */
function moduleSpecifier(node: ts.Node | undefined): string | undefined {
  if (!node) return undefined
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isParenthesizedExpression(node)) return moduleSpecifier(node.expression)
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = moduleSpecifier(node.left)
    const right = moduleSpecifier(node.right)
    return left !== undefined && right !== undefined ? left + right : undefined
  }
  return undefined
}

function isGlobalThis(node: ts.Expression): boolean {
  let inner = node
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression
  return ts.isIdentifier(inner) && inner.text === 'globalThis'
}

/** True when `node` names something (a property, key or declaration) instead of reading a variable. */
function isNameOnly(node: ts.Identifier): boolean {
  const parent = node.parent
  if (ts.isShorthandPropertyAssignment(parent)) return false
  if (ts.isQualifiedName(parent)) return parent.right === node
  // Property accesses, object keys, signatures and declarations all keep their name in `name`.
  return (parent as { name?: ts.Node }).name === node
}

/** A Node global read as `globalThis.X` or `globalThis['X']`. */
function globalThisRead(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node) && isGlobalThis(node.expression)) return node.name.text
  if (ts.isElementAccessExpression(node) && isGlobalThis(node.expression)) {
    return moduleSpecifier(node.argumentExpression)
  }
  return undefined
}

/**
 * Node built-in imports and Node-only globals, read from the TypeScript AST:
 * strings, comments, regex literals and type-only imports cannot fool it.
 */
function nodeOnlyUsages(source: string): string[] {
  const file = ts.createSourceFile('guard.ts', source, ts.ScriptTarget.Latest, true)
  const hits: string[] = []
  const checkSpecifier = (spec: string | undefined) => {
    if (spec !== undefined && (spec.startsWith('node:') || BUILTINS.has(spec))) hits.push(`import ${spec}`)
  }
  const visit = (node: ts.Node): void => {
    // Type syntax is erased: `typeof process.env` in a type reads nothing at runtime.
    if (ts.isTypeQueryNode(node) || ts.isTypeReferenceNode(node) || ts.isTypeAliasDeclaration(node)) return
    if (ts.isInterfaceDeclaration(node)) return
    if (ts.isImportDeclaration(node)) {
      if (!node.importClause?.isTypeOnly) checkSpecifier(moduleSpecifier(node.moduleSpecifier))
    } else if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly) checkSpecifier(moduleSpecifier(node.moduleSpecifier))
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      if (!node.isTypeOnly) checkSpecifier(moduleSpecifier(node.moduleReference.expression))
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')) {
        checkSpecifier(moduleSpecifier(node.arguments[0]))
      }
    } else if (ts.isIdentifier(node) && NODE_GLOBALS.has(node.text) && !isNameOnly(node)) {
      hits.push(`global ${node.text}`)
    }
    const viaGlobalThis = globalThisRead(node)
    if (viaGlobalThis !== undefined && NODE_GLOBALS.has(viaGlobalThis)) hits.push(`global ${viaGlobalThis}`)
    ts.forEachChild(node, visit)
  }
  visit(file)
  return hits
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return entry.name.endsWith('.ts') ? [full] : []
  })
}

describe('runtime-neutral src/', () => {
  it('the scanner catches node: imports, bare built-ins, require and Node globals', () => {
    expect(nodeOnlyUsages("import { readFileSync } from 'node:fs'")).toEqual(['import node:fs'])
    expect(nodeOnlyUsages('import path from "path"')).toEqual(['import path'])
    expect(nodeOnlyUsages("const c = await import('crypto')")).toEqual(['import crypto'])
    expect(nodeOnlyUsages("import 'node:process'")).toEqual(['import node:process'])
    expect(nodeOnlyUsages("import'node:fs'")).toEqual(['import node:fs'])
    expect(nodeOnlyUsages("const x = require('fs/promises')")).toEqual(['import fs/promises', 'global require'])
    expect(nodeOnlyUsages('const env = process.env.X')).toEqual(['global process'])
    expect(nodeOnlyUsages('Buffer.from("x")')).toEqual(['global Buffer'])
    expect(nodeOnlyUsages('const fs = await import(`node:fs`)')).toEqual(['import node:fs'])
    expect(nodeOnlyUsages('const { env } = process')).toEqual(['global process'])
    expect(nodeOnlyUsages("const e = process['env']")).toEqual(['global process'])
  })

  it('the scanner ignores property names and strings that merely say "process"', () => {
    expect(nodeOnlyUsages("const step = state.process\nconst label = 'process'\nconst o = { process: 1 }")).toEqual(
      [],
    )
  })

  it('the scanner reads syntax, not text: delimiters and import text in strings, template expressions', () => {
    expect(nodeOnlyUsages("const open = '/*'\nimport fs from 'node:fs'\nconst close = '*/'")).toEqual([
      'import node:fs',
    ])
    expect(nodeOnlyUsages('const label = `${process.env.X}`')).toEqual(['global process'])
    expect(nodeOnlyUsages('const label = `a ${`b ${Buffer.from("x")}`} c`')).toEqual(['global Buffer'])
    expect(nodeOnlyUsages(`const message = "Cannot import 'node:fs' in Workers"`)).toEqual([])
    expect(nodeOnlyUsages("const re = /['\"`]|\\/\\//g\nconst x = require('fs')")).toEqual([
      'import fs',
      'global require',
    ])
  })

  it('the scanner tells regex from division, decodes specifiers and skips type-only imports', () => {
    expect(nodeOnlyUsages('function f() {\n  return /process/\n}')).toEqual([])
    expect(nodeOnlyUsages('let n = 1\nconst x = n++ / Number(process.env.X)')).toEqual(['global process'])
    expect(nodeOnlyUsages("import fs from 'node\\x3afs'")).toEqual(['import node:fs'])
    expect(nodeOnlyUsages("export type { Stats } from 'node:fs'")).toEqual([])
    expect(nodeOnlyUsages("import type { Stats } from 'node:fs'")).toEqual([])
    expect(nodeOnlyUsages("export * from 'node:fs'")).toEqual(['import node:fs'])
    expect(nodeOnlyUsages("export * as fs from 'node:fs'")).toEqual(['import node:fs'])
    expect(nodeOnlyUsages("import fs = require('node:fs')")).toEqual(['import node:fs'])
  })

  it('the scanner resolves constant concatenations and skips erased type syntax', () => {
    expect(nodeOnlyUsages("const fs = await import('node:' + 'fs')")).toEqual(['import node:fs'])
    expect(nodeOnlyUsages('const m = await import(name)')).toEqual([])
    expect(nodeOnlyUsages('type Environment = typeof process.env')).toEqual([])
    expect(nodeOnlyUsages('let b: Buffer | undefined')).toEqual([])
    expect(nodeOnlyUsages('const kind = typeof process')).toEqual(['global process'])
  })

  it('the scanner catches Node globals read through globalThis', () => {
    expect(nodeOnlyUsages('const env = (globalThis).process.env')).toEqual(['global process'])
    expect(nodeOnlyUsages("const B = (globalThis)['Buffer']")).toEqual(['global Buffer'])
    expect(nodeOnlyUsages('const env = globalThis.process.env')).toEqual(['global process'])
    expect(nodeOnlyUsages("const B = globalThis['Buffer']")).toEqual(['global Buffer'])
    expect(nodeOnlyUsages('const s = state.process')).toEqual([])
  })

  it('the scanner ignores comments and relative or package imports', () => {
    expect(nodeOnlyUsages("// import fs from 'node:fs'\n/* process.env */\nimport x from './fs.js'")).toEqual([])
    expect(nodeOnlyUsages("import createClient from 'openapi-fetch'")).toEqual([])
  })

  it('no file in src/ uses a Node built-in', () => {
    const files = sourceFiles(srcDir)
    expect(files.length).toBeGreaterThan(5)
    const offenders = files
      .map((file) => ({ file: relative(srcDir, file), hits: nodeOnlyUsages(readFileSync(file, 'utf8')) }))
      .filter((f) => f.hits.length > 0)
    expect(offenders).toEqual([])
  })
})
