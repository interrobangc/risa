# Plan: fixes-tooling

> Risa's standing fix topic for scripts, checks, tests and flakes. No PRD: this plan is the whole spec. One slice per backlog item, appended at each wave boundary; every slice reads [`plans/fixes-rules.md`](fixes-rules.md).

## Status

**From the user:**

- 2026-11-29 (relayed by the backlog session, during wave 30; the user had broken Claude settings.json earlier and nothing was starting): "tell prd-fixes-tooling to handoff when safe to pick up the latest claude permissions"
- 2026-11-29 (in this session, on slice 81 making the fixes minimum a hard gate): "i do not like the fixes gate of 3"
- 2026-11-29 (in this session, asked what a fixes lane needs before it starts; the user picked the option): "No minimum (Recommended)"
- 2026-11-29 (relayed by the backlog session; asked whether to close out the idle fixes-tooling lane): "close it"
- 2026-11-28 (relayed by the backlog session, on the account switch to ~/.claude-personal): "and notify orchesrators"
- 2026-11-28 (relayed by the backlog session; asked when to cut the next release tag, with Caretook needing only wave 15's entry points, the user picked the option): "As soon as wave 15 lands"
- 2026-11-28 (relayed by the backlog session; after "I see a LOT of prds (and especially planners) going way over soft limit", asked whether to change the limits): "Pull RISA-1056 forward"
- 2026-11-28 (relayed by the backlog session, Adm Hayes; about orchestrators running on Fable, the account default, which a rotation carries over; the user picked the option): "Restart on opus at wave end"

**Landing mode:** run everything through (started run-through; land each green wave without asking, ask only real questions).

| Slice | Wave | Item      | Model | State  | Merge into `prd/fixes-tooling` |
| ----- | ---- | --------- | ----- | ------ | ------------------------------ |
| 94    | 33   | RISA-1232 | opus  | merged | d674ada4                       |

Wave 33 (2026-11-30): slice 94, project-check skips paths.backlog/archive under `inbox.planning`. Hot: loops/project-check. Merged d674ada4; CI unit next, then sync (fixes-perf and fixes-bug landed in main).

**Wave 32 landed** 2026-11-30 in main as bf017f59 through PR #192: slice 93, opus (RISA-1222; merge e456e3cc): lease.sh's `lease_kill_tree` lists children, signals the parent, then recurses, as browser.sh's `kill_tree` does. CI unit green on dad377f1 (run 46366690494). Codex out of credits: landed `--no-review` on an unsynced tip (main's 22 commits shared no file). No docs fold. Report filed; to-test/2026-11-30-0139-fixes-tooling.md; slice worktree removed.

**Wave 31 landed** 2026-11-30 in main as 2a68596f through PR #190: slices 91 and 92 (RISA-1219, RISA-1221), two full-suite load flakes: land-unsynced's limit, browser.sh's kill order.

Waves 1 to 30: in git history (waves 28 to 30, PRs #175 to #179: backlog and dispatcher lock guards hold an owner file and age on the filesystem's clock; wave 27, PR #174: a lease wait resets the check's silence clock, backlog locks age on the filesystem's clock; waves 25 and 26: land-batch waits pass the window's stamp, sessions allow Risa's lifecycle commands; waves 22 to 24: idle standing lanes free slots and fixes start on 1 item, hung busy slices read `no-progress`, `risa slice --restart/--continue`) (`git log -p -- plans/fixes-tooling-plan.md`); waves 19 to 21: main CI runs each commit, target printWidth, fleet tests synced; waves 16 to 18: per-role context limits, orchestrators on opus, trunk named in ci messages, loaded-run test fixes, `none (…)` Check fields; waves 11 to 15: test-file splits by describe group, check budgets, `CLAUDE_CONFIG_DIR` cleared in tests, limits at load 30-40, entry points on `isMain`, ship's notify through `risa message`.

**The user's decisions:** the drain never ends backlog or inbox sessions on usage (wave 3). Keep it so.

**For the next session:**

- **A new `loops/` module that entry points import** must join the test fixtures' copy lists (`loops/dispatch-fixture.mjs` and eleven test files list `is-main.mjs`): a slice's own Check file won't show the miss, the wave's CI run does.
- **Commit no Status after asking Codex:** a docs-only commit after its clean verdict reads stale on the installed release (RISA-1014/1016 land with the next tag), costing a re-review round each time.
- **Commit and prettier-format the plan before `risa slice`:** an unformatted plan fails every slice's check at its first step (wave 6: three of five).
- **Dispatcher tests live in `loops/dispatch-*.test.mjs` by group** (slice 56): a sync that conflicts in `loops/dispatch.test.mjs` means main added tests there; move them to the group's file.
- **Slice checks under load** often run out of budget; the CI run is the gate.
- **The workflow's concurrency block is tested by `render` in `ci/workflow.test.mjs`**, which knows only contexts, string literals, `==`, `!=`, `&&`, `||` and `format`: other expression syntax there needs it extended.

## How to run this plan

- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing (plans/fixes-rules.md).
- **Hot files:** a fix touching a running topic's hot files (`risa backlog prd list`) waits for a later wave.

## Slice 1: tidy's preview and remover agree on lease `.waiting` files

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-935):** `risa tidy` lists `.loops/.lease/<kind>/.waiting` files (pid gone) as safe, then `--yes` refuses them: "isn't a lease (<root>/<kind>/<N>)", exit 1 (`loops/tidy-cli.mjs`, `loops/tidy.mjs`). Make the two agree: either the remover takes a stale `.waiting` file (if nothing else waits on it), or the preview leaves it out. Choose by what `.waiting` is for in the lease code, and say why in the hand-off.

**Acceptance criteria:**

- Unit test (`loops/tidy.test.mjs` or `loops/tidy-cli.test.mjs`): a temp lease root with a stale `.waiting` file; the preview and `--yes` agree, and `--yes` exits 0.

## Slice 2: A tier data error prints one line, not a stack trace

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-933):** `test:tooling` runs `loops/tooling-lint.mjs` before the project-data check, so broken tier data throws an uncaught `TierDataError`. Have the lint catch `TierDataError` and print its one line (exit non-zero), leaving `package.json` alone (another topic's hot file).

**Acceptance criteria:**

- Unit test (a new `loops/tooling-lint.test.mjs`): broken tier data in a fixture gives one line on stderr, no stack trace, a non-zero exit.

## Slice 3: The backlog lock re-checks a stale lock; tests for pr.sh and ready.sh

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-367):** `with_backlog_lock` in `loops/lib.sh` removes a stale lock without re-checking it, so two waiters can both take it: take a stale lock over atomically (for example, rename it aside and re-check the holder, or `mkdir` after removal and treat a lost race as waiting again). Then give `loops/pr.sh` and `loops/ready.sh`, which have no tests, a test each on a throwaway git repo (no GitHub: stub `gh` on `PATH`). `land.sh` and `review.sh` already have tests; leave them. Over 12 files, stop and say so in the hand-off.

**Acceptance criteria:**

- Unit test: two waiters on a stale backlog lock; exactly one takes it.
- Unit tests (a new `loops/pr.test.mjs` and a new `loops/ready.test.mjs`): their main paths and a refusal each.

## Slice 4: A PRD hold carries its reason

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-477):** `risa backlog prd set <topic> flags=hold` takes a reason (`why="<text>"`) and records it with the date; `prd list` and `prd status` print it beside the hold; clearing the hold clears it (`backlog/registry.mjs` and its CLI; `loops/prd.sh` help text only). The registry is a Markdown table: keep existing rows readable (a row with no reason still parses). Don't touch `loops/dispatch*` (another topic's hot files); its `--dry-run` printing the reason is a later fix.

**Acceptance criteria:**

- Unit test (`backlog/registry.test.mjs` or `registry.cli.test.mjs`): set a hold with a reason, list shows it with the date, clearing the hold clears it, an old row without one parses.

## Slice 5: `wait check` defaults under the harness's foreground limit

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-911):** `risa wait check|browser`'s default `--timeout` outlasts the harness's ~170 s foreground limit, so a foreground wait gets moved to the background. Default it to 160 s (exit 75 at it, as now) and say so in the command's help line. Not `loops/docs/` (another topic's hot files): the orchestrator folds the note into the docs at landing.

**Acceptance criteria:**

- Unit test: with no `--timeout`, the wait gives up at the new default (shorten the clock through the test's own knob, not a real 160 s), exit 75.

## Slice 6: Plan sessions get the context watch

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-880):** the context hook covers prd, backlog and inbox sessions only; add plan sessions (`risa plan <topic> --open` and the backlog planner), so a planner gets the soft and hard limit reminders (`loops/hooks.mjs`, `loops/context.mjs`, the plan prompt under `loops/prompts/`). Its reminder tells a planner what to do there (finish and land the plan, or hand over), not an orchestrator's rotate. Not `loops/docs/`: the orchestrator folds the doc line in at landing.

**Acceptance criteria:**

- Unit test (`loops/hooks.test.mjs` or `loops/context.test.mjs`): a plan session's settings carry the hook, and its reminder past each limit reads as a planner's.

## Slice 7: Zone filing matches a landed or dropped item

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-721):** `ci file`'s zone filing (`ci/ci-file.mjs`, `ci/filing.mjs`) matches open items only, so when a zone's item was landed or dropped but the branch the run tested still lacks the fix, the next run opens a duplicate. Match landed or dropped items too: note the existing one (with the run) instead of filing new, unless its fix is already in the tested commit (then it is a new failure: file it, naming the old one).

**Acceptance criteria:**

- Unit test (beside `ci/ci-file.mjs`): a landed item whose fix is missing from the tested commit gets a note, not a new item; one whose fix is in it gets a new item.

## Slice 8: A GitHub Actions CI workflow runs the checks

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-969):** add `.github/workflows/ci.yml`, the workflow `risa ci run` already expects (`ci/ci-io.mjs`: its name, the inputs `ci run` dispatches with, the ref it pushes): `pnpm check` on push to `main`, on PRs to `main` and on `ci run`'s dispatch. Pin Node and pnpm exactly (read `package.json`'s `packageManager`/engines; don't edit `package.json`, another topic's hot file) and pin each action to a full commit SHA with its version in a comment. The runner has no Claude session, so no `RISA_*` setup; if a test needs git identity, set it in the workflow. Update AGENTS.md's "There is no CI yet; the tests run locally." to say what runs where. No paid service beyond GitHub's own runners; a new dependency stops the slice (ask in the hand-off).

**Acceptance criteria:**

- Unit test (a new `ci/workflow.test.mjs`): the workflow's name and dispatch inputs match what `ci/ci-io.mjs` uses, its triggers cover push and PRs to `main`, and every `uses:` is pinned to a 40-character SHA.

## Slice 9: Promotion files a passing flake's tests

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-681):** `risa ci promote` merges on a passing flake and only prints the flaky tests. File them in the backlog the way `ci file` files a zone's failures (`ci/filing.mjs`: one item per flaky test, a note on an open one that already covers it, the run linked), and print the ids it filed or noted (`ci/promote.mjs`).

**Acceptance criteria:**

- Unit test (`ci/promote.test.mjs`): a promotion with a flaky test files one item; a second promotion with the same flake notes that item instead of filing another.

## Slice 10: Archive done rows out of the PRD registry

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-934):** `risa backlog prd archive` moves `done` rows out of the registry table into an archive file beside it, as `risa backlog archive` does for items (`backlog/registry.mjs` and its CLI). Lookups that read a topic's row (`prd show`, a name already taken) still find an archived one; `prd list` leaves them out. Don't touch `loops/dispatch*` or `loops/ls.sh` (another topic's hot files): if they read done rows, say so in the hand-off.

**Acceptance criteria:**

- Unit test (`backlog/registry.test.mjs` or `registry.cli.test.mjs`): archive moves only done rows, `prd list` no longer shows them, a lookup still finds one, and a second archive is a no-op.

## Slice 11: tooling-lint reads the repo's trunk

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-987):** `loops/tooling-lint.mjs` defaults `TRUNK` to `dev`; a repo's trunk comes from its config (Risa's is `main`). Default it from the repo config the way the other commands read the trunk (find the helper; don't copy it), with `TRUNK` still overriding.

**Acceptance criteria:**

- Unit test (`loops/tooling-lint.test.mjs`): a fixture repo whose config names `main` lints against `main` with no `TRUNK` set; `TRUNK` still wins.

## Slice 12: backlog.mjs takes a stale lock over safely

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-989):** `backlog/backlog.mjs`'s lock (near line 230) removes a stale lock with `rmSync` and no guard, so two waiters can both take it: the race RISA-367 fixed in `loops/lib.sh`'s `with_backlog_lock`. Take it over the same way (read that fix first), so the two locks agree on what stale means and who wins.

**Acceptance criteria:**

