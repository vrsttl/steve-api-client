/** The spec-drift classifier: which live files changed, what oasdiff says the changes are, and the PR summary. */

import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import {
  categorize,
  changedFiles,
  main,
  newChangelogEntries,
  renderMarkdown,
  summarize,
} from '../scripts/ci/spec-drift.mjs'
import {
  liveChangelog,
  maxLengthDecreased,
  mixedChanges,
  pinnedChangelog,
  sha256sums,
} from './fixtures/spec-drift.fixture.js'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')

describe('categorize', () => {
  it.each([
    ['api-removed-without-deprecation', 3, 'breaking'],
    ['request-property-max-length-decreased', 2, 'breaking'],
    ['request-parameter-pattern-changed', 2, 'breaking'],
    ['response-property-removed', 2, 'breaking'],
    ['endpoint-added', 1, 'new_endpoint'],
    ['response-optional-property-added', 1, 'new_field'],
    ['new-optional-request-parameter', 1, 'new_field'],
    ['response-property-enum-value-added', 2, 'enum_format'],
    ['response-property-max-length-decreased', 1, 'enum_format'],
    ['response-body-format-changed', 1, 'enum_format'],
    ['api-tag-added', 1, 'new_field'],
    ['api-operation-id-changed', 1, 'other'],
  ])('%s at level %i is %s', (id, level, category) => {
    expect(categorize({ id, level })).toBe(category)
  })

  it('treats a missing level as informational', () => {
    expect(categorize({ id: 'endpoint-added' })).toBe('new_endpoint')
  })
})

describe('changedFiles', () => {
  it('lists the files whose live hash differs from SHA256SUMS', () => {
    expect(changedFiles(sha256sums, { 'openapi.json': 'aaa', 'openapi.sandbox.json': 'xxx', 'changelog.md': 'ccc' })).toEqual([
      'openapi.sandbox.json',
    ])
  })

  it('reports nothing when every hash matches', () => {
    expect(changedFiles(sha256sums, { 'openapi.json': 'aaa', 'openapi.sandbox.json': 'bbb', 'changelog.md': 'ccc' })).toEqual([])
  })

  it('treats a file missing from SHA256SUMS as changed and ignores blank lines', () => {
    expect(changedFiles('aaa  openapi.json\n\n', { 'openapi.json': 'aaa', 'changelog.md': 'ccc' })).toEqual(['changelog.md'])
  })
})

describe('newChangelogEntries', () => {
  it('returns the live sections whose version heading is not pinned yet', () => {
    const entries = newChangelogEntries(pinnedChangelog, liveChangelog)
    expect(entries.map((e) => e.version)).toEqual(['v2.2026-12-16.stable'])
    expect(entries[0].body).toContain('The maximum length of `productTitle` is now 230.')
    expect(entries[0].body).not.toContain('v2.2026-11-26')
  })

  it('returns nothing when the changelogs carry the same versions', () => {
    expect(newChangelogEntries(liveChangelog, liveChangelog)).toEqual([])
  })
})

describe('summarize', () => {
  it('merges the same change from both environments and flags a request-side tightening as breaking', () => {
    const summary = summarize({
      changedFiles: ['openapi.json', 'openapi.sandbox.json', 'changelog.md'],
      oasdiff: { prod: maxLengthDecreased, sandbox: maxLengthDecreased },
      pinnedChangelog,
      liveChangelog,
    })
    expect(summary.drift).toBe(true)
    expect(summary.breaking).toBe(true)
    expect(summary.docsOnly).toBe(false)
    expect(summary.counts).toEqual({ breaking: 1, new_endpoint: 0, new_field: 0, enum_format: 1, other: 0 })
    expect(summary.changes.map((c) => c.env)).toEqual(['both', 'both'])
    expect(summary.endpoints).toEqual({ added: [], changed: ['GET /product-draft/{productDraftId}', 'POST /product-draft'] })
    expect(summary.changelog.map((e) => e.version)).toEqual(['v2.2026-12-16.stable'])
  })

  it('keeps the higher severity when both environments report the same change', () => {
    const info = [{ ...maxLengthDecreased[1] }]
    const err = [{ ...maxLengthDecreased[1], level: 3 }]
    for (const [prod, sandbox] of [
      [info, err],
      [err, info],
    ]) {
      const summary = summarize({ changedFiles: ['openapi.json'], oasdiff: { prod, sandbox }, pinnedChangelog, liveChangelog: pinnedChangelog })
      expect(summary.changes).toHaveLength(1)
      expect(summary.changes[0]).toMatchObject({ env: 'both', level: 3, category: 'breaking' })
      expect(summary.breaking).toBe(true)
    }
  })

  it('keeps environment-specific changes apart and lists new endpoints separately', () => {
    const summary = summarize({
      changedFiles: ['openapi.json'],
      oasdiff: { prod: mixedChanges, sandbox: [] },
      pinnedChangelog: liveChangelog,
      liveChangelog,
    })
    expect(summary.counts).toEqual({ breaking: 2, new_endpoint: 1, new_field: 3, enum_format: 1, other: 0 })
    expect(new Set(summary.changes.map((c) => c.env))).toEqual(new Set(['prod']))
    expect(summary.endpoints.added).toEqual(['GET /widget'])
    expect(summary.endpoints.changed).toEqual([
      'DELETE /thing/{id}',
      'GET /delivery',
      'GET /order',
      'GET /order/{orderNumber}',
    ])
  })

  it('calls a drift without any oasdiff change docs-only', () => {
    const summary = summarize({ changedFiles: ['changelog.md'], oasdiff: { prod: [], sandbox: [] }, pinnedChangelog, liveChangelog })
    expect(summary).toMatchObject({ drift: true, breaking: false, docsOnly: true })
  })

  it('reports no drift when no file changed', () => {
    const summary = summarize({ changedFiles: [], oasdiff: { prod: [], sandbox: [] }, pinnedChangelog, liveChangelog: pinnedChangelog })
    expect(summary).toMatchObject({ drift: false, breaking: false, docsOnly: false, changelog: [] })
  })
})

