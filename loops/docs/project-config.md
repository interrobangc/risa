# The project config and the core's line

A project's config and hooks.

**Where:** `.risa/config.json`, else `risa.json` (not both); in `.risa/`, unset `paths.{tierData,checkPlanRules,brakeList,quarantine}` are `tiers.json`, `check-plan.json`, `brake-list.txt`, `quarantine.txt` there.

**Slice check:** `staticCheck` (or `typecheck`), then `affectedTests` on the `Check:` files and the diff (unset: `testFile` on the `Check:` files alone). A quarantined `Check:` file runs: the quarantine setup skips no test of a file `RISA_QUARANTINE_RUN` names.

**Pin:** from a release, `risaVersion` runs `~/.risa/releases/v<pin>` or refuses, naming `risa install <pin>` (`ask`, `asks` run).

**Inbox store:** `inbox.repo` (private; `inbox.file`: `<name>.md`) replaces `paths.inbox`; cloned to `~/.risa/inbox-store/` (`RISA_INBOX_STORE`).

**A role** (`roles.<role>`): `additions` follow its generic doc; a `## <Heading>` naming one of the doc's ends that one. `context.{soft,urgent,hard}`: long-lived sessions' limits; `RISA_CONTEXT_*` wins. `session.keep`: which of `connectors`, `plugins`, `skills` its managed sessions keep, not drop.

**Stale stacks:** `hooks.migrationsBehind <dir>` fails when its stack trails the migrations; `serve`, browser checks, `recover`'s restarts refuse, naming `commands.datastoreReset`.

**Services:** `services.<name>`, machines opting in: `risa doc services`.

**Batched landings:** `land.batchWindow` (no timed wait) batches prd/ landings queued together; one CI run lands them all, a failing batch each alone.

**CI's prior verdict:** from the release after v0.5.4, `ci/prior-verdict.mjs` carries a passing `ci/` verdict for the run's commit, or a parent with its tree, so a main or PR run skips its suite. Copy `ci.yml`'s `prior` job: `actions: read`, checkout at `fetch-depth: 2`, read `risaVersion`, `git clone --depth 1 --branch v<pin>` Risa into `$RUNNER_TEMP/risa`, then from your checkout run `node "$RUNNER_TEMP/risa/ci/prior-verdict.mjs"` with `RISA_CONFIG`, `GH_TOKEN`, `PRIOR_SHA`, `VERDICT_COMMIT`, `VERDICT_RUN_ID` and `VERDICT_OUT`; on `found == 'true'` it uploads `VERDICT_OUT` as `verdict`. Your test jobs and verdict step run only on `found != 'true'`.
