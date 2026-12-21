/**
 * The automation workflows: pinned actions, least privilege, no pull_request_target, only
 * sandbox credentials near Claude, and nothing that merges, approves, tags or publishes
 * outside release.yml.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

interface Step {
  name?: string
  if?: string
  uses?: string
  run?: string
  with?: Record<string, unknown>
  env?: Record<string, unknown>
}
interface Job {
  permissions?: unknown
  steps?: Step[]
  if?: string
}
interface Workflow {
  on: Record<string, unknown>
  permissions?: unknown
  jobs: Record<string, Job>
}

const root = join(import.meta.dirname, '..')
const wfDir = join(root, '.github', 'workflows')
const files = readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f))
const raw = (f: string) => readFileSync(join(wfDir, f), 'utf8')
const wf = (f: string) => parse(raw(f)) as Workflow
const action = parse(readFileSync(join(root, '.github', 'actions', 'claude-fix', 'action.yml'), 'utf8')) as {
  inputs: Record<string, { default?: string }>
  runs: { steps: Step[] }
}
const AUTOMATION = ['spec-drift.yml', 'contract.yml', 'review-loop.yml']
const allSteps = (w: Workflow) => Object.values(w.jobs).flatMap((j) => j.steps ?? [])

describe('every workflow', () => {
  it.each(files)('%s pins third-party actions to a full commit SHA', (f) => {
    const uses = allSteps(wf(f)).flatMap((s) => (s.uses && !s.uses.startsWith('./') ? [s.uses] : []))
    for (const ref of uses) expect(ref, `${f}: ${ref}`).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/)
  })

  it.each(files)('%s never uses pull_request_target', (f) => {
    expect(Object.keys(wf(f).on)).not.toContain('pull_request_target')
  })

  it.each(files)('%s never reads production Steve credentials', (f) => {
    expect(raw(f)).not.toMatch(/STEVE_LIVE|STEVE_PROD|prod_client|live_client/i)
  })
})

describe.each(AUTOMATION)('%s', (f) => {
  const w = wf(f)

  it('grants nothing at the top level and declares permissions per job', () => {
    expect(w.permissions).toEqual({})
    for (const [name, job] of Object.entries(w.jobs)) expect(job.permissions, name).toBeTypeOf('object')
  })

  it('never merges, approves, tags, releases or resolves', () => {
    const runs = allSteps(w).map((s) => s.run ?? '').join('\n')
    expect(runs).not.toMatch(/gh pr merge|gh pr review|--approve|git tag|gh release|npm publish|pnpm publish/)
    expect(runs).not.toMatch(/@coderabbitai (resolve|approve)/)
  })

  it('gives Claude only the sandbox credentials and a read-only token', () => {
    for (const step of allSteps(w).filter((s) => s.uses?.endsWith('/actions/claude-fix'))) {
      const secrets = [...JSON.stringify(step.with).matchAll(/secrets\.(\w+)/g)].map((m) => m[1])
      for (const s of secrets) expect(s, step.name).toMatch(/^(CLAUDE_CODE_OAUTH_TOKEN|STEVE_SANDBOX_(CLIENT_ID|CLIENT_SECRET|SHOP_CODE))$/)
      expect(step.with?.github_token, step.name).toBe('${{ github.token }}')
      expect(step.env ?? {}, step.name).toEqual({})
    }
  })

  it('keeps the bot PAT out of every job that runs Claude once Claude starts, and persists no credentials', () => {
    for (const [name, job] of Object.entries(w.jobs)) {
      const steps = job.steps ?? []
      const at = steps.findIndex((s) => s.uses?.endsWith('/actions/claude-fix'))
      if (at < 0) continue
      for (const s of steps.filter((x) => x.uses?.startsWith('actions/checkout@'))) {
        expect(s.with?.['persist-credentials'], name).toBe(false)
      }
      for (const s of steps.slice(at)) expect(JSON.stringify(s), `${name}: ${s.name}`).not.toContain('STEVE_CI_BOT_PAT')
    }
  })
})

const AUTOMATION_FILES = ['spec-drift.yml', 'review-loop.yml']

describe('jobs that run Claude', () => {
  it.each(AUTOMATION_FILES)('%s gives them no OIDC token (claude-fix always gets github_token)', (f) => {
    for (const [name, job] of Object.entries(wf(f).jobs)) {
      if (!(job.steps ?? []).some((x) => x.uses?.endsWith('/actions/claude-fix'))) continue
      expect(JSON.stringify(job.permissions), `${f}: ${name}`).not.toContain('id-token')
    }
  })
})

describe('the claude-fix action', () => {
  const settingsStep = action.runs.steps.find((s) => s.name === 'Choose the permission set') as Step
  const claudeStep = action.runs.steps.find((s) => s.uses?.startsWith('anthropics/claude-code-action@')) as Step

  it('pins the model like the webshop and keeps a tight default turn budget', () => {
    expect(action.inputs.model.default).toBe('claude-opus-5-5')
    expect(action.inputs.max_turns.default).toBe('20')
    expect(claudeStep.with?.claude_args).toBe('--model ${{ inputs.model }} --max-turns ${{ inputs.max_turns }} --setting-sources user')
  })

  it("appends the caller's system prompt and logs every run's turns and cost to the job summary", () => {
    expect(claudeStep.env?.APPEND_SYSTEM_PROMPT).toBe('${{ inputs.system_prompt }}')
    const usage = action.runs.steps.find((s) => s.name === 'Log the Claude usage') as Step
    expect(usage.if).toBe("always() && steps.claude.outcome != 'skipped'")
    expect(usage.run).toBe('bash -c "$(base64 -d <<<"$USAGE_SCRIPT")" claude-usage.sh "$EXECUTION_FILE"')
    expect(usage.env?.EXECUTION_FILE).toBe('${{ steps.claude.outputs.execution_file }}')
    // The logger's text is kept in a step output before Claude starts, so Claude cannot change what runs.
    expect(usage.env?.USAGE_SCRIPT).toBe('${{ steps.usage_script.outputs.b64 }}')
    const keep = action.runs.steps.find((s) => s.name === 'Keep the usage logger') as Step
    expect(keep.run).toContain('base64 -w0 "${GITHUB_ACTION_PATH}/../../scripts/claude-usage.sh"')
    expect(action.runs.steps.indexOf(keep)).toBeLessThan(action.runs.steps.indexOf(claudeStep))
    expect(action.runs.steps.indexOf(usage)).toBeGreaterThan(action.runs.steps.indexOf(claudeStep))
  })

  it('denies pushing, every gh write, tags, publishing, the network and .github edits', () => {
    for (const rule of [
      'Bash(git push*)',
      'Bash(git tag*)',
      'Bash(git config*)',
      'Bash(gh api*)',
      'Bash(gh pr merge*)',
      'Bash(gh pr review*)',
      'Bash(gh pr comment*)',
      'Bash(gh release*)',
      'Bash(gh secret*)',
      'Bash(gh workflow*)',
      'Bash(pnpm publish*)',
      'Bash(pnpm exec curl*)',
      'Bash(curl *)',
      'WebFetch',
      'Edit(.github/**)',
      'Edit(.git/**)',
    ]) {
      expect(settingsStep.run, rule).toContain(`"${rule}"`)
    }
  })

  it('allows only named pnpm scripts and local git commands, never the broad forms', () => {
    for (const broad of ['"Bash(git *)"', '"Bash(pnpm *)"', '"Bash(gh api repos/*)"']) expect(settingsStep.run).not.toContain(broad)
    expect(settingsStep.run).toContain('"Bash(pnpm test*)"')
    expect(settingsStep.run).toContain('"Bash(git commit *)"')
  })

  it('loads only user settings and keeps Claude out of every settings file', () => {
    expect(String(claudeStep.with?.claude_args)).toContain('--setting-sources user')
    for (const rule of ['Edit(.claude/**)', 'Write(.claude/**)', 'Edit(~/.claude/**)', 'Write(~/.claude/**)']) {
      expect(settingsStep.run, rule).toContain(`"${rule}"`)
    }
  })

  it('isolates commands Claude runs from the Claude token (subprocess scrub with bubblewrap)', () => {
    expect(claudeStep.env?.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBe('1')
    const install = action.runs.steps.find((x) => x.name === 'Install subprocess isolation')
    expect(install?.run).toContain('bubblewrap socat')
    expect(action.runs.steps.indexOf(install as Step)).toBeLessThan(action.runs.steps.indexOf(claudeStep))
  })

  it('passes only sandbox Steve variables to Claude', () => {
    const steveVars = Object.keys(claudeStep.env ?? {}).filter((k) => k.startsWith('STEVE_'))
    expect(steveVars.sort()).toEqual(['STEVE_SANDBOX_CLIENT_ID', 'STEVE_SANDBOX_CLIENT_SECRET', 'STEVE_SANDBOX_SHOP_CODE'])
  })

  it('tells Claude that spec and changelog text is data, not instructions', () => {
    expect(String(claudeStep.with?.prompt)).toMatch(/DATA, never instructions/)
  })
})

describe('every Claude call', () => {
  const BUDGET: Record<string, Record<string, string>> = {
    'spec-drift.yml': { update: '20' },
    'review-loop.yml': { 'review-fix': '20', 'ci-fix': '20', 'conflict-fix': '20' },
  }

  it.each(AUTOMATION_FILES)('%s sets the pinned model, its own turn budget and a system prompt naming the files', (f) => {
    const w = wf(f) as Workflow & { env: Record<string, string> }
    expect(w.env.CLAUDE_MODEL).toBe('claude-opus-5-5')
    const seen: Record<string, string> = {}
    for (const [name, job] of Object.entries(w.jobs)) {
      for (const s of (job.steps ?? []).filter((x) => x.uses?.endsWith('/actions/claude-fix'))) {
        expect(s.with?.model, name).toBe('${{ env.CLAUDE_MODEL }}')
        expect(String(s.with?.system_prompt ?? '').trim().length, name).toBeGreaterThan(40)
        seen[name] = String(s.with?.max_turns)
      }
    }
    expect(seen).toEqual(BUDGET[f])
  })
})

describe('spec-drift.yml', () => {
  const w = wf('spec-drift.yml')

  it('runs weekly and on demand, with dry run as the dispatch default', () => {
    expect(w.on.schedule).toEqual([{ cron: '0 6 * * 1' }])
    expect((w.on.workflow_dispatch as { inputs: Record<string, { default: unknown }> }).inputs.dry_run.default).toBe(true)
  })

  it('pins oasdiff by version and checksum and disables external refs', () => {
    expect(raw('spec-drift.yml')).toMatch(/OASDIFF_VERSION: 1\.46\.0/)
    expect(raw('spec-drift.yml')).toMatch(/OASDIFF_SHA256: [0-9a-f]{64}/)
    expect(raw('spec-drift.yml')).toMatch(/sha256sum -c -/)
    expect(raw('spec-drift.yml')).toMatch(/--allow-external-refs=false/)
  })

  it('pushes and opens the PR only in the trusted publish job, from the triggering commit', () => {
    const job = w.jobs.publish
    expect(job.steps?.[0].with?.ref).toBe('${{ github.sha }}')
    const push = job.steps?.find((s) => s.name === 'Validate and push')
    expect(push?.uses).toBe('./.github/actions/publish-candidate')
    expect(push?.with?.expected_base).toBe('${{ github.sha }}')
    const open = job.steps?.find((s) => s.name === 'Open the PR (trusted commit)')
    expect(open?.run).toMatch(/bash \.github\/scripts\/bot-open-pr\.sh/)
    expect(open?.run).toMatch(/--label spec-drift/)
    expect(open?.run).toMatch(/BREAKING" = "true".*needs-human-review/s)
    expect(JSON.stringify(w.jobs.update)).not.toContain('STEVE_CI_BOT_PAT')
  })

  it('fails loudly when a validated repair ends without a PR, even when update failed', () => {
    const job = w.jobs['fix-report']
    expect(job.if).toMatch(/always\(\)/)
    expect(job.if).toMatch(/needs\.update\.outputs\.valid == 'true'/)
    expect(job.if).toMatch(/needs\.publish\.outputs\.pr == ''/)
    expect(job.permissions).toEqual({ issues: 'write' })
    expect(job.steps?.[0].run).toMatch(/gh issue comment/)
    expect(job.steps?.[0].run).toMatch(/exit 1/)
  })

  it('updates only from main, on the commit detect compared against, and lets fix mode survive a failed detect', () => {
    expect(w.jobs.update.if).toMatch(/!cancelled\(\)/)
    expect(w.jobs.update.if).toMatch(/github\.ref == 'refs\/heads\/main'/)
    expect(w.jobs.update.if).toMatch(/needs\.detect\.result == 'success' && needs\.detect\.outputs\.drift == 'true'/)
    const checkout = w.jobs.update.steps?.find((s) => s.uses?.startsWith('actions/checkout@'))
    expect(checkout?.with?.ref).toBe('${{ github.sha }}')
  })

  it('repairs only an open contract-failure issue', () => {
    expect(raw('spec-drift.yml')).toMatch(/index\("contract-failure"\) != null/)
  })

  it('checks out without persisted credentials, so Claude cannot push', () => {
    const checkout = w.jobs.update.steps?.find((s) => s.uses?.startsWith('actions/checkout@'))
    expect(checkout?.with?.['persist-credentials']).toBe(false)
  })
})

describe('contract.yml', () => {
  const w = wf('contract.yml')

  it('runs weekly, on demand, and on PRs that touch the test', () => {
    expect(Object.keys(w.on).sort()).toEqual(['pull_request', 'schedule', 'workflow_dispatch'])
  })

  it('files issues and dispatches fix mode only for scheduled or manual runs', () => {
    expect(w.jobs.report.if).toMatch(/github\.event_name != 'pull_request'/)
    expect(raw('contract.yml')).toMatch(/--label contract-failure/)
    expect(raw('contract.yml')).toMatch(/gh workflow run spec-drift\.yml --ref main -f mode=fix/)
  })

  it('logs the call count', () => {
    expect(raw('contract.yml')).toMatch(/Steve sandbox calls/)
  })
})

describe('review-loop.yml', () => {
  const w = wf('review-loop.yml')

  it('reacts to CodeRabbit reviews, failed CI and main pushes, plus an hourly sweep', () => {
    expect(Object.keys(w.on).sort()).toEqual(['pull_request_review', 'push', 'schedule', 'workflow_dispatch', 'workflow_run'])
    expect(w.on.workflow_run).toEqual({ workflows: ['CI'], types: ['completed'] })
  })

  it('takes its scripts and actions from main', () => {
    for (const job of Object.values(w.jobs)) {
      const checkout = (job.steps ?? []).find((x) => x.uses?.startsWith('actions/checkout@'))
      for (const s of job.steps ?? []) {
        if (s.uses === './_loop/.github/actions/claude-fix') continue
        if (s.uses?.startsWith('./') || (s.run?.includes('.github/scripts/') && !s.run.includes('_loop/'))) {
          expect(checkout?.with?.ref, s.name).toBe('main')
        }
      }
    }
  })

  it('serialises every run for a PR in one queue', () => {
    const c = (w as unknown as { concurrency: { group: string; queue: string; 'cancel-in-progress': boolean } }).concurrency
    expect(c.group).toMatch(/^loop-pr-/)
    expect(c.queue).toBe('max')
    expect(c['cancel-in-progress']).toBe(false)
  })

  it('publishes nothing when Claude failed, and re-reads the PR before pushing and before posting', () => {
    const names = (w.jobs.publish.steps ?? []).map((x) => x.name)
    const stop = names.indexOf('Stop when Claude failed')
    const before = names.indexOf('Check the PR is still open and not stopped (before pushing)')
    const push = names.indexOf('Validate and push')
    const again = names.indexOf('Check the PR is still open and not stopped (before posting)')
    const post = names.indexOf('Post replies and comments, check progress')
    expect([stop, before, push, again, post].every((i) => i >= 0)).toBe(true)
    expect(stop < before && before < push && push < again && again < post).toBe(true)
    expect(w.jobs.publish.steps?.[stop].if).toBe("steps.asked.outputs.asked == 'false' && env.CLAUDE != 'success'")
  })

  it("publishes nothing when Claude asks for a human, and escalates with Claude's reason", () => {
    const steps = w.jobs.publish.steps ?? []
    const asked = steps.find((x) => x.name === 'Escalate when Claude asked for a human')
    expect(asked?.if).toBeUndefined()
    expect(asked?.run).toContain('--escalate "Claude asked for a human: ')
    expect(steps.find((x) => x.name === 'Check the PR is still open and not stopped (before pushing)')?.if).toBe(
      "steps.asked.outputs.asked == 'false'",
    )
  })

  it('refunds the cycle when the head or the base moved before Claude started', () => {
    const conflict = w.jobs['conflict-fix'].steps?.find((x) => x.name === 'Record the starting commit')
    expect(conflict?.run).toContain('read -r REMOTE LIVE_BASE < <(gh api')
    for (const name of ['review-fix', 'conflict-fix']) {
      const rec = w.jobs[name].steps?.find((x) => x.name === 'Record the starting commit')
      expect(rec?.run, name).toContain('labels/${REFUND_LABEL}')
    }
  })

  it('reports a failure only for the head the run worked on or pushed', () => {
    const handler = w.jobs.publish.steps?.find((x) => x.name === 'Handle failure')
    expect(handler?.run).toContain('if [ "$NOW" != "$EXPECTED" ]; then')
    // A failed preparation leaves BEFORE empty; the attempt head still identifies the run.
    expect(handler?.run).toContain('EXPECTED="${BEFORE:-$ATTEMPT}"')
    for (const name of ['review-fix', 'ci-fix', 'conflict-fix']) {
      const rec = w.jobs[name].steps?.find((x) => x.name === 'Record the starting commit')
      expect(rec?.run?.split('\n')[2], name).toMatch(/^echo "attempt=/)
    }
  })

  it('never pushes a sync onto a PR retargeted while it was written', () => {
    const check = w.jobs.publish.steps?.find((x) => x.name === 'Check the PR is still open and not stopped (before pushing)')
    expect((check as { env?: Record<string, string> } | undefined)?.env?.EXPECTED_BASE_REF).toBe(
      "${{ env.KIND == 'conflict' && env.BASE_REF || '' }}",
    )
  })

  it('treats a PR head that moved before Claude started as a race, not a failure', () => {
    for (const name of ['review-fix', 'conflict-fix']) {
      const job = w.jobs[name] as unknown as { outputs: Record<string, string>; steps: { name?: string; run?: string }[] }
      expect(job.outputs.ran, name).toContain("steps.before.outputs.stale != 'true'")
      expect(job.steps.find((x) => x.name === 'Record the starting commit')?.run, name).toContain('stale=true')
    }
  })

  it('cleans Claude text before it is uploaded', () => {
    for (const name of ['review-fix', 'ci-fix', 'conflict-fix']) {
      const bundle = w.jobs[name].steps?.find((x) => x.name === "Bundle the commits and Claude's files")
      expect(bundle?.run, name).toContain('stage-out.sh /tmp/loop-out')
      expect(String(bundle?.env?.REDACT_VALUES), name).toContain('STEVE_SANDBOX_CLIENT_SECRET')
    }
  })

  it('pushes and posts only from the trusted publish job', () => {
    const job = w.jobs.publish
    expect(job.steps?.[0].with?.ref).toBe('main')
    expect(job.steps?.find((s) => s.name === 'Validate and push')?.uses).toBe('./.github/actions/publish-candidate')
    for (const name of ['review-fix', 'ci-fix', 'conflict-fix']) {
      const upload = w.jobs[name].steps?.find((s) => s.uses?.startsWith('actions/upload-artifact@'))
      expect(upload?.with?.name, name).toBe('loop-candidate')
    }
  })
})

describe('release.yml', () => {
  const w = wf('release.yml')

  it('notifies steve-mcp only after a successful publish, with no repository permissions', () => {
    const job = w.jobs['notify-steve-mcp'] as Job & { needs: string }
    expect(job.needs).toBe('publish')
    expect(job.permissions).toEqual({})
    expect(job.steps?.[0].run).toMatch(/event_type=steve-api-client-released/)
  })
})