describe('renderMarkdown', () => {
  const summary = summarize({
    changedFiles: ['openapi.json', 'changelog.md'],
    oasdiff: { prod: mixedChanges, sandbox: [] },
    pinnedChangelog,
    liveChangelog,
  })
  const md = renderMarkdown(summary)

  it('shows the classification, the endpoints and the new changelog entries', () => {
    expect(md).toContain('| Breaking | 2 |')
    expect(md).toContain('| New endpoint | 1 |')
    expect(md).toContain('`GET /widget`')
    expect(md).toContain('v2.2026-12-16.stable')
  })

  it('fences untrusted spec text so it cannot break out of its block or mention anyone', () => {
    const fenced = md.slice(md.indexOf('~~~~text'))
    expect(fenced).not.toContain('```')
    expect(md).not.toMatch(/(^|\s)@\w/)
  })

  it('neutralises @mentions in change texts', () => {
    const out = renderMarkdown(
      summarize({
        changedFiles: ['openapi.json'],
        oasdiff: { prod: [{ id: 'api-tag-added', level: 1, operation: 'GET', path: '/x', text: 'ping @someone' }], sandbox: [] },
        pinnedChangelog,
        liveChangelog: pinnedChangelog,
      }),
    )
    expect(out).not.toContain('@someone')
    expect(out).toContain('@​someone')
  })

  it('keeps backticks and HTML in endpoints and change texts from altering the markdown', () => {
    const out = renderMarkdown(
      summarize({
        changedFiles: ['openapi.json'],
        oasdiff: {
          prod: [{ id: 'endpoint-added', level: 1, operation: 'GET', path: '/x`<!--', text: 'closes </details> early' }],
          sandbox: [],
        },
        pinnedChangelog,
        liveChangelog: pinnedChangelog,
      }),
    )
    const outside = out.slice(0, out.includes('~~~~text') ? out.indexOf('~~~~text') : undefined)
    expect(outside).not.toContain('/x`')
    expect(outside).not.toContain('<!--')
    expect(outside.match(/<\/details>/g)?.length).toBe(1)
    expect(outside).toContain("`GET /x'<!--`".replace('<!--', '&lt;!--'))
  })

  it('says docs-only when the API did not change', () => {
    const docs = renderMarkdown(summarize({ changedFiles: ['changelog.md'], oasdiff: { prod: [], sandbox: [] }, pinnedChangelog, liveChangelog }))
    expect(docs).toContain('Docs-only')
  })
})

