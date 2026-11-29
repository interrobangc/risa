# Plan: fixes-nit

> Risa's standing fix topic for small tidies users won't notice. No PRD: this plan is the whole spec. One slice per backlog item (a big one split), appended at each wave boundary; every slice reads [`plans/fixes-rules.md`](fixes-rules.md).

## Status

### From the user

(none yet)

**Landing mode:** run everything through (started run-through; land each green wave without asking, ask only real questions).

| Slice | Wave | Item           | Model  | State  | Merge into `prd/fixes-nit` |
| ----- | ---- | -------------- | ------ | ------ | -------------------------- |
| 1     | 1    | RISA-995 (1/4) | opus   | merged | 59126a9                    |
| 2     | 1    | RISA-995 (2/4) | sonnet | merged | 7d4f33a                    |
| 3     | 1    | RISA-995 (3/4) | sonnet | merged | fff7c65                    |
| 4     | 1    | RISA-995 (4/4) | sonnet | merged | 04d7665                    |
| 5     | 1    | RISA-1019      | sonnet | merged | c503711                    |
| 6     | 1    | RISA-1041      | opus   | merged | fdfb876                    |
| 7     | 1    | RISA-1051      | opus   | merged | 941a01a                    |
| 8     | 2    | RISA-995 (5)   | opus   | merged | 4cfaf30                    |
| 9     | 2    | RISA-1130      | opus   | merged | 0f7630a                    |
| 10    | 3    | RISA-1174      | opus   | merged | 80c107b                    |
| 11    | 4    | RISA-995 (6)   | sonnet | merged | cb4984f                    |
| 12    | 4    | RISA-1164      | opus   | merged | f156314                    |
| 13    | 5    | RISA-1182      | sonnet | merged | 81df8ca                    |
| 14    | 6    | RISA-1185      | opus   | merged | 75d39b6                    |

**Wave 1** (slices 1–7: RISA-995 loops/ and ci/, RISA-1019, RISA-1041, RISA-1051), 2026-11-28: landed in main as 6881ff5 through PR #29 (tier unit); to-test `to-test/2026-11-28-1017-fixes-nit.md`. Filed from it: RISA-1061, RISA-1062.

**Wave 2** (slices 8–9: RISA-995 part 5, RISA-1130): landed 2026-11-29 as b0a7c06 through PR #88 (tier none, `--no-review`: Codex out of credits); to-test `to-test/2026-11-29-0332-fixes-nit.md`. Filed RISA-1174.

**Wave 3** (slice 10: RISA-1174): landed 2026-11-29 as 5ca6183 through PR #92 (tier none, `--no-review`); to-test `to-test/2026-11-29-0401-fixes-nit.md`. Known flakes under load noted on RISA-1171.

**Wave 4** (slices 11–12: RISA-995's rest, RISA-1164), 2026-11-29: wave boundary: ingest empty. central-backlog and risa-next-5-2 done, so both waiting items are free (staging-ship and asks-relay, on hold, name loops/dispatch and loops/prd.sh hot: not running, so not blocking). Synced with `--force` (34d9ac5) for main's dispatch.mjs. Both slices touch dispatch.mjs's header, so 12 waits on 11. Items claimed, hot files set. Slice 11 started (worktree `.loops/fixes-nit-11`, sonnet). Handed off (0a961f7: dispatch.mjs comments only, 21 lines; `${toolCmd.backlog} prd list` left). Merged (cb4984f); RISA-995 done. Slice 12 started (worktree `.loops/fixes-nit-12`, opus). Handed off (b60f6ba: dispatch refusals name "a terminal tab (iTerm2, else tmux)" with host.mjs's `tabsHost().where`; recover.sh, prd.sh help, watchdog header, golden; tests dispatch, dispatch-restart, recover). Merged (f156314); RISA-1164 done. Filed RISA-1182 (rotate.sh's and open-session.sh's 'Without iTerm2'; loops/rotate hot for fixes-bug). Gate: `risa ci run unit --wait` (tier unit, as `risa tier` proposes): **green** on e9a526e9 (run 46251162987). Synced (919f97e: main moved), unit run on the synced tip out. Slice worktrees removed. PR #101; Codex out of credits (review exit 4): landed with `--no-review`. No serve hook. No decisions to fold into the docs (wording only). **Landed** 2026-11-29 in main as 65d9b4c through PR #101 (tier unit, `--no-review`, unsynced tip: main's 2 commits shared no file); to-test `to-test/2026-11-29-0526-fixes-nit.md`. Report filed.

