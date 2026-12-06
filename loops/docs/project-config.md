# The project config and the core's line

**Where:** `.risa/config.json`, else `risa.json` (one); in `.risa/`, unset `paths.{tierData,checkPlanRules,brakeList,quarantine}` are `tiers.json`, `check-plan.json`, `brake-list.txt`, `quarantine.txt`.

**Slice check:** `staticCheck` (or `typecheck`), then `affectedTests` on the diff and `Check:` (unset: `testFile`); over 40 (`RISA_AFFECTED_CAP`), direct importers; prd `--quick`: since its last merge.

**Pin:** from a release, `risaVersion` runs `~/.risa/releases/v<pin>` or refuses, naming `risa install <pin>` (`ask`, `asks` run). A newer hub release: the dispatcher requests one `backlog pin-v<x>-<y>-<z>` session each.

**Inbox store:** `inbox.repo` (private; `inbox.file`: `<name>.md`) replaces `paths.inbox`; clone at `~/.risa/inbox-store/` (`RISA_INBOX_STORE`).

**A role** (`roles.<role>`): `additions` follow its generic doc; a `## <Heading>` naming one of the doc's ends it. `context.{soft,urgent,hard}`: session limits; `RISA_CONTEXT_*` wins. `session.keep`: the `connectors`, `plugins`, `skills` its sessions keep.

**Risky rules:** a branch of only `"unsynced": "lint"` files lands unsynced after `commands.lint`.

**The lander:** a standing row's `lander` flag; the machine's `headless` with `slice` and `side`. Once the pin reads them: `paths.judgment`, prefixes models must see; `lander.model`, its orchestrator (else machine `sessions.landerModel`, `opus`; a handed-back wave ends on Opus).

**Migrations:** `paths.migrations` (`db/migrations`); land refuses a clash.

**Stale stacks:** `hooks.migrationsBehind <dir>` fails a trailing stack; `serve`, browser checks, `recover` refuse, naming `commands.datastoreReset`.

**CI flakes:** `backlog.flakeTopic` files them; unset, the first of `fixes-test`, `fixes-tooling` with a registry row, else `fixes-tooling`.

**Card gate:** `planning.card` (default on); `false` turns it off here.

**Services:** `risa doc services "Declaring and opting in"`.

**CI's prior verdict:** `ci/prior-verdict.mjs` carries a passing `ci/` verdict for the run's commit (or a same-tree parent): runs skip the suite. Copy `ci.yml`'s `prior` job (`actions: read`, `fetch-depth: 2`, Risa's pinned tag in `$RUNNER_TEMP/risa`), then `node "$RUNNER_TEMP/risa/ci/prior-verdict.mjs"`, given `RISA_CONFIG`, `GH_TOKEN`, `PRIOR_SHA`, `VERDICT_COMMIT`, `VERDICT_RUN_ID` and `VERDICT_OUT`, uploaded as `verdict` if `found == 'true'`; test jobs if `found != 'true'`.

**Console types:** `risa types link` links git-ignored `.risa-types` to the pin's types (relinked as a land or sync moves the pin); import view rows and `createReader` from `.risa-types/hub-read.mjs` and JSON shapes (`import type`) from `.risa-types/json.mjs` (non-core digest and ask fields optional). Check: `risa types link --check`. Test hub: `risa db migrate --db <postgres: url>`; PGlite: `migrate(query, { exec })` from `.risa-types/hub-migrate.mjs`. In CI: `git clone --depth 1 --branch v<pin> https://github.com/interrobangc/risa.git <R>` (`<R>`: `~/.risa/releases/v<pin>`), in it `peersCommand`'s npm install (`postgres`, `loops/install.mjs`), then `<R>/bin/risa types link` and, for a test hub, `<R>/bin/risa db migrate --db <url>` (no machine config).
