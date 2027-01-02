# The project config and the core's line

**Where:** `.risa/config.json`, else `risa.json` (one); in `.risa/`, unset `paths.{tierData,checkPlanRules,brakeList,quarantine}` are `tiers.json`, `check-plan.json`, `brake-list.txt`, `quarantine.txt`.

**Slice check:** `staticCheck` (or `typecheck`), then `affectedTests` on the diff and `Check:` (unset: `testFile`); over 40 (`RISA_AFFECTED_CAP`) or what fits the hard limit and time-gate cutoff at the load (by `ci/test-times.json`), importers, then nearest, the rest to CI; 12 a file (`RISA_IMPORTER_BOUND`), its own and the cheapest; prd `--quick`: since last merge.

**Pin:** from a release, `risaVersion` runs `~/.risa/releases/v<pin>` or refuses, naming `risa install <pin>` (`ask`, `asks` run). The dispatcher tells the coordinator once of each newer release; it upgrades when safe (`risa upgrade <v>`), and nothing upgrades by itself.

**Install steps:** `hooks.install`, in the main checkout, ends each `risa install` without `--no-link` (`RISA_*`/`CLAUDE*` unset; a failure only warns; idempotent). `hooks.postUpgrade`: the upgrade command runs it in its worktree; nonzero stops before the commit. `pin.package`: the dependency whose `github:` spec the pin command moves. Set each only once every machine project's pin reads it.

**Inbox store:** `inbox.repo` (private; `inbox.file`: `<name>.md`) replaces `paths.inbox`; clone at `~/.risa/inbox-store/` (`RISA_INBOX_STORE`).

**A role** (`roles.<role>`, `builder` too): `additions` follow its generic doc, a `## <Heading>` of the doc's ending it; `slice-rules` and the skills refuse a `replacement`. **A skill** (`landing`, `check`, `handoff`, `asking`, `filing`, `sessions`, `release`, `helpers`, `wave`, `takeover`, `waits`, `lanes`, `desk`, `planning`, `leading`, `preview`, `relaying`, `orders`, `writing`, `ringing`): its `additions` are steps the project adds, read as it opens. `context.{soft,urgent,hard}`: session limits; `RISA_CONTEXT_*` wins. `session.keep`: `connectors`, `plugins`, `skills` kept.

**Risky rules:** a branch of only `"unsynced": "lint"` files lands unsynced after `commands.lint`. `landing.skipRetest` (`true`; once the pin reads it): a conflict-free merge that type-checks lands with no second test run.

**Short code reviews:** `landing.shortReviews` (`true`; default off): a review sends work back only for a real fault, at most twice (three times, and by the full bar, where it touches sign-in, saved data, privacy or a delete), and only its likely follow-ups become items (`risa doc landing`, _Short reviews_). Set it once the pin reads it.

**The lander:** a standing row's `lander` flag; machine `headless`: ignored. Once the pin reads them: `paths.judgment`, prefixes models must see; `lander.model`, its orchestrator (else machine `sessions.landerModel`, `opus`; a handed-back wave ends on Opus).

**Codex reviews:** `codexReview.{topic,fixTopic,hotfix}` (`false`: off; default on; over the machine's same key): which PRs ask Codex and wait for it (`fixTopic`: a standing row's, and any topic named `fixes-…`). Off: the code skeptic's go lands it. Set it once the pin reads it.

**CodeRabbit's findings:** `codeRabbit.topic` (default: unset): each landing through a PR files the new inline comments on the last 5 merged PRs as bugs in that topic, and waits for nothing. Unset: no landing asks. Set it once the pin reads it.

**Jobs' settings** (`loops/jobs/settings.json`): `jobs.killGraceSeconds` (10), from a stop's TERM to its KILL; `jobs.startGraceSeconds` (20), for a job's runner to start; `jobs.keepDays.{done,failed,stopped,lost}` (1, 3, 3, 3), the days an ended job is kept; `jobs.serviceRestart.{starts,windowMinutes,firstWaitSeconds,maxWaitSeconds}` (5, 5, 30, 600): so many starts of a service in so many minutes wait first, doubling to the most. A machine may set them too, only once every release it runs reads them; the project's wins.