**Wave 5** (slice 13: RISA-1182), 2026-11-29: wave boundary: ingest empty; fixes-bug idle (no hot files), so RISA-1182 is free (loops/rotate.sh, loops/open-session.sh: no running topic holds them). Slice 13 written (sonnet: wording spelled out). Item claimed, hot files set. Slice 13 started (worktree `.loops/fixes-nit-13`, sonnet). Main moved (usage-aware-drain, fixes-tooling, fixes-bug landed): sync once the wave is green. Handed off (6ecd909: 5 files, wording only). Merged (81df8ca); RISA-1182 done. Gate: `risa ci run unit --wait` (tier unit, as `risa tier` proposes) failed on 3e435e0f (run 46253445055): the plan's table unformatted; fixed; rerun **green** on f45054c (run 46253539419). Sync skipped (main shares no file). Slice worktree removed. PR #106; Codex out of credits (review exit 4): landed with `--no-review`. No serve hook. No decisions to fold into the docs (wording only). **Landed** 2026-11-29 in main as e46171e through PR #106 (tier unit, `--no-review`, unsynced tip: main's 6 commits shared no file); to-test `to-test/2026-11-29-0548-fixes-nit.md`. Report filed.

## Slice 13: The tab opener's and rotate's no-iTerm2 wording names tmux too

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/open-session.test.mjs

**Build (RISA-1182):** the host layer opens a tab in iTerm2, else a window of a detached tmux session (`loops/host.mjs`'s header); some wording still reads as if iTerm2 were the only backend. Change wording only, no behaviour:

- `loops/rotate.sh`'s header (~49–52): "opens rotate-into.sh in a background iTerm2 tab" becomes "in a background terminal tab (iTerm2, else tmux)", and "Without iTerm2 it prints that command" becomes "With neither, it prints that command". The same for the handoff comment (~97): "Without iTerm2 the printed command" becomes "With no tab (neither iTerm2 nor tmux), the printed command".
- `loops/open-session.sh`: line 2 ("in a new iTerm2 tab or tmux window") stays; line 29 "in a new iTerm2 tab (the host layer, host.mjs)" becomes "in a new iTerm2 tab, else a tmux window (the host layer, host.mjs)". The message at ~107, `iTerm2 isn't here ($out): run this…`, becomes `No terminal tab here (iTerm2, else tmux; $out): run this…`.
- That message is matched elsewhere: `loops/rotate-fixture.mjs` (~149, `startsWith("iTerm2 isn't here")`), `loops/open-session.test.mjs` (~740) and `loops/rotate-self.test.mjs` (~223). Update each to the new prefix `No terminal tab here`. `grep -rn "isn't here" loops` should then show nothing.

Touch no other file.

**Acceptance criteria:**

- Unit test (`loops/open-session.test.mjs`): with no tab host, the printed line starts `No terminal tab here` and names both iTerm2 and tmux.
- `loops/rotate-self.test.mjs` passes with the new prefix; no "Without iTerm2" left in `loops/rotate.sh` (grep).

**Wave 6** (slice 14: RISA-1185), 2026-11-29: wave boundary: ingest empty; RISA-1185 waiting (loops/cross.mjs, loops/rm.sh: no running topic holds them; fixes-bug holds loops/prompts/slice.sh, loops/prompt.test.mjs). Synced with `--force` (6c1ceb4) for main's cross.mjs (risa-next-3-2). Slice 14 written. Item claimed, hot files set. Slice 14 started (worktree `.loops/fixes-nit-14`, opus: the plan names no Model). Handed off (121d099: cross.mjs, cross.test.mjs, rm.sh). Merged (75d39b6); RISA-1185 done. Gate: `risa ci run unit --wait` (tier unit, as `risa tier` proposes): **green** on 56f8a306 (run 46257722077). Slice worktree removed. Sync skipped (main shares no file). PR #110; Codex out of credits (review exit 4): landed with `--no-review`. No serve hook. No decisions to fold into the docs (an internal tidy). **Landed** 2026-11-29 in main as dab1d1b through PR #110 (tier unit, `--no-review`, unsynced tip: main's 1 commit shared no file); to-test `to-test/2026-11-29-0643-fixes-nit.md`. Report filed.