- Unit test (beside `backlog/backlog.mjs`): two waiters on a stale lock; exactly one takes it, the other waits and then takes it after release.

## Slice 13: config.test's "starts Node once" passes

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-993):** `loops/config.test.mjs`'s "starts Node once" fails on main too, ENOENT on its temp `starts` file (seen under load 8–46). Find the cause (a missing directory, a race with the started process, a timing assumption) and fix the test or the code it found wrong; don't just raise a timeout. Leave `loops/test-setup.mjs` and `loops/test-env*` alone (another topic's hot files): if the cause is there, say so in the hand-off.

**Acceptance criteria:**

- Unit test: `loops/config.test.mjs` passes ten runs in a row (`--repeat` or a loop), with and without `RISA_*` variables set.

## Slice 14: An idle standing topic closes itself after a landing

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-952, folding in RISA-982):** after a landing, a standing (fixes) topic whose waiting items are all blocked (its items held, or waiting on another topic; none the next wave could start) keeps its session and lane, so at cap 1 the dispatcher starts nothing else. Make the hand-over close it instead: `risa rotate` (`loops/rotate.sh`, `loops/rotate.mjs`) on a standing topic with no slice in flight and nothing runnable waiting runs the topic's `rm` (which already leaves a standing row not done) rather than opening a fresh session, and says why in one line. Decide "runnable" from the backlog and registry the way the dispatcher counts a fixes topic's waiting items (`loops/dispatch-pick.mjs`; reuse, don't copy). Don't edit `loops/rm.sh`, `loops/lib.sh` or `loops/docs/` (another topic's hot files); call rm as it is. The orchestrator folds the handbook line in at landing.

**Acceptance criteria:**

- Unit test (`loops/rotate.test.mjs` or beside `rotate.mjs`): a standing topic with only blocked waiting items closes (rm called, no new session); one with a runnable item rotates as now; a non-standing topic rotates as now.

## Slice 15: The CI workflow writes a verdict

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-997):** `.github/workflows/ci.yml` runs `pnpm check` but uploads no verdict, so `risa ci run --wait` reads "unknown: the run left no verdict" and `risa land`'s CI gate needs `--force`. Have the workflow write and upload the verdict artifact `ci run --wait` reads (its name, file and shape from `ci/ci-io.mjs` and `ci/verdict.fixtures`), green or failing with the failing tests, also when `pnpm check` fails (`if: always()`). Pin any new action to a full SHA with its version in a comment. No paid service; a new dependency stops the slice.

**Acceptance criteria:**

- Unit test (`ci/workflow.test.mjs`): the workflow uploads an artifact under the name `ci-io.mjs` reads, on success and failure, and a verdict it would write parses with the reader `ci run --wait` uses.

## Slice 16: An After on an archived topic counts as done

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-999):** `prd add/set after=<topic>` on a topic already archived (RISA-934) passes doctor, but the dispatcher reads only `prd list`, so the dependent topic waits forever. Make an archived After count as done: either the write drops it (saying so) or the registry's reader that dispatch uses treats an archived topic as done (`backlog/registry.mjs`; `loops/dispatch*` only if the reader can't carry it). Pick one, say why in the hand-off.

**Acceptance criteria:**

- Unit test (`backlog/registry.test.mjs` or `registry.cli.test.mjs`): a topic with `after=<archived>` reads as not waiting on it; doctor and the dispatcher's view agree.

## Slice 17: Test timeouts scale with load

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-1000):** under a 5-minute load of 20–35 the tooling unit suite times out in 5–19 files (20 s test, 10 s hook limits) that pass alone. Scale vitest's `testTimeout` and `hookTimeout` with load the way `check-budget` scales its budget (find it; reuse its load read, don't copy it), or lower parallelism under load, in `vitest.config.mjs`. Don't edit `loops/test-env*` or `loops/test-setup.mjs`. Don't just raise the fixed limits.

**Acceptance criteria:**

