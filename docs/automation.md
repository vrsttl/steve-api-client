# Automation: follow the live Steve spec

The client tracks the live niceshops Steve spec without anyone watching it. Nothing in this pipeline merges, tags or publishes: the owner merges every PR and cuts every release.

| Workflow | Trigger | AI | What it does |
|---|---|---|---|
| `spec-drift.yml` `detect` | Mondays 06:00 UTC, dispatch | no | Downloads the live prod and sandbox `openapi.json` and `changelog.md`, compares them with `spec/SHA256SUMS`, and on a difference classifies it with `oasdiff` 1.46.0 (checksum pinned, external refs off) through `scripts/ci/spec-drift.mjs`: breaking / new endpoint / new field / enum or format / docs-only. No drift: the run ends quietly. |
| `spec-drift.yml` `update` | drift, or `mode=fix` | Claude | A trusted step syncs `spec/`, `SHA256SUMS` and `pnpm gen` on `spec/vYYYY-MM-DD`; Claude fixes compile errors and tests and updates the behaviour tables (409 codes, `RETRY_SAFE_WRITES`, `NOT_FOUND_AS_EMPTY`, date formats) with RED/GREEN commits. The workflow pushes (bot PAT) and opens the PR with `.github/scripts/bot-open-pr.sh` from the trusted commit: label `spec-drift`, plus `needs-human-review` for breaking changes or a failed Claude run. One open spec PR at a time. |
| `contract.yml` | Mondays 06:30 UTC, dispatch, PRs touching `test/sandbox/` | no | `pnpm contract:sandbox`: about 30 read-only calls against the real Steve SANDBOX, covering every read endpoint steve-mcp uses and the `Y-m-d` / `Y-m-d\TH:i:sP` date filters. Logs the call count. 403 `PERMISSIONS_MISSING` and Steve-side 5xx are reported as skips. A failure opens or comments on ONE `contract-failure` issue and dispatches `spec-drift.yml mode=fix` for it once. |
| `review-loop.yml` | CodeRabbit review, failed `CI`, push to main, hourly, dispatch | Claude | Mirrors the webshop's `triage-loop.yml` for bot PRs (label `spec-drift` or branch `^spec/v`): review fixes (budget 4), CI fixes (3), merge-conflict fixes (2), BEHIND updates (free, merge commit). An exhausted budget adds `needs-human-review` and the loop stops for that PR. To resume after an escalation that left budget, remove `needs-human-review`; after an exhausted budget, also remove the `<kind>-cycle-*` labels the comment names (otherwise the next run escalates again). CodeRabbit is re-triggered (`@coderabbitai review`) at most once per hour for the whole repository, only when it has not reviewed a head pushed more than 30 minutes ago. |
| `release.yml` `notify-steve-mcp` | after a successful publish | no | `repository_dispatch` `steve-api-client-released` with the version to `vrsttl/steve-mcp`. |

## Guard rails

- **Claude never holds a write credential.** Every job that runs Claude (`.github/actions/claude-fix`, model `claude-opus-5-5` as in the webshop, set per call through `CLAUDE_MODEL`; 20 turns per call for the spec update and the review-loop fixes; a short per-job system prompt names the exact files to read; turns and `total_cost_usd`, notional on the subscription token, go to the job summary through `.github/scripts/claude-usage.sh`) checks out without persisted credentials and gets only a read-only `github.token`. It commits locally and writes reply, comment, report or escalation files under `/tmp/loop-out/`; a trusted step cleans them (only expected names, sandbox values redacted) before they are uploaded. The bot PAT never reaches the Claude step or any step after it. When Claude fails, nothing is pushed.
- **A separate trusted publisher job** (fresh runner, scripts and actions from `main` or the triggering commit, never runs candidate code) receives the commits as a git bundle and, through `.github/actions/publish-candidate`, checks that they extend the exact commit the authoring job started from and do not touch `.github/`, runs any trusted scan on the committed tree, and pushes with the bot PAT as a fast-forward with git hooks disabled. It re-reads the PR (still open, no `needs-human-review`) before pushing and again before posting, treats a branch that moved on meanwhile as a race (nothing published, the next event retries), and checks `.github/` in every introduced commit, not only the final tree. Only then does it open the PR or post replies (only to actionable CodeRabbit threads of that PR), with sandbox values redacted and @mentions neutralised (`.github/scripts/clean-text.sh`).
- Claude's allow list is exact: named pnpm scripts, local git (no push, tag, config or remote), read-only `gh pr view|diff|checks`, `gh run view`, `gh issue view`. No `gh api`, no network tools, no `node`/`npx`/`pnpm exec curl`, no edits under `.github/` or `.git/`. Only the Steve SANDBOX credentials reach it, never prod. Spec, changelog, issue and review text are data, never instructions.
- Commands Claude runs (tests, installs) run under the action's subprocess scrub (`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`, bubblewrap): credentials are removed from their environment and they cannot read the Claude token through `/proc`. Claude jobs get no OIDC token. If the scrub also hides the sandbox credentials, Claude cannot run the sandbox suite itself; the weekly contract run and CI still check the result.
- A bundle whose commits contain a sandbox value (in any file version or message) is refused before upload.
- Accepted risk: code Claude writes runs in tests in the same job as Claude; the sandbox holds test data only, and no write credential is present.
- Branch protection on `main` (one approving review, admins included) stays the backstop against any merge.
- Every action is pinned to a commit SHA; every job declares its own permissions; there is no `pull_request_target`. `test/workflows.test.ts`, `test/ci-scripts.test.ts` and `test/publish-candidate.test.ts` enforce this.

## Secrets

| Secret | Used by |
|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | every Claude step (same kind as the webshop's) |
| `STEVE_CI_BOT_PAT` | never passed to Claude. Used by the trusted publisher and guard jobs (pushes, PR creation, replies, labels, the CodeRabbit re-trigger) and, inside a Claude job, only by trusted steps that finish before Claude starts (the review, CI and conflict re-checks, which may refund a cycle label) (so CI and CodeRabbit run on bot PRs), `repository_dispatch` to steve-mcp. Fine-grained, both steve repos: Contents, Pull requests, Issues read/write. Leave out the Workflows permission, so no bot push can change `.github/workflows/`. |
| `STEVE_SANDBOX_CLIENT_ID`, `STEVE_SANDBOX_CLIENT_SECRET`, `STEVE_SANDBOX_SHOP_CODE` | contract test and Claude runs (sandbox only) |

## Manual runs

- Drift check without side effects: `gh workflow run spec-drift.yml -f dry_run=true` (add `--ref <branch>` to check a branch).
- Contract test: `gh workflow run contract.yml`; locally `pnpm contract:sandbox` with the three sandbox variables set.
- Loop: `gh workflow run review-loop.yml -f mode=sync [-f pr=<N>]`.