**For the next session:** wave 6 landed (dab1d1b); no slice in flight. No waiting fixes-nit item.

## Slice 14: cross.mjs names prints the side's trunk

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/cross.test.mjs

**Build (RISA-1185):** `loops/rm.sh` (~140) reads a side's trunk with a second Node call, `RISA_CONFIG=$side_config … config.mjs get branches.trunk`, right after `cross.mjs names` has loaded the same side config. Have `sideNames` (`loops/cross.mjs`) also return `trunk` (from `branchKinds(sideConfig).trunk`), and the CLI's `names` verb print it as a `trunk=` line after `prd=`. In `rm.sh`, read `s_trunk` from `$side_names` (`sed -n 's/^trunk=//p'`) beside `s_topic`/`s_prd`, and drop the `config.mjs get` call and its die; keep a die if the line comes back empty ("rm: couldn't read side $side's trunk …"). No other behaviour change. Update `loops/cross.test.mjs`'s `names` expectations (the sideNames test and the CLI's key=value test) for the new field. Touch no other file unless `loops/rm-cross.test.mjs` pins the old call.

**Acceptance criteria:**

- Unit test (`loops/cross.test.mjs`): `sideNames` returns the side's own trunk, and `names` prints `trunk=<side trunk>` after `prd=`.
- `loops/rm-cross.test.mjs` passes; no `config.mjs" get branches.trunk` left in `loops/rm.sh` (grep).

## How to run this plan

- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; the wave's CI run on the merged tip at landing (plans/fixes-rules.md).
- **Hot files:** a fix touching a running topic's hot files (`risa backlog prd list`) waits for a later wave.
- **Commit the plan before `risa slice`:** a slice branch takes the committed plan.

## The command-name rule (slices 1–4)

The core's files never hold the tool's literal command names (`config.mjs`'s `toolCmd`, the boundary lint's tool-command rule). A message a user sees (a usage line, an error, a hint) names the command through `${toolCmd.prd}` / `${toolCmd.backlog}` in Node, or the shell's equivalent in `loops/lib.sh` (see its comment near line 127). A comment names the subcommand alone (`` `land` ``, "the land command"), never `prd land` nor `risa land`. Change wording only; no behaviour changes. Leave test files' expectations alone unless a changed message breaks one.

## Slice 1: Usage strings name the project's command (1/4: loops/ a–d)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/doc.test.mjs

**Build (RISA-995, part 1):** apply the command-name rule above to every literal `prd <command>` in `loops/anchors.mjs`, `ask.mjs`, `asks.mjs`, `autostart.mjs`, `browser.sh`, `bye.mjs`, `check-budget.mjs`, `check-plan.mjs`, `check-times.mjs`, `context.mjs`, `doc.mjs` (its `usage: prd doc <role>`), `down.sh` and `drain.mjs`. Touch no other file.

**Acceptance criteria:**

- Unit test (`loops/doc.test.mjs`): `doc` with no role prints a usage line naming the configured command, not `prd`.
- No literal `prd <command>` left in those files (`grep`).

