#!/usr/bin/env node
// Spec-drift classifier for .github/workflows/spec-drift.yml (no AI, no network).
//
//   node scripts/ci/spec-drift.mjs --spec-dir spec --live-dir <dir>
//     [--oasdiff-prod <file>] [--oasdiff-sandbox <file>] [--json <out>] [--markdown <out>]
//
// Compares the live openapi.json, openapi.sandbox.json and changelog.md in --live-dir with
// spec/SHA256SUMS, sorts the `oasdiff changelog -f json` entries into breaking / new endpoint /
// new field / enum or format / other, and lists the new changelog entries. Prints the step
// outputs drift=, breaking= and docs_only= (one per line) for $GITHUB_OUTPUT.
//
// Everything that comes from the live spec is untrusted text: changelog bodies are fenced, table
// cells and code spans get no backtick and no raw HTML, and @mentions are neutralised, so it can
// neither break out of its block nor ping anyone.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const SPEC_FILES = ['openapi.json', 'openapi.sandbox.json', 'changelog.md']

const CATEGORY_LABELS = {
  breaking: 'Breaking',
  new_endpoint: 'New endpoint',
  new_field: 'New field',
  enum_format: 'Enum or format',
  other: 'Other',
}

/**
 * oasdiff levels: 3 = ERR (breaking), 2 = WARN, 1 = INFO. A WARN on the request side (a
 * tightened constraint, a changed pattern) or any removal also breaks a client that sends
 * requests, so it counts as breaking here.
 */
export function categorize(change) {
  const id = change.id
  const level = change.level ?? 1
  if (level >= 3) return 'breaking'
  if (level === 2 && (id.startsWith('request-') || id.includes('-removed'))) return 'breaking'
  if (id === 'endpoint-added') return 'new_endpoint'
  if (/enum|format|pattern|max-length|min-length|max-items|min-items|-max-|-min-/.test(id)) return 'enum_format'
  if (id.startsWith('new-') || id.includes('added')) return 'new_field'
  return 'other'
}

/** Names (in liveHashes order) whose sha256 differs from the SHA256SUMS line, or has none. */
export function changedFiles(sha256sums, liveHashes) {
  const pinned = new Map()
  for (const line of sha256sums.split('\n')) {
    const match = /^([0-9a-f]+)\s+\*?(.+)$/.exec(line.trim())
    if (match) pinned.set(match[2], match[1])
  }
  return Object.entries(liveHashes)
    .filter(([name, hash]) => pinned.get(name) !== hash)
    .map(([name]) => name)
}

function sections(changelog) {
  const out = []
  const heading = /^## \[([^\]]+)\][^\n]*$/gm
  const hits = [...changelog.matchAll(heading)]
  hits.forEach((hit, i) => {
    const start = hit.index + hit[0].length
    const end = i + 1 < hits.length ? hits[i + 1].index : changelog.length
    out.push({ version: hit[1], body: changelog.slice(start, end).trim() })
  })
  return out
}

/** Live changelog sections whose `## [version]` heading the pinned changelog does not have. */
export function newChangelogEntries(pinned, live) {
  const known = new Set(sections(pinned).map((s) => s.version))
  return sections(live).filter((s) => !known.has(s.version))
}

function normalise(change, env) {
  return {
    env,
    category: categorize(change),
    id: change.id,
    level: change.level ?? 1,
    method: (change.operation ?? '').toUpperCase(),
    path: change.path ?? '',
    operationId: change.operationId ?? '',
    text: change.text ?? '',
  }
}

const endpoint = (c) => `${c.method} ${c.path}`.trim()
const sortedUnique = (values) => [...new Set(values)].sort()

export function summarize({ changedFiles: files, oasdiff, pinnedChangelog, liveChangelog }) {
  const byKey = new Map()
  for (const env of ['prod', 'sandbox']) {
    for (const raw of oasdiff[env]) {
      const change = normalise(raw, env)
      const key = [change.id, change.method, change.path, change.text].join('\u0000')
      const seen = byKey.get(key)
      if (!seen) {
        byKey.set(key, change)
        continue
      }
      if (seen.env !== env) seen.env = 'both'
      // The same change at a higher level in the other environment decides the category.
      if (change.level > seen.level) {
        seen.level = change.level
        seen.category = change.category
      }
    }
  }
  const changes = [...byKey.values()]
  const counts = { breaking: 0, new_endpoint: 0, new_field: 0, enum_format: 0, other: 0 }
  for (const c of changes) counts[c.category] += 1
  const added = sortedUnique(changes.filter((c) => c.category === 'new_endpoint').map(endpoint))
  const changed = sortedUnique(changes.filter((c) => c.category !== 'new_endpoint').map(endpoint)).filter(
    (e) => !added.includes(e),
  )
  const drift = files.length > 0
  return {
    drift,
    breaking: counts.breaking > 0,
    docsOnly: drift && changes.length === 0,
    changedFiles: [...files],
    counts,
    changes,
    endpoints: { added, changed },
    changelog: newChangelogEntries(pinnedChangelog, liveChangelog),
  }
}

/** Untrusted text: no @mentions, no table breaks, no code fences. */
function inert(text) {
  return String(text).replace(/@(?=\w)/g, '@​')
}