**Builders:** `builder.default` (`false`: new topics and fix topics get an orchestrator and slices; default on; over the machine's same key). Rows already marked keep their builder. Set it once the pin reads it.

**Migrations:** `paths.migrations` (`db/migrations`); land refuses a clash.

**The check queue:** a heavy check (a type check, a build, a whole lint or formatting, a folder of tests, the config's own checks) waits for a lease, in a job, and is refused straight in a session's shell, its queued form named. `commands.light` (a list): the project's own light ones, as typed (a quick check of the formatting, say), never queued or refused, whatever follows them; `commands.heavy`: those heavy though their words don't tell (a script that boots a simulator), each one plain command, queued as a build is, never one that takes its own turn. Set each once the pin reads it.

**A builder's landing, and a hotfix's through its PR** (`risa check-and-land`): `hooks.landPrepare <worktree> <trunk>` runs after the sync, before the migration and static checks: for what the branch must regenerate or renumber; its changes are committed. The tier data's `staticTier` (the lowest tier whose CI run makes all of `staticCheck`) leaves the static check to that run. `hooks.landCheck <worktree> <trunk>` runs beside the GitHub tests and Codex, once the code review has said go; what it changes is dropped. `<worktree>` is the landing's own: the commit that lands and nothing uncommitted, on no branch, the project's packages installed, no stack and no `.env.loop`; a database a hook makes for it goes by `hooks.testDb drop <its folder's name>`. Both run in the main checkout, up to `--wait`; non-zero: nothing lands, its last lines reported. A plain `risa land` (a topic built in slices) runs `hooks.landCheck` too, up to 45 minutes before it joins the landing queue, in the topic's own worktree, which it must leave as it was; `--force` skips it, and the landing report says so.

**After a landing:** `hooks.landed <branch> <commit> <trunk>` runs in the main checkout once any landing (a topic's, a hotfix's, a plan's) is in the trunk, after the install, up to 10 minutes: bring the dev database up to date, say. `<commit>` is the trunk's tip as it runs, which may hold a later landing too. It must be safe to run twice, and beside itself: a landing cut off in it runs it again on `--resume`, and two landings close together may overlap in it. A failure, or a main checkout that doesn't hold the landing (it isn't run then), goes in the landing report and to the coordinator, and undoes nothing. Set it once every machine's pin reads it.

**Stale stacks:** `hooks.migrationsBehind <dir>` fails a trailing stack; `serve`, browser checks, `recover` refuse, naming `commands.datastoreReset`.

**CI flakes:** `backlog.flakeTopic`, else registered `fixes-test`, else `fixes-tooling`. A new quarantine entry first passes `hooks.quarantineCheck <tree>` (trunk plus it; non-zero: not listed); a landing asks it again on the entries of files it changed, and drops those refused (exit 1).

**Redirects:** `backlog.redirects` (`{"fixes-tooling": "fixes-tooling-later"}`): `add` and `ci-file` file the first topic's waiting items in the second (if closed, `ci-file` uses the inbox); `set prd=` refuses, naming it; a loop is refused; items left in the first start no standing topic.

**Line limit:** `checks.lineLimit` (600). `lines:check` only warns, on a code file a change takes past it; `risa land` files the split. Both run only where package.json has `lines:check`. `checks.off` skips Risa's checks (`line-limit`, `runtime-deps`, `tests-beside`, `silent-catch`).

**Shared backlog chat:** `backlog.shared` (`true`; default off): the project keeps no backlog session of its own; Risa's own project's chat brings the user its questions, and its backlog mail goes to its coordinator. It counts within a minute of reaching the main checkout, and only with a hub, an inbox store, asks and mail on the hub, and a `tool.self` repo in the machine config. Refused beside `tool.self`. Take it out before an older release, which refuses it.

**Card gate:** `planning.card` (`false`: off).

**Services:** `risa doc services "Declaring and opting in"`.

**CI's prior verdict:** `ci/prior-verdict.mjs` carries a passing `ci/` verdict for the commit (or same-tree parent): no suite runs. Copy `ci.yml`'s `prior` job (`actions: read`, `fetch-depth: 2`, Risa's pinned tag in `$RUNNER_TEMP/risa`), then `node "$RUNNER_TEMP/risa/ci/prior-verdict.mjs"`, given `RISA_CONFIG`, `GH_TOKEN`, `PRIOR_SHA`, `VERDICT_COMMIT`, `VERDICT_RUN_ID` and `VERDICT_OUT`, uploaded as `verdict` if `found == 'true'`, else test jobs.

**Console types:** `risa types link` links git-ignored `.risa-types` to the pin's types (relinked as the pin moves); import view rows and `createReader` from `.risa-types/hub-read.mjs` and JSON shapes (`import type`) from `.risa-types/json.mjs` (non-core digest and ask fields optional). Check: `risa types link --check`. Test hub: `risa db migrate --db <postgres: url>`; PGlite: `migrate(query, { exec })` from `.risa-types/hub-migrate.mjs`. In CI: `git clone --depth 1 --branch v<pin> https://github.com/interrobangc/risa.git <R>` (`<R>`: `~/.risa/releases/v<pin>`), in it `peersCommand`'s npm install (`postgres`, `loops/shared/optional-peers.ts`), then `<R>/bin/risa types link` and for a test hub `<R>/bin/risa db migrate --db <url>` (no machine config).