## Slice 2: Usage strings name the project's command (2/4: loops/ e–o)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/notices.test.mjs

**Build (RISA-995, part 2):** the same rule for `loops/end-session.sh`, `inventory.mjs`, `land.sh`, `landed.mjs`, `lease.sh`, `lib.sh`, `load-gate.mjs`, `ls.sh`, `metrics.mjs`, `new.sh`, `notice.mjs`, `notices.mjs` and `open-session.mjs`. Touch no other file.

**Acceptance criteria:**

- Unit test (`loops/notices.test.mjs`): a notices message that names a command names the configured one.
- No literal `prd <command>` left in those files.

## Slice 3: Usage strings name the project's command (3/4: loops/ p–z)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/skeptics.test.mjs

**Build (RISA-995, part 3):** the same rule for `loops/planner-model.mjs`, `pr.sh`, `project-check.mjs`, `queue.mjs`, `rotate.mjs`, `session-requests.mjs`, `sessions.mjs`, `skeptic.mjs`, `skeptics.mjs`, `slice-fields.mjs`, `status-extra.mjs`, `status-trim.mjs`, `tidy-cli.mjs`, `tidy.mjs`, `usage.mjs`, `watch.mjs`, `watchdog.mjs` and `workers.mjs`. Touch no other file.

**Acceptance criteria:**

- Unit test (`loops/skeptics.test.mjs`): a skeptics line that names a command names the configured one.
- No literal `prd <command>` left in those files.

## Slice 4: Usage strings name the project's command (4/4: ci/)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: ci/ci-file.test.mjs

**Build (RISA-995, part 4):** the same rule for `ci/blame.mjs`, `candidate.mjs`, `ci-args.mjs`, `ci-blame.mjs`, `ci-commits.mjs`, `ci-file.mjs`, `ci-gate.mjs`, `ci-io.mjs`, `ci-runs.mjs`, `ci-status.mjs`, `ci.mjs`, `promote.mjs` and `tier-data.mjs`. Touch no other file.

**Acceptance criteria:**

- Unit test (`ci/ci-file.test.mjs`): a ci-file message that names a command names the configured one.
- No literal `prd <command>` left in those files.

## Slice 5: personaOf calls sessionPersona for the backlog rule

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/session-names.test.mjs

**Build (RISA-1019):** `personaOf` (`loops/session-names.mjs`, its backlog branch) repeats `sessionPersona`'s rule (`loops/flavor.mjs`: one word of letters, not `backlog`, the pool's rank). Keep its main-backlog, captain-session and `readDisplayName` steps, and replace the last two lines with `sessionPersona("backlog", remote, flavor)`; drop the "As flavor.mjs's sessionPersona reads it" comment. No behaviour change.

**Acceptance criteria:**

- Unit test (`loops/session-names.test.mjs`): a main backlog with a one-word remote, `backlog` as remote and a non-letter remote give the same personas as before.

## Slice 6: The persona line reports as a log, and the user's title is for speaking to them

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/flavor.test.mjs

**Build (RISA-1041):** the user (2026-11-28): "When captains are just talking about what they are doing, they should be writing to their captains log so the fleet admiral can review later. Only address fleet admiral when interacting directly with me." and "That needs to be configurable when switching color settings." The persona line is built in `loops/flavor.mjs` (`flavorLine`, ~182). Add a pack field beside `pack.address` (say `pack.log`: "captain's log" for the Starfleet pack) and have the line say: narration of the session's own work reads as an entry in that log, and the user's title is used only when speaking to the user directly (a question to them, an answer to their message). Nothing hard-coded in `flavorLine`; a pack without the field, and flavor none, keep a plain report voice and no log wording. Update `loops/sample-project/prompt-golden.txt` if the line appears there.

**Acceptance criteria:**

- Unit tests (`loops/flavor.test.mjs`): the Starfleet line names the captain's log and limits the title to speaking to the user; a pack with no `log` field has no log wording; flavor none unchanged.

