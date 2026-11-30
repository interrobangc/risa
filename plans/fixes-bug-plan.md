# Plan: fixes-bug

> Risa's standing fix topic for wrong behaviour or data. No PRD: this plan is the whole spec. One slice per backlog item, appended at each wave boundary; every slice reads [`plans/fixes-rules.md`](fixes-rules.md).

## Status

**From the user:** (none yet)

**Landing mode:** run everything through (started run-through; land each green wave without asking, ask only real questions).

| Slice | Wave | Item      | Model | State  | Merge into `prd/fixes-bug` |
| ----- | ---- | --------- | ----- | ------ | -------------------------- |
| 43    | 14   | RISA-1103 | opus  | merged | fc837e1                    |
| 44    | 14   | RISA-1158 | opus  | merged | ea9e51a                    |
| 45    | 15   | RISA-1161 | opus  | merged | 900b3bc, 915fd8b           |
| 46    | 15   | RISA-1162 | opus  | merged | 6c62a8e                    |
| 47    | 15   | RISA-1163 | opus  | merged | d737d2a                    |
| 48    | 15   | RISA-1165 | opus  | merged | 5400ecc, 5b69545           |
| 49    | 16   | RISA-1107 | opus  | merged | b32a4b9                    |
| 50    | 16   | RISA-1124 | opus  | merged | 08f83e9                    |
| 51    | 16   | RISA-1166 | opus  | merged | c48f908                    |
| 52    | 16   | RISA-1167 | opus  | merged | 283cf6a                    |
| 53    | 16   | RISA-1168 | opus  | merged | 156ca2e, 6b0b151           |
| 54    | 16   | RISA-1125 | opus  | merged | 76f39e2                    |
| 55    | 17   | RISA-1172 | opus  | merged | a862813                    |
| 56    | 18   | RISA-1178 | opus  | merged | 25331dd                    |
| 57    | 18   | RISA-1179 | opus  | merged | bc309de                    |
| 58    | 19   | RISA-1183 | opus  | merged | 85d100b                    |
| 59    | 20   | RISA-1184 | opus  | merged | bbad3fd                    |
| 60    | 21   | RISA-1186 | opus  | merged | 621f18d                    |
| 61    | 22   | RISA-1187 | opus  | merged | fb82656                    |
| 62    | 23   | RISA-722  | opus  | merged | 4a33af7                    |
| 63    | 24   | RISA-1192 | opus  | merged | 2a78b9d                    |
| 64    | 25   | RISA-1197 | opus  | merged | 766f014                    |
| 65    | 25   | RISA-1200 | opus  | merged | ffbd458                    |
| 66    | 26   | RISA-1205 | opus  | merged | 5dffabaa                   |
| 67    | 27   | RISA-1206 | opus  | merged | 5776a2bd                   |
| 68    | 28   | RISA-1218 | opus  | merged | ecbb4952                   |
| 69    | 29   | RISA-1225 | opus  | merged | 06b7ab82                   |

Slices 1–42 (waves 1–13) are merged and landed (their merge SHAs are in git: `git log --merges main`). Waves 1–7 (slices 1–29) landed 2026-11-28; their lines are in [`fixes-bug-history.md`](fixes-bug-history.md).

Waves 8–25 (slices 30–65) landed 2026-11-28/29; their lines are in the history. A fixture copying the dispatcher's modules must include `loops/run-group.mjs`; `loops/peers.mjs` and `storeProjects` read a project's config through `configIn()` (either form).

**Waves 26–28** (slices 66–68: RISA-1205, RISA-1206, RISA-1218) landed 2026-11-29 through PRs #163, #171, #183 (tier unit, Codex out of credits, `--no-review`). Caretook asked to be told when a release ships RISA-1206.

**Wave 29** (slice 69, RISA-1225): landed 2026-11-30 in main as bf766fc2 through PR #196 (tier unit, run 46432169203 on e8f3509e; Codex out of credits, so `--no-review`, unreviewed; unsynced tip, main's one new commit sharing no file); to-test file `to-test/2026-11-30-0859-fixes-bug.md`; report filed. Slice worktree removed. No doc fold (the lenient read lives in `pinIn`'s comment in loops/pin.mjs).

**For the next session:** no slice in flight (idle hand-over after wave 29 landed); no triaged fixes-bug item waits. First `risa backlog ingest`, `risa backlog list`, `risa backlog prd list`, `risa sync`; with nothing waiting, set a background wait on `risa backlog list` for a new triaged fixes-bug item.

**Standing lessons:** a new slice goes at the end of the file, after the last slice (_Status_ sits near the top). a test fixture that copies `loops/pin.mjs` into a fake release must copy `loops/machine.mjs` and `loops/flavor.mjs` too (ls.sh hides the import error). land any wave that touches `loops/*.mjs` or `backlog/*.mjs` code at tier unit, never none (macOS and the CI's Linux differ). The full local check fails under load; gate on `risa ci run unit --wait`. `risa wait check --timeout` takes whole seconds. Pipe `risa slice` to a file, never to `head`. `risa pr` refuses when main has moved: sync right before it. The CI gate tests this branch's tip, so when a fix the gate needs is in main, `risa sync --force` (plain sync skips a merge sharing no file). Push the tip with `risa pr` after any _Status_ commit, before `land`. `risa serve --restart` has no hook here: skip it. The backlog session is `Adm Cartwright · backlog (risa)`.

**Notes:** run local checks with `env -u CLAUDE_CONFIG_DIR` until RISA-1076 lands; past a load of about 15 the local full check times out (RISA-1088), so gate on `risa ci run <tier> --wait`. When a tagged release carries RISA-1065 (acb0975), RISA-1070 (3aa2773) or RISA-1050 (790a082), tell Caretook's backlog session (and prd-test-time-gates-2 for RISA-1065; their notes ask). The slice gate is `risa check` with no argument (only `--quick "<why>"` takes one).

## How to run this plan

- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; the wave's CI run on the merged tip at landing (plans/fixes-rules.md).
- **Hot files:** a fix touching a running topic's hot files (`risa backlog prd list`) waits for a later wave.
- **Commit the plan before `risa slice`:** a slice branch takes the committed plan.

## Slice 1: A review with more threads or comments than one page doesn't read as clean

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/codex-review.test.mjs

**Build (RISA-241):** `PR_QUERY` (`loops/codex-review.mjs`) reads `reviewThreads(first: 100)` and `comments(first: 50)`, so on a PR with more an unresolved thread or a later Codex comment can go unseen and the PR reads as clean. Ask for `pageInfo { hasNextPage }` on both connections, and when either has another page, either fetch the rest (the caller in `loops/review.sh` that runs the query) or refuse a clean verdict with a line saying the review is too long to read whole. Pick the simpler of the two that stays correct and say why in the hand-off. A refusal must never read as clean.

**Acceptance criteria:**

- Unit test (`loops/codex-review.test.mjs`, a fixture in `loops/codex-review.fixtures`): a PR whose threads (or a thread's comments) report `hasNextPage: true` doesn't read as clean; one with every page read does as before.

## Slice 2: Backlog ingest's inbox pickup runs under a release install

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: backlog/origin.test.mjs

**Build (RISA-980):** `pickup()` (`backlog/backlog.mjs`) skips unless this script's `loops/lib.sh` belongs to the same main checkout as the project (`mainCheckout`). Under a release install (`~/.risa/releases/<tag>/`, a worktree of Risa's own repo) it never does, so a project that installs Risa never picks up its inbox: "pickup skipped: …/lib.sh belongs to another checkout than <project>". The check is there so a run against another repository never moves this one's dev. Keep that guarantee but let the release's lib.sh run `dev_sync` on the project's checkout: what must match is the checkout `dev_sync` acts on and the project's config (`RISA_CONFIG` / `RISA_MAIN`), not where lib.sh lives. Read how `bin/risa` picks the main checkout and reuse that; say in the hand-off what the check compares now.

**Acceptance criteria:**

- Unit test (`backlog/origin.test.mjs`): with the backlog script run from a second git repo (standing in for a release worktree) against a project checkout, ingest runs the pickup on the project and not on the script's repo; a run whose config names another project still skips.

## Slice 3: risa stack down does nothing in a repo with no stack hooks

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/stack.test.mjs

**Build (RISA-991):** `risa stack down` (`loops/stack.sh`, the `down` case) calls `stack_hook stackDown` unconditionally, so a repo with no stack hooks dies "risa.json: no value for hooks.stackDown"; a slice's hand-off step runs it. As `slot_busy` does for stackStatus (RISA-985, `loops/stack-lib.sh`) and `rm.sh` does with `has_hook stackDown`: with no stackDown hook, release the slot lease if there is one and print "<name> has no stack", exit 0. Check `status` and `ready` in the same file for the same fault and give them the same treatment (a quiet "no stack hooks" line, exit 0).

**Acceptance criteria:**

- Unit test (`loops/stack.test.mjs`): in a fixture project with no stack hooks, `stack down` exits 0 with "has no stack" and frees a leased slot; with hooks it runs them as before.

## Slice 4: Internal backlog calls take the same config as bin/risa (1/2: the helper, pr and ready)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/pr.test.mjs

**Build (RISA-1001, part 1):** the loop scripts run `node …/backlog/backlog.mjs` directly, so since RISA-972 they read the worktree's `risa.json`, bypassing the choice `bin/risa` makes (the machine's listed main checkout's config, unless `RISA_CONFIG` is a pin). A worktree whose config changes paths.backlog reads another file or fails (`risa ready`: missing backlog; Codex reproduced it with paths.backlog set to plans/new-backlog.md). Add one helper in `loops/lib.sh` (say `backlog_cmd`) that runs backlog.mjs with the config `bin/risa` would choose, keeping a `RISA_CONFIG` pin; share the selection with `bin/risa` rather than copying it, without changing what it chooses. Route lib.sh's own call and those in `loops/pr.sh` and `loops/ready.sh` through it.

**Acceptance criteria:**

- Unit test (`loops/pr.test.mjs`, or a new `loops/backlog-cmd.test.mjs`): in a temp project whose worktree config names another paths.backlog, the helper reads the main checkout's backlog; with `RISA_CONFIG` pinned it reads the pin's.

## Slice 5: Internal backlog calls take the same config as bin/risa (2/2: land and rm)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: 4 · Check: loops/land.test.mjs

**Build (RISA-1001, part 2):** route the backlog.mjs calls in `loops/land.sh` and `loops/rm.sh` through slice 4's `lib.sh` helper (`backlog_run`, over `loops/backlog-config.sh`), dropping their own `cd "$main"` wrappers where the helper covers them, so no loop script calls backlog.mjs directly: ls.sh and rotate.sh have one call each too. rm.sh re-points `RISA_CONFIG` itself; keep what that is for.

**Acceptance criteria:**

- Unit test (`loops/land.test.mjs`): a topic's worktree whose config names another paths.backlog still marks the main checkout's registry row (land's flags, rm's done) and reads its items.

## Slice 6: status-trim runs under a release install

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/status-trim.test.mjs

**Build (RISA-1023):** `format()` (`loops/status-trim.mjs`) does `await import("prettier")`, a dev dependency; a release folder (`~/.risa/releases/<tag>/`) has no `node_modules`, so `risa status-trim` dies with ERR_MODULE_NOT_FOUND. Resolve prettier from the project's checkout (the plan file's repo, via `createRequire` on a path inside it), and when it can't be found there either, write the text unformatted and print one line saying formatting was skipped. Exit status and the trimmed content stay the same either way. No new dependency.

**Acceptance criteria:**

- Unit test (`loops/status-trim.test.mjs`): with prettier unresolvable (inject the resolver, or run the module from a temp copy outside any `node_modules`), status-trim still trims, exits 0 and says it skipped formatting; with prettier found in the project it formats as before.

## Slice 7: A brief with the old Directives heading names it as the user's word

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/prompt.test.mjs

**Build (RISA-1024):** `loops/prompts/backlog.sh` sets `directives=1` for a `## From the user` or a legacy `## Directives` heading, but the standing line always says "except its _From the user_ lines", so a legacy brief's directives read as context. Name the heading the brief actually has (`_Directives_` for the legacy one; both when both are present). Keep the rest of the header as is.

**Acceptance criteria:**

- Unit test (`loops/prompt.test.mjs`): a brief with `## Directives` gets a header naming _Directives_ as the user's word; one with `## From the user` keeps today's line; one with neither says it is context.

