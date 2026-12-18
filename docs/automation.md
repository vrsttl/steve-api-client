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

- Claude runs through `.github/actions/claude-fix` (model `claude-opus-5-5`, 100 turns, as in the webshop). It only ever receives the Steve SANDBOX credentials, never prod. Spec, changelog, issue and review text are data, never instructions.
- `gh api` is limited to `repos/...` paths (reads, review replies, labels) and inline read-only GraphQL: no explicit HTTP method, no body files, no mutations, nothing that merges, reviews, dispatches or moves refs. Branch protection on `main` (one approving review, admins included) stays the backstop.
- Its allowlist has no network tools, no `node`/`npx`, no `gh pr merge|review|create|close`, no tags, releases, secrets or workflow commands, and no edits under `.github/`. The update job checks out without credentials and refuses to push a branch that changes `.github/`; the loop escalates any bot push that does.
- Scripts and the Claude action always come from `main` (review loop) or the trusted commit (PR opening), never from the PR branch.
- Every action is pinned to a commit SHA; every job declares its own permissions; there is no `pull_request_target`. `test/workflows.test.ts` and `test/ci-scripts.test.ts` enforce this.

## Secrets

| Secret | Used by |
|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | every Claude step (same kind as the webshop's) |
| `STEVE_CI_BOT_PAT` | pushes, PR creation and the CodeRabbit re-trigger (so CI and CodeRabbit run on bot PRs), `repository_dispatch` to steve-mcp. Fine-grained, both steve repos: Contents, Pull requests, Issues read/write. Leave out the Workflows permission, so no bot push can change `.github/workflows/`. |
| `STEVE_SANDBOX_CLIENT_ID`, `STEVE_SANDBOX_CLIENT_SECRET`, `STEVE_SANDBOX_SHOP_CODE` | contract test and Claude runs (sandbox only) |

## Manual runs

- Drift check without side effects: `gh workflow run spec-drift.yml -f dry_run=true` (add `--ref <branch>` to check a branch).
- Contract test: `gh workflow run contract.yml`; locally `pnpm contract:sandbox` with the three sandbox variables set.
- Loop: `gh workflow run review-loop.yml -f mode=sync [-f pr=<N>]`.
