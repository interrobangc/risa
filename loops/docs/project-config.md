# The project config and the core's line

**Where:** `.risa/config.json`, else `risa.json` (one); in `.risa/`, unset `paths.{tierData,checkPlanRules,brakeList,quarantine}` are `tiers.json`, `check-plan.json`, `brake-list.txt`, `quarantine.txt` there.

**Slice check:** `staticCheck` (or `typecheck`), then `affectedTests` on the diff and `Check:` (unset: `testFile`); over 40 (`RISA_AFFECTED_CAP`), direct importers if under 40; prd `--quick`: since its last merge.

**Pin:** from a release, `risaVersion` runs `~/.risa/releases/v<pin>` or refuses, naming `risa install <pin>` (`ask`, `asks` run). A newer Risa release on the hub: the dispatcher files a `backlog pin-v<x>-<y>-<z>` session request to move the pin, once per version.

**Inbox store:** `inbox.repo` (private; `inbox.file`: `<name>.md`) replaces `paths.inbox`; cloned to `~/.risa/inbox-store/` (`RISA_INBOX_STORE`).

**A role** (`roles.<role>`): `additions` follow its generic doc; a `## <Heading>` naming one of the doc's ends that one. `context.{soft,urgent,hard}`: long-lived sessions' limits; `RISA_CONTEXT_*` wins. `session.keep`: which of `connectors`, `plugins`, `skills` its managed sessions keep.

**Risky rules:** dev bringing only files of `"unsynced": "lint"` rules, a branch lands unsynced after `commands.lint`.

**Migrations:** in `paths.migrations` (`db/migrations`); land refuses a clashing number.

**Stale stacks:** `hooks.migrationsBehind <dir>` fails when its stack trails the migrations; `serve`, browser checks, `recover` refuse, naming `commands.datastoreReset`.

**Services:** `services.<name>`, machines opting in: `risa doc services`.

**CI's prior verdict:** `ci/prior-verdict.mjs` carries a passing `ci/` verdict for the run's commit (or a parent with its tree), so main and PR runs skip the suite: copy `ci.yml`'s `prior` job (`actions: read`, `fetch-depth: 2`, Risa at the pinned tag in `$RUNNER_TEMP/risa`), then `node "$RUNNER_TEMP/risa/ci/prior-verdict.mjs"` with `RISA_CONFIG`, `GH_TOKEN`, `PRIOR_SHA`, `VERDICT_COMMIT`, `VERDICT_RUN_ID` and `VERDICT_OUT`, uploaded as `verdict` on `found == 'true'`; test jobs, verdict step on `found != 'true'`.

**Console types:** `risa types link` makes the git-ignored `.risa-types` link to the pinned release's types; import the view rows and `createReader` from `.risa-types/hub-read.mjs` and the JSON shapes with `import type` from `.risa-types/json.mjs` (the fleet digest's and ask's non-core fields are optional: other projects' releases write them). Run `risa types link --check` in the project's check. Build a test hub database with `risa db migrate --db <url>` (a `postgres:` URL from a release). In CI: `git clone --depth 1 --branch v<pin> https://github.com/interrobangc/risa.git ~/.risa/releases/v<pin>`, then, in that folder, the npm command `peersCommand` (`loops/install.mjs`) builds, which installs the `postgres` peer into its `loops/` (`--prefix loops`), then `~/.risa/releases/v<pin>/bin/risa types link` and, for a test hub, `~/.risa/releases/v<pin>/bin/risa db migrate --db <url>` (neither needs a machine config).