## Slice 8: Session names lead with the persona, its rank abbreviated

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/session-names.test.mjs

**Build (RISA-1039):** `displayName` (`loops/session-names.mjs`) builds `<name> (<project>) · <Rank> <Name>`; the user wants `<Abbr> <Name> · <name> (<project>)`, e.g. `Adm Morrow · backlog (caretook)`. Each rank's short form lives beside its rank in the flavor pack (`loops/flavor.mjs`; Starfleet: Admiral → ADM, Captain → CAPT, Commander → CMDR, Lieutenant Commander → LCDR, Lieutenant → LT, Ensign → ENS, Yeoman and Doctor their usual short forms), so another pack brings its own; written in the name as the user's example shows (`Adm`). Only the session name is shortened: the persona line and replies keep the full rank. The already-qualified check and every reader that parses a name (`loops/ask.mjs` labels, rotate, sessions, tab titles: grep for the `·` and ` (<project>)` matches) take the new order and still read names set the old way. A name with no persona (flavor none) stays `<name> (<project>)`.

**Acceptance criteria:**

- Unit tests (`loops/session-names.test.mjs`, `loops/flavor.test.mjs`): the new order with the abbreviated rank; an old-order name is recognised as qualified and read back to the same role, project and persona; flavor none unchanged; every Starfleet rank has a short form.

## Slice 9: Role additions can target a section, and a heading change needs a changelog line

Stack: no · Reads: plans/fixes-rules.md, loops/docs/project-config.md · Tests: unit · Blocked by: none · Check: loops/doc.test.mjs

**Build (RISA-1049):** additions (`roles.<role>.additions`, `loops/doc.mjs`) print after the generic doc, so they can only continue its last section, and two releases broke Caretook's by renaming or moving a section. (1) A `## <Heading>` in an additions file that matches a generic doc's `##` heading merges its body at the end of that section; additions before any heading, and sections that match none, append at the end as today. (2) A check (a script beside `loops/docs-budget.mjs`, run by `pnpm check`) compares each `loops/docs/*.md`'s `##` headings and its last section's heading against the latest `v*` tag, and fails when one is added, renamed, removed or moved and no line under the unreleased heading of a new root `CHANGELOG.md` names that doc and heading. Start `CHANGELOG.md` with an `## Unreleased` heading and a line for this change. Say the merge rule in `loops/docs/project-config.md` (the additions entry), within its budget.

**Acceptance criteria:**

- Unit test (`loops/doc.test.mjs`): an additions `## <Heading>` lands at the end of the matching section; unmatched and headless parts append at the end.
- Unit test (beside the new check): a heading rename with no CHANGELOG line fails, naming the doc and heading; with the line it passes; no tag passes.

## Slice 10: The inbox session's rotate hint runs from anywhere

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/context.test.mjs

**Build (RISA-1061):** `inboxRotate` (`loops/context.mjs`) hands the inbox session `pnpm -s -C <main> prd rotate --self`, but Risa's `package.json` has no `prd` script, so the hint fails. Build it from the configured command (`toolCmd.prd`, `loops/config.mjs`), the way the other context-watch hints in the file do, and keep it runnable from outside the repo: if the configured command needs the main checkout as its cwd, say so in the hint (`cd <main> && …`) rather than assuming a package script. Update the expectations in `loops/context.test.mjs` (around lines 315, 330, 363, 539). Don't touch `loops/dispatch*` or `loops/prd.sh` (hot for risa-next-2).

**Acceptance criteria:**

- Unit test (`loops/context.test.mjs`): the inbox reminder and nudge name the configured command's `rotate --self`, never `pnpm … prd`; with a project command configured it names that.

## Slice 11: Persona draws don't collide across projects on one machine

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/captain.test.mjs

**Build (RISA-1063):** two projects' backlog sessions both drew Admiral Cartwright, and `prd-fixes-bug` (risa) and `prd-account-security` (caretook) both got Captain Saru: `drawAdmiral` / `nextCaptain` (`loops/flavor.mjs`, `loops/captain.mjs`) skip only this project's last name, and `personaFor` is a hash of the session name alone. Skip names held by any live session on the machine: read the live session records of every repo the machine config lists (reuse the existing record readers in `loops/sessions.mjs` and `loops/machine.mjs`; don't copy them), and draw the admiral from the pool minus those; for a PRD (or other hashed role) persona, keep the hash as the starting point but step to the next pool entry free on the machine, so a name already held keeps its persona. When every name is held, fall back to today's draw. Keep `nextCaptain`'s signature (its caller in `loops/dispatch.mjs` is hot for risa-next-2: don't edit it). Say in the hand-off where the held names are read and how a persona stays stable for a session that already has one.

**Acceptance criteria:**

- Unit tests (`loops/captain.test.mjs`, `loops/flavor.test.mjs`): with another project's live backlog session holding an admiral, the draw never returns it; a PRD session whose hashed captain another project's live session holds gets a different one, and the same session name reads back the same persona; with every name held, the draw still returns one; flavor none unchanged.

## Slice 12: A fresh session's stepped persona is kept in its first record

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/captain.test.mjs