describe('main', () => {
  function io(files: Record<string, string>, bytes: Record<string, Buffer> = {}) {
    const written: Record<string, string> = {}
    const out: string[] = []
    return {
      written,
      out,
      io: {
        readFile: (p: string) => {
          if (!(p in files)) throw new Error(`ENOENT ${p}`)
          return files[p]
        },
        readBytes: (p: string) => {
          if (p in bytes) return bytes[p]
          if (!(p in files)) throw new Error(`ENOENT ${p}`)
          return Buffer.from(files[p])
        },
        exists: (p: string) => p in files,
        writeFile: (p: string, text: string) => {
          written[p] = text
        },
        stdout: (line: string) => out.push(line),
        stderr: () => undefined,
      },
    }
  }
  const spec = '{"openapi":"3.0.0","paths":{}}'

  it('writes the JSON summary and markdown and prints the step outputs', () => {
    const run = io({
      'pin/SHA256SUMS': `${sha(spec)}  openapi.json\n${sha(spec)}  openapi.sandbox.json\n${sha(pinnedChangelog)}  changelog.md\n`,
      'pin/changelog.md': pinnedChangelog,
      'live/openapi.json': spec,
      'live/openapi.sandbox.json': spec,
      'live/changelog.md': liveChangelog,
      'prod.json': JSON.stringify(maxLengthDecreased),
    })
    const code = main(
      ['--spec-dir', 'pin', '--live-dir', 'live', '--oasdiff-prod', 'prod.json', '--oasdiff-sandbox', 'none.json', '--json', 's.json', '--markdown', 's.md'],
      run.io,
    )
    expect(code).toBe(0)
    expect(JSON.parse(run.written['s.json'])).toMatchObject({ drift: true, breaking: true, changedFiles: ['changelog.md'] })
    expect(run.written['s.md']).toContain('Breaking')
    expect(run.out).toEqual(['drift=true', 'breaking=true', 'docs_only=false'])
  })

  it('prints drift=false and writes nothing else when the live files match', () => {
    const run = io({
      'pin/SHA256SUMS': `${sha(spec)}  openapi.json\n${sha(spec)}  openapi.sandbox.json\n${sha(pinnedChangelog)}  changelog.md\n`,
      'pin/changelog.md': pinnedChangelog,
      'live/openapi.json': spec,
      'live/openapi.sandbox.json': spec,
      'live/changelog.md': pinnedChangelog,
    })
    expect(main(['--spec-dir', 'pin', '--live-dir', 'live', '--json', 's.json'], run.io)).toBe(0)
    expect(run.out).toEqual(['drift=false', 'breaking=false', 'docs_only=false'])
    expect(JSON.parse(run.written['s.json']).drift).toBe(false)
  })

  it('hashes the downloaded bytes, so a non-UTF-8 byte does not fake a drift', () => {
    const raw = Buffer.concat([Buffer.from(pinnedChangelog), Buffer.from([0xff])])
    const run = io(
      {
        'pin/SHA256SUMS': `${sha(spec)}  openapi.json\n${sha(spec)}  openapi.sandbox.json\n${createHash('sha256').update(raw).digest('hex')}  changelog.md\n`,
        'pin/changelog.md': pinnedChangelog,
        'live/openapi.json': spec,
        'live/openapi.sandbox.json': spec,
        'live/changelog.md': raw.toString('utf8'),
      },
      { 'live/changelog.md': raw },
    )
    expect(main(['--spec-dir', 'pin', '--live-dir', 'live'], run.io)).toBe(0)
    expect(run.out[0]).toBe('drift=false')
  })

  it('treats an empty or null oasdiff report as no API change (docs-only)', () => {
    for (const report of ['', '  \n', 'null']) {
      const run = io({
        'pin/SHA256SUMS': `${sha(spec)}  openapi.json\n${sha(spec)}  openapi.sandbox.json\n${sha(pinnedChangelog)}  changelog.md\n`,
        'pin/changelog.md': pinnedChangelog,
        'live/openapi.json': spec,
        'live/openapi.sandbox.json': spec,
        'live/changelog.md': liveChangelog,
        'prod.json': report,
      })
      expect(main(['--spec-dir', 'pin', '--live-dir', 'live', '--oasdiff-prod', 'prod.json'], run.io)).toBe(0)
      expect(run.out).toEqual(['drift=true', 'breaking=false', 'docs_only=true'])
    }
  })

  it('rejects a live changelog with no version entry (a maintenance page or an empty body)', () => {
    for (const changelog of ['', '<html>maintenance</html>']) {
      const run = io({
        'pin/SHA256SUMS': '',
        'pin/changelog.md': pinnedChangelog,
        'live/openapi.json': spec,
        'live/openapi.sandbox.json': spec,
        'live/changelog.md': changelog,
      })
      expect(() => main(['--spec-dir', 'pin', '--live-dir', 'live'], run.io)).toThrow(/changelog\.md has no "## \[version\]" entry/)
    }
  })

  it('rejects a live spec that is not an OpenAPI document', () => {
    const run = io({
      'pin/SHA256SUMS': '',
      'pin/changelog.md': '',
      'live/openapi.json': '<html>maintenance</html>',
      'live/openapi.sandbox.json': spec,
      'live/changelog.md': '',
    })
    expect(() => main(['--spec-dir', 'pin', '--live-dir', 'live'], run.io)).toThrow(/openapi\.json is not an OpenAPI document/)
  })

  it('rejects unknown arguments and a missing directory', () => {
    const run = io({})
    expect(() => main(['--nope', 'x'], run.io)).toThrow(/unknown argument --nope/)
    expect(() => main(['--live-dir', 'live'], run.io)).toThrow(/--spec-dir and --live-dir are required/)
    expect(() => main(['--spec-dir', 'pin', '--live-dir', 'live', '--markdown'], run.io)).toThrow(/--markdown needs a value/)
    expect(() => main(['--spec-dir', 'pin', '--live-dir', 'live', '--json', '--markdown', 'x'], run.io)).toThrow(/--json needs a value/)
  })
})