- Unit test: the limits the config computes rise with a given load (through a knob, not the machine's real load) and stay at today's values at low load.

## Slice 18: The drain reads each session's own account

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-927):** the drain (`loops/drain.mjs`) reads usage only from its own environment's Claude account, so a session on another `CLAUDE_CONFIG_DIR` is drained on the wrong account's numbers. Read usage per session's config folder, as usage and context already follow each session's folder (`loops/usage.mjs`, `loops/host.mjs`), and drain each session on its own account's numbers. Don't touch `loops/machine*` or `loops/lib.sh` (another topic's hot files).

**Acceptance criteria:**

- Unit test (`loops/drain.test.mjs`): two sessions on two config folders, one over the drain line and one under; only the one over drains.

## Slice 19: Plans slice small: a budget the plan check enforces

Stack: no · Reads: plans/fixes-rules.md, loops/docs/planner.md · Tests: unit · Blocked by: none · Check: loops/check-plan.test.mjs

**Build (RISA-881, first half; the slice check's half is RISA-1005):** give the planner an elephant-carpaccio slicing rule and have the plan check hold plans to it. In `loops/docs/planner.md`, beside the tracer-bullet rule: a slice's budget is about 4 files changed, one test file, and expected context under ~100k (a starting point, judged later with RISA-883); its fields line names that test file in a new `Check: <test file>` field (the narrow check the slice runs, RISA-1005); no two slices in one wave name the same test file; the slice's fixed cost (worktree, session, prompt, check, review, merge) must stay a small share of it, so don't split below a real change. Keep the doc within its budget (`pnpm docs:budget`): trim as much as you add. In `loops/check-plan.mjs`, warn (not fail) on a slice naming more than about 4 files in backticks under Build, a slice with no `Check:` field or with more than one test file in it, and two slices in the same wave sharing a `Check:` file (a slice's wave is the slices sharing an unmerged `Blocked by` chain or, failing that, the plan's _Status_ wave column; if that's unreadable, treat the slices after the last landed one as one wave, and say which you chose). Old plans without `Check:` keep passing, with the warning only. Update the plan template the planner prompt shows (`loops/prompts/plan.sh`) if it spells out the fields line. Teach the fields reader (`loops/slice-fields.mjs`) the `Check` field, so a plan naming it isn't read as incomplete (today `risa prompt slice` says "unknown field Check" and falls back to defaults). Don't touch `loops/docs/orchestrator.md` or the slice prompt (RISA-1005's).

**Acceptance criteria:**

- Unit test (`loops/check-plan.test.mjs`): a fixture plan with a 6-file slice, a slice with no `Check:`, and two slices in one wave sharing a `Check:` file gets one warning each and still exits 0; a plan within budget gets none.
- Unit test (`loops/slice-fields.test.mjs`): a fields line with `Check: <file>` parses complete, the file returned.

## Slice 20: The slice check runs only the slice's own check

Stack: no · Reads: plans/fixes-rules.md, loops/docs/project-config.md, loops/docs/orchestrator.md · Tests: unit · Blocked by: 19 · Check: loops/check-run.test.mjs

**Build (RISA-1005):** a project config key for a command that runs one test file (`commands.testFile`, the file appended; Risa's `pnpm exec vitest run`; the runner differs per project, so it's config, never hard-coded vitest), documented in `loops/docs/project-config.md` and set in `risa.json`. On a slice branch, `risa check --quick` reads the slice's `Check:` field from the plan (slice 19's) and runs typecheck, lint, format and that file through `commands.testFile` instead of every unit test (`loops/check-run.sh` or `loops/check-hook.sh`, wherever the slice mode picks its tests; reuse the plan reader `check-plan.mjs` or `prompt.sh` already has). No `Check:` field or no `commands.testFile`: the slice check runs as now. The full check stays at the wave's gate. Say so in the slice prompt's check line (`loops/prompts/slice.sh`), and in `loops/docs/orchestrator.md` that the orchestrator splits only a slice that comes back over budget (the planner owns the breakdown; trim as much as you add). Over 12 files, stop and say so.

**Acceptance criteria:**

- Unit test (`loops/check-run.test.mjs`): on a slice branch of a fixture repo whose plan names `Check: a.test.mjs`, the quick check runs only that file through the configured command; with no `Check:` or no key, it runs the unit tests as now.

## Slice 21: rotate's standing close sees landed topics

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/rotate.test.mjs

**Build (RISA-1003):** `standingClose`'s simulated pick in `loops/rotate.mjs` leaves out `facts.landed`, so a landed-but-planned row can count as runnable work (or not) differently from the dispatcher's own pick: the topic closes, then the dispatcher restarts it. Gather the landed-topic facts the way `loops/dispatch.mjs` does for `pick` (landed.mjs's `landedTopics`; reuse, don't copy) and pass them in, so `landedWhy` (rule 8 in `loops/dispatch-pick.mjs`) applies the same in both.

**Acceptance criteria:**

- Unit test (`loops/rotate.test.mjs`): a standing topic whose only waiting work is a landed-but-planned row decides as the dispatcher's pick would on the same facts.

## Slice 22: The watch-off override releases stall-marked sessions

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch.test.mjs

**Build (RISA-1004):** with `RISA_USAGE_WATCH=off`, a dead session with an outstanding stall mark is still held out of `pick()`'s reopen (the stalled-session lookup in `loops/dispatch.mjs`, `stalledSessions`), and its resume waits for its recorded reset. Apply `drainSettings`' watch-off override to that lookup too, so the watch off releases it.

**Acceptance criteria:**

- Unit test (`loops/dispatch.test.mjs`): a dead stall-marked session is held with the watch on and reopened with `RISA_USAGE_WATCH=off`.

## Slice 23: Keep-alive and session requests obey the work switch

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/keep-alive.test.mjs

**Build (RISA-926):** the machine config's work switch (`loops/machine.mjs`, `facts.work` in the dispatcher, rule 9 in `loops/dispatch-pick.mjs`) gates start, plan and queue only; `loops/keep-alive.mjs` and `loops/session-requests.mjs` don't read it, so a repo with work off still gets its backlog and inbox sessions opened. Have both read the same switch (reuse machine.mjs's reader) and open nothing for a repo whose work is off, saying why in the line they log. Leave `loops/machine*` itself alone unless the reader isn't exported.

**Acceptance criteria:**

- Unit test (`loops/keep-alive.test.mjs`, plus `loops/session-requests.test.mjs` for its half): with work off, neither opens a session and each says why; with work on, both act as now.

## Slice 24: A dispatcher re-execs onto the release risa points to

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-release.test.mjs

**Build (RISA-981, high priority on the user's word):** a dispatcher started from a release install (`~/.risa/releases/<tag>/`) hashes its own frozen release folder at start and each tick (`codeHash`, `CODE_AT_START` in `loops/dispatch.mjs`), so it never sees a new install, while `risa status` (`loops/status-extra.mjs`) compares the current tool's checkout and says "it re-execs before its next tick", an hour on. Between ticks, resolve the code `risa` now points to (the same resolution `bin/risa` uses for the installed release link; reuse it, don't copy) and compare that folder's hash; changed, re-exec into that folder's `dispatch.mjs` (`process.execve`, as now), not its own path. A dispatcher run from a checkout keeps today's behaviour. Have `status-extra.mjs` compare the same target, and print `lastTickAt` beside `last:` (that line is the last logged change, not the last tick). Keep `loops/dispatch.mjs`'s change to the code-staleness path (slice 22 edits its stall lookup; slice 25 its CLI).

**Acceptance criteria:**

- Unit test (a new `loops/dispatch-release.test.mjs`): two fake release folders and a link moved from one to the other; the staleness check reads stale and names the new folder's `dispatch.mjs` as the re-exec target; a checkout-run dispatcher reads as now.
- Unit test (`loops/status-extra.test.mjs`): status names the same target and shows the last tick's time.

## Slice 25: risa dispatch --restart

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-restart.test.mjs

**Build (RISA-1009):** a command a backlog agent can run to restart the dispatcher on the current release, so a new pin or install doesn't need the user at the terminal: `risa dispatch --restart` stops the running one (as `--stop` does: TERM, wait for its lock to free) and starts a new one through `risa` (so on the release it points to now), detached from the caller's shell (or in its own tab the way the dispatcher is started today; find how `risa recover` or `risa start` opens it and reuse that), keeping its `--every` and the keep-alive state a stop would otherwise clear (it isn't the user's stop). No dispatcher running: it starts one. Print one line: old pid, new pid, the code it runs. Add the flag to the usage line and the header comment (`loops/dispatch.mjs`'s CLI; leave its staleness code to slice 24 and its stall lookup to slice 22).

**Acceptance criteria:**

- Unit test (a new `loops/dispatch-restart.test.mjs`): with a fake running dispatcher (a stub process holding the lock), `--restart` ends it and starts one new one detached, keep-alive kept; with none running it starts one.

## Slice 26: machinery.md ends with its worktrees section again

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/doc-sections.test.mjs

**Build (RISA-1010, for the v0.1.8 release with RISA-981):** `loops/docs/machinery.md` ends with a stub `## The context watch` (2b02eab, wave 3's fold-in) after `## Worktrees and leases`, and a project's additions continue the generic doc's last section (`loops/doc.mjs`), so Caretook's worktree lines land under the stub. Move the stub's lines up to sit before `## Worktrees and leases` (or fold them into the section they belong to), leaving `Worktrees and leases` last; nothing else in the doc changes. Then pin each generic role doc's last heading so a fold-in can't move it again: a new `loops/doc-sections.test.mjs` listing, for each `loops/docs/*.md`, the heading it must end with (read today's after the fix), failing with a line that says a project's additions continue that section.

**Acceptance criteria:**

- Unit test (a new `loops/doc-sections.test.mjs`): each generic doc ends with its pinned heading; machinery.md's is `## Worktrees and leases`.

## Slice 27: The planner prompt and plan skeptic use the new slice budget

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/skeptics.test.mjs

**Build (RISA-1011):** `loops/skeptics.mjs`'s `SLICE_SIZE_RULE` and the planner prompt `loops/prompts/plan.sh` still say "about 8 files". Bring both to `loops/docs/planner.md`'s budget (slice 19: about 4 files changed, one test file named in the fields line's `Check:` field, no two slices in a wave sharing it), reading the doc's wording rather than inventing new. Update `loops/prompt.test.mjs`, `loops/skeptics.test.mjs` and `sample-project/prompt-golden.txt` to match. Nothing else changes.

**Acceptance criteria:**

- Unit test (`loops/skeptics.test.mjs`): the plan skeptic's brief states the 4-file, one-`Check:`-file budget and no longer says 8 files; the golden prompt matches.

## Slice 28: A slice's model is in its fields line

Stack: no · Reads: plans/fixes-rules.md, loops/docs/planner.md · Tests: unit · Blocked by: 27 · Check: loops/slice-fields.test.mjs

**Build (RISA-882):** every slice runs on Opus because nothing says which may not. Add an optional `Model: opus|sonnet` field to the fields line (default opus; sonnet only for a slice whose Build spells out each edit, the handbook's _Models_ rule): `loops/slice-fields.mjs` parses it (an unknown model is an error naming the two), `risa prompt slice` / `risa slice` print the model the orchestrator should spawn on in their output (one line; find where `risa slice` prints its worktree), and one sentence in `loops/docs/planner.md` and the template in `loops/prompts/plan.sh` (trim as much as you add). Haiku stays a helper's model, never a slice's. Plan skeptics stay on Opus.

**Acceptance criteria:**

- Unit test (`loops/slice-fields.test.mjs`): `Model: sonnet` parses, no field reads opus, `Model: haiku` is refused with the line naming opus and sonnet.

## Slice 29: The backlog session hands off without asking, and its brief is followed

Stack: no · Reads: plans/fixes-rules.md, loops/docs/backlog.md · Tests: unit · Blocked by: none · Check: loops/prompt.test.mjs

**Build (RISA-886, RISA-889):** on "hand off" the backlog prompt (`loops/prompts/backlog.sh`, the hand-off bullet) asks which mode; drop the question: the session writes a short brief when it has work in hand or the user gave instructions with the hand-off, and none otherwise, its call. When the user's hand-off message carries instructions, the brief records them as directives under their own heading. A fresh session started with `--brief` that has directives follows them as its first task instead of the opening poll (the `asks --short` line still comes first); a brief without directives keeps today's start. Say so in `loops/docs/backlog.md`'s hand-off sentence (trim as much as you add). Don't touch `loops/rotate.sh`.

**Acceptance criteria:**

- Unit test (`loops/prompt.test.mjs`): the guide's hand-off bullet asks nothing; a backlog prompt with a brief holding directives tells the session to carry them out before any poll; one with a plain brief keeps the poll.

## Slice 30: prd status and dispatch --dry-run print a hold's reason

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/ls.test.mjs

**Build (RISA-986):** slice 4 (RISA-477) records a hold's reason and date in the registry and prints them in `prd list`. Print them beside the hold in `prd status` (`loops/ls.sh`) and in `risa dispatch --dry-run`'s line for a held row (`loops/dispatch.mjs`, the dry-run printing only), reading them through `backlog/registry.mjs`'s reader (reuse, don't parse the table again). A hold with no reason prints as now.

**Acceptance criteria:**

- Unit test (a new `loops/ls.test.mjs`, on a fixture registry): a held row with a reason shows it and its date; one without shows the hold alone. Plus one case in `loops/dispatch.test.mjs` for the dry-run line.

## Slice 31: Inner test waits scale with load (land-unsynced, rotate)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/land-unsynced.test.mjs

**Build (RISA-994, first half):** slice 17 scaled vitest's limits with load (`vitest.config.mjs`, `testLimits`), but waits inside tests and the scripts they drive have fixed clocks, so `loops/land-unsynced.test.mjs` (a 38.6 s run past its limit at load ~30) and `loops/rotate.test.mjs` ("timed out waiting") still fail under load. Give the tests one helper that scales a wait by the same load factor (export it beside `testLimits` or in `loops/test-env.mjs`; reuse the load read, don't copy it) and use it for those two files' waits, or pass a scaled timeout to the script they drive through its existing knob. Find each wait's cause first: a wait that is slow because it does needless work gets faster, not longer.

**Acceptance criteria:**

- Unit test: the helper's wait rises with a given load (through a knob) and is unchanged at low load; `land-unsynced` and `rotate` use it.

## Slice 32: Inner test waits scale with load (ask, sessions, bye)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: 31 · Check: loops/ask.test.mjs

**Build (RISA-994, second half):** with slice 31's helper, scale the in-test and script waits that still fail under load: `loops/ask.test.mjs` (`RISA_ASK_NOTIFY_TIMEOUT` and its hang cases), `loops/sessions.test.mjs` ("prd-t isn't running") and `loops/bye.test.mjs` ('lists each open thing…', the hand-off line). Same rule: find each wait's cause first. If one isn't a wait at all (a race, leaked session state), fix that and say so in the hand-off.

**Acceptance criteria:**

- Unit test: the three files pass with the helper's knob set to a high load (no real load needed), and at low load their waits are as now.

## Slice 33: package.json's version keeps up with the release tags

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/tooling-lint.test.mjs

**Build (RISA-1006):** `package.json` says 0.1.2 though v0.1.8 is tagged. Releases are cut by hand (`git tag`), so add a check: `loops/tooling-lint.mjs` fails, in one line, when the newest `v*` tag reachable from HEAD is above `package.json`'s version (no tags, as in a shallow CI checkout: skip, saying so). Bump `package.json`'s version to the newest tag (0.1.8). Say in the release note of `loops/docs/machinery.md`, or wherever the release steps are written (find it; trim as much as you add), that a release bumps the version first, then tags.

**Acceptance criteria:**

- Unit test (`loops/tooling-lint.test.mjs`, a fixture repo): a tag above the version fails with the line, an equal or lower one passes, no tags skips.

## Slice 34: dispatch --restart stops nothing when it can't start one

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-restart.test.mjs

**Build (RISA-1012):** `risa dispatch --restart` (`loops/dispatch.mjs`, the restart path) stops the dispatcher, then opens a tab through `loops/open-session.sh`, which with no iTerm2 (headless) prints the command and exits 0, so the restart waits out its timeout with dispatching stopped. Before stopping, check a tab can open (the same check `dispatch` itself makes, "dispatch needs iTerm2"); if it can't, start the new one as a detached process instead (keep-alive kept, as now), or refuse before stopping anything, saying why. Pick one and say why in the hand-off. Touch only the restart path.

**Acceptance criteria:**

- Unit test (`loops/dispatch-restart.test.mjs`): with no tab available, the running dispatcher is either still running (refused) or replaced by a detached one; never stopped with none started.

## Slice 35: risa status's last tick is a real heartbeat

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/status-extra.test.mjs

**Build (RISA-1013):** `risa status` shows the last tick from `stuck.lastTickAt` (`loops/status-extra.mjs`), which the stuck watch writes only when it runs (`loops/dispatch.mjs` near line 1002), so a usage-limited, paused or `RISA_STUCK_WATCH=off` dispatcher looks stalled. Record a top-level `lastTickAt` in the dispatcher's state on every tick, whatever it decides (the tick's entry, not the stuck watch), and have status read it (falling back to `stuck.lastTickAt` for state written by an older release). Leave the stuck watch's own field to it.

**Acceptance criteria:**

- Unit test (`loops/status-extra.test.mjs`, plus one in `loops/dispatch.test.mjs`): a paused tick still writes the heartbeat; status shows it, and reads an old state's `stuck.lastTickAt`.

## Slice 36: land takes Codex's approval behind docs-only commits

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/codex-review.test.mjs

**Build (RISA-1014):** `risa land` needs Codex's clean verdict on the PR's head, so a _Status_ commit after Codex approved forces `--no-review`. The CI gate already accepts a verdict on an earlier commit when everything after it is docs and tooling (`loops/land.sh`'s tier gate, `exempt_re`). Apply the same rule to the review gate (`loops/codex-review.mjs`, its verdict on the head, and `loops/land.sh` near line 767): clean on an earlier commit of the PR, with only Markdown or plan files changed after it, reads as clean, and land's report says which commit Codex approved. Reuse the gate's file rule; don't write a second one. Anything else after the approval still needs a review.

**Acceptance criteria:**

- Unit test (`loops/codex-review.test.mjs`): clean on an earlier commit with only a plan file after it reads clean naming that commit; with a code file after it, not clean.

## Slice 37: dispatch --allow <topic>: one topic past the drain line

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/drain.test.mjs

**Build (RISA-813):** between the drain line (95%) and the stop (98%) nothing starts or plans, and the only way past is `RISA_USAGE_WATCH=off`, which turns the whole watch off. Add `risa dispatch --allow <topic>` (and `--allow none` to clear): it writes a file the dispatcher reads each tick, the way `--cap` writes `.loops/.prd-cap` (reuse that pattern, no restart), and lets that topic start, plan or resume between the line and the stop. Everything still ends at the stop. Show the allowance in `--dry-run` and in the drain's log line. Keep `loops/dispatch.mjs`'s change to its CLI and the drain check (`loops/drain.mjs`).

**Acceptance criteria:**

- Unit test (`loops/drain.test.mjs`): at 96% the allowed topic starts and another doesn't; at 98% neither does; `--allow none` clears it.

## Slice 38: Token use priced by model and cache kind

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/token-price.test.mjs

**Build (RISA-883):** token counts hide cost (cache writes are ~3% of tokens but ~30% of cost). Add `loops/token-price.mjs`: given a session transcript folder (Claude Code's JSONL transcripts under a config folder's `projects/`, as `loops/usage.mjs` and `loops/host.mjs` find them; reuse) and a cutoff date, it prints price-weighted use before and after the cutoff, by model and by kind (input, output, cache write, cache read), with totals and the change. Prices in one table at the top of the file, per model, with the date they were read (from the claude-api skill's pricing reference). Run as `node loops/token-price.mjs --since <date> --cutoff <date> [--dir <projects folder>]`; no new `risa` command, no dependency. Don't touch `loops/cost*` (RISA-560's).

**Acceptance criteria:**

- Unit test (a new `loops/token-price.test.mjs`, fixture transcripts): the totals match the table's prices by kind, a cache write costs more than the same tokens read, and the before/after split falls at the cutoff.

## Slice 39: risa slice refuses a slice its committed plan lacks

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/new.test.mjs

**Build (RISA-1015, first part):** `risa slice` (`loops/new.sh`, where it reads `plan_text` from the committed `prd/` tip) cuts the slice branch even when that commit's plan has no `## Slice <n>` heading (the section is still uncommitted in the integration worktree), so the slice's `Check:` field is missing on its branch and the slice check silently runs the full suite. Refuse instead, exit 1, with one line saying the slice's section isn't in the committed plan and to commit the plan first; a topic with no plan file at all starts as now.

**Acceptance criteria:**

- Unit test (a new `loops/new.test.mjs`, on a throwaway repo): a slice whose heading is only in the working tree's plan is refused with that line and no branch made; once committed, it starts.

## Slice 40: The tooling join runs only the slice's Check file on a slice branch

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/check-hook.test.mjs

**Build (RISA-1015, second part):** on a slice branch whose slice names a `Check:` file, the quick check still adds the whole tooling suite for any diff under `loops/` (the tooling join after the hook, `loops/check-hook.sh`'s `tooling` step into `check-tooling.mjs`), so in this repo the narrow check saves nothing. On a slice branch with a `Check:` file, the tooling step runs only that file (when it is a tooling test) or nothing more; with no `Check:` field, or off a slice branch, it runs as now. Reuse `slice_check`'s read of the field; don't read the plan twice.

**Acceptance criteria:**

- Unit test (`loops/check-hook.test.mjs`): a slice branch with `Check:` and a diff under `loops/` runs only that file in the tooling step; without `Check:` the whole tooling suite runs as now.

## Slice 41: check-plan reports an unknown Model value

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/check-plan.test.mjs

**Build (RISA-1015, third part):** `loops/check-plan.mjs` (`risa check-plan --plan`) passes a fields line with `Model: haiku` or any other unknown value silently, though `loops/slice-fields.mjs` refuses it. Report it as an error naming the slice and the allowed models, taking the parse and its message from `slice-fields.mjs` (reuse; don't list the models a second time).

**Acceptance criteria:**

- Unit test (`loops/check-plan.test.mjs`): a plan with `Model: haiku` on one slice fails naming that slice and opus and sonnet; `Model: sonnet` and no field pass.

## Slice 42: risa review reads docs-only commits after Codex's approval as clean

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/review.test.mjs

**Build (RISA-1016, first part):** `risa land` passes `codex-review.mjs --docs="$docs_re"` (RISA-1014), so a clean verdict on an earlier commit carries over Markdown-only commits after it; `loops/review.sh` (its calls to `codex-review.mjs`) doesn't, so `risa review` reads such a PR as stale and asks for a re-review. Pass the same `--docs="$docs_re"` (from `loops/lib.sh`; don't define it again).

**Acceptance criteria:**

- Unit test (`loops/review.test.mjs`, with stubbed `gh`): a PR clean on an earlier commit with only a Markdown commit after it reads clean; a code commit after it still reads stale.

## Slice 43: risa ready's Codex line reads docs-only commits after approval as clean

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/ready.test.mjs

**Build (RISA-1016, second part):** `pr_verdict` in `loops/lib.sh`, which `loops/ready.sh` prints as its Codex line, calls `codex-review.mjs` without `--docs`, so `risa ready` reads a PR whose commits after Codex's approval are docs only as not reviewed. Pass `--docs="$docs_re"` there, as `land.sh` does. Change only `pr_verdict` in `lib.sh`.

**Acceptance criteria:**

- Unit test (`loops/ready.test.mjs`, with stubbed `gh`): ready's Codex line reads clean for a PR clean on an earlier commit with only a Markdown commit after it, and not for a code commit after it.

## Slice 44: check-run's load-drop test doesn't read a half-written load file

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/check-run.test.mjs

**Build (RISA-1018):** `loops/check-run.test.mjs`'s "waits while busy, starts when the load drops, and logs the wait" flaked on GitHub Actions (run 46123266140) with "The load dropped to - (threshold 4)". Its `busy()` and `quiet()` stubs rewrite `RISA_LOAD_FILE` with `writeFileSync` (truncate, then write), so the gate in `loops/load-gate.mjs` can read it empty, read no load, and start as if the load had dropped. Make the stubs write atomically (a temp file renamed over it). If the gate itself reads an unreadable load mid-wait as "dropped", say so in the hand-off rather than changing the gate's rule that an unreadable load isn't busy.

**Acceptance criteria:**

- `busy()` and `quiet()` in `loops/check-run.test.mjs` replace the load file by rename, never truncate it in place.
- The test passes 20 runs in a row locally (`pnpm vitest run loops/check-run.test.mjs` in a loop), noted in the hand-off.

## Slice 45: risa anchors reports a bad Model field

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/anchors.test.mjs

**Build (RISA-1020):** `loops/anchors.mjs` prints `planBudget`'s warnings but drops its `errors` (an unknown Model, RISA-1015), so `risa anchors` passes a plan `risa check-plan --plan` refuses. Print each error on stderr as `check-plan.mjs` does (`slice <n>: <text>`, the same wording; reuse, don't restate it) and exit non-zero when there is one, after the anchor lines.

**Acceptance criteria:**

- Unit test (`loops/anchors.test.mjs`): a plan with `Model: haiku` on an unmerged slice prints that slice's error and exits non-zero; `Model: sonnet` passes as now.

## Slice 46: The slice check runs its Check file once in Risa's own repo

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/check-hook.test.mjs

**Build (RISA-1021):** with `commands.testFile` set and a Check field, `loops/check-hook.sh` runs the Check file through `testFile` (step `unit`), then the tooling step runs the narrowed tooling tests, which in Risa's own repo (`risa.json`) include the same file: it runs twice. Skip in the tooling step any file the `unit` step already ran (passed), and say so in one line. A project whose tooling tests don't overlap runs as now.

**Acceptance criteria:**

- Unit test (`loops/check-hook.test.mjs`, a sample repo with stub commands): a slice whose Check file is also a tooling test runs it once; a Check file outside the tooling tests leaves the tooling step as now.

## Slice 47: The load gate keeps waiting through an unread load

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/check-run.test.mjs

**Build (RISA-1022):** `load_gate_wait` in `loops/lib.sh` ends its busy loop on any state but `busy`, so a load file that reads `unread` mid-wait (replaced, or briefly missing) prints "The load dropped to -" and starts the check. Once it has said busy, treat `unread` as still waiting (the same poll and `RISA_LOAD_WAIT` cap); before that, `unread` goes ahead as now. Change only `load_gate_wait` in `lib.sh`.

**Acceptance criteria:**

- Unit test (`loops/check-run.test.mjs`, as slice 44's load test: the load file through `RISA_LOAD_FILE`, short poll): busy, then unread, then calm: it waits through the unread read and says the load dropped to the calm value; unread from the start doesn't wait.

## Slice 48: The lease wait test no longer flakes under load

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-1026):** `loops/lease.test.mjs` "returns once the worktree's check lease is released" flakes under load (self-recovery-2's full check at load ~13; 26/26 alone): it waits (`until`) for the `Waiting (up to 0m30s) for wt-a's check:` line, then expects the holder line (`wt-a: pnpm check (quick) (pid …`) at once, but the output it has read so far ends at the wait line. Find whether the wait command writes the two lines separately (then the test should wait for both, or the command should write them in one write) and fix the cause, not the symptom alone; a fixed sleep is no fix. Look for the same wait-then-assert shape in the file's other tests and fix those too. Say in the hand-off which it was.

**Acceptance criteria:**

- `loops/lease.test.mjs` passes 20 runs in a row under load (for example, alongside a CPU burner such as `yes > /dev/null` on several cores), and its assertions still check the wait line, the holder line and the done line.

## Slice 49: CI fetches tags so docs:headings checks for real

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: ci/workflow.test.mjs

**Build (RISA-1054):** `.github/workflows/ci.yml`'s `actions/checkout` step is shallow and fetches no tags, so `loops/docs-headings.mjs`'s `unloggedHeadingChanges` finds no `v*` tag in CI and passes vacuously. Give the checkout step what the check needs (`fetch-depth: 0`, which brings the history `git show <tag>:…` reads and the tags; or `fetch-tags: true` with enough depth, if that suffices: say which and why in the hand-off). Keep the workflow's flow-style, line-based shape that `ci/workflow.test.mjs` reads.

**Acceptance criteria:**

- Unit test (`ci/workflow.test.mjs`): the checkout step fetches the full history (or tags with what `git show <tag>:path` needs), so a shallow, tagless checkout fails the test.

## Slice 50: Risa's format command ignores unknown files

Stack: no · Reads: plans/fixes-rules.md · Tests: none · Blocked by: none

**Build (RISA-1062):** `risa.json`'s `commands.format` is `pnpm exec prettier --write`, so the slice brief's format step fails when the diff has a shell script. Make it `pnpm exec prettier --write --ignore-unknown`, as `loops/fixture-project/risa.json` already has. Change only that line.

**Acceptance criteria:**

- `pnpm exec prettier --write --ignore-unknown loops/lib.sh AGENTS.md` exits 0 and leaves `loops/lib.sh` unchanged; `pnpm check` passes.

## Slice 51: recover.test.mjs splits along its describe groups

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-1066):** `loops/recover.test.mjs` (about 1,100 lines, five top-level `describe` groups) runs as one slow file. Split it as `land.test.mjs` was: move the shared throwaway repo, fakes (`FAKE_LSOF`, `FAKES`, the stub hook config) and helpers into `loops/recover-fixture.mjs` (a header comment saying what it sets up, a `useRecoverRepo()`-style hook like `land-fixture.mjs`'s `useLandRepo()`), and give each group or pair of groups its own file: `recover.test.mjs` (the dry run), `recover-down.test.mjs` (down and recover, with and without the dispatcher), `recover-down-stuck.test.mjs` (down when the dispatcher won't stop) and `recover-unattended.test.mjs` (the lock, the gated dispatcher, its intent, the migrate marker), or a grouping close to it. Move tests verbatim: no test added, dropped or weakened; only imports and the setup move. Each new file keeps a header comment saying what it covers.

**Acceptance criteria:**

- The same test names pass before and after (`pnpm exec vitest run loops/recover` lists every old test once); no new file is over about 400 lines; `pnpm check` passes.

## Slice 52: rotate.test.mjs splits along its describe groups

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-1068):** `loops/rotate.test.mjs` (about 1,300 lines, six top-level `describe` groups) runs as one slow file. Split it as `land.test.mjs` was: the shared throwaway repo, stub claude, `plan()` and the other helpers into `loops/rotate-fixture.mjs` (a header comment saying what it sets up), and the groups into files such as `rotate.test.mjs` (the pure part, `pnpm prd rotate`, its standing-topic run), `rotate-into.test.mjs` (`rotate-into.sh`), `rotate-self.test.mjs` (`--self`, the inbox session) and `rm-done.test.mjs` (`pnpm prd rm` marks a finished PRD done), or a grouping close to it. Every new test file keeps the scaled waits (`import { BASE, scaledWait } from "./test-limits.mjs";` and its `vi.setConfig(…)` line, RISA-994), and `loops/test-limits.test.mjs`'s "scales %s's waits" list names each of them in place of `rotate.test.mjs` alone. Move tests verbatim: no test added, dropped or weakened.

**Acceptance criteria:**

- The same test names pass before and after (`pnpm exec vitest run loops/rotate loops/rm-done` lists every old test once); `loops/test-limits.test.mjs` passes naming each new file; no new file is over about 400 lines; `pnpm check` passes.

## Slice 53: The slice check's budget allows for the steps it will run

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-1073):** `loops/check-budget.mjs` takes its budget from the last passing runs of the same mode and branch kind, whatever steps they ran, so a slice touching `loops/` (which adds the tooling step) gets a budget from slice runs without it (a 15 s median, 705 s at load ~21) and `loops/check-run.sh` stops it in the tooling step with nothing failed (exit 124). The check log records each run's step times (`check-times.mjs`, `stepTimes`): make the budget allow for the steps this check will run, for example by taking only samples that ran the same steps (falling back as now with too few), or by summing a per-step usual time; choose, and say why in the hand-off. `check-run.sh` passes what the budget needs (the steps it will run) to `check-budget.mjs`; keep its fallback when the budget script fails. Keep the header comment in `check-budget.mjs` true.

**Acceptance criteria:**

- Unit test (`loops/check-budget.test.mjs`): fast slice runs without the tooling step and slower ones with it; a check that will run the tooling step gets a budget from the slower ones (or their step sums), one without it keeps the fast budget, and too few matching samples falls back as before.

## Slice 54: The test environment clears CLAUDE_CONFIG_DIR

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/test-env.test.mjs

**Build (RISA-1076):** with `CLAUDE_CONFIG_DIR` set in the shell (a session on a second Claude account), `loops/usage.test.mjs`, `loops/drain.test.mjs` and the drain tests in `loops/dispatch.test.mjs` see no usage reading and 10 fail; with it unset they pass. `hermeticEnv` in `loops/test-env.mjs` drops the session's `RISA_*` and `CLAUDE_CODE_*` variables but not this one: add it to the list it clears (`SESSION_VARS`), so no test inherits the session's config folder; a test that needs one sets its own. Confirm the cause first (run the three files with the variable set, before and after). If a test still fails with it cleared, the cause is elsewhere: say so in the hand-off rather than editing `loops/dispatch.test.mjs` (slice 56 moves it).

**Acceptance criteria:**

- Unit test (`loops/test-env.test.mjs`): `hermeticEnv` drops an inherited `CLAUDE_CONFIG_DIR`.
- `CLAUDE_CONFIG_DIR=/tmp/elsewhere pnpm exec vitest run loops/usage.test.mjs loops/drain.test.mjs` passes, noted in the hand-off.

## Slice 55: check-run's tests pass on a detached checkout

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/check-run.test.mjs

**Build (RISA-1085):** `loops/check-run.test.mjs` fails on GitHub's pull_request runs (run 46172609471 on PR #36: `expected '' not to be ''`): a PR run checks out a detached merge commit, so `git branch --show-current` is empty, and the test expects the logged branch not to be empty (`expect(runs[1].branch).not.toBe("")`); the budget test beside it reads the checkout's own branch for its samples and matches `on \w+ branches`. Make the tests independent of the checkout they run in: run the check in a throwaway repo on a named branch (as the file's slice-branch tests do), or assert what `loops/check-run.sh` really logs for a detached checkout; choose, and say why in the hand-off. If `check-run.sh` or `loops/check-budget.mjs` itself misbehaves on a detached checkout (an empty branch kind), say so in the hand-off and fix only what the test shows wrong.

**Acceptance criteria:**

- Unit test (`loops/check-run.test.mjs`): the file passes in a detached checkout (`git checkout --detach` in a throwaway clone or worktree, noted in the hand-off) and on a named branch.

## Slice 56: dispatch.test.mjs splits along its describe groups

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none

**Build (RISA-1069):** `loops/dispatch.test.mjs` (about 2,400 lines, 17 top-level `describe` groups) runs as one slow file. Split it as `land.test.mjs`, `recover.test.mjs` and `rotate.test.mjs` were: move the shared throwaway repo, stubs and helpers into `loops/dispatch-fixture.mjs` (a header comment saying what it sets up, a `useDispatchRepo()`-style hook like `land-fixture.mjs`'s `useLandRepo()`), and give related groups a file each, for example `dispatch.test.mjs` (the pure parts, one tick per action, the load gate and rules), `dispatch-code.test.mjs` (the code check between ticks, re-exec), `dispatch-lock.test.mjs` (the lock, pause, resume, stop, stale lock, tidy), `dispatch-deaths.test.mjs` (deaths and the reopen ask, defaults on silence, the pickup), `dispatch-keep-alive.test.mjs` (the session-request, keep-alive and inbox ticks), `dispatch-stuck-tick.test.mjs` (the stuck decision and tick; `dispatch-stuck.test.mjs` exists already) and `dispatch-drain.test.mjs` (the drain), or a grouping close to it. Move tests verbatim: no test added, dropped or weakened; only imports and the setup move. Each new file keeps a header comment saying what it covers and any `vi.setConfig(…)` or scaled wait (`loops/test-limits.mjs`) the old file had; if `loops/test-limits.test.mjs` or another list names `dispatch.test.mjs`, name each new file there.

**Acceptance criteria:**

- The same test names pass before and after (`pnpm exec vitest run loops/dispatch` lists every old test once); no new file is over about 400 lines (say so in the hand-off where a single group is longer); `pnpm check` passes.

## Slice 57: The tests hold up at a load of 30 to 40

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/test-limits.test.mjs

**Build (RISA-1096):** with the load-aware limits (`loops/test-limits.mjs`, `loadScale` in `loops/check-budget.mjs`: the load against 15, capped at 3 times) a full check at load 33-40 on 16 cores still had 15-21 failures, nearly all timeouts, in files that pass alone (land-unsynced, recover-down, recover-unattended, rotate, rotate-into, rotate-standing, stack, ask, dispatch-deaths, notices and others; rotate tests ran 45-77 s against a limit near 50 s). The tests slow down faster than the limits grow, and the run itself adds to the load. Measure first (a run of two or three of those files beside a CPU burner, such as `yes > /dev/null` on enough cores to hold the 1-minute load near 35, with `RISA_LOAD_GATE=off`), then choose and say why in the hand-off: fewer Vitest workers as the load rises (`vitest.config.mjs`, from the same `testLoad()` reading, so a busy machine's run stops adding to its own load), a steeper or higher scale for the test limits alone (leave the check budget's own scale as it is), or both. Keep today's limits and worker count at a load of 15 or under. Don't change the load gate's wait or threshold (`loops/load-gate.mjs`, `load_gate_wait`): if the measurements say the full check should wait longer there instead, say so in the hand-off. Keep the header comments in `vitest.config.mjs` and `loops/test-limits.mjs` true.

**Acceptance criteria:**

- Unit test (`loops/test-limits.test.mjs`): what the config computes for a load of 38 (through `RISA_TEST_LOAD`, not the machine's load) differs from a load of 10 as chosen (fewer workers, higher limits, or both), and a load of 15 or under gives today's values.
- The files measured pass beside the burner at a 1-minute load near 35, the numbers before and after noted in the hand-off.

## Slice 58: dispatch-restart's SIGKILL test no longer flakes

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-restart.test.mjs

**Build (RISA-1101):** `loops/dispatch-restart.test.mjs` "the dispatcher logs why it exits (RISA-1037) > a SIGKILLed one leaves its lock and no mark: status reads dead" failed once in CI (run 46193680735 on prd/ship, 73d2ebbf, a branch that touched no tooling; read which assertion failed with `gh run view 46193680735 --log-failed`). Find the race before changing anything: what the group's `start()` waits for before it returns (a kill before the dispatcher has written its lock, its state or its "started" line leaves no lock for status to call dead), and whether a tick in flight when the KILL arrives can leave a child that writes the state or the log afterwards. Fix the cause in the test (wait for what the assertions need, never a fixed sleep), and look for the same shape in the group's other tests. Don't edit `loops/dispatch.mjs` (cross-machine-messages' hot file): if the dispatcher itself is wrong, say so in the hand-off. A change to `loops/dispatch-fixture.mjs` is an added option only, changing nothing for the other dispatch tests that share it.

**Acceptance criteria:**

- Unit test (`loops/dispatch-restart.test.mjs`): the test passes 20 runs in a row beside a CPU burner (`yes > /dev/null` on several cores, stopped afterwards), its assertions still checking the lock left, no stop mark, and status reading dead; the cause and the count noted in the hand-off.

## Slice 59: dispatch-code's re-exec test waits for the log before reading it

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-code.test.mjs

**Build (RISA-1105):** `loops/dispatch-code.test.mjs` "re-exec on new code (B-809) > a landing on the main checkout re-execs the running dispatcher between ticks" failed in CI with ENOENT on the fixture's `.dispatch.log` (run 46198798378, PR #54). Its first wait is `until(() => existsSync(join(loops, ".dispatch.json")) && /started \(pid/.test(logText()))`: the state file can exist before the log does, and `logText()` then throws out of `until` instead of reading as not yet. Confirm that from the run's log, then make the wait hold until the log exists (in the test, or by an added option on the log reader if it lives in `loops/dispatch-fixture.mjs`: changing nothing for the other dispatch tests that share it). Fix the same read-before-it-exists shape in the file's other waits. Don't edit `loops/dispatch.mjs` (cross-machine-messages' hot file) or `loops/dispatch-restart.test.mjs` (slice 58's).

**Acceptance criteria:**

- Unit test (`loops/dispatch-code.test.mjs`): no wait in the file reads the log before it exists; the file passes 20 runs in a row beside a CPU burner (stopped afterwards), the count noted in the hand-off.

## Slice 60: Entry points use isMain (loops, anchors to land-skeptic)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/doc.test.mjs · Model: sonnet

**Build (RISA-1093, first part):** an entry point guarded by `import.meta.url === pathToFileURL(process.argv[1] ?? "").href` (or `process.argv[1] === fileURLToPath(import.meta.url)`) does nothing, exit 0, when node is given a symlink to it. In each of these eleven files replace the guard's condition with `isMain(import.meta.url)` from `loops/is-main.mjs` (`import { isMain } from "./is-main.mjs";`), keeping the guarded statement or block exactly as it is, and drop the `pathToFileURL` or `fileURLToPath` import where nothing else in the file uses it: `loops/anchors.mjs`, `loops/autostart.mjs`, `loops/bye.mjs`, `loops/captain.mjs`, `loops/codex-review.mjs`, `loops/cost.mjs` (its guard also has `existsSync(process.argv[1] ?? "") &&`: `isMain` covers that, drop it), `loops/doc.mjs`, `loops/finish.mjs`, `loops/inventory-facts.mjs`, `loops/land-journal.mjs`, `loops/land-skeptic.mjs`. No other change to any of them, and no other file (slices 61 and 62 take the rest).

**Acceptance criteria:**

- Unit test (`loops/doc.test.mjs`, one case, as `loops/is-main.test.mjs`'s last one does it): `loops/doc.mjs` run through a symlink in a temp folder prints the doc it is asked for, not nothing.
- None of the eleven files compares `process.argv[1]` itself any more.

## Slice 61: Entry points use isMain (loops, landed to slice-brief)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/slice-brief.test.mjs · Model: sonnet

**Build (RISA-1093, second part):** as slice 60, for these eleven files: replace the guard's condition (`import.meta.url === pathToFileURL(process.argv[1] ?? "").href`) with `isMain(import.meta.url)` from `loops/is-main.mjs` (`import { isMain } from "./is-main.mjs";`), keeping the guarded statement or block exactly as it is, and drop the `pathToFileURL` import where nothing else in the file uses it: `loops/landed.mjs`, `loops/load-gate.mjs`, `loops/message.mjs`, `loops/notice.mjs`, `loops/open-session.mjs`, `loops/planner-model.mjs`, `loops/queue.mjs`, `loops/recover-lib.mjs`, `loops/session-requests.mjs`, `loops/sessions.mjs`, `loops/slice-brief.mjs`. No other change to any of them, and no other file (slices 60 and 62 take the rest).

**Acceptance criteria:**

- Unit test (`loops/slice-brief.test.mjs`, one case, as `loops/is-main.test.mjs`'s last one does it): `loops/slice-brief.mjs` run through a symlink in a temp folder with no arguments prints its usage, not nothing.
- None of the eleven files compares `process.argv[1]` itself any more.

## Slice 62: Entry points use isMain (the rest, ci, and a test that keeps it so)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: 60, 61 · Check: loops/is-main-guards.test.mjs

**Build (RISA-1093, third part):** as slices 60 and 61, switch the guard to `isMain(import.meta.url)` in `loops/slice-fields.mjs`, `loops/status-extra.mjs`, `loops/status-trim.mjs`, `loops/tidy-cli.mjs`, `loops/time-gate.mjs`, `loops/usage.mjs`, `loops/watch.mjs`, `loops/watchdog.mjs`, and in `ci/ci.mjs`, `ci/outstanding.mjs` and `ci/write-verdict.mjs` (importing the helper from the loops folder, as `ci/candidate.mjs` imports the config reader), dropping each import left unused. Then a new `loops/is-main-guards.test.mjs` that reads every non-test module under `loops/`, `ci/`, `backlog/` and `release/` and fails, naming the file, on a guard that compares `process.argv[1]` with `pathToFileURL(…)` or `fileURLToPath(import.meta.url)` directly (not the files that compare realpaths themselves, such as `loops/config.mjs`: leave those). Its one list of files still to switch is `loops/context.mjs`, `loops/dispatch.mjs`, `loops/drain.mjs`, `loops/host.mjs` and `loops/rotate.mjs` (usage-aware-drain's hot files: don't edit them; a later slice switches them and empties the list), and an entry in the list that no longer has the old guard fails too, so the list can't go stale.

**Acceptance criteria:**

- Unit test (a new `loops/is-main-guards.test.mjs`): passes on the tree; a fixture source with the old guard is reported; a listed file without it is reported.

## Slice 63: Ship's notify tells projects on other machines through risa message

Stack: no · Reads: plans/fixes-rules.md, loops/docs/ship.md · Tests: unit · Blocked by: none · Check: release/ship-smoke.test.mjs

**Build (RISA-1095):** `notify` in `release/ship.mjs` files a report in each repo of this machine's config that pins a lower `risaVersion`, then prints the placeholder `elsewhere=cross-machine-messages (RISA-1055)`. Replace the placeholder: for each project the message store knows that has no checkout in this machine's config (the facts `loops/message.mjs`'s send gathers: the store's project names and homes, the machine config's peers; reuse its `send`, don't write a second route), send one message through `send` saying the release is out and how to take it (ship can't read their pin, so the text says "if this project pins a lower risaVersion"; keep it beside `releaseReport`). Print `elsewhere=<name>` for each one sent, `elsewhere=none` when there is no store or no such project; a refused or failed send prints why on stderr and fails the phase as a failed report does, after the others were tried. Never message this project itself or one already notified through its local checkout. Update `notify`'s lines in the file's header comment and, if it names the placeholder, `loops/docs/ship.md` (trim as much as you add). Don't edit `loops/message.mjs` beyond an export the notify verb needs (slice 61 changes its last lines).

**Acceptance criteria:**

- Unit test (`release/ship-smoke.test.mjs`, its notify group): with a fixture store naming one project on another machine and one with a local checkout, notify sends one message to the first and files the local report for the second; with no store it prints `elsewhere=none` and exits 0; a failed send fails the phase.

## Slice 64: The last five entry points use isMain

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: 62 · Check: loops/is-main-guards.test.mjs · Model: sonnet

**Build (RISA-1093, last part; agreed with usage-aware-drain's orchestrator 2026-11-28, whose hot files these are):** in `loops/context.mjs`, `loops/dispatch.mjs`, `loops/drain.mjs`, `loops/host.mjs` and `loops/rotate.mjs`, replace the entry-point guard's condition at the end of the file (`import.meta.url === pathToFileURL(process.argv[1] ?? "").href`) with `isMain(import.meta.url)` and add `import { isMain } from "./is-main.mjs";` among the imports; drop the `pathToFileURL` import only where nothing else in the file uses it. Those two or three lines per file and nothing else in them: no reformatting, no other tidy (that topic merges over this). Then empty the list of files still to switch in slice 62's guards test (this slice's Check file), keeping the list and its stale-entry check for a later need.

**Acceptance criteria:**

- Unit test (slice 62's guards test, this slice's Check file): passes with its list empty; no module under the folders it reads has the old guard.
- `git diff --stat` shows at most three changed lines in each of the five files.

## Slice 65: risa ci blame and ci file read the trunk from the config

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: ci/ci-file.test.mjs

**Build (RISA-1110):** `splitAgainstDev` in `ci/ci-blame.mjs` and the flake diff in `ci/ci-file.mjs` fetch and read `origin/dev` by name, so in a repo whose trunk is `main` (Risa's own) blame answers "unknown (could not fetch dev)". Read the trunk from the project's config (`branches.trunk`, through `loops/config.mjs` as `ci/tier-data.mjs` does with `loadConfig`, or the branch forms' `trunk`), read once per command and passed through the `io` or request object the functions already take, never at import. Use it in the fetch, the `refs/remotes/origin/<trunk>` reads, the run requested on the trunk's tip (`branch:`) and the narrowed branch's name, and in the messages ("could not fetch main", "no origin/main", "blame: … against main …"). Keep the function and JSON field names (`splitAgainstDev`, `dev`, `devFailures`): other modules and tests read them; rename only words a user reads. Don't touch `ci/candidate.mjs` (staging-ship's, and dev-to-staging by design). Update the files' header comments where they say dev for the trunk.

**Acceptance criteria:**

- Unit test (`ci/ci-file.test.mjs`, or the blame test beside it that already fakes `io.git`): with a config whose trunk is `main`, blame fetches `origin main` and reads `refs/remotes/origin/main`, and a failed fetch says "could not fetch main"; with trunk `dev` the old behaviour holds.

## Slice 66: Orchestrators start on opus

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/open-session.test.mjs

**Build (RISA-1109; the dispatch.mjs and prd.sh lines agreed with usage-aware-drain's orchestrator 2026-11-28):** every other role passes `--model` (planner, backlog, inbox and hotfix on opus); a PRD orchestrator starts with none, so it runs on the account default and a rotation carries that over. Pass `--model opus` (the same default constant the others use: `open-session.mjs`'s `DEFAULT_MODEL`, prd.sh's `agent_model`) on every orchestrator start: `sessionLine` in `loops/dispatch.mjs` (the `prd` branch only; one line, nothing else in that file), the fresh and rotate commands for kind `prd` in `loops/open-session.mjs` (`modelArg`: a recorded model if the record has one, else the default; a continue keeps `--model` too, so a reopened model-less orchestrator comes back on opus), `loops/rotate-into.sh`'s orchestrator args, and the printed hints in `loops/prd.sh` (the `prd-$topic` echo near the hotfix one) and `loops/new.sh`. Update the header comments that show those command lines (`open-session.mjs`'s top, `prompt.sh`'s example line). If a golden file (`loops/sample-project/prompt-golden.txt`) or a dispatch test pins the old line, update it.

**Acceptance criteria:**

- Unit test (`loops/open-session.test.mjs`): a `prd` worktree's fresh, continue and rotate commands carry `--model opus` with no record model, and the recorded model when there is one.
- The dispatch test that reads `sessionLine` for a `prd` row (find it with `grep -l sessionLine loops/*.test.mjs`) expects `--model opus`; run it beside the Check file.

## Slice 67: Per-role soft, urgent and hard context limits, overridable in risa.json

Stack: no · Reads: plans/fixes-rules.md, loops/docs/project-config.md · Tests: unit · Blocked by: none · Check: loops/context.test.mjs

**Build (RISA-1056, its limits; agreed with usage-aware-drain's orchestrator 2026-11-28, whose hot file `loops/context.mjs` is):** today `limitOf`, `hardLimitOf` and `hardLimitFor` in `loops/context.mjs` give a soft and a hard limit per kind from env (`RISA_CONTEXT_LIMIT`, `RISA_CONTEXT_HARD_LIMIT`) and fixed defaults. Replace them with one function, `limitsFor(kind, { env, config })`, returning `{ soft, urgent, hard }` from one defaults table keyed by kind: `prd` (orchestrator) soft 120k, urgent 175k, hard 225k; `plan`, `inbox` and `backlog` soft 160k, urgent 200k, hard 225k, except as today: the inbox's hard equals its soft and a backlog session's hard is `null`. A project overrides any of the three per role in `risa.json` as `roles.<role>.context.{soft,urgent,hard}` (role names as the docs use them: `orchestrator` for kind `prd`, `planner` for `plan`, `backlog`, `inbox`); declare the keys in `loops/config.mjs`'s key list as positive integers and refuse urgent below soft or hard below urgent in its checks. Env stays the last word: `RISA_CONTEXT_LIMIT` sets every kind's soft, `RISA_CONTEXT_HARD_LIMIT` every kind's hard (still never below the soft), and a new `RISA_CONTEXT_URGENT_LIMIT` every kind's urgent; urgent is clamped between soft and hard. Read the config lazily and swallow a config that doesn't load (the hook must never fail: fall back to the defaults). Switch the callers to it: `loops/dispatch.mjs` (the two calls, one line each), `loops/rotate.mjs` (`contextHold`'s default, one line), `loops/status-extra.mjs`; keep the old exports as thin wrappers only if a test outside the Check file needs them. **Don't change `hookDecision`, `runHook` or the size record** (another topic edits them next); this slice only computes the limits and passes `soft`/`hard` in as today; `urgent` has no behaviour yet (a later slice). Update the header comment's limits paragraph and the env paragraph, and add the `roles.<role>.context` line to `loops/docs/project-config.md` (trim as much as you add).

**Acceptance criteria:**

- Unit test (`loops/context.test.mjs`, a new group): the defaults per kind; a config override for one role leaves the others; env beats config; urgent clamped; a broken config falls back to the defaults.
- Unit test (the config test file that checks `roles.*` keys): `roles.orchestrator.context.urgent` below its soft is refused.

## Slice 68: Past the urgent context limit a session takes on no new work

Stack: no · Reads: plans/fixes-rules.md, loops/docs/machinery.md · Tests: unit · Blocked by: 67 · Check: loops/context.test.mjs

**Build (RISA-1056, urgent's behaviour; decided by the ask skeptic (s44, ask a100, the user may veto it under "decided for you"); `hookDecision` agreed with usage-aware-drain's orchestrator 2026-11-28, whose slice 4 edits it next):** slice 67 gives each kind an `urgent` limit between soft and hard. Give it a behaviour in `hookDecision` (`loops/context.mjs`), passed in as a new `urgent` option beside `limit` and `hard` (`runHook` passes it from `limitsFor`; one line there). Past urgent and not past hard, the reminder comes at the crossing (a new `urgentOverAt` field in the record, cleared like `hardOverAt` when the size drops back) and every `remindMs`, as hard's does, and says: an orchestrator starts no new slice, and once the slices in flight are merged commits _Status_ and runs `rotate` (with none in flight it is a plain rotate, before the wave's CI run if need be); a planner hands over at its next commit (the hand-over `plannerHandOver` words); a backlog session hands off unasked at its next pause (`rotate --self` with a brief), not asking the user as at soft; the inbox's urgent equals its soft, so nothing changes there. Past hard, today's messages stand. Add the new reminder functions beside the others; **add a branch, don't restructure**: `hookDecision` keeps returning `{ record, message }` with the message a string or null, and the record keeps its fields (add `urgentOverAt` only). Update the header comment's limits paragraph, and the role docs in a region of their own: `loops/docs/orchestrator.md`'s _One session per wave_ bullet (one clause for past urgent), `loops/docs/backlog.md`'s soft-limit sentence (one clause), and `loops/docs/machinery.md`'s _The context watch_ (trim as much as you add in each).

**Acceptance criteria:**

- Unit test (`loops/context.test.mjs`): for an orchestrator, planner and backlog session, a size between urgent and hard gives the urgent reminder at the crossing, none again within `remindMs`, and again after it; a size back under urgent clears `urgentOverAt`; between soft and urgent the soft reminders are unchanged; the inbox's messages are unchanged.

## Slice 69: blame's notices and ci gate's messages name the trunk

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: ci/blame.test.mjs

**Build (RISA-1112):** slice 65 made `ci/ci-blame.mjs` read the trunk from the config; the words users read in `ci/blame.mjs` still say dev: the notices and filed items ("CI: … fails on dev", "Fails on dev too", "dev brake …") and the `BRAKE_NOTICE` regex that parses a brake notice back. Read the trunk as slice 65 does (`branches.trunk` through `loops/config.mjs`, once per command, passed through the `io` or request object, never at import) and put it in those strings. The parser must read both the new wording and old notices that say dev (live notices exist): widen the regex to the trunk's name or `dev`, don't swap it. In `ci/ci-gate.mjs`, the "dev synced in since …" and "what dev brought" messages name the trunk the same way. Keep function and JSON field names (`dev`, `devFailures` and the like); rename only words a user reads, and the header comments where they say dev for the trunk. Don't touch `ci/candidate.mjs`.

**Acceptance criteria:**

- Unit test (`ci/blame.test.mjs`): with trunk `main`, a filed brake notice says main and parses back; an old notice saying dev still parses; with trunk `dev` the wording is unchanged.

## Slice 70: risa ship's check runs CI again on a base whose run was cancelled

Stack: no · Reads: plans/fixes-rules.md, loops/docs/ship.md · Tests: unit · Blocked by: none · Check: release/ship.test.mjs

**Build (RISA-1127, RISA-1145):** `ciVerdict` in `release/ship.mjs` reads a cancelled newest run as a failure, and main's CI cancels in progress per ref, so a backlog push every few minutes cancels the base's run (and a rerun) before it ends (v0.2.6, v0.2.7; worked around by pushing the base to a ci/full ref). Make a cancelled newest run (only `cancelled`; a `failure` still refuses) mean "run it again on its own ref": `requireCi` then requests a run on that commit through `ci/ci-runs.mjs`'s `requestRun` (tier `full`, a branch of the form `release-v<version>`, its default wait), which pushes a `ci/` ref that no backlog push cancels, and passes on a green verdict, refusing with its link otherwise. Have `ciVerdict` return a distinct marker for the cancelled case (say `{ ok: false, cancelled: true, why }`) so it stays pure and tested; the request goes in `requireCi`, with `requestRun` reached through an injectable io so the test fakes it. Print one line when it starts the run (what and why). Add one sentence to `loops/docs/ship.md` where it describes the check (trim as much).

**Acceptance criteria:**

- Unit test (`release/ship.test.mjs`): a cancelled newest run gives the cancelled marker, a failed one doesn't; with a faked `requestRun`, a cancelled base passes on a green verdict and refuses with the run's link on a red one; a success needs no request.

## Slice 71: risa anchors counts a slice merged from the trunk's merge commits

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/anchors.test.mjs

**Build (RISA-1128):** `mergedSlices` (`loops/slice-fields.mjs`, used by `loops/anchors.mjs`) knows a slice is merged only from a table row with a merge SHA or a merged state, in the plan or `plans/<topic>-history.md`. A plan whose rows were trimmed with no history file (plans/fixes-tooling-plan.md, slices 1 to 64) reads every slice as unmerged, so anchors checks and budget-warns them all. Also count a slice merged when the checked ref's history (the `base` anchors already reads) has a commit whose subject names it: the orchestrator's merge subject `<type>(<topic>): … (slice <n>, …)` or `(slice <n>)`, scoped to this topic. Read that once (`git log --format=%s <base>`, filtered in JS), pass the subjects in as text so `checkAnchors` and `mergedSlices` stay pure; a git failure falls back to today's tables. Don't change `risa status-trim`.

**Acceptance criteria:**

- Unit test (`loops/anchors.test.mjs`): a slice with no table row but a merge subject `feat(<topic>): … (slice 3, RISA-9)` in the subjects is merged; the same subject for another topic isn't; tables still count as today.

## Slice 72: status-extra's process bound test no longer flakes under load

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/status-extra.test.mjs

**Build (RISA-1138):** the RISA-1031 bound test in `loops/status-extra.test.mjs` (around the `expect(existsSync(pids))` assertion) fails at load 22 to 24, even alone: the stub ps hasn't written its pid file before the 1 s bound kills its part. Make the test wait for what it asserts: have the stub write its pid file first thing and let the test give the bound room under load (the load-scaled timeouts slices 17, 31 and 32 added: use that helper, not a bigger constant), or assert on the bound's outcome without needing the stub to have started. Change only the test unless the bound in `loops/status-extra.mjs` takes it from a parameter the test can set.

**Acceptance criteria:**

- Unit test (`loops/status-extra.test.mjs`): the bound test passes ten runs in a row with the load raised (a busy loop on a few cores, or the load env the helper reads set to 30), and still fails if the bound stops killing the part.

## Slice 73: A slice's Check field may name a command

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/check-hook.test.mjs

**Build (RISA-1143):** `loops/check-hook.sh` splits the slice's Check field on commas and spaces into `own_files` and runs `commands.testFile` with them, so a docs-only slice whose Check is `pnpm docs:budget` fails its unit step ("failed: docs:budget,pnpm"). Tell the two apart: a Check field whose entries are all existing files (or test-file paths) works as today; one that is a command (doesn't name a file in the worktree, e.g. starts with `pnpm`) runs as one command in the unit step's place, via the same `timed unit` wrapper, and its failure is recorded under the command's text. The tooling step then has no own files to narrow to. Keep the change in `check-hook.sh` and its test; update its header comment.

**Acceptance criteria:**

- Unit test (`loops/check-hook.test.mjs`): a Check of `pnpm docs:budget` runs that command and passes when it passes, fails with its text when it fails; a Check naming a test file still runs testFile with it.

## Slice 74: ask and recover-unattended tests hold up under a loaded full run

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/ask.test.mjs, loops/recover-unattended.test.mjs, loops/recover-down.test.mjs

**Build (RISA-1171):** at load 20 to 29 the full `pnpm test` fails `loops/ask.test.mjs` 'files a question' (`osascript.args` ENOENT: the test reads the stub's args file before the stub has written it), `loops/recover-unattended.test.mjs` 'a failed reopen keeps the intent' (34 s timeout) and `loops/recover-down.test.mjs` 'recover clears the stale lock, reopens it in a background tab' (47 s); all pass alone. Make each test wait for what it asserts (poll for the stub's file with `scaledWait` from `loops/test-limits.mjs`, not a fixed sleep), and give the slow two load-scaled timeouts from the same helper, not bigger constants. Change only the tests unless a wait inside the code under test takes it from a parameter the test can set.

**Acceptance criteria:**

- Unit tests (the three files): each named test passes five runs in a row with the load the helper reads set to 30, and still fails if the behaviour it checks is broken (the question not filed, the intent dropped, the lock not cleared).

## Slice 75: backlog-lock's stale-lock takeover lets exactly one waiter in

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/backlog-lock.test.mjs

**Build (RISA-1173):** `loops/backlog-lock.test.mjs` 'with_backlog_lock over a stale lock: two waiters, exactly one takes it' fails in CI on main (run 46239718399) as well as on prd/fixes-bug. Find whether it is the test (the waiters' start or the stale lock's age racing the runner's clock) or a real race in `with_backlog_lock`'s takeover (`loops/lib.sh`, RISA-989/RISA-367: two waiters both judging the lock stale and both taking it). If it is the code, make the takeover atomic (one waiter wins the rename or mkdir; the loser waits on the new lock), touching only `with_backlog_lock` and its helpers in `lib.sh`; if it is the test, make it wait for both waiters to be waiting before the lock goes stale, with `scaledWait` from `loops/test-limits.mjs`. Say which in the hand-off.

**Acceptance criteria:**

- Unit test (`loops/backlog-lock.test.mjs`): the two-waiter test passes twenty runs in a row, also with the load the helper reads set to 30; a run with the takeover made non-atomic on purpose (both waiters take it) fails it.

## Slice 76: land-unsynced and recover-down-stuck tests hold up under a loaded full run

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/land-unsynced.test.mjs, loops/recover-down-stuck.test.mjs

**Build (RISA-1175):** under a loaded full `pnpm test` (other PRDs' checks running), `loops/recover-down-stuck.test.mjs` 'stops nothing else, keeps the record and says how to retry' and `loops/land-unsynced.test.mjs` 'counts only the commits that are drift' fail; both files pass alone. Find what each waits on (a fixed timeout, a git command racing a file, a background process not yet started) and make it wait for what it asserts, with `scaledWait` and the load-scaled timeouts in `loops/test-limits.mjs`, not bigger constants. Change only the tests unless a wait in the code under test takes it from a parameter the test can set.

**Acceptance criteria:**

- Unit tests (the two files): each named test passes five runs in a row with the load the helper reads set to 30, and still fails if the behaviour it checks is broken.

## Slice 77: A Check field of 'none (…)' means no check command

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/slice-fields.test.mjs, loops/check-hook.test.mjs

**Build (RISA-1176):** `splitList` in `loops/slice-fields.mjs` drops an entry only when it is exactly `none`, so `Check: none (Markdown only: pnpm format:check, …)` reaches `loops/check-hook.sh` as a command and its `eval` fails (syntax error near `Markdown`, exit 2 at the unit step). A Check field whose value is `none`, or starts with the word `none` followed by a parenthesised note, means no Check: `--get check` prints nothing, and the slice check runs the hook as for a slice with no Check field. Fix it in `slice-fields.mjs` so every reader of the field agrees (the other list fields keep today's parsing), and say so in its header comment.

**Acceptance criteria:**

- Unit tests: `slice-fields.test.mjs`, a Check of `none (Markdown only: pnpm docs:budget)` gives an empty check list, a Check of `pnpm docs:budget` and one of a test file still parse as today; `check-hook.test.mjs`, a slice whose Check is `none (…)` runs the hook, not an eval.

## Slice 78: A change to Risa's own code asks for the unit tier, not none

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/check-plan.test.mjs

**Build (RISA-1181):** `fileProposal` in `loops/check-plan.mjs` proposes `none` for any file under the tooling folders (the core's `loops` and `backlog`, plus `paths.tooling`), so in Risa's own repo, where that tooling is the product, a wave of code lands on a local macOS `pnpm test` only and Linux-only failures reach main (central-backlog waves 2 to 4: fleet tests failed on Linux CI because Linux git won't guess an identity under a temp HOME). A project's tier data (`paths.tierData`, `risa-tiers.json` here) may name tooling paths that still ask for a tier; make Risa's own data ask for `unit` for a non-Markdown change under `loops/`, `backlog/`, `bin/`, `ci/` and `release/` (reuse the existing `byPath` rules if they already express it, which run before the tooling check; add a key only if they can't). Markdown stays `none`. A project with no such data keeps today's proposal. Say in `check-plan.mjs`'s header which rule wins.

**Acceptance criteria:**

- Unit tests in `check-plan.test.mjs`: with Risa's tier data, a diff touching `loops/fleet.mjs` proposes `unit`, a diff touching only `loops/docs/*.md` still proposes `none`; a project whose data names no such path still proposes `none` for a tooling-only diff.
- `risa tier` on a branch that changes a `loops/*.mjs` file in this repo prints `unit` (check by hand in the slice worktree and say so in the hand-off).

## Slice 79: A narrowed run's throwaway JSON passes the format check

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: ci/ci.test.mjs

**Build (RISA-1188):** `throwawayCommit` in `ci/ci-commits.mjs` writes its file with `JSON.stringify(content, null, 2)`, which puts each entry of a short array on its own line; prettier joins such an array onto one line, so the narrowed commit's `.ci-narrowed.json` fails the workflow's `prettier --check` and the run stops there, never reaching the tests (fixes-bug wave 21: run 46275038937, ref `ci/unit/main-narrowed-b685f440`), and `ci blame` reads every failure as unknown. Make the throwaway file (the narrowed file and the forced-flake file alike) pass a project's format check whatever its name in the tier data: write it as prettier would format it (an array or object that fits in 80 columns on one line, otherwise one entry per line), with no new dependency and no prettier call at run time. Say so in the file's header comment.

**Acceptance criteria:**

- Unit tests in `ci/ci.test.mjs`: the narrowed commit's file for one short test file and for a list too long for one line, and the forced-flake file, each pass `prettier --check` (the dev dependency, run from the test) and still parse to the same `target`, `files` and `check`.

## Slice 80: Main's CI runs each commit to the end

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: ci/workflow.test.mjs

**Build (RISA-1189):** `.github/workflows/ci.yml`'s concurrency group is `ci-${{ github.ref }}` with `cancel-in-progress: true`, so on `main` the backlog commits that follow a landing cancel the landing's own run (48 of 60 recent main runs were cancelled). Keep cancelling superseded runs on `ci/**` refs and pull requests, but give each push to `main` a group of its own (its commit SHA in the group name, or `cancel-in-progress` false on main), so every main commit's run reaches a verdict. Say why in the workflow's header comment.

**Acceptance criteria:**

- Unit tests in `ci/workflow.test.mjs`: the workflow's concurrency group differs for two pushes to `main` with different SHAs (or main runs never cancel in progress), and stays per-ref with cancel-in-progress for a `ci/` ref and a pull request.

## Slice 81: Idle standing lanes stop holding slots

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-pick.test.mjs loops/land-idle.test.mjs

**Build (RISA-1193):** the user asked why the earlier fixes for fixes lanes holding slots (RISA-1040's land-idle, RISA-1124's stuck ask) aren't working: they act only after a landing or 30 minutes stuck. Four gaps, each its own fix:

- `loops/dispatch-pick.mjs` (~311): `startPick = strong[0] ?? mayStart[0]` falls back to a short standing lane, so `caps.fixesMin` is only a preference and a standing lane starts with one item. Make it a gate: a standing row under `fixesMin` waiting items doesn't start (its `why` says so), unless an escape the code already has (an urgent lane, an age limit) applies; keep that escape.
- `loops/dispatch-pick.mjs` (~255): a died session's `reopen` skips the item count. A standing lane with nothing waiting isn't reopened; its why says so.
- `loops/land-idle.mjs` (~94, ~117): a standing topic that hasn't landed since its session started is never caught (`!t.landedAt` and `started > landed` both skip it). Close a standing lane idle since its session started, with nothing waiting and no slice or question, over the same idle window, as it closes one idle since a landing.
- The dry run calls a session "died" when `ps` fails (a sandbox): say "liveness unknown" instead, and take no reopen on it.

**Acceptance criteria:**

- Unit tests in `loops/dispatch-pick.test.mjs`: a standing row with 1 waiting and `fixesMin` 2 doesn't start, and its why names the minimum; a died standing session with 0 waiting isn't reopened; a `ps` failure reads "liveness unknown" and reopens nothing.
- Unit tests in `loops/land-idle.test.mjs`: a live standing session with no landing since it started, idle past the window with nothing waiting, gets the close action; one with a waiting item, a slice or a question doesn't.

## Slice 82: A hung test run under a live process gets flagged

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/watch.test.mjs

**Build (RISA-1196):** a slice's bare background vitest run hit a dispatch test that dropped `--once` and looped for about three hours (slice 81, 2026-11-29), and nothing flagged it. Two fixes:

- `loops/watch.mjs` (~245): a slice with a running child (`busy`) always reads `ok`, so a hung run hides a stall. When the slice's newest commit and edits (its `lastProgressAt`, or `firstAt`) are older than a new limit (`busyStaleMin`, env `RISA_WATCH_BUSY_STALE_MIN`, default 90 minutes, longer than the no-progress one), read it as `no-progress` even while a child runs, its reason naming the running child and how long since the last change. Under the limit, a live child still reads `ok`.
- `loops/dispatch-fixture.mjs` (~105): `dispatch()` spawns with no timeout. Give the `spawnSync` a hard `timeout` (60 seconds, `killSignal` `SIGKILL`), so a dispatch that never exits fails its test instead of hanging the run; `ok()` then reports the timeout in its failure (the signal or `r.error`).

**Acceptance criteria:**

- Unit tests in `loops/watch.test.mjs`: a busy slice with progress older than `busyStaleMin` reads `no-progress` and its reason names the child; a busy slice with recent progress still reads `ok`.
- The fixture's `dispatch()` passes a timeout to `spawnSync` (say in the hand-off how you checked it: a test that spawns a sleeping script with a short override, or by reading).

## Slice 83: `risa slice` takes its own `--restart` and `--continue`

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/new.test.mjs

**Build (RISA-1195):** `loops/prd.sh`'s flag filter for the commands that wrap new.sh (~325) refuses every dash argument that isn't listed, so `risa slice <topic> <n> --restart` and `--continue` fail with "slice: unknown flag --restart" before new.sh sees them. Add `slice:--restart | slice:--continue` to the allowed case. `loops/prd.sh` is a hot file of fleet-placement: change only those case lines (the backlog session's word, 2026-11-29).

**Acceptance criteria:**

- Unit test in `loops/new.test.mjs`, beside the RISA-1086 one: `slice <topic> <n> --restart` and `--continue` don't print "unknown flag"; an unknown flag to `slice` is still refused.

## Slice 84: The land-gate and land-batch tests stop flaking under load

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/land-gate.test.mjs loops/land-batch.test.mjs

**Build (RISA-1204):** two tests fail only in a full or loaded run and pass alone (62/62): `loops/land-gate.test.mjs` 'a dev brake refuses naming its item…' timed out at 21 s, and `loops/land-batch.test.mjs` 'prints fallback with why when the outcome falls back' got 'fallback prd/a is in no batch' instead of 'fallback a batch of one'. Find each cause before changing anything: a shared temp dir, lease or env leak between files run in parallel, a clock- or window-dependent batch, or a spawn too slow for its timeout. Fix the cause (isolate the state, inject the clock, or raise one timeout with the reason in a comment); don't retry tests. Leave `loops/land.sh` alone (a hot file of fixes-bug); say in the hand-off what each cause was.

**Acceptance criteria:**

- Both files pass under load: run them together with the dispatch tests in parallel (`vitest run loops/land-gate.test.mjs loops/land-batch.test.mjs loops/dispatch-*.test.mjs`) three times in a row, all green; the hand-off quotes the runs.
- Where the batch outcome depended on the clock or shared state, a unit test pins it.

## Slice 85: Risa sessions allow Risa's own lifecycle commands

Stack: no · Reads: plans/fixes-rules.md, loops/docs/machinery.md · Tests: unit · Blocked by: none · Check: loops/sessions.test.mjs loops/heartbeat.test.mjs

**Build (RISA-1208):** `loops/context-settings.json`, the settings every orchestrator, planner and backlog session opens with (`loops/host.mjs` ~670), carries hooks and a status line but no `permissions.allow`. In auto mode the safety classifier then judges each command by its look and refuses `risa rm <topic>` in an unattended orchestrator (fleet-placement, 2026-11-29), so a finished PRD holds a lane until the user approves; backlog sessions' pushes of the trunk are likely refused the same way. Add a `permissions.allow` list of Risa's own lifecycle commands, as Bash rules on the `risa` command only (`risa rm`, `risa land`, `risa end`, `risa rotate`, `risa backlog`, and whatever `risa backlog` runs to push the trunk if that is a separate command the session types): no bare `git push`, no wildcards beyond a `risa <subcommand>` prefix. `loops/inbox-settings.json` mirrors this file plus its own keys (`sessions.test.mjs` pins that): keep it so. Check whether slice sessions open with a settings file of their own (`loops/headless-slice.test.mjs` reads a base) and give them the same list only if they run any of these commands. Document the list and why under its own `###` heading inside `## Recorded sessions` in `loops/docs/machinery.md` (a hot file of queue-tender: add only that region; no `##` heading changes).

**Acceptance criteria:**

- Unit test beside the settings test in `loops/heartbeat.test.mjs`: `context-settings.json` allows `Bash(risa rm:*)`, `Bash(risa land:*)`, `Bash(risa rotate:*)` and `Bash(risa end:*)`, and every allow rule starts `Bash(risa ` (nothing outside Risa's own command).
- `loops/sessions.test.mjs`'s inbox-settings equality still passes.

## Slice 86: the check's silence limit leaves out time queued for a browser lease

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/check-run.test.mjs

**Build (RISA-1209):** `loops/check-run.sh` stops a check that prints nothing for its silence limit (`RISA_CHECK_SILENCE`, ~142). A step that waits for a browser lease (`loops/lease.sh`, `loops/browser.sh`) while other runs hold both leases prints nothing, so the check is killed as a hang (Caretook's slice 141: exit 124 after 798 s, no test failed). Time spent queued for a browser lease must not count as silence: have the lease wait print a line while it waits (or mark the wait so check-run resets its silence clock), whichever keeps the hang detection for a step that is really stuck. Say which and why in the hand-off.

**Acceptance criteria:**

- Unit test in `loops/check-run.test.mjs`: a command that waits on a held browser lease longer than a short `RISA_CHECK_SILENCE`, then prints and exits 0, isn't stopped; a command silent with no lease wait still is.

## Slice 87: backlog lock's two-waiters-on-a-stale-lock test stops flaking

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: backlog/lock.test.mjs

**Build (RISA-1210):** `backlog/lock.test.mjs` "two waiters on it: exactly one takes it, the other waits and takes it after release" (~60) failed again in CI on prd/queue-tender 0c2d38cd (run 46334128511) after RISA-1173's fix, passing one run earlier on the same code. Find the remaining race, in the test's timing or in `backlog/lock.mjs`'s stale-lock takeover (if two waiters can both take it, that's a real bug: fix the lock, not the test). Say which in the hand-off.

**Acceptance criteria:**

- The test passes 50 runs in a row under load (`for i in $(seq 50)`, with parallel CPU load), noted in the hand-off; any lock fix has its own unit test.

## Slice 88: a waiter never removes a stale lock guard another waiter just made

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: backlog/lock.test.mjs loops/backlog-lock.test.mjs

**Build (RISA-1211):** both backlog locks take over a stale lock under a guard directory, and remove a guard left by a crashed taker once it is old: `loops/lib.sh` `with_backlog_lock`'s helper (~809, `_lock_older "$guard" 10` then `rmdir "$guard"`) and `backlog/lock.mjs` (~64, `rmdirSync(guard)`). Two waiters can both judge the crashed guard old; the faster removes it and makes a fresh guard, then the slower one's `rmdir` removes that fresh guard, and both go on to hold the lock. Make removing a stale guard safe against this race in both locks (for instance: rename the stale guard to a name unique to the waiter and remove that, so only one waiter's rename succeeds and a fresh guard is never the one renamed; or re-check the guard's identity before removing it). Keep the two locks' behaviour the same, and say in the hand-off which way and why.

**Acceptance criteria:**

- Unit test in `backlog/lock.test.mjs`: with a crashed (old) guard and a hook that lets a second waiter act between the first waiter's removal of the stale guard and its takeover, the fresh guard survives and exactly one waiter holds the lock.
- Unit test in `loops/backlog-lock.test.mjs`: the same for `with_backlog_lock` (two shell waiters on an old guard: exactly one runs its command at a time).

## Slice 89: the dispatcher's lock takeover never removes a fresh guard another taker just made

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-lock.test.mjs

**Build (RISA-1212):** `loops/dispatch.mjs` `takeLock` (~731 to ~800) takes over a dead holder's lock under a guard directory `<lock>.takeover`, and removes a guard older than `TAKEOVER_STALE_MS` as a crashed taker's (`rmdirSync(guard)` ~770). Two takers can both judge the crashed guard old; the faster removes it and makes a fresh guard, then the slower one's `rmdirSync` removes that fresh guard, and both go on to take the lock. Fix it the way slice 88 (RISA-1211) fixed the backlog locks in `backlog/lock.mjs`: the guard holds an owner file (`owner.<pid>.<random>`, renamed into place), a stale guard is removed only by deleting the owner file it was judged by and then `rmdir`, so a fresh guard (another owner file) survives, and an empty guard is a leftover the next taker replaces. Reuse `backlog/lock.mjs`'s helpers if they can be shared without a new import cycle; otherwise mirror them. `loops/dispatch.mjs` is a hot file of asks-relay-2: edit only inside `takeLock` and its constants (lines ~731 to ~800), nothing else in the file.

**Acceptance criteria:**

- Unit test in `loops/dispatch-lock.test.mjs`: with a crashed (old) guard and a hook that lets a second taker act between the first taker's judging the guard stale and its removal, the fresh guard survives and exactly one taker holds the lock.
- The existing takeover tests in `loops/dispatch-lock.test.mjs` pass unchanged.

## Slice 90: the dispatcher's takeover guard ages on the filesystem's clock

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-lock.test.mjs

**Build (RISA-1213):** `loops/dispatch.mjs` `guardOld` (~761) judges a takeover guard's owner file stale by `Date.now() - mtimeMs`, so a filesystem whose clock is skewed from the process's misjudges a guard stale or fresh. The backlog locks read age on the filesystem's own clock since RISA-1210 (`backlog/lock.mjs` `fsNow`: write a probe file, read its mtime). Do the same for `guardOld`: reuse `backlog/lock.mjs`'s helper if it can be imported without an import cycle or a new fixture copy-list entry; otherwise mirror it inside `takeLock`'s region. Leave the `TAKEOVER_WAIT_MS` deadline on `Date.now()` (it measures the process's own waiting, not a file's age). Edit only `takeLock`, `guardOld` and their constants (~731 to ~865).

**Acceptance criteria:**

- Unit test in `loops/dispatch-lock.test.mjs`: a guard owner file whose mtime is old by the process clock but fresh by the filesystem's (or the reverse, set with `utimesSync` relative to a probe's mtime) is judged by the filesystem's clock.
- The existing tests in `loops/dispatch-lock.test.mjs` pass unchanged.

## Slice 91: land-unsynced's 'all dev's lands unsynced' test holds up under full-suite load

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/land-unsynced.test.mjs

**Build (RISA-1219):** `loops/land-unsynced.test.mjs` 'a failure that is all dev's lands unsynced' (~286) timed out at 23.2 s (limit 20 s) in a full run; the file alone passes 45/45. Find the cause before changing anything: a spawn chain too slow for a fixed timeout, a wait that doesn't scale with load (`loops/test-limits.mjs`, the load-scaled limits slices 17, 31 and 32 use), or shared state between files run in parallel. Fix the cause (scale the timeout or inner wait with the existing helper, isolate the state); don't retry the test. Leave `loops/land.sh` and `loops/review.sh` alone (hot files of staging-ship); say in the hand-off what the cause was.

**Acceptance criteria:**

- The file passes under load: run it with the dispatch tests in parallel (`vitest run loops/land-unsynced.test.mjs loops/dispatch-*.test.mjs`) three times in a row, all green; the hand-off quotes the runs.
- The other tests in `loops/land-unsynced.test.mjs` pass unchanged.

## Slice 92: stack.test's 'refuse with the hook's line and the reset' test holds up under full-suite load

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/stack.test.mjs

**Build (RISA-1221):** `loops/stack.test.mjs` 'refuse with the hook's line and the reset, starting no server; current or with no hook, both run' (~669, RISA-1179) failed at 7.6 s in a full run; the file alone passes 24/24. Find the cause before changing anything (read the failure's assertion, not only its timing): a wait or poll that doesn't scale with load, a port, temp dir or env shared with files run in parallel, or a hook script racing its reader. Fix the cause (scale the wait with `loops/test-limits.mjs`, isolate the state); don't retry the test. Say in the hand-off what the cause was.

**Acceptance criteria:**

- The file passes under load: run it with the dispatch tests in parallel (`vitest run loops/stack.test.mjs loops/dispatch-*.test.mjs`) three times in a row, all green; the hand-off quotes the runs.
- The other tests in `loops/stack.test.mjs` pass unchanged.

## Slice 93: lease.sh's `lease_kill_tree` signals a parent before its children

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/lease.test.mjs

**Build (RISA-1222):** `lease_kill_tree` in `loops/lease.sh` (~593) recurses into the children before it signals the parent, so a shell in the tree can reap a killed child and print "Terminated: 15" on stderr under load. Slice 92 fixed the same order in `loops/browser.sh`'s `kill_tree` (read it, and `stop_tree`, for the pattern): list the children first, signal the parent, then recurse into the listed children. Keep its callers (`loops/lease.sh` ~650, `loops/unsynced.sh` ~180) unchanged.

**Acceptance criteria:**

- Unit test (`loops/lease.test.mjs`): a tree of a shell parent running a child `sleep`; `lease_kill_tree` on the parent ends every process in it and leaves nothing like "Terminated" on the parent's stderr.
- The other tests in `loops/lease.test.mjs` pass unchanged.

## Slice 94: project-check skips the backlog and archive paths while the planning store holds them

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/project-check.test.mjs

**Build (RISA-1232):** main's e4b80dd1 moved Risa's backlog and archive into the inbox store (`inbox.planning: true` in `risa.json`) and deleted `plans/backlog.md` and `plans/backlog-archive.md`, but `projectProblems` in `loops/project-check.mjs` (~126) still reports every `paths.*` entry missing from disk, so the check's tooling step fails in a slice worktree ("plans/backlog.md: missing (paths.backlog)") and runs no tests. It already skips `paths.inbox` while `inbox.repo` is set: skip `paths.backlog` and `paths.archive` the same way while `config.inbox?.planning` is true (the store holds them: `loops/config.mjs` ~239, `backlog/backlog-home.mjs`). Leave the other paths' checks as they are.

**Acceptance criteria:**

- Unit test (`loops/project-check.test.mjs`): a fixture config with `inbox: { repo, planning: true }` and no backlog or archive file on disk reports no `paths.backlog` or `paths.archive` problem; without `planning` the same missing files are still reported.
- The other tests in `loops/project-check.test.mjs` pass unchanged.
