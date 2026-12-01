# The project config and the core's line

A project's config and hooks.

**Where:** `.risa/config.json`, else `risa.json` (not both); in `.risa/`, unset `paths.{tierData,checkPlanRules,brakeList,quarantine}` are `tiers.json`, `check-plan.json`, `brake-list.txt`, `quarantine.txt` there.

**Slice check:** `staticCheck` (or `typecheck`), then `testFile` on `Check:` files, else `affectedTests` on the diff.

**Pin:** from a release, `risaVersion` runs `~/.risa/releases/v<pin>` or refuses, naming `risa install <pin>` (`ask`, `asks` run).

**Inbox store:** `inbox.repo` (private; `inbox.file`: `<name>.md`) replaces `paths.inbox`; cloned to `~/.risa/inbox-store/` (`RISA_INBOX_STORE`).

**A role** (`roles.<role>`): `additions` follow its generic doc; a `## <Heading>` naming one of the doc's ends that one. `context.{soft,urgent,hard}`: long-lived sessions' limits; `RISA_CONTEXT_*` wins. `session.keep`: which of `connectors`, `plugins`, `skills` its managed sessions keep, not drop.

**Stale stacks:** `hooks.migrationsBehind <dir>` fails when its stack trails the migrations; `serve`, browser checks, `recover`'s restarts refuse, naming `commands.datastoreReset`.

**Batched landings:** land.batchWindow (minutes, only a switch) batches prd/ landings that queue together behind a batch in flight, with no timed wait; one CI run on their merged candidate lands them all, and a failing batch lands each alone.

**CI's prior verdict:** from the release after v0.5.4, `ci/prior-verdict.mjs` carries a passing `ci/` verdict for the run's commit, or a parent with its tree, so a main-push or PR run skips its suite. Copy `.github/workflows/ci.yml`'s `prior` job: `actions: read`, checkout at `fetch-depth: 2`, read `risaVersion`, `git clone --depth 1 --branch v<pin>` Risa into `$RUNNER_TEMP/risa`, then from your checkout (its git and gh calls read it) run `node "$RUNNER_TEMP/risa/ci/prior-verdict.mjs"` with `RISA_CONFIG`, `GH_TOKEN`, `PRIOR_SHA`, `VERDICT_COMMIT`, `VERDICT_RUN_ID` and `VERDICT_OUT`; on `found == 'true'` it uploads `VERDICT_OUT` as `verdict`. Your test jobs and verdict step run only on `found != 'true'`.