## Slice 7: The machinery and orchestrator docs have the sections others point at

Stack: no · Reads: plans/fixes-rules.md, loops/docs/machinery.md, loops/docs/orchestrator.md · Tests: unit · Blocked by: none · Check: loops/doc-sections.test.mjs

**Build (RISA-1051):** `risa doc machinery "The dispatcher"` (and "Recorded sessions", "The load gate") and `risa doc orchestrator "Rules across PRDs"` print "no section", though orchestrator.md, loop.md, inbox.md, docs/planner.md and the planner prompt point at them. Add those four `##` sections, short, from what the code does (`loops/dispatch*.mjs` incl. its stop mark and the stuck watch's notified kind, `loops/load-gate.mjs`, the recorded sessions behind `bye`; for the rules across PRDs, `git log -S "Rules across PRDs"` for the text it once had: migrations, seeds, registries, hot files). Raise the two docs' budgets in `loops/docs-budget.mjs` by what the sections need, no more. The headings check (`pnpm docs:headings`) needs a `CHANGELOG.md` line under _Unreleased_ for each added heading. Don't touch `loops/docs/inbox.md` (hot for risa-next-2).

**Acceptance criteria:**

- Unit test (`loops/doc-sections.test.mjs`): every `{{prd}} doc <role> "<Section>"` reference in `loops/docs/`, `docs/` and `loops/prompts/` names a section that exists.

## Slice 8: Usage strings name the project's command (5: backlog/, loops/dispatch-*)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: backlog/origin.test.mjs

**Build (RISA-995, part 5):** the command-name rule above for `backlog/backlog.mjs` (its header comments, the `prd dev-sync` pickup comment), `backlog/inbox-merge.mjs`, `backlog/origin.mjs`, `loops/dispatch-pick.mjs` and `loops/dispatch-stuck.mjs`. `prd archive`/`prd move`/`prd list` are the backlog tool's registry subcommands: leave their names, but a usage line a user sees (the `archive` and `move` usage errors in backlog.mjs) names the whole command through `${toolCmd.backlog}`. Don't touch `loops/dispatch.mjs` (hot for central-backlog) nor `backlog/inbox-store.mjs`. Touch no other file.

**Acceptance criteria:**

- Unit test (`backlog/origin.test.mjs`, or the test beside a changed message): a changed user-facing message names the configured command.
- No literal `prd <command>` meaning the tool's own command left in those files (`grep`).

## Slice 9: The orchestrator handbook has the _Docs at landing_ section the prompt cites

Stack: no · Reads: plans/fixes-rules.md, loops/docs/orchestrator.md · Tests: unit · Blocked by: none · Check: loops/doc-sections.test.mjs

**Build (RISA-1130):** `loops/prompts/orchestrator.sh` (~36) tells the orchestrator to fold a wave's decisions into the docs "as the handbook's _Docs at landing_ says", but `loops/docs/orchestrator.md` has no such heading. Add a short `## Docs at landing` section from what the prompt and the docs already imply (`git log -S "Docs at landing"` across the repo for any text it once had): where a decision goes (the area doc, the role doc, or the core), trimming at least what is folded in, the docs budget, then `status-trim`. Raise orchestrator's budget in `loops/docs-budget.mjs` by what the section needs, no more. Add the `CHANGELOG.md` line under _Unreleased_ the headings check needs, as a line of its own (CHANGELOG.md is hot for risa-next-5-2: add, never rewrite). Don't touch the prompt nor the golden.

**Acceptance criteria:**

- Unit test (`loops/doc-sections.test.mjs`): every handbook section a prompt in `loops/prompts/` cites as "the handbook's _<Section>_" exists in `loops/docs/orchestrator.md`.

## Slice 10: The planner prompt cites only handbook sections that exist

Stack: no · Reads: plans/fixes-rules.md, loops/docs/planner.md, docs/planner.md · Tests: unit · Blocked by: none · Check: loops/doc-sections.test.mjs

**Build (RISA-1174):** `loops/prompts/plan.sh` cites "the handbook's _X_" for sections `loops/docs/planner.md` lacks: _Decisions_ (the heading is _The Decisions table_: cite that), _Landing a plan branch_ (no heading: add a short `##` section to `loops/docs/planner.md` from what the prompt's landing step and `loops/land.sh` do for a plan branch), and _What to ask_ (only in Risa's own `docs/planner.md`, an addition `risa.json` names; a project without one has none: give the generic `loops/docs/planner.md` a short `## What to ask` from the prompt's own list, and keep Risa's `docs/planner.md` as the addition, deduplicating if `risa doc planner` would print the heading twice). Raise planner's budget in `loops/docs-budget.mjs` by what the sections need, no more; a `CHANGELOG.md` line under _Unreleased_ for each added heading, each a line of its own (CHANGELOG.md is hot for risa-next-5-2: add, never rewrite). Update `loops/sample-project/prompt-golden.txt` only for the changed citation wording. Then add `"plan.sh": "planner"` to the HANDBOOK map in `loops/doc-sections.test.mjs`.

**Acceptance criteria:**

- Unit test (`loops/doc-sections.test.mjs`): every "the handbook's _<Section>_" citation in `loops/prompts/plan.sh` names a section of the generic `loops/docs/planner.md`.

## Slice 11: Usage strings name the project's command (6: loops/dispatch.mjs)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch.test.mjs

**Build (RISA-995, the rest):** the command-name rule above for `loops/dispatch.mjs` only, now that central-backlog has landed: its header comments (`prd dispatch …` usage block, `prd ask`, `prd end`, `prd dev-sync`, `prd tidy --yes`, `prd status`, `prd session requests`, `prd list`) name the subcommand alone; a message a user sees names the command through `${toolCmd.prd}` / `${toolCmd.backlog}`. `${toolCmd.backlog} prd list` (~896) is the backlog tool's registry subcommand: leave it. Wording only, no behaviour change; leave the iTerm2 and macOS wording alone (slice 12). Touch no other file.

**Acceptance criteria:**

- No literal `prd <command>` meaning the tool's own command left in `loops/dispatch.mjs` (checked by grep).
- Unit test (`loops/dispatch.test.mjs`, only if a user-facing message changed): it names the configured command.

## Slice 12: Host wording names tmux, notify-send and systemd beside macOS

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: slice 11 · Check: loops/dispatch.test.mjs

**Build (RISA-1164):** since risa-next-5-2 the host layer (`loops/host.mjs`'s header) opens tabs in iTerm2, else a detached tmux session, and notifies with osascript, else notify-send; autostart installs a LaunchAgent or systemd units. Wording that still names macOS only: the dispatcher's two "needs iTerm2" refusals (`loops/dispatch.mjs`'s `main`: `--restart`'s and the tick's) and its header's iTerm2 and "macOS notification" lines; `loops/prompts/recover.sh` ("a new iTerm2 tab", "Without iTerm2"); `loops/prd.sh`'s help (`open`, `rotate`, the ask's notification line, `autostart`'s "the LaunchAgent"); `loops/watchdog.mjs`'s header ("The LaunchAgent"). Name both backends as host.mjs does (say "a terminal tab (iTerm2, else tmux)", "a desktop notification", "the LaunchAgent or systemd units"); read host.mjs and the autostart code for what each really does, and don't claim more. Wording only: the refusal still fires when neither backend is there. Update `loops/sample-project/prompt-golden.txt` for recover.sh's changed line, and any test that pins a changed message. Touch no other file.

**Acceptance criteria:**

- Unit test (`loops/dispatch.test.mjs`): the no-tabs refusal names both iTerm2 and tmux.
- No "needs iTerm2" or macOS-only notification wording left in those files (checked by grep); the golden matches.
