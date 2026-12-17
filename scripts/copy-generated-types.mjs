#!/usr/bin/env node
// tsc does not emit .d.ts inputs, so the generated schema declarations are
// copied next to the compiled output that imports them.
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
mkdirSync(join(root, 'dist', 'generated'), { recursive: true })
for (const file of ['schema.d.ts', 'schema.sandbox.d.ts']) {
  copyFileSync(join(root, 'src', 'generated', file), join(root, 'dist', 'generated', file))
}
