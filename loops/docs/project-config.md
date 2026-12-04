# The project config and the core's line

**Where:** `.risa/config.json`, else `risa.json` (one); in `.risa/`, unset `paths.{tierData,checkPlanRules,brakeList,quarantine}` are `tiers.json`, `check-plan.json`, `brake-list.txt`, `quarantine.txt`.

**Slice check:** `staticCheck` (or `typecheck`), then `affectedTests` on the diff and `Check:` (unset: `testFile`); over 40 (`RISA_AFFECTED_CAP`), direct importers if under 40; prd `--quick`: since its last merge.

**Pin:** from a release, `risaVersion` runs `~/.risa/releases/v<pin>` or refuses, naming `risa install <pin>`. A newer hub release: the dispatcher requests a `backlog pin-v<x>-<y>-<z>` session, once per version.

**Inbox store:** `inbox.repo` (private; `inbox.file`: `<name>.md`) replaces `paths.inbox`; cloned to `~/.risa/inbox-store/` (`RISA_INBOX_STORE`).

**A role** (`roles.<role>`): `additions` follow its generic doc; a `## <Heading>` naming one of the doc's ends that one. `context.{soft,urgent,hard}`: long sessions' limits; `RISA_CONTEXT_*` wins. `session.keep`: the `connectors`, `plugins`, `skills` its sessions keep.

**Risky rules:** a branch bringing only `"unsynced": "lint"` files lands unsynced after `commands.lint`.

**The lander:** a row's `lander` flag (standing rows only); `paths.judgment`, prefixes a model must see (set once the pin reads it); the machine's `headless` with `slice` and `side`. `lander.model`: the model of a lander topic's orchestrator, default `opus` (set once the pin reads it); the machine's `sessions.landerModel` is the machine-wide setting it overrides (this release suffices). A wave handed back is finished on Opus whatever they say.

**Migrations:** in `paths.migrations` (`db/migrations`); land refuses a clashing number.

**Stale stacks:** `hooks.migrationsBehind <dir>` fails when its stack trails; `serve`, browser checks, `recover` refuse, naming `commands.datastoreReset`.

**Services:** `services.<name>`, machines opting in: `risa doc services`.

**CI's prior verdict:** `ci/prior-verdict.mjs` carries a passing `ci/` verdict for the run's commit (or a parent with its tree), so runs skip the suite: copy `ci.yml`'s `prior` job (`actions: read`, `fetch-depth: 2`, Risa's pinned tag in `$RUNNER_TEMP/risa`), then `node "$RUNNER_TEMP/risa/ci/prior-verdict.mjs"` with `RISA_CONFIG`, `GH_TOKEN`, `PRIOR_SHA`, `VERDICT_COMMIT`, `VERDICT_RUN_ID` and `VERDICT_OUT`, uploaded as `verdict` on `found == 'true'`; test jobs run on `found != 'true'`.

**Console types:** `risa types link` links the git-ignored `.risa-types` to the pin's types; import view rows and `createReader` from `.risa-types/hub-read.mjs` and JSON shapes (`import type`) from `.risa-types/json.mjs`. Test hub: `risa db migrate --db <postgres: url>`; PGlite, `migrate(query, { exec })` from `.risa-types/hub-migrate.mjs`. In CI: `git clone --depth 1 --branch v<pin> https://github.com/interrobangc/risa.git <R>`, in it `peersCommand`'s npm install (the `postgres` peer, `loops/install.mjs`), then `<R>/bin/risa types link` and, for a test hub, `<R>/bin/risa db migrate --db <url>`.
