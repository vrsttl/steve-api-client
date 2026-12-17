/**
 * Contract: every operation in the pinned specs is reachable through the typed
 * client. The compile-level half lives in test/contract/operations.generated.ts
 * (written by `pnpm gen`, checked by `pnpm typecheck`): one typed call per
 * operation, plus a ts-expect-error for each sandbox-only operation on the prod
 * client. This suite proves that file and the runtime operation table cover the
 * specs exactly.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { STEVE_OPERATIONS } from '../src/generated/operations.js'
import { reachEveryOperation } from './contract/operations.generated.js'

const root = join(import.meta.dirname, '..')
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']

function specOperations(file: string): Array<{ key: string; operationId: string }> {
  const spec = JSON.parse(readFileSync(join(root, 'spec', file), 'utf8')) as {
    paths: Record<string, Record<string, { operationId: string }>>
  }
  return Object.entries(spec.paths).flatMap(([path, item]) =>
    METHODS.filter((m) => item[m]).map((m) => ({ key: `${m.toUpperCase()} ${path}`, operationId: item[m].operationId })),
  )
}

const prod = specOperations('openapi.json')
const sandbox = specOperations('openapi.sandbox.json')
const generated = readFileSync(join(root, 'test', 'contract', 'operations.generated.ts'), 'utf8')

function callsFor(client: 'prod' | 'sandbox'): string[] {
  const re = new RegExp(`^\\s*await ${client}\\.(\\w+)\\('([^']+)'`, 'gm')
  return [...generated.matchAll(re)].map((m) => `${m[1]} ${m[2]}`).sort()
}

describe('spec contract', () => {
  it('pins the expected spec sizes (prod 70 operations, sandbox 71)', () => {
    expect(prod).toHaveLength(70)
    expect(sandbox).toHaveLength(71)
  })

  it('the typed prod client calls every prod operation', () => {
    expect(callsFor('prod')).toEqual(prod.map((o) => o.key).sort())
  })

  it('the typed sandbox client calls every sandbox operation', () => {
    expect(callsFor('sandbox')).toEqual(sandbox.map((o) => o.key).sort())
  })

  it('sandbox-only operations are asserted unreachable on the prod client', () => {
    const prodKeys = new Set(prod.map((o) => o.key))
    const sandboxOnly = sandbox.filter((o) => !prodKeys.has(o.key))
    expect(sandboxOnly.map((o) => o.key)).toEqual(['POST /product/{productNumber}/stock/add'])
    for (const op of sandboxOnly) {
      const [method, path] = op.key.split(' ')
      expect(generated).toContain(`// @ts-expect-error sandbox-only\n    await prodOnlyCheck.${method}('${path}'`)
    }
  })

  it('the runtime operation table matches the specs', () => {
    const fromSpecs = new Map([...prod, ...sandbox].map((o) => [o.key, o.operationId]))
    expect(new Map(STEVE_OPERATIONS.map((o) => [`${o.method} ${o.path}`, o.operationId]))).toEqual(fromSpecs)
  })

  it('exports the reachability function (type-checked, never executed)', () => {
    expect(typeof reachEveryOperation).toBe('function')
  })
})
