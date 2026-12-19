/**
 * claude-usage.sh writes each Claude run's turns and cost to the job summary, so usage is
 * visible per job.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  executionMaxTurnsNdjson,
  executionNoResult,
  executionOddValues,
  executionSuccess,
  executionSuccessWithError,
} from './fixtures/claude-usage.fixture.js'

const scripts = join(import.meta.dirname, '..', '.github', 'scripts')

function sh(script: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('bash', [join(scripts, script), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } })
  return { status: r.status, out: r.stdout + r.stderr }
}

describe('claude-usage.sh', () => {
  function usage(content: string | undefined, env: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'usage-'))
    const file = join(dir, 'execution.json')
    if (content !== undefined) writeFileSync(file, content)
    const summary = join(dir, 'summary.md')
    writeFileSync(summary, '')
    const r = sh('claude-usage.sh', [file], { GITHUB_STEP_SUMMARY: summary, ...env })
    return { ...r, summary: readFileSync(summary, 'utf8') }
  }

  it('writes the turns and the cost of a finished run to the job summary', () => {
    const r = usage(executionSuccess, { LABEL: 'bump' })
    expect(r.status).toBe(0)
    expect(r.summary).toBe(
      '### Claude usage: bump\n\n| Turns | Cost (USD) | Result |\n| --- | --- | --- |\n| 7 | 0.1235 | success |\n',
    )
    expect(r.out).toContain('output: turns=7')
    expect(r.out).toContain('output: cost_usd=0.1235')
  })

  it('reads NDJSON too and shows a run stopped at its turn limit', () => {
    const r = usage(executionMaxTurnsNdjson)
    expect(r.status).toBe(0)
    expect(r.summary).toContain('### Claude usage: Claude\n')
    expect(r.summary).toContain('| 12 | 0.4000 | error_max_turns |')
  })

  it('shows a run flagged is_error as an error even when its subtype says success', () => {
    const r = usage(executionSuccessWithError)
    expect(r.status).toBe(0)
    expect(r.summary).toContain('| 3 | 0.0500 | error |')
  })

  it('never fails the job: a missing file, no result message or malformed JSON is reported as such', () => {
    for (const content of [undefined, executionNoResult, '{not json']) {
      const r = usage(content)
      expect(r.status).toBe(0)
      expect(r.summary).toContain('No result message (Claude did not finish or wrote no log).')
      expect(r.out).toContain('output: turns=')
    }
  })

  it('prints only numbers and a plain result word, whatever the log holds', () => {
    const r = usage(executionOddValues)
    expect(r.summary).toContain('| n/a | n/a | unknown |')
  })

  it('prints to stdout when there is no job summary, and needs a file argument', () => {
    const dir = mkdtempSync(join(tmpdir(), 'usage-'))
    const file = join(dir, 'execution.json')
    writeFileSync(file, executionSuccess)
    const r = sh('claude-usage.sh', [file])
    expect(r.status).toBe(0)
    expect(r.out).toContain('| 7 | 0.1235 | success |')
    expect(sh('claude-usage.sh', []).status).toBe(2)
  })
})