**Build (RISA-1064):** a follow-up of slice 11 (Codex P2 on PR #30). `loops/session.sh` computes the display name before the session's record exists, so `machinePersona` (`loops/captain.mjs`) has no record to write the stepped persona into, and `machineHeld` then reads that session as its hashed name: a third session can draw the stepped name too. Carry the persona chosen for the name into the session's first record (pass it to whatever writes the record, or write the record with it), so `machineHeld` reads the stepped persona from the start and the same session name reads it back. Don't touch `loops/dispatch*` or `loops/prd.sh` (hot for risa-next-2). Say in the hand-off where the first record gets its persona.

**Acceptance criteria:**

- Unit test (`loops/captain.test.mjs`, plus a session.sh test if one exists): a fresh session whose hashed captain is held elsewhere gets a stepped one, its first record carries it, and a third session then draws neither the held name nor the stepped one; a session with a record keeps its persona as before.

## Slice 13: The time gate judges the local measure on its start load

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/time-gate.test.mjs

**Build (RISA-1065):** `timeGate` (`loops/time-gate.mjs`, around line 77) sets `quiet = calm(start) && calm(end)`, but a local check's end load counts the check's own work, so every Caretook quick check comes out unjudged and its quick gate can't be armed. Judge the local measure when the start load is quiet; the end load stays in the input and in the lines (both the judged and the unjudged lines name both loads) but no longer decides unjudged. CI measures unchanged. If a doc (`loops/docs/*.md`) states the quiet rule, update it in the same words.

**Acceptance criteria:**

- Unit test (`loops/time-gate.test.mjs`): quiet start with a busy end is judged (ok, warn and fail cases); a busy start is unjudged; the lines name both loads; a CI measure is judged as before.

## Slice 14: A topic name can't start with a dash, so `plan --help` makes no worktree

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/new.test.mjs

**Build (RISA-1070):** `risa plan --help` took `--help` as a topic and made worktree `.loops/plan---help` on branch `plan/--help`: `loops/new.sh` accepts any `^[a-z0-9-]+$` as a topic. Refuse there, before any worktree, branch or install, a topic (or hotfix name) that doesn't start with a lowercase letter or digit, with a line naming the bad value and the rule; this covers `start`, `slice`, `plan` and `hotfix`, which all wrap new.sh. Don't edit `loops/prd.sh` (hot for risa-next-2): its `plan` case stays as is, so `plan --help` ends in new.sh's refusal (non-zero, nothing made). If `bin/risa` already has one place that could answer `<command> --help` or `-h` with the usage text before the command runs, without touching prd.sh, use it and say so in the hand-off; otherwise say in the hand-off that per-command `--help` and refusing unknown flags are left for a later fix in prd.sh.

**Acceptance criteria:**

- Unit test (`loops/new.test.mjs`): `new.sh plan --help`, `new.sh plan -x` and `new.sh prd -a` exit non-zero naming the topic rule, and leave no worktree and no branch; a valid topic works as before.

## Slice 15: rotate --self says whether the hand-off took

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/rotate.test.mjs

**Build (RISA-1082):** in Caretook's inbox session `risa rotate --self` printed "Opened inbox in a new background iTerm2 tab", but the hand-off never took effect: `loops/rotate.sh`'s `--self` branches `exec` `open-session.sh … --background`, whose success line only means a tab was opened. The tab runs `loops/rotate-into.sh`, which can still refuse ("nothing was ended": no record of that kind, the pid isn't the name's live session; a likely cause here is the record sitting under another project's sessions dir, RISA-1072, which risa-next-2 fixes) and nobody sees that line. Make `rotate --self` (backlog, inbox, and the orchestrator path if it has the same gap) report the truth: after the tab is opened, wait a bounded time (an env override for tests, as `RISA_ROTATE_WAIT` is) for evidence that rotate-into started on this session, which is its first step marking the record rotating (or the record already replaced); when none shows, print a failure line saying the hand-off did not start and this session carries on, with rotate-into's reason when it left one (have rotate-into write its refusal where rotate.sh can read it, e.g. a file under the sessions dir, removed once read), and exit non-zero. When it does show, the session is about to be ended, so print what is happening and return. Keep the pure logic in `loops/rotate.mjs` where it can be tested. Don't edit `loops/prd.sh`, `loops/dispatch*` or `loops/prompts/inbox.sh` (hot for risa-next-2). Say in the hand-off what counts as "started" and how long the wait is.

**Acceptance criteria:**

- Unit tests (`loops/rotate.test.mjs`): with the opener stubbed so rotate-into never runs, or refuses, `rotate --self` exits non-zero and says the hand-off did not start (with the refusal's reason when there is one), never the bare success; with the record marked rotating within the wait it reports the hand-off under way and exits 0.

## Slice 16: A dispatcher whose project has work off never claims the project's home

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/home.test.mjs

**Build (RISA-1078):** `homeTick` (`loops/home.mjs`) claims an unclaimed home on a dispatcher's first tick with no look at the project's work switch, so a machine whose config has `work: false` for the project takes its home and a `work: true` machine is locked out until `risa home take`. Before an automatic claim, check the work switch the way `inboxKeeper` in the same file reads it (`RISA_WORK_SELF` aside, so every shell agrees): a machine with work off claims neither the project's home nor, through this project, the inbox home; it reads the home as unknown or away like any machine that doesn't hold it, with a line saying why it didn't claim. `risa home take` by hand is unchanged. Don't edit `loops/dispatch*` (other slices of this wave), nor `loops/machine.mjs`, `loops/config*`, `loops/lib.sh` or `bin/risa` (hot for risa-next-4): read through what they export. Say in the hand-off where the switch is read.

**Acceptance criteria:**

- Unit test (`loops/home.test.mjs`): with work off, a first tick on an unclaimed home writes no claim and says so; with work on it claims as before; a later `take` by the work-on machine succeeds without a prior claim in the way.

## Slice 17: An unreadable homes file means ownership unknown, not open

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: 16 · Check: loops/home.test.mjs

**Build (RISA-1080):** `homeTick` (`loops/home.mjs`) catches a read or parse error of `homes.json` and carries on with no homes; names already in `claimed` are then neither away nor unknown, so `blocked` is null and an away dispatcher starts work beside the real home. Treat a claims file that can't be read or parsed as ownership unknown for every name this machine would gate on: `blocked` (and `inboxWhy`) say the homes file is unreadable, with the error, nothing is claimed on that tick, and the gate closes until a readable file says this machine holds the home. A file that is simply absent in a store that was reached keeps today's first-claim behaviour. Check `homesOf` and `homeOf` for the same fail-open and say in the hand-off what each returns now. Don't edit `loops/dispatch*`, `loops/machine.mjs`, `loops/config*`, `loops/lib.sh` or `bin/risa`.

**Acceptance criteria:**

- Unit test (`loops/home.test.mjs`): with an unparseable homes file and this machine's name already in its claimed state, the tick is blocked, names the file as unreadable and writes no claim; once the file parses and names this machine, the gate opens; an absent file still claims as before.

## Slice 18: A running dispatcher notices a project that becomes home-gated

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch.test.mjs

**Build (RISA-1083):** `loadHome` (`loops/dispatch.mjs`) runs once before the loop, and the code hash that triggers a re-exec covers only `.mjs` files, so a project moved with `backlog inbox to-repo` while its dispatcher runs is never home-gated until a restart. Recheck between ticks whether the home gate applies (whatever `loadHome` reads to decide: the machine config's inbox group or store for this project), cheaply (a stat or a small read, never a network fetch of its own each tick), and load the home module when it first applies; when it stops applying, drop the gate the same way. Pick the simpler of rechecking in place and restarting the dispatcher through its existing re-exec path, and say which in the hand-off and why. Keep to `loadHome`, its callers and the loop: the tick's use of `homeBlocked`, `contextStep` and `stuckStep` belong to slices 19 and 20. Don't edit `loops/home.mjs` (slices 16, 17, 19), `loops/machine.mjs`, `loops/config*`, `loops/lib.sh` or `bin/risa` (hot for risa-next-4).

**Acceptance criteria:**

- Unit test (`loops/dispatch.test.mjs`, or the dispatch test file that covers the loop): a dispatcher started with no inbox group for its project gates on the home from the first tick after the group appears, with no restart by hand; one whose group was there at start behaves as before; a tick with nothing changed does no extra fetch.

## Slice 19: The inbox session is kept by the inbox home alone

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: 17 · Check: loops/home.test.mjs

**Build (RISA-1079):** the shared inbox session is gated on its keeper project's home as well as the inbox home: `homeTick` (`loops/home.mjs`) sets `inboxWhy = blocked` when the project's home is away, and the tick in `loops/dispatch.mjs` sets `unready.inbox = homeBlocked` beside `unready.backlog`. With the project's home on machine A and the inbox home taken to machine B, neither keeps the inbox session. Base the inbox kind's readiness on the keeper choice and the inbox home's claim only: `inboxWhy` no longer takes `blocked`, and the dispatcher's tick reads `inboxWhy` for the inbox kind (keep-alive, reopen and the session request for an inbox session) and `homeBlocked` for the backlog kind and everything else. An unreadable homes file (slice 17) still closes both. In `loops/dispatch.mjs` edit only the lines where the tick turns the home result into `unready` and the session-request wait; `loadHome` is slice 18's, `contextStep` and `stuckStep` slice 20's. Don't edit `loops/machine.mjs`, `loops/config*`, `loops/lib.sh` or `bin/risa`.

**Acceptance criteria:**

- Unit tests (`loops/home.test.mjs`, and the dispatch test that covers `unready`): project home away and inbox home here: the inbox session is kept here and the backlog session isn't; project home here and inbox home away: the reverse; both away: neither; an unreadable homes file: neither.

## Slice 20: A machine that lost the home stops rotating its sessions into fresh ones

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: 18, 19 · Check: loops/dispatch-context.test.mjs

**Build (RISA-1084):** the away gate stops the pick, the keep-alive, the session request and the resume, but not `contextStep` and `stuckStep` (`loops/dispatch.mjs`): a session on a machine that lost the project's home is still rotated into a fresh one by the context watch or the stuck watch and keeps working beside the new home. Apply the gates to the automatic rotations: while the project's home is blocked, neither step opens or rotates into a fresh session for a PRD, backlog or other project session; while the inbox gate is closed (slice 19's `inboxWhy`), neither does so for the inbox session. A gated step still reports (one line naming the session and the gate's reason, not repeated every tick if the steps already de-duplicate lines) and never ends the running session on its own. Reminders that open nothing may still go out. Don't edit `loops/home.mjs`, `loops/machine.mjs`, `loops/config*`, `loops/lib.sh` or `bin/risa`.

**Acceptance criteria:**

- Unit tests (`loops/dispatch-context.test.mjs`, `loops/dispatch-stuck.test.mjs`): with the project's home away, a session past the hard context limit and a stuck session are not rotated and a line says why; with the home here both rotate as before; with only the inbox gate closed, the inbox session isn't rotated and a PRD session is.

## Slice 21: Status and the dispatcher warn when the project's pinned risa differs from the running release

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: 18 · Check: loops/ls.test.mjs

**Build (RISA-1050):** a machine ran release v0.2.0 while the project's config still pinned v0.1.8, and nothing said so. The config's `risaVersion` (`loops/config.mjs`, read it through the loader; find any other place a project states its pin and say so in the hand-off) is the pin; the running version is the release this code runs from (its `package.json` version, or the release folder's tag: reuse whatever already reads it). When both are known and differ, `risa status` (`loops/ls.sh` and its helpers) prints one warning line naming both versions, and the dispatcher (`loops/dispatch.mjs`) logs the same line once at start and once after each re-exec, never per tick. A warning only: nothing is refused (refusal is RISA-1017's). No pin, or a run from the main checkout rather than a release, prints nothing. Put the comparison in one pure function both callers use. In `loops/dispatch.mjs` touch only the start-up path; don't edit `loops/config*`, `loops/machine.mjs`, `loops/lib.sh`, `bin/risa`, `loops/docs/project-config.md` or `README.md` (hot for risa-next-4), nor `loops/home.mjs`.

**Acceptance criteria:**

- Unit tests (beside the new function, and `loops/ls.test.mjs` or `loops/status-extra.test.mjs`): pin v0.1.8 under a running v0.2.0 gives the one line naming both in status and in the dispatcher's start log; equal versions, no pin and a non-release run give none; a `v` prefix on either side doesn't make equal versions differ.

## Slice 22: The inbox session hands off when its backlog session or the dispatcher asks

Stack: no · Reads: plans/fixes-rules.md, loops/docs/inbox.md · Tests: unit · Blocked by: none · Check: loops/inbox-prompt.test.mjs

**Build (RISA-1077):** during an account rollover the backlog session told the inbox session to run `risa rotate --self`; it declined, because its prompt (`loops/prompts/inbox.sh`, the two **Hand off** lines) allows a hand-off only on the user's word or a context-watch reminder, and the user had to exit it by hand. Add to both lines: a rollover or rotate request from the project's backlog session (a peer message from a session named `backlog (<project>)`, old or new name order) or from the dispatcher also hands off, without asking the user. Keep it narrow: only the hand-off, only from those two; any other peer's request stays advice. If the backlog session's own prompt (`loops/prompts/backlog.sh`) or `loops/docs/inbox.md` states the old rule, bring it in line in the same words, within the docs budget and with no `##` heading changed. Update the prompt goldens the change moves (`loops/sample-project/prompt-golden.txt` through its own update step, not by hand).

**Acceptance criteria:**

- Unit test (`loops/inbox-prompt.test.mjs`): both forms of the inbox prompt name the backlog session's and the dispatcher's request as grounds to hand off, beside the user's word and the context watch, and still tell it to do nothing after `rotate --self`.

## Slice 23: A retried inbox move doesn't leave a filed line untagged in the store

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: backlog/inbox-move.test.mjs

**Build (RISA-1081):** `backlog inbox to-repo` (`backlog/inbox-move.mjs`, around line 172): when a trunk ingest lands between the move's store write and its refused trunk push, the line the move already copied to the store is by then filed on the trunk, with no inbox-key note; the retry's store edit only appends, so that line stays untagged in the store and the next store ingest files it a second time. Before finishing (and on each retry), reconcile the lines copied by earlier tries against the latest trunk: a copied line whose text the trunk has since filed is marked in the store the way an ingested line is (or removed, whichever the store's ingest already treats as done), so no later ingest files it again; lines the trunk hasn't filed stay as copied. Keep the move idempotent: running it again after a success changes nothing. Say in the hand-off how a copied line is matched to a trunk item.

**Acceptance criteria:**

- Unit test (`backlog/inbox-move.test.mjs`): a move whose first trunk push is refused because an ingest filed one of the moved lines meanwhile ends with that line not ingestible from the store, and a following store ingest files nothing twice; a move with no race behaves as before; a second run after success is a no-op.

## Slice 24: `risa <command> --help` prints usage, and an unknown flag is refused

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/new.test.mjs

**Build (RISA-1086):** a follow-up of slice 14. Only `risa help`, `-h` and `--help` at the top level print usage (`loops/prd.sh`); `risa plan --help` falls through to `new.sh`'s topic refusal, and other commands take `--help` as a topic or name. In `loops/prd.sh`, before the command's case runs: `risa <command> --help` or `-h` as the first argument after a known command prints that command's lines from `usage()` (the whole usage text when the command has no lines of its own) and exits 0, with nothing made or changed; a command whose script already answers `--help` itself keeps doing so. For the commands that take a topic or name as their first word and wrap `new.sh` (`plan`, `start`, `slice`, `hotfix`), an argument starting with `-` that isn't one of the command's own flags is refused with "unknown flag <flag>" and the command's usage line, non-zero, before any worktree, branch or session. Don't widen it to every command's every flag: the scripts behind them keep their own parsing. Don't edit `bin/risa`, `loops/lib.sh` or `loops/rm.sh` (hot for risa-next-4), nor `loops/new.sh`'s topic rule. Find the test file that drives `prd.sh` commands and add to it (or a new `loops/prd-help.test.mjs`).

**Acceptance criteria:**

- Unit test: `plan --help`, `slice -h` and `land --help` exit 0 printing that command's usage and make no worktree or branch; `plan --bogus topic` and `start -x` exit non-zero naming the unknown flag; `risa help` and a valid `plan <topic>` invocation path behave as before.

## Slice 25: A usage reading from another account is dropped, not merged

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/usage.test.mjs

**Build (RISA-1087):** after a rollover to another Claude account, `.loops/.usage/<session>.json` kept the old account's `fiveHour` window (94 %) beside the new `account` and fresh `sevenDay` readings, so `risa usage` and the usage watch reported 94 % for the new account until the window reset. `nextReading` (`loops/usage.mjs`) merges the new parse into the session's current reading window by window, whatever account the current one was read under. When the current reading's account differs from the new one's (a missing account on the old reading counts as different once the new one has an account), start from an empty reading: no window, stall or other per-account field carries over. Check the stall writer (around line 426, which sets `account` only when the reading has none) and `readUsage`'s filter for the same leak and fix what merges across accounts. Run the tests with `env -u CLAUDE_CONFIG_DIR` (RISA-1076: this session's own setting makes some usage tests fail unrelated to this fix).

**Acceptance criteria:**

- Unit test (`loops/usage.test.mjs`): a reading with a `fiveHour` window under account A, then a parse under account B carrying only `sevenDay`, leaves no `fiveHour` and account B; the same account merges windows as before; a stall noted after an account switch doesn't keep the old account's windows.

## Slice 26: config migrate checks every source is tracked before it moves anything

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/setup-migrate.test.mjs

**Build (RISA-1089):** `migrate` (`loops/setup.mjs`) relies on `git status --porcelain` for its dirty preflight, so a rule file that is git-ignored (or untracked with `status.showUntrackedFiles=no`) shows nothing: `risa.json` is moved and staged, `git mv` then fails on the rule file, and the next run refuses because `.risa/` exists. Before any move, check that every source `migratePlan` lists is tracked (`git ls-files --error-unmatch -- <path>`), and refuse with one line naming each untracked or ignored source and what to do (track it, or move it by hand), non-zero, with nothing moved or staged. `--dry-run` reports the same refusal. Keep to `migratePlan`, `migrate` and their helpers: `initFiles` and `init` are slices 27 and 28's. Put the tests in a new `loops/setup-migrate.test.mjs` (a throwaway git repo in the OS temp dir), so `loops/setup.test.mjs` stays free for those slices. Don't edit `loops/config.mjs`, `loops/prd.sh`, `risa.json`, `CHANGELOG.md` or `AGENTS.md` (hot for ship).

**Acceptance criteria:**

- Unit test (`loops/setup-migrate.test.mjs`): with a git-ignored rule file, and with an untracked one under `status.showUntrackedFiles=no`, migrate exits non-zero naming the file, `risa.json` is still in place and nothing is staged; once the file is tracked the same run migrates as before.

## Slice 27: risa init writes a config whose check can run

Stack: no · Reads: plans/fixes-rules.md, loops/docs/project-config.md · Tests: unit · Blocked by: none · Check: loops/setup.test.mjs

**Build (RISA-1090):** a repo made by `risa init` can't run `risa check`: the check planner (`loops/check-plan.mjs`) refuses with "the project config sets no paths.checkPlanRules", the tier data is needed next, and `init --check <cmd>` sets `commands.check` while `risa check` runs `hooks.check` (called with `MODE BASE OWN…` appended), so it exits 2 with "sets no check hook". Make `initFiles` (`loops/setup.mjs`) write working defaults: a check-plan rules file and a tiers file in the config folder, named by the config's paths, in the shapes their readers require (check-plan: `ownTests` and `suite`; tiers: `browserCheck`, a non-empty `narrowedTiers`, and a `refPrefix` the CI gate's run rows sit on; read `loops/check-plan.mjs` and the tier readers for the exact shapes, and `loops/second-repo.test.mjs` for what it adds by hand today), and a `hooks.check` that runs the given check command whatever arguments are appended. Then drop from `loops/second-repo.test.mjs` each hand edit this makes unnecessary. If a default can't be made to work for some part, `init` prints the exact step that adds it instead; say which in the hand-off. Keep to `initFiles`, `init` and their tests: `migrate` is slice 26's. Don't edit `loops/config.mjs`, `loops/prd.sh`, `risa.json`, `CHANGELOG.md` or `AGENTS.md` (hot for ship): read through what they export. If `loops/docs/project-config.md` describes what init writes, bring it in line within its budget, with no `##` heading changed.

**Acceptance criteria:**

- Unit tests (`loops/setup.test.mjs`, `loops/second-repo.test.mjs`): in a throwaway repo, after `init --check "<cmd>"` alone, the check planner runs with no "sets no" refusal, the tier data loads, and the check hook runs the given command with the appended arguments ignored; the second-repo proof passes without adding those files or the hook by hand.

## Slice 28: risa init writes a repo that passes the project-data check

Stack: no · Reads: plans/fixes-rules.md, loops/docs/project-config.md · Tests: unit · Blocked by: 27 · Check: loops/setup.test.mjs

**Build (RISA-1091):** a repo made by `risa init` fails `loops/project-check.mjs`: it needs `paths.preferences` (a doc with a "Default on silence … Never (--waits)" line), a planner role doc with _What to ask_ and _The skeptic pass_, and `<plans>/fixes-rules.md`, and every other `.md` beside the preferences doc must be named by a role. Make `initFiles` (`loops/setup.mjs`, after slice 27's changes) write a working default for each when missing (never over a file that exists), short and generic, with the config naming them, so project-check passes on a fresh init; read `loops/project-check.mjs` for exactly what it requires and `loops/second-repo.test.mjs` for what it adds by hand today, then drop those hand edits from that test. Where a default would be wrong to guess, `init` prints the step instead; say which in the hand-off. Slice 27 made init write `.risa/tiers.json`, `.risa/check-plan.json` and `hooks.check`; README.md's _Start a project_ still says init writes only the config and the plans files: bring that sentence in line with what init writes after both slices. Keep to `initFiles`, `init` and their tests. Don't edit `loops/config.mjs`, `loops/prd.sh`, `risa.json`, `CHANGELOG.md` or `AGENTS.md` (hot for ship), nor this repo's own `docs/` or `plans/fixes-rules.md`.

**Acceptance criteria:**

- Unit tests (`loops/setup.test.mjs`, `loops/second-repo.test.mjs`): in a throwaway repo, project-check passes straight after `init`; a second `init` (or one over an existing preferences doc) overwrites nothing; the second-repo proof passes without adding those files by hand.

## Slice 29: A dispatcher whose backlog command hangs ends the tick and still stops

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-lock.test.mjs

**Build (RISA-1094):** `run()` and `backlog()` (`loops/dispatch.mjs`, around line 723) call `spawnSync` with no timeout, so a backlog command that hangs blocks the tick for good: the event loop never turns and the SIGTERM handler never runs (two test dispatchers ignored SIGTERM for hours). Give `run()` a default timeout (an env override for tests, as the file's other limits have; the pickup call already passes its own, `PICKUP_TIMEOUT_MS`), have the timed-out child killed, and treat a timeout as that call's failure: the tick logs one line naming the command and the limit, does nothing that depended on its output (never reads a timeout as an empty backlog or an empty registry, which could start or close work), and ends, so the next tick retries and a pending stop is honoured. Check the file's other `spawnSync` calls on the tick path for the same gap and give them the same limit; say in the hand-off which calls now time out and what each does on one. Find the dispatch test file that fits (the tests were split: `loops/dispatch-*.test.mjs`, fixture in `loops/dispatch-fixture.mjs`) or add `loops/dispatch-hang.test.mjs`; a test's hanging child must be killed when the test ends. Don't edit `loops/config.mjs` or `loops/prd.sh` (hot for ship).

**Acceptance criteria:**

- Unit test: with a backlog command stubbed to hang past a short limit, the tick ends with a line naming the command and the timeout, starts and closes nothing, and a SIGTERM sent meanwhile stops the dispatcher within a few seconds; a backlog command that answers in time behaves as before.

## Slice 30: A dispatcher command that times out takes its descendants with it

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-lock.test.mjs

**Build (RISA-1098):** a follow-up of slice 29 (Codex P2 on PR #49). `run()` (`loops/dispatch.mjs`, around line 740) bounds a command with `spawnSync`'s `timeout` and `killSignal: "SIGKILL"`, which kills only the direct child: a shell under it (an install, a stack hook) keeps running, so after `new.sh`'s setup timeout (`SETUP_TIMEOUT_MS`) the dispatcher's undo removes the worktree while a descendant may still be writing into it. Run each bounded command in its own process group and, on a timeout, end the whole group before `run()` returns, so the caller's failure path and cleanup start with nothing of that command alive. `spawnSync` has no documented `detached`, so pick a way that stays correct and synchronous for the callers (for example a small wrapper process that starts the command in a new group, enforces the limit and kills the group, or a group kill by the child's pid after the timeout if the child can be made a group leader); say in the hand-off which and why, and what happens to a descendant that moved itself to another group or session (out of reach: say so, don't chase it). `run()`'s result shape (`ok`, `code`, `out`, `err`, `timedOut`) and the lines slice 29's tests read stay as they are; a command that ends in time behaves as before, its output and exit code unchanged, and a dispatcher that gets SIGTERM still stops. Give the file's other bounded calls on the tick path (`worktreesOf`'s `execFileSync`, the pickup and setup calls that pass their own timeout) the same treatment where they go through `run()`, and say in the hand-off which don't and why. No new dependency. Don't edit `loops/config.mjs` or `loops/prd.sh` (hot for ship).

**Acceptance criteria:**

- Unit test (`loops/dispatch-lock.test.mjs`, beside slice 29's): a command stubbed as a shell that starts a child which keeps writing to a file, run past a short limit, comes back `timedOut` and the file stops growing (the grandchild is gone) by the time `run()`'s caller acts; a command that ends in time returns its output and exit code as before; the test kills any stray process it started when it ends.

## Slice 31: A ship's lock outlives a killed runner while its hook still runs

Stack: no · Reads: plans/fixes-rules.md, loops/docs/ship.md · Tests: unit · Blocked by: none · Check: loops/ship.test.mjs

**Build (RISA-1097):** `risa ship` (`loops/ship.mjs`) runs each phase's hook through `runHook` (`loops/hooks.mjs`), a `spawnSync` that forwards no signal. A runner killed with SIGTERM while a hook runs dies and leaves the hook alive; `takeLock` then reads the lock's pid as dead and lets a second ship take the lock over, so two ships' hooks can run at once. Close it so that a second ship never takes the lock while a hook of the first is alive. Pick the simpler way that stays correct and say which in the hand-off and why: either the lock records what the running hook can be found by (its pid or process group, written before the hook starts and cleared after it) and `takeLock`'s dead-holder takeover also requires that to be gone, refusing with a line that says a hook of the earlier ship is still running (naming its pid); or the runner, on SIGTERM and SIGINT, ends the hook (its whole group) and waits for it before it exits and gives up the lock. A runner killed with SIGKILL can run no handler, so the takeover check must hold for that case whichever way is chosen. `loops/run-group.mjs` (RISA-1098) already runs a command in its own process group for the dispatcher: reuse it if it fits, rather than a second copy. The lock's present rules stay: an empty or unparsable lock is held, never dead; `.lock.takeover` still lets only one taker win; a lock written by an earlier release (no hook field) reads as before. A change to `runHook` must leave its other callers' behaviour as it is (grep for them). If `loops/docs/ship.md` states the lock rule, bring it in line in the same words, within its budget and with no `##` heading changed. No new dependency.

**Acceptance criteria:**

- Unit tests (`loops/ship.test.mjs`, in a throwaway project in the OS temp dir): a ship whose hook sleeps, with its runner killed (SIGTERM, and SIGKILL), leaves a state in which a second ship is refused while the hook is alive, with a line naming the running hook; once the hook is gone the second ship takes the lock over as before; a ship that isn't killed takes and releases the lock as before; a lock in the old shape with a dead pid is still taken over. Each test ends any process it started.

## Slice 32: Pre-release versions compare identifier by identifier

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: release/ship.test.mjs

**Build (RISA-1100):** `compareVersions` (`release/ship.mjs`) compares the pre-release suffix as one string, so `0.3.0-rc.10` sorts below `0.3.0-rc.9`; `highestTag`, the not-above check in the release check, and `notify`'s comparison with a project's pin all use it. Compare pre-releases as semver does: split on `.`, numeric identifiers compared as numbers, a numeric one below an alphanumeric one, alphanumeric ones by string order, and when all shared identifiers are equal the shorter list is lower; a version with no pre-release stays above the same version with one. A leading `v` on either side is ignored as today. Keep to `compareVersions` and its tests: `ship()` is slice 33's.

**Acceptance criteria:**

- Unit test (`release/ship.test.mjs`): `0.3.0-rc.10` is above `0.3.0-rc.9`; `0.3.0-rc.1` below `0.3.0-rc.1.1`; `0.3.0-1` below `0.3.0-alpha`; `0.3.0-alpha` below `0.3.0-beta`; `0.3.0-rc.1` below `0.3.0`; `highestTag` over `v0.3.0-rc.9` and `v0.3.0-rc.10` returns the latter; today's cases for plain versions pass unchanged.

## Slice 33: A retried ship tags the release commit already on main

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: 32 · Check: release/ship.test.mjs

**Build (RISA-1099):** `ship()` (`release/ship.mjs`, Risa's own ship hook) decides whether the release commit already exists by looking at the tip alone (its subject is `chore(release): v<version>` and `package.json` has the version). When the release commit was pushed to main but the tag push failed, and a backlog-only commit then landed on main, a retry sees an ordinary tip, makes a second `chore(release)` commit with a duplicate changelog heading and pushes it, then refuses on the local tag. On a retry, look for the pushed release commit of this version beneath the tip: walking back from `origin/main`'s tip over commits that are backlog-only (the file's own `backlogOnly` rule, as `releaseBase` reads them), a commit with the release subject whose `package.json` carries the version is the release; tag that commit (not the tip) and push the tag, with no second commit and no changelog edit. A local tag left by the failed try that already points at that commit is reused, not refused; one that points anywhere else is refused as today, naming both commits. Any commit that isn't backlog-only between the release commit and the tip stops the walk: then refuse with a line saying main moved past the release with code, and what to do (ship a new version), changing nothing. A first ship, and a retry with the release commit at the tip, behave as before. Say in the hand-off how far the walk goes and what ends it.

**Acceptance criteria:**

- Unit tests (`release/ship.test.mjs`, a throwaway repo with a bare origin in the OS temp dir): release commit pushed, tag push failed, one backlog-only commit on top: the retry pushes a tag on the release commit, makes no new commit, and the changelog has one heading for the version; the same with the failed try's local tag still present; a code commit on top: the retry refuses, pushes nothing and commits nothing; a first ship and a tip-is-release retry pass as before.

## Slice 34: A bounded command's group is ended on Linux when its wrapper is killed

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-lock.test.mjs

**Build (RISA-1104):** main's CI (Linux) is red since wave 8 landed: `loops/dispatch-lock.test.mjs` "a bounded command's descendants (RISA-1098) > one whose wrapper is killed from outside has its group killed by run()" fails on every run (line 193: the late marker exists, so the command's shell outlived its SIGKILLed wrapper and went on), while it passes on macOS. Runs: 46197564643, 46198790468, 46198840085 (`gh run view <id> --log-failed`). Read `loops/run-group.mjs` and `run()` in `loops/dispatch.mjs` and find why the group survives on Linux when the wrapper dies by a signal: how `run()` learns the group's id when the wrapper never reports it, whether the shell is really the leader of a new group there, a race between the wrapper's death and the group kill, or a difference in `sh` (dash on the CI image, where `$PPID` and `kill` may behave differently from macOS's). Fix the code so that after `run()` returns nothing of the command is alive on either system, whether the wrapper ended by timeout, by the output cap or by an outside kill; only if the code is already right and the test's premise is wrong on Linux, fix the test, and say why in the hand-off. `run()`'s result shape and its lines stay as they are. You are on macOS: reason from the code and the logs, and prove the fix on Linux with a CI run of your slice branch after your slice check (`risa ci run unit --wait`, in the background; it is the proof for this slice, so say its run id and verdict in the hand-off; if it isn't green on this test, fix and run again before handing off). No new dependency.

**Acceptance criteria:**

- Unit test (`loops/dispatch-lock.test.mjs`): the "wrapper is killed from outside" test and the others in its block pass on Linux (a green unit-tier CI run of the slice branch) and on macOS; if the cause was in the code, a test that fails without the fix on Linux covers it.

## Slice 35: A project with the folder-form config keeps its peers

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/peers.test.mjs

**Build (RISA-1106):** `peersOf` (`loops/peers.mjs`) loads `join(path, CONFIG_NAME)` (`risa.json`) for the asking project and for each repo of the machine config. A project whose config is the folder form (`.risa/config.json`) has no `risa.json`: as the asking project its `ownConfig` stays null, so the store is chosen from `storeProjects()` (or none is found) and its own store name isn't left out of the store's others; as a machine-config repo it is left out with a "doesn't load" warning. Locate each config with `configIn()` (`loops/config.mjs`: read what it returns when a directory has neither form, and keep today's warning for a repo with no config or one that won't load) before loading it, for the asking project and for every machine-config repo. Nothing else changes: the order, the store choice once the config is read, the homes and the CLI lines. Check the file's other readers of a project config (and `loops/prompts/backlog.sh`'s call, read only) for the same `risa.json`-only assumption and say in the hand-off what you found; fix one only if it is in `loops/peers.mjs`. Don't edit `loops/config.mjs`, `loops/machine.mjs`, `loops/dispatch*`, `loops/context*`, `loops/prd.sh` or `loops/docs/` (hot for usage-aware-drain).

**Acceptance criteria:**

- Unit test (`loops/peers.test.mjs`, in throwaway repos in the OS temp dir): an asking project with only `.risa/config.json` and an `inbox` store gets the store's other projects as peers, read from its own store, and never itself; a machine-config repo with only `.risa/config.json` is a peer with its store name, checkout and backlog command, with no warning; a `risa.json` project behaves as before; a repo with no config is still left out with the one warning line.

## Slice 36: The store's project list sees a repo with the folder-form config

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: backlog/inbox-store.test.mjs

**Build (RISA-1108):** a follow-up of slice 35. `storeProjects` (`backlog/inbox-store.mjs`, around line 267) loads `join(r.path, CONFIG_NAME)` (`risa.json`) for each repo of the machine config and skips, silently, one that doesn't load. A repo whose config is the folder form (`.risa/config.json`) has no `risa.json`, so it is left out: `storeProjectList`, the `projects` command, the project lookup around line 410 and `peersOf`'s fallback store choice (`loops/peers.mjs`) never see it. Locate each repo's config with `configIn()` (`loops/config.mjs`, as `configOf` in `loops/peers.mjs` does since RISA-1106) before loading it, and set `configPath` to the file found. A repo with neither form, with both (`configIn` throws), or whose config won't load is still left out as today, without failing the others. Nothing else changes: the order, the `StoreProject` shape, the store choice. Check the file's other readers of a project config, and the other `backlog/inbox-*.mjs` modules, for the same `risa.json`-only assumption; fix one in `backlog/inbox-store.mjs`, and say in the hand-off what you found elsewhere. Don't edit `loops/config.mjs`, `loops/machine.mjs`, `loops/peers.mjs`, `loops/dispatch*`, `loops/context*`, `loops/prd.sh` or `loops/docs/` (hot for usage-aware-drain, or slice 35's).

**Acceptance criteria:**

- Unit test (`backlog/inbox-store.test.mjs`, in throwaway repos in the OS temp dir): a machine-config repo with only `.risa/config.json` and an `inbox` group is in `storeProjects` with its name, file, store repo, main checkout and `configPath` naming the folder-form file, and in `storeProjectList` for its store; a `risa.json` repo beside it reads as before, in the machine config's order; a repo with no config, and one with both forms, are left out without an error.

## Slice 37: ship notify never messages a project whose checkout is here but whose config doesn't load

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: release/ship.test.mjs

**Build (RISA-1111):** `notify` (`release/ship.mjs`) skips a machine-config repo whose project config doesn't load, with a "skipped" line. `notifyElsewhere` then messages every store project that `gather`'s peers don't name; `peersOf` drops the same broken repo, so a store project with a checkout here is messaged through the store as if it lived elsewhere, on top of its skipped local report. Make the set of projects with a checkout here include the skipped repos: carry each skipped repo out of `notify`'s loop, and leave out of `notifyElsewhere`'s sends any store project it stands for. Identify it by a name read without validating the config (the `name` of the config file found by `configIn()` when it parses as JSON; read how `storeNameOf` in `loops/peers.mjs` derives a store name and match that); a repo whose name can't be read at all stays skipped, and `notify` says once on stderr that a store project matching it may be messaged as well. A skipped repo still counts as failed only as today. Nothing else changes: the report text, the order, the exit codes, the `notified=` and `elsewhere=` lines. Don't edit `loops/peers.mjs`, `loops/message.mjs`, `loops/config.mjs`, `loops/machine.mjs`, `loops/dispatch*`, `loops/host*`, `loops/context*`, `loops/prd.sh` or `loops/docs/` (hot for usage-aware-drain, or another slice's).

**Acceptance criteria:**

- Unit test (`release/ship.test.mjs`, the existing notify fixture: throwaway repos and a fixture store in the OS temp dir): a machine-config repo whose config parses but fails validation, and whose name the store knows, gets no store message and its skip line; a store project with no checkout here is still messaged; a repo whose config isn't JSON is skipped with the one extra stderr line; the other notify tests pass unchanged.

## Slice 38: A session can message its own project's backlog

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/message.test.mjs

**Build (RISA-1139):** `routeFor` (`loops/message.mjs`) refuses a send to the sender's own project ("is this project"), so a project's inbox session can't reach its backlog session by `risa message <own project>`; once the two run on different accounts, SendMessage can't either, and they have no route. Route a send to the own project as any other: to the own main checkout's mailbox when the project's backlog runs on this machine (its home is here, or there is no homes entry and this checkout has a backlog session record), else through the store when there is one, else refused saying why (no store, and the backlog runs elsewhere). Read how `messages --wait` and `loops/message-pickup.mjs` deliver a mailbox's messages and make sure a self-send reaches the backlog session, never loops back as new mail to an inbox session that isn't the backlog's reader; say in the hand-off which session reads what. `from` keeps naming the sending session (`--session`), so the reader sees who wrote. Update the usage comment and the refusal tests. Nothing else changes for other projects' routes. Don't edit `loops/peers.mjs`, `loops/config.mjs`, `loops/machine.mjs`, `loops/dispatch*`, `loops/host*`, `loops/context*`, `loops/prd.sh`, `loops/prompts/` or `loops/docs/` (hot for usage-aware-drain, or another slice's); name in the hand-off any role-doc or prompt line that should now say inbox and backlog can message each other.

**Acceptance criteria:**

- Unit test (`loops/message.test.mjs`): `routeFor` with `project === self` gives `local` with the own main checkout when the home is this machine, and when there is no homes entry and a backlog record here; `store` when the home is elsewhere and a store exists; refused, with the reason, when the home is elsewhere and there is no store. A send end to end (throwaway repo, fixture mailbox) lands in the own mailbox with `from.session` set; the unknown-project refusal still lists the known projects without the own one.

## Slice 39: A trunk brake notice clears once its fix is on the trunk and the job passes

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: ci/blame.test.mjs

**Build (RISA-1113):** a trunk brake notice (`brakeNotice`, `ci/blame.mjs`; posted by `fileDevFailures`, `ci/ci-blame.mjs`) is withdrawn only when a later `ci blame` splits a branch failure with the same key that passes on the trunk. Once the item's fix is on the trunk and the trunk passes, nothing fails with that key, so nothing withdraws it: Caretook's notice outlived its fix by about 4 hours with build green on full runs containing it. Withdraw a live brake notice when its backlog item has a commit that is an ancestor of the trunk tip a verdict ran on, and that verdict (a requested run on the trunk, or the trunk run `ci blame` asks for) covered the notice's job or file and passed it. Find where a trunk run's verdict is read (`ci/ci-runs.mjs`, `ci/ci-gate.mjs`, `ci/ci-status.mjs`) and put the sweep in one function beside `fileDevFailures`, called from each; the pure rule (notice, item commit, tip, verdict) goes in `ci/blame.mjs`. The item's commit is the backlog's `commit` field (read through the same backlog module `ci/filing.mjs` uses). A notice whose item has no commit, whose commit isn't on the tip, or whose job the verdict didn't run stays. A board or backlog read that fails warns and withdraws nothing, as today. Don't edit `loops/notices.mjs`, `loops/config.mjs`, `loops/dispatch*`, `loops/host*`, `loops/context*`, `loops/prd.sh` or `loops/docs/` (hot for usage-aware-drain).

**Acceptance criteria:**

- Unit test (`ci/blame.test.mjs` for the rule; `ci/ci.test.mjs` or the ci test beside the caller, with a fake board and backlog, and a throwaway git repo for ancestry): a notice whose item's commit is on the tip and whose job passed is withdrawn; one whose commit isn't on the tip, whose item has no commit, or whose job didn't run (a narrowed run of other files) stays; a notice worded with `dev` clears as well; a failing board read withdraws nothing and warns.

## Slice 40: A quarantined test that was skipped doesn't clear its brake notice

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: ci/blame.test.mjs

**Build (RISA-1156):** `clearsBrakeNotice` (`ci/blame.mjs`, its `ranAndPassed`) reads a test on the verdict's `quarantineList` with no `quarantined` result as passed, so a notice on a quarantined test that never ran is withdrawn (`ci/verdict.fixtures/dev-quarantined-skipped.json`: `quarantined` empty, `quarantineList` naming `scripts/loops/a.test.mjs: one`). For a listed test, require an explicit passing result, as `splitFailures` does; a listed test with no result keeps its notice. Touch only `ci/blame.mjs` and its test (and a fixture if one is needed); slice 41 works in `ci/ci-status.mjs` beside it.

**Acceptance criteria:**

- Unit test (`ci/blame.test.mjs`): a notice on a quarantined test that was skipped stays; one on a quarantined test with a passing result clears; an unlisted test that passed clears as before.

## Slice 41: ci status retries a brake-notice sweep that failed

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: ci/ci.test.mjs

**Build (RISA-1157):** `ci/ci-status.mjs` runs `clearFixedNotices` only when a trunk verdict is first read (inside the `if (!v …)` branch, after `cache.write`), so a sweep whose backlog or board read failed then is never retried while the verdict stays cached. Track the sweep apart from the verdict cache: record a sweep as done for a run and attempt only when it read the board and backlog (a failed read leaves it to retry on the next `ci status`), and run it for a cached trunk verdict whose sweep isn't done. `clearFixedNotices` (`ci/ci-blame.mjs`) may return whether its reads succeeded; keep its warning. Don't edit `ci/blame.mjs` (slice 40).

**Acceptance criteria:**

- Unit test (`ci/ci.test.mjs` or the test beside `ci/ci-status.mjs`, fake board and backlog): a first `ci status` whose board read fails warns and withdraws nothing; a second with the verdict cached and the board readable withdraws the fixed notice; a third doesn't sweep again.

## Slice 42: RISA_CLAUDE_CONFIG_DIR naming ~/.claude leaves CLAUDE_CONFIG_DIR unset

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/host.test.mjs

**Build (RISA-1151):** `claudeConfigDir` (`loops/host.mjs`) returns the `RISA_CLAUDE_CONFIG_DIR` folder as given, so one naming `~/.claude` (or `$HOME/.claude/`) exports `CLAUDE_CONFIG_DIR=~/.claude`, while a machine-config pin or account naming the same folder gives `dir: null` (Claude Code's default, the variable unset) through `accountKey`. Run the override's folder through `accountKey` too, so every source treats the default folder alike; keep the refusal of a path that isn't absolute. Check the callers of `claudeConfigDir` and `claudeChoiceFor` that read `dir` for an override (the usage and context readings) still find the default folder when `dir` is null. Touch only `loops/host.mjs` and its test.

**Acceptance criteria:**

- Unit test (`loops/host.test.mjs`): `RISA_CLAUDE_CONFIG_DIR` naming `~/.claude`, `$HOME/.claude` or `$HOME/.claude/` gives `dir: null` from `RISA_CLAUDE_CONFIG_DIR`, and the env built from it has no `CLAUDE_CONFIG_DIR`; another folder is kept as before; a relative path still throws.

## Slice 43: ship notify tells an older-pinned project to install the release before pinning it

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: release/ship.test.mjs release/ship-smoke.test.mjs

**Build (RISA-1103):** since risa-next-5's pin (main d4ddf7b), a project whose `risaVersion` names a release that isn't installed is refused (`risa: this project pins v<pin> (risaVersion) but it isn't installed: risa install <pin>`). `releaseReport` (`release/ship.mjs`) still says only to read the CHANGELOG and set `risaVersion`, and `releaseMessage` says "install the tag". Make both name the step in order: read `v<version>` in the CHANGELOG, run `risa install <version>`, then set `risaVersion` to `<version>`. Keep both one line each and the same in shape. Update every test that pins the old text (`release/ship.test.mjs`, `release/ship-smoke.test.mjs`; grep the tree for `To take it`). Touch only `release/ship.mjs` and those tests.

**Acceptance criteria:**

- Unit test (`release/ship.test.mjs`): `releaseReport("0.3.0", "0.2.5", dir)` and `releaseMessage("0.3.0")` each name `risa install 0.3.0` before `set risaVersion to 0.3.0`, and neither says "install the tag".
- `release/ship-smoke.test.mjs` still shows notify reaching an older-pinned project, with the new wording.

## Slice 44: ship's rerun of a cancelled release base asks for the config's highest tier

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: release/ship.test.mjs

**Build (RISA-1158):** when CI's newest run on the release base was cancelled, `release/ship.mjs` (about line 233) reruns it with the literal `tier: "full"` and says "(tier full)". Risa's `risa-tiers.json` defines only `unit`, so `risa ship` crashes (`Error: unknown tier "full" (unit)` at `ci/tier-data.mjs` `ciRefName`; hit on v0.2.8). Take the highest tier from the project's tier data instead (the last entry of `tiers`, read through `ci/tier-data.mjs`, e.g. `ciTiers()`; reach it through `deps` if that keeps the test free of the real config), and name that tier in the line it prints. Slice 43 edits `releaseReport` and `releaseMessage` in the same file and their tests: stay out of them. Touch only that rerun in `release/ship.mjs` and a new test of its own.

**Acceptance criteria:**

- Unit test (`release/ship.test.mjs`, a new describe block): with tier data `["unit"]`, a cancelled base reruns with `tier: "unit"` and the line says "(tier unit)"; with `["unit", "components", "full"]` it asks for `full`.

## Slice 45: A worktree with no config of its own takes its pin from the main checkout's

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/pin-target.test.mjs loops/pin.test.mjs

**Build (RISA-1161):** `pinnedConfig` (`loops/pin.mjs`) reads only the cwd checkout's config (`configIn(checkoutRoot(cwd))`), while `configFor` (`loops/machine.mjs`) falls back to the main checkout's config for a worktree that has none. So a worktree without its own `risa.json` runs the linked release, not the project's pin, and misses the "isn't installed" refusal. Use the same fallback: the cwd checkout's config, else its main checkout's (reuse `configFor` or the helper it uses; don't copy the logic). Keep the RISA_CONFIG / RISA_CONFIG_FOUND handling as it is. Touch only `loops/pin.mjs` (and `loops/machine.mjs` only to export a helper) and the pin tests.

**Acceptance criteria:**

- Unit test (`loops/pin-target.test.mjs`): a linked worktree with no config of its own, whose main checkout's config pins a version, gets `run` for an installed pin and `missing` for one that isn't; a worktree with its own config still reads its own.

## Slice 46: risa install checks a fresh clone is at the tag

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/install.test.mjs

**Build (RISA-1162):** `risa install` (`loops/install.mjs`) clones with `git clone --branch v<x>`, which takes a same-named branch over the tag, so a source with a branch `v<x>` installs that branch's commit. The reuse path already reads the tag's commit with `ls-remote` (`tagCommit`). Read it once before either path, and after a fresh clone compare `HEAD` with it: on a mismatch remove the clone and refuse with a line naming both commits (the reuse path's wording, in shape). A source with no such tag is refused before cloning. Touch only `loops/install.mjs` and its test.

**Acceptance criteria:**

- Unit test (`loops/install.test.mjs`, a local source repo): with both a tag `v9.9.9` and a branch `v9.9.9` at another commit, install refuses and leaves no folder; with the tag alone it installs as before; with neither it refuses without cloning.

## Slice 47: A release run in an unlisted project doesn't act on the release checkout

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/config.test.mjs loops/machine.test.mjs

**Build (RISA-1163):** run from a release (`~/.risa/releases/<tag>/`) in a project the machine config doesn't list, `configPath` (`loops/config.mjs`, about line 430: `installed(toolRoot)` → the cwd checkout's config) takes the project's config, but `find_repo` (`loops/lib.sh`) falls back to the repo this file is in, so `main` and `.loops` are the release folder and commands that act on main (`risa plan` and the like) act on the release checkout with the project's settings. Align `find_repo`'s repo choice with `configPath`'s: when this lib.sh is an installed release (the same test `installed` makes; add a small CLI to `loops/config.mjs` if bash needs it) and the cwd is inside a git checkout with a config, take that checkout's repo; outside one, keep today's fallback. Say in the hand-off which commands you ran to see it. Touch `loops/lib.sh` find_repo, `loops/config.mjs` only for a helper, and the tests. `loops/lib.sh` is listed hot by staging-ship, which is on hold: keep the change inside find_repo.

**Acceptance criteria:**

- Unit test (the test that covers `find_repo`; `loops/config.test.mjs` or `loops/machine.test.mjs`): with lib.sh in a fake release folder under a fake HOME and the cwd in an unlisted project with a `risa.json`, `find_repo` sets `main` to the project's main checkout and `RISA_MAIN` with it; with the cwd outside any repo it keeps the release folder; a listed project is as before.

## Slice 48: risa ship cuts a release branch, so main keeps moving

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: release/ship.test.mjs release/ship-smoke.test.mjs

**Build (RISA-1165):** the user's choice (2026-11-29): ship stops chasing main's moving tip. `release/ship.mjs`'s `ship` phase today commits the bump in a worktree at origin/main and pushes it to main, so CI ran on one commit and the tag lands on another, and each docs landing meanwhile buys a rerun (v0.3.0 took three). New flow: `check` keeps choosing the release base (`releaseBase`) and its CI gate as now. `ship` then creates `release/v<version>` at that base (in the temporary worktree as now), commits the bump there (`chore(release): v<version>`, package.json and CHANGELOG as now), pushes the branch, requests CI on that exact commit (the `ci/<top tier>/release-v<version>` ref the cancelled-base rerun already uses: same helper, the tier data's highest tier), waits for its verdict and refuses on red, then tags that same commit and pushes the tag, then merges the branch back into main (`--no-ff`, pushed without force; a fast-forward when main hasn't moved is fine). A merge-back that conflicts, or a push main refuses, leaves the tag standing: print a line naming the branch and the one command to finish by hand, and exit non-zero for that step only. A retry: a tag already on origin is done as now (then finish the merge-back if main lacks the tag's commit); a release branch already pushed with the bump commit is reused, not re-committed. Update the header comment and `loops/docs/ship.md` (in budget), and AGENTS.md's branch list (`prd/`, `slice/`, `plan/`, `hotfix/` gain `release/`). Keep `releaseReport`/`releaseMessage` and the smoke and notify phases as they are.

**Acceptance criteria:**

- Unit test (`release/ship.test.mjs`, fake git and CI through `deps` or a local bare origin): the tag's commit is the release branch's bump commit and CI was asked for that commit; main gets the bump by merge; main moving during CI doesn't change the tagged commit; red CI on the branch tags nothing; a conflicting merge-back leaves the tag and prints the finish line; a retry with the branch already pushed commits nothing new.
- `release/ship-smoke.test.mjs` passes unchanged or with only the expected wording.

## Slice 49: A changed or removed inbox config restarts or stops the dispatcher's message watcher

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-watcher.test.mjs loops/message-pickup.test.mjs

**Build (RISA-1107):** tick's watcher step (`loops/dispatch.mjs`, near line 2203 when filed) runs only when the project has an inbox `home` and compares only held/alive, and `loops/message-pickup.mjs` reads `inbox.repo` and `inbox.file` once at its start. So a changed inbox config leaves the watcher polling the old store until the dispatcher restarts, and a removed inbox leaves it running until the dispatcher's lock goes. Fix: record the effective inbox config the watcher started with beside its lock. On each tick, stop a live watcher when the project has no inbox any more, and restart it when the effective config differs from the recorded one. Keep the change inside the watcher step and its lock helpers in `loops/dispatch.mjs` (slice 51 edits `loops/dispatch-pick.mjs` and slice 54 may touch launch paths in `loops/dispatch.mjs`: stay in your region).

**Acceptance criteria:**

- Unit test (`loops/dispatch-watcher.test.mjs`): a watcher started on one inbox is restarted after `inbox.repo` or `inbox.file` changes; one whose project loses its inbox is stopped; an unchanged config leaves the live watcher alone, as before.

## Slice 50: The stuck-worker ask reads an idle standing topic as idle, offering close-out

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-stuck.test.mjs loops/dispatch-stuck-decision.test.mjs

**Build (RISA-1124):** for a standing topic whose _Status_ is an idle hand-over with nothing runnable, `loops/dispatch-stuck.mjs` (the ask text near line 375: "… looks stuck: … Rotate it now (mid-wave), or leave it?") asks as if a wave were stalled. Caretook's user had to pick "close it out", which the ask didn't offer (ask a471). When the topic is standing and idle (no slice in flight; reuse how self-recovery-3's idle close, RISA-1040, decides idle, rather than a second test), the ask says it is idle and holding a lane and offers close it out (`risa rm`) or leave it. Mid-wave is never offered for it. A topic with a slice in flight asks as today.

**Acceptance criteria:**

- Unit test (`loops/dispatch-stuck.test.mjs` or `-decision.test.mjs`): an idle standing topic's ask says idle and offers close it out and leave, with no mid-wave rotate; a stalled topic with a slice in flight keeps today's text and options.

## Slice 51: A planned topic with claimed items left over isn't read as spent

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-pick.test.mjs

**Build (RISA-1166):** `spentRow` (`loops/dispatch-pick.mjs`, near line 139) counts only triaged items as waiting, so a planned topic whose worktree was removed while its items were claimed (in-progress) reads spent and is never restarted, and its reason tells the user to mark it done. Count unfinished items (in-progress as well as triaged) as waiting, so such a row is restartable and its reason doesn't say to mark it done. Keep the change in `loops/dispatch-pick.mjs`.

**Acceptance criteria:**

- Unit test (`loops/dispatch-pick.test.mjs`): a planned row with no worktree and an in-progress item isn't spent and can be picked; a row whose items are all done still reads spent with today's reason.

## Slice 52: rm --replan merges the Status tail before teardown, and a failed merge keeps the session

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/rotate.test.mjs

**Build (RISA-1167):** `loops/rm.sh --replan` (near line 254) removes the worktree and the session record before its tail merge, and a failed merge only prints, so rotate's replan close (`loops/rotate.sh`, the replan section's header comment near line 26) ends the orchestrator while the latest _Status_ isn't on the trunk. Do the tail merge first. On a failed merge, exit non-zero with a line naming the branch and why, before any teardown, so rotate's existing "a failed rm leaves the session running" path keeps the session. Touch `loops/rm.sh`'s replan path, and in `loops/rotate.sh` only the replan close's comment and handling if it needs to (slice 53 edits rotate.sh's run-log lines: stay in your region).

**Acceptance criteria:**

- Unit test (`loops/rotate.test.mjs`): a replan close whose tail merge fails leaves the worktree, the session record and the session running, with the failure line; a clean merge lands the tail, then tears down as before.

## Slice 53: rotate logs a hand-off as opened only once it is confirmed

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/rotate.test.mjs loops/land-idle.test.mjs loops/run-log.test.mjs

**Build (RISA-1168):** `loops/rotate.sh` calls `rotate_log opened` (line 297 and the two near 157/166) before the hand-off is confirmed, so an opener failure or a `--self` timeout leaves "opened" in the run log, and the land-idle backstop (`gatherLandIdle`, `loops/land-idle.mjs`) skips that landing for good. Log "opened" only once the hand-off is confirmed. Log a failed or timed-out hand-off as its own outcome (add it to `loops/run-log.mjs`'s outcomes if there is a list), and have `gatherLandIdle` treat that outcome as no hand-off. Touch only rotate.sh's `rotate_log` calls and what they need (slice 52 edits the replan close: stay out of it).

**Acceptance criteria:**

- Unit test (`loops/rotate.test.mjs`, `loops/land-idle.test.mjs`): an opener that fails, and a `--self` wait that times out, each log the failed outcome, never "opened"; `gatherLandIdle` still flags that landing; a confirmed hand-off logs "opened" as before.

## Slice 54: A launch, restart or rotate opens the session with the installed, pinned release's session.sh

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: 49 · Check: loops/dispatch-requests.test.mjs

**Build (RISA-1125):** Caretook's prd-fixes-bug was launched by v0.2.4's `loops/session.sh` while v0.2.5 was installed and pinned there. Find which `session.sh` the dispatcher (`loops/dispatch.mjs`'s `scripts(...)`), a restart (`risa recover`) and `loops/rotate.sh` resolve for a project that installs Risa: a path cached from an older install, or a dispatcher still running the old release's code. Say in the hand-off which it was and what you ran to see it. Fix it so each launch resolves the project's pinned release at launch time (reuse `loops/pin.mjs`'s reading of the pin; don't add a second). If the cause is a dispatcher still running an old release, make it re-exec, or launch through the pinned release, when the pin moves. Keep `loops/dispatch.mjs` edits to the launch path (slice 49 owns the watcher step).

**Acceptance criteria:**

- Unit test (`loops/dispatch-requests.test.mjs` or the test nearest the cause): with a fake project pinned to a newer release than the one the dispatcher (or the cached path) came from, the launch command names the pinned release's `session.sh`; with the pin unchanged it is as before.

## Slice 55: A tmux tab opens in the session named exactly, never one it prefixes

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/host.test.mjs

**Build (RISA-1172):** `loops/host.mjs` opens a tmux tab with `has-session -t <session>` and then `new-window -t <session>:` (around line 317). tmux matches `-t` by prefix, so with no `risa` session but a `risa-x` one, both go into `risa-x`. Target the session exactly (`=<session>`) in both calls, and in any other tmux `-t` target in the file that names a session.

**Acceptance criteria:**

- Unit test (`loops/host.test.mjs`): the tmux commands the host runs to open a tab name the session as `=<session>` for `has-session` and `=<session>:` for `new-window`; a fake tmux that has only a `risa-x` session reports `risa` missing, so a new `risa` session is made rather than a window in `risa-x`.

## Slice 56: An inbox session's rotate --self hand-off is taken over by the fresh session

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/rotate-self.test.mjs

**Build (RISA-1178):** In Caretook (its B-1045), the inbox session ran `risa rotate --self` and the fresh session it opened didn't take over: the hand-off read as done, yet no new session carried on. The cause isn't known. Trace the `--self` path for the inbox session (`loops/rotate.sh`'s `--self` and `handoff`, `loops/rotate-into.sh`, `loops/rotate.mjs`'s `handoffOutcome`, the session-finding by ancestor claude pid) under a project that installs Risa from a release (`~/.risa/releases/<tag>/`) rather than Risa's own checkout, and find where the inbox session's hand-off differs from a backlog or orchestrator one (its name, its brief, the session it opens with, the record it waits on). Fix the cause; if the old session can't be sure the fresh one started, it must say so and carry on, never end. Say in the hand-off what the cause was. Don't edit `loops/prd.sh`, `loops/dispatch.mjs` or `loops/prompts/backlog.sh` (central-backlog's hot files); if the fix needs them, stop and say so.

**Acceptance criteria:**

- Unit test (`loops/rotate-self.test.mjs`, with `loops/rotate-fixture.mjs`): an inbox session's `rotate --self` opens a fresh session that takes over (the case that failed, reproduced first), and a hand-off whose fresh session never starts leaves the old session running with a line saying so.

## Slice 57: serve and browser checks refuse a stack whose migrations trail the repo's

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/browser.test.mjs loops/stack.test.mjs

**Build (RISA-1179):** In Caretook (its B-954), `risa serve` and the browser checks ran against a stack whose applied migrations were behind the repo's, so a missing column failed a check far from its cause. Risa knows a project's stack only through its hooks (`stack_hook`, `has_hook` in `loops/lib.sh`; serve is called from `loops/browser.sh` line ~294, `loops/prd.sh`'s `serve` case, `loops/recover.sh`), so add an optional hook (say `hooks.migrationsBehind`, documented in `loops/docs/project-config.md` beside the other stack hooks): exit 0 when the stack's migrations are current, non-zero with a line naming what's missing when they trail. Before serving or running a browser check, when the hook is set, run it and refuse with its line and the fix (`commands.datastoreReset`, as `prd.sh`'s sync message names it); with no hook, behave as today. Put the check in one shared function both callers use (in `loops/stack-lib.sh` or `loops/lib.sh`), and keep `loops/prd.sh`'s edit to the one call in its `serve` case (central-backlog's hot file).

**Acceptance criteria:**

- Unit test (`loops/stack.test.mjs` or `loops/browser.test.mjs`, a fixture project): with a migrations hook that reports the stack behind, serve and a browser check refuse with its line and the reset command, and never start the server; with the hook reporting current, or with no hook, both run as before.

## Slice 58: risa recover restarts a dev server through the migrations check

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/recover.test.mjs

**Build (RISA-1183):** Slice 57 (RISA-1179) put the migrations check (`hooks.migrationsBehind`) in `serve_stack` (`loops/lib.sh`), which `risa serve` and the browser checks call, but `loops/recover.sh`'s `serve)` step (line ~320) still calls `stack_hook serve "$target"` directly, so a recovered server starts on a stack whose migrations trail the repo's. Switch that call to `serve_stack "$target"`, keeping the indented output and the `failed+=("server $target")` on a non-zero exit (the script runs with `pipefail`), so a refusal shows its line and the reset command and counts as a step that didn't recover. Leave `loops/down.sh`'s `--stop` call as it is (`serve_stack` passes `--stop` straight through anyway).

**Acceptance criteria:**

- Unit test (`loops/recover.test.mjs`, a fixture project): with a migrations hook that reports the stack behind, recover's serve step doesn't start the server, prints the hook's line, and lists the server as not recovered; with the hook reporting current, or with no hook, the server starts as before.

## Slice 59: A subproject slice's prompt names the side's topic as commit scope and notes items in the home's backlog

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/prompt.test.mjs

**Build (RISA-1184):** `loops/prompts/slice.sh` gives a slice whose `Repo:` names a side (cross.mjs) the side's worktree, branches and command, but its commit-scope line still says `feat($topic): …` and its backlog line still says plain `$backlog_cmd note …`. In the side's worktree the side's commit-msg hook expects the side's own topic (`cross.mjs names` prints it as `topic=`, `<home>-<topic>`), and a backlog command run there finds the side's backlog, not the home's, where the slice's items live. For a side slice only: take the scope from the `topic=` line `names` already prints (it is read into `side_names`), and write the backlog line so the note reaches the home's backlog (run from the home's integration worktree, `$here`, e.g. `(cd $here && … note …)`, or whatever the backlog command takes to name its repo). A home slice's prompt stays word for word as today (the golden prompt must not change).

**Acceptance criteria:**

- Unit test (`loops/prompt.test.mjs`, the cross fixture the existing `Repo:` tests use): a side slice's prompt names `feat(<home>-<topic>): …` as its scope and a backlog note line that runs against the home's backlog; a home slice's prompt keeps `feat(<topic>): …` and the plain note line.

## Slice 60: risa open hotfix-<name> resumes the hotfix's own conversation, not a bare --continue

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/open-session.test.mjs

**Build (RISA-1186):** `risa hotfix <name> --open` run from a backlog session starts the hotfix's Claude session (prd.sh `hotfix`, through `loops/session.sh`), and its saved conversation is a fork of the backlog session's, so the transcript isn't one `claude --continue` finds from the hotfix worktree: `risa open hotfix-<name>` (`loops/open-session.mjs`, the `continue` choice) then exits at once. The workaround is `session.sh … --resume <id>`. Record the Claude session id a session starts with (session.sh's record, or whatever the record already carries; read how `sessions.mjs` stores it) and, when one is recorded, continue with `--resume <id>` instead of `--continue`; with none recorded, keep today's `--continue` (or the fresh resume prompt when no conversation is saved). Find out in the code why `hasConversation` says yes while `--continue` finds none, and say in the hand-off what the choice keys on now. Keep prd and plan sessions' commands unchanged unless the same fault applies to them (say so if it does).

**Acceptance criteria:**

- Unit test (`loops/open-session.test.mjs`): a hotfix whose record carries a session id opens with `--resume <id> --remote-control hotfix-<name>`; one with no recorded id opens as before (`--continue`, or fresh with no saved conversation).

## Slice 61: a session started from inside a Claude session doesn't inherit the parent's session env

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/session.test.mjs

**Build (RISA-1187):** a session `loops/session.sh` starts from inside a Claude session (a backlog session's `risa hotfix --open`, an orchestrator's `risa rotate`, the dispatcher run from a session) inherits `CLAUDE_CODE_CHILD_SESSION` and `CLAUDE_CODE_SESSION_ID` (and any sibling `CLAUDE_CODE_*` / `CLAUDECODE` markers of the parent), so its conversation is saved as the parent's child and `claude --continue` from its worktree finds none; slice 60 worked round it for hotfixes by recording `--session-id`, but prd and plan sessions opened that way still have nothing to resume by. First find out what each inherited variable controls (Claude Code's docs or behaviour you can show; say in the hand-off what you found and how), then have `session.sh` start the new `claude` without the parent's session-identity variables, keeping everything else the child needs (`CLAUDE_CONFIG_DIR`, the account, PATH, Risa's own `RISA_*`). If a variable turns out to be needed, keep it and say why. Keep slice 60's `--session-id` recording as it is.

**Acceptance criteria:**

- Unit test (`loops/session.test.mjs`): with `CLAUDE_CODE_CHILD_SESSION` and `CLAUDE_CODE_SESSION_ID` set in its environment, `session.sh` starts the stub `claude` without them, and with `CLAUDE_CONFIG_DIR` and a `RISA_*` variable still set.
- The hotfix `--session-id` tests from slice 60 still pass unchanged.

## Slice 62: A release run keeps a recorded override on the same commit

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: ci/release-gate.test.mjs

**Build (RISA-722):** `ci override` (`ci/release-gate.mjs`) writes `release-gate` success with an `OVERRIDE: <reason>` description on the staging PR's head, but a later `ci release` on that same commit writes its verdict's status over it, so a failing or error run blocks main again after the user overrode it. Before `release()` writes, read the commit's current `release-gate` status (`gh api repos/{owner}/{repo}/commits/<sha>/statuses`, the newest for the context): when it is an override (success, description starting `OVERRIDE:`) and the new status doesn't pass, keep it, write nothing, and log that the override stands with the run's own result beside it; a passing status still writes as before. Second-zone filing and the exit code stay as they are. When the status can't be read, refuse to write rather than risk replacing an override, with a retry line. A new commit on the PR needs a new run as before: the override speaks only for its commit.

**Acceptance criteria:**

- Unit test (`ci/release-gate.test.mjs`): a failing release run on a commit whose `release-gate` is an OVERRIDE writes no status and says the override stands; a passing one writes; with no override it writes the failure as before; an unreadable status writes nothing.

## Slice 63: The fleet digest keeps report and question text when the 64 KB cut bites

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/fleet-digest.test.mjs loops/fleet.test.mjs

**Build (RISA-1192):** `fit()` (`loops/fleet-digest.mjs`) shortens every ask's text to 80 characters once a digest passes 64 KB, then blanks every one if it still doesn't fit. A project with about 240 unread reports (Caretook) therefore publishes every ask, questions included, with empty text, and `risa fleet` and `risa fleet brief` on another machine show nothing to read or acknowledge. Make the cut go by worth instead of all at once: questions keep their text (capped at 300 characters as now) before any report does, and among reports the newest keep theirs longest. Past the 80-character step, drop the text of the oldest reports first, one at a time or in batches, until the digest fits; only when every report's text is gone may questions shorten, and then oldest first too. An ask whose text was cut away carries a marker (for example `textCut: true`, keeping the digest's `v` readable by today's parser), and the readers (`loops/fleet.mjs`'s listing and `loops/fleet-brief.mjs`'s prompt) show it as "(text cut from the digest: read it on <machine>)" rather than an empty line. `cut` still names `asks`. Keep `digestOf` pure and the cut order the header comment gives (item titles, then ask texts), and update that comment.

**Acceptance criteria:**

- Unit test (`loops/fleet-digest.test.mjs`): a digest with one question and about 300 long reports fits in 64 KB, the question keeps its full text, the newest reports keep text and the oldest carry the marker; a digest that fits is unchanged.
- Unit test (`loops/fleet.test.mjs`): an ask carrying the marker prints the "text cut" line, never an empty text.

## Slice 64: The dispatcher never restarts a topic its orchestrator closed

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/landed.test.mjs loops/dispatch-pick.test.mjs

**Build (RISA-1197):** Caretook's med-intervals landed every wave, then its orchestrator committed a docs-only close-out ("Topic closed" in _Status_) without `risa rm` or `flags+=done`. The row stayed `planned`, and the pick (`loops/dispatch-pick.mjs`) logged "start med-intervals: planned, and nothing stops it", reopening a session that idled 30+ minutes on a lane and blocked four `After=` topics. `landedTopics` (`loops/landed.mjs`) already passes over a docs-only tail, so first find out why this one slipped past. Reproduce it in a fixture: a prd/ branch landed in the trunk, one Markdown commit past it that rewrites _Status_ the way a close-out does (the slice table dropped, or every row merged with the header kept). Likely causes are `slicesLeft` returning null when the table is gone, or the landing not found. Fix it so that a topic whose plan shows every wave landed, or whose only unlanded commits are Markdown, reads as landed and is never started or reopened. A plan with no table but a landing and only a docs tail counts as finished. Keep `doneFlags`, a standing topic and a code tail as they are. Say the cause in the hand-off. Don't touch `loops/dispatch.mjs` (fleet-placement's hot file). If the fix needs it, say so in the hand-off rather than editing it.

**Acceptance criteria:**

- Unit test (`loops/landed.test.mjs`): a landed prd/ branch with a docs-only close-out commit (table dropped, and table kept) is in `landedTopics`; one with a code commit past its landing, or a slice still `todo`, isn't.
- Unit test (`loops/dispatch-pick.test.mjs`): a planned row whose topic is in `facts.landed` isn't started ("landed … with no slice left").

## Slice 65: risa bye and risa land handle an orchestrator whose worktree is gone

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/bye.test.mjs

**Build (RISA-1200):** After `risa rm` removed a topic's worktree, the orchestrator's "bye" couldn't run `risa bye`: it said the session ends, then idled until the user closed the tab. `risa land <topic> --local` refused too, asking for `risa sync --force` and `risa check` inside the missing worktree, so a leftover docs commit had to be cherry-picked by hand. Make `risa bye` (`loops/bye.mjs` and whatever runs it) work from a PRD session whose worktree no longer exists. It takes the role and topic from the session and the verdict from the branch and the PRD registry rather than the worktree. A removed worktree with nothing left out is clean, so it ends the session. Where `risa land` (`loops/land.sh`) needs a worktree it doesn't have, it says so in one line naming what to run from the main checkout instead of a command inside the missing directory. When the only thing past the landing is a Markdown tail, it points at `risa rm <topic>`, which lands a docs tail. Keep land's other refusals unchanged. Say in the hand-off how bye finds the session's role with no worktree.

**Acceptance criteria:**

- Unit test (`loops/bye.test.mjs`): a prd session whose worktree was removed, with its branch merged and its row done, reads clean; one whose branch still has unlanded code lists it.
- Unit test (land's test file, if land changes): `land <topic> --local` with no worktree prints the main-checkout hint, never a path inside the missing worktree.

## Slice 66: risa rm marks a no-table closed topic done and lands a docs tail without a worktree

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/rm-done.test.mjs

**Build (RISA-1205):** Wave 25 taught `landedTopics` (`loops/landed.mjs`) that a plan with no _Status_ slice table, whose code landed and whose only tail is Markdown, is finished (RISA-1197). `risa rm` (`loops/rm.sh`) still disagrees: its slices-left path refuses with "has no _Status_ slice table to read" (line ~185), so the topic is never marked done. It also refuses outright with "no worktree at $dir" (line ~65), so land's hint for a Markdown tail has to be `risa start <topic> && risa rm <topic>`. Make rm read a finished topic the way `landedTopics` does (reuse its logic rather than a second copy): no table, code landed and only a Markdown tail counts as done. With no worktree, rm lands the docs tail from the `prd/<topic>` branch itself and marks the row done, with no worktree to remove. A code tail, a `todo` slice, or a branch that never landed still refuses as now. Then make land's Markdown-tail hint (RISA-1200's, in `loops/land.sh`) say just `risa rm <topic>`. Say in the hand-off how rm lands the tail with no worktree.

**Acceptance criteria:**

- Unit test (`loops/rm-done.test.mjs`): a landed topic whose plan has no slice table and only a Markdown commit past its landing is marked done; one with a code commit past its landing still refuses.
- Unit test (`loops/rm-done.test.mjs`): with the worktree already removed, `risa rm <topic>` lands the Markdown tail into the trunk from the branch and marks the row done; with a code tail it refuses and names what to run.

## Slice 67: A backlog commit that landed doesn't throw on a held index lock, and leaves the real index current

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: backlog/index-lock.test.mjs

**Build (RISA-1206):** `commitContents` (`backlog/backlog.mjs`, ~line 376) builds the commit in a temporary index, moves HEAD with `update-ref`, and only then refreshes the main checkout's real index with `git update-index --add --cacheinfo` per file. When another git process holds `.git/index.lock` at that step, `update-index` fails and the command throws, though the commit has already landed: the real index keeps the old blobs, so the file reads `MM` with a working copy equal to the trunk (seen in Caretook on `risa backlog prd move`). Once `update-ref` has succeeded, the index refresh must not turn a landed commit into a failure: retry it while the lock is held (a short bounded wait, as git's own lock retries do), and if the lock is still held after that, return the commit as made and print one line naming the files whose index entries are stale and the command that repairs them (`git -C <checkout> update-index --add --cacheinfo …` or `git add <file>` when the working file matches HEAD). Never touch the user's own unstaged edits: refresh only the entries this commit wrote, as now. A lock held before the commit is built still fails as today, with nothing moved.

**Acceptance criteria:**

- Unit test (`backlog/index-lock.test.mjs`): with `.git/index.lock` held through the index refresh and released within the retry window, the backlog command succeeds, HEAD carries the commit and `git status --short` shows the backlog file clean.
- Unit test (`backlog/index-lock.test.mjs`): with the lock held past the retry window, the command still exits 0 with the commit on HEAD, and prints the stale files and the repair command; nothing else in the index changes.

## Slice 68: An unreachable planning store is an error, not an empty store

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: backlog/plan-home.test.mjs backlog/plan-copy.test.mjs

**Build (RISA-1218):** with `inbox.planning` on and `inbox.repo` pointing at a store that can't be reached (a missing path, a clone or fetch error) and no fetched copy in the local clone, the store's `read` (`backlog/inbox-store.mjs`) returns null exactly as for a file the store doesn't hold. So `planHome` (`backlog/plan-home.mjs`) calls a store topic a repo topic, `plans pull` prints "nothing to pull: <topic>'s plan is in the repo" with no warning, and `pull --new` (`backlog/plan-copy.mjs`, `fresh`) in a plan worktree starts a new store topic for one the store may already hold. Make "the store couldn't be read" distinct from "no such file": a read where the fetch failed and the clone has no tip to fall back on is an error to the plan's home (a `StoreError` or `BacklogError` naming the store's repo and the git error), not null. Keep the best effort that exists: a failed fetch with a last fetched tip still reads that copy, and `fetch: false` reads stay network-free. Then `planHome` and `storeTopics` throw on an unreachable store; `plans pull` exits non-zero naming the store and the cause; `pull --new` refuses to start a store topic it can't check; `loops/new.sh`'s pull warning already covers a failed pull, so it needs no change beyond the message reaching the user. Other store readers (the inbox, the backlog's home) keep their behaviour: put the strictness behind an option or a planning-only path, not a change to every `read`.

**Acceptance criteria:**

- Unit test (`backlog/plan-home.test.mjs`): with `inbox.repo` naming a missing store and no clone, `planHome` throws naming the store; with a clone holding a fetched tip and the remote gone, it reads that tip as today.
- Unit test (`backlog/plan-copy.test.mjs`): `pull` on an unreachable store exits non-zero with the store's name and no "nothing to pull" line; `pull --new` refuses and writes no base or excludes; a reachable store with no such topic still pulls `--new` as today.

## Slice 69: An older release follows a pin even when the config uses a key only the newer one knows

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/pin-target.test.mjs loops/pin.test.mjs

**Build (RISA-1225):** `pinTarget` and `pinWarningAt` (`loops/pin.mjs`) read `risaVersion` through `loadConfig`, which validates the whole config. So release 0.4.0 on PATH, in a project pinned to 0.5.0 whose config uses a key only 0.5.0 knows (`inbox.planning`), hits "inbox.planning: unknown key", the catch returns `none`, and 0.4.0 runs and then refuses every command (the dispatcher too: it re-execs onto 0.4.0). Read the pin leniently: parse the config file (whatever forms `configPath`/`configFor` can name, as `loadConfig` parses them, with no key validation), take `risaVersion`, and follow it; the full validation stays for the run itself, under the release the pin picks. A config that doesn't parse at all still has no pin (`none`), as today. Find any other place that reads the pin before re-exec (the dispatcher, `bin/risa`) and route it through the same lenient read; say in the hand-off which ones there were.

**Acceptance criteria:**

- Unit test (`loops/pin-target.test.mjs`): a pinned config with an unknown key follows the pin (`run` the installed pinned release, or `missing` with the install line when it isn't installed); an unparseable config still gives `none`; the existing cases pass unchanged.
- Unit test (`loops/pin.test.mjs`): `pinWarningAt` warns on a mismatched pin in a config with an unknown key.

## Slice 70: risa ship never tags a release whose CHANGELOG section is empty

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: release/ship.test.mjs

**Build (RISA-1228):** `risa ship 0.5.1` tagged a release whose `## v0.5.1` section in `CHANGELOG.md` is empty, though `git log v0.5.0..v0.5.1` holds a `fix` (RISA-1225) and a `docs` change (RISA-1226): `bumpChangelog` (`release/ship.mjs`) only renames `## Unreleased`, and the fill that `loops/docs/ship.md` asks for ("First: fill … from `git log <prev>..HEAD`") is left to whoever runs ship. Make the hooks enforce it: in `check` (so a dry run says so before any CI) and again in `ship` before the release commit, read the `## Unreleased` section at the release base and the `feat`/`fix` commits (by Conventional Commit type, `!` included; merges and `chore(release)` excluded) between the highest `v*` tag on origin and the base. When there is at least one such commit and the section holds no list line, refuse (exit 2 through `refuse`) with a line naming the count and the first few subjects, and saying to fill `## Unreleased` first. A section with any line passes (the human's wording wins; no per-commit matching). With no feat/fix since the last tag, an empty section passes, as today. Keep the parsing pure (a function over the CHANGELOG text and a list of subjects) so the test needs no git. Also fill the empty `## v0.5.1` section in `CHANGELOG.md` with the release's changes (RISA-1225's lenient pin read, as a project would read it; RISA-1226's docs line under _Other changes_ if that's the file's form), keeping `pnpm docs:headings` green. Say the refusal in `loops/docs/ship.md`'s _First_ bullet, within its budget.

**Acceptance criteria:**

- Unit test (`release/ship.test.mjs`): an empty `## Unreleased` with a `fix(…)` subject since the tag refuses, naming it; the same with a list line passes; only `docs`/`chore` subjects pass with an empty section; a `feat!:` subject counts; `chore(release): v…` and merge subjects don't.