/** For table cells, list code spans and <summary>: no backtick to end a span, no raw HTML. */
function cell(text) {
  return inert(text)
    .replace(/`/g, "'")
    .replace(/</g, '&lt;')
    .replace(/\|/g, '\\|')
    .replace(/\s*\n\s*/g, ' ')
}

function fenceBody(text) {
  return inert(text).replace(/`{3,}/g, "'''").replace(/~{3,}/g, '---')
}

export function renderMarkdown(summary) {
  const lines = ['## Spec drift classification', '', '| Category | Changes |', '|---|---|']
  for (const [key, label] of Object.entries(CATEGORY_LABELS)) lines.push(`| ${label} | ${summary.counts[key]} |`)
  lines.push('', `Changed files: ${summary.changedFiles.map((f) => `\`${f}\``).join(', ') || 'none'}`)
  if (summary.docsOnly) lines.push('', '**Docs-only:** oasdiff found no API change; only text or the changelog moved.')
  if (summary.breaking) lines.push('', '**Breaking:** at least one change can reject a request that worked before.')
  if (summary.endpoints.added.length > 0) {
    lines.push('', '### New endpoints', ...summary.endpoints.added.map((e) => `- \`${cell(e)}\``))
  }
  if (summary.endpoints.changed.length > 0) {
    lines.push('', '### Changed endpoints', ...summary.endpoints.changed.map((e) => `- \`${cell(e)}\``))
  }
  if (summary.changes.length > 0) {
    lines.push('', `<details><summary>oasdiff details (${summary.changes.length})</summary>`, '')
    lines.push('| Env | Category | Level | Endpoint | Change |', '|---|---|---|---|---|')
    for (const c of summary.changes) {
      lines.push(`| ${c.env} | ${CATEGORY_LABELS[c.category]} | ${c.level} | ${cell(endpoint(c))} | ${cell(c.text || c.id)} |`)
    }
    lines.push('', '</details>')
  }
  if (summary.changelog.length > 0) {
    lines.push('', '### New changelog entries', '')
    lines.push(`<details><summary>${summary.changelog.map((e) => cell(e.version)).join(', ')}</summary>`, '')
    lines.push('~~~~text')
    for (const entry of summary.changelog) lines.push(`## [${fenceBody(entry.version)}]`, '', fenceBody(entry.body), '')
    lines.push('~~~~', '', '</details>')
  }
  return `${lines.join('\n')}\n`
}

function parseArgs(argv) {
  const known = new Set(['--spec-dir', '--live-dir', '--oasdiff-prod', '--oasdiff-sandbox', '--json', '--markdown'])
  const args = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (!known.has(argv[i])) throw new Error(`unknown argument ${argv[i]}`)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`${argv[i]} needs a value`)
    args[argv[i].slice(2)] = argv[i + 1]
  }
  if (!args['spec-dir'] || !args['live-dir']) throw new Error('--spec-dir and --live-dir are required')
  return args
}

export function main(argv, io) {
  const args = parseArgs(argv)
  const hashes = {}
  const live = {}
  for (const name of SPEC_FILES) {
    const text = io.readFile(`${args['live-dir']}/${name}`)
    if (name.endsWith('.json')) {
      let doc
      try {
        doc = JSON.parse(text)
      } catch {
        doc = undefined
      }
      if (!doc?.openapi || !doc?.paths) throw new Error(`${name} is not an OpenAPI document`)
    } else if (!/^## \[[^\]]+\]/m.test(text)) {
      // An HTTP 200 maintenance page or an empty body must not count as drift.
      throw new Error(`${name} has no "## [version]" entry`)
    }
    live[name] = text
    hashes[name] = createHash('sha256').update(io.readBytes(`${args['live-dir']}/${name}`)).digest('hex')
  }
  // oasdiff can print nothing or `null` when only descriptions changed.
  const readChanges = (file) => {
    const text = file && io.exists(file) ? io.readFile(file).trim() : ''
    return (text === '' ? null : JSON.parse(text)) ?? []
  }
  const summary = summarize({
    changedFiles: changedFiles(io.readFile(`${args['spec-dir']}/SHA256SUMS`), hashes),
    oasdiff: { prod: readChanges(args['oasdiff-prod']), sandbox: readChanges(args['oasdiff-sandbox']) },
    pinnedChangelog: io.readFile(`${args['spec-dir']}/changelog.md`),
    liveChangelog: live['changelog.md'],
  })
  if (args.json) io.writeFile(args.json, `${JSON.stringify(summary, null, 2)}\n`)
  if (args.markdown) io.writeFile(args.markdown, renderMarkdown(summary))
  io.stdout(`drift=${summary.drift}`)
  io.stdout(`breaking=${summary.breaking}`)
  io.stdout(`docs_only=${summary.docsOnly}`)
  return 0
}

/* c8 ignore start */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2), {
      readFile: (p) => readFileSync(p, 'utf8'),
      readBytes: (p) => readFileSync(p),
      exists: (p) => existsSync(p),
      writeFile: (p, text) => writeFileSync(p, text),
      stdout: (line) => process.stdout.write(`${line}\n`),
      stderr: (line) => process.stderr.write(`${line}\n`),
    })
  } catch (err) {
    process.stderr.write(`spec-drift: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exitCode = 1
  }
}
/* c8 ignore stop */
