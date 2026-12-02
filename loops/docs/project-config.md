# The project config and the core's line

**Where:** `.risa/config.json`, else `risa.json` (not both); in `.risa/`, unset `paths.{tierData,checkPlanRules,brakeList,quarantine}` are `tiers.json`, `check-plan.json`, `brake-list.txt`, `quarantine.txt` there.

**Slice check:** `staticCheck` (or `typecheck`), then `affectedTests` on the diff and `Check:` (unset: `testFile`); over 40 (`RISA_AFFECTED_CAP`), direct importers only, and none when they alone pass it; `--quick` on a prd branch, the changes since its last merge. `pr` and `ready` warn on a `docBudget` breach.

**Pin:** from a release, `risaVersion` runs `~/.risa/releases/v<pin>` or refuses, naming `risa install <pin>` (`ask`, `asks` run).

**Inbox store:** `inbox.repo` (private; `inbox.file`: `<name>.md`) replaces `paths.inbox`; cloned to `~/.risa/inbox-store/` (`RISA_INBOX_STORE`).

**A role** (`roles.<role>`): `additions` follow its generic doc; a `## <Heading>` naming one of the doc's ends that one. `context.{soft,urgent,hard}`: long-lived sessions' limits; `RISA_CONTEXT_*` wins. `session.keep`: which of `connectors`, `plugins`, `skills` its managed sessions keep.

**Risky rules:** if dev brought only files of rules with `"unsynced": "lint"`, a branch lands unsynced after `commands.lint`.

**Stale stacks:** `hooks.migrationsBehind <dir>` fails when its stack trails the migrations; `serve`, browser checks, `recover`'s restarts refuse, naming `commands.datastoreReset`.

**Services:** `services.<name>`, machines opting in: `risa doc services`.

**Batched landings:** `land.batchWindow` (no timed wait) batches prd/ landings queued together in one CI run; a failing one lands each alone.

**CI's prior verdict:** `ci/prior-verdict.mjs` carries a passing `ci/` verdict for the run's commit (or a parent with its tree), so main and PR runs skip the suite: copy `ci.yml`'s `prior` job: `actions: read`, `fetch-depth: 2`, Risa cloned at `risaVersion`'s tag into `$RUNNER_TEMP/risa`, then `node "$RUNNER_TEMP/risa/ci/prior-verdict.mjs"` with `RISA_CONFIG`, `GH_TOKEN`, `PRIOR_SHA`, `VERDICT_COMMIT`, `VERDICT_RUN_ID` and `VERDICT_OUT`, uploaded as `verdict` on `found == 'true'`; test jobs, verdict step on `found != 'true'`.
