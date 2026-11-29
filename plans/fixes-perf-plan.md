# Plan: fixes-perf

> Risa's standing fix topic for speed and load (and what each session costs). No PRD: this plan is the whole spec. One slice per backlog item, appended at each wave boundary; every slice reads [`plans/fixes-rules.md`](fixes-rules.md).

## Status

**From the user:**

- 2026-11-28 (ask a105, RISA-1122): "Drop it for now"
- 2026-11-28 (ask a106, RISA-1116): "Keep orchestrators on Opus; RISA-1116 only tightens the slice and helper rules"

**Landing mode:** run everything through (started run-through; land each green wave without asking, ask only real questions).

| Slice | Wave | Item                                               | Model  | State                                                                                             | Merge into `prd/fixes-perf` |
| ----- | ---- | -------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------- | --------------------------- |
| 5     | 2    | RISA-1132 (urgent)                                 | opus   | agent spawned                                                                                     |                             |
| 6     | 2    | RISA-1133 (urgent)                                 | opus   | handed off 3210c8f (static, unit green; tooling stops on RISA-1132)                               |                             |
| 7     | 2    | RISA-1120, RISA-1116, RISA-1117 doc, RISA-1121 doc | sonnet | handed off 5a6e74c (docs checks green; quick check unit step fails on the Check field, RISA-1143) |                             |
| 8     | 2    | RISA-1117 prompts                                  | opus   | handed off f5fce57 (static, unit green; tooling stops on RISA-1132)                               |                             |
| 9     | 2    | RISA-1129                                          | opus   | agent spawned                                                                                     |                             |
| 10    | 2    | RISA-1136                                          | opus   | handed off e3f7c9e (static, unit green; tooling stops on RISA-1132, slice 5's fix)                |                             |

**Wave 2** written 2026-11-28 (slices 5-10), all started at once, one agent each (models as the table), watch running. check-plan's remaining flags are known: slice 7's loops/docs files are in the regions agreed with usage-aware-drain; "shares its Check file with slice 3/4" counts landed wave-1 slices. Merge 6 and 8 one after another (both may touch prompt-golden.txt). Tell Adm Hayes when 5 and 6 land.

**Wave 1 landed** 2026-11-28 in main (f35cdf0) through PR #65: slices 1 (RISA-1031, merge 1ecbbe8), 2 (RISA-1114 anchors and doc, a2759f3), 3 (RISA-1121, d19b5a0 with fix 2e299db), 4 (RISA-1114 prompts, 5c296cd), all opus. Synced with main (7557e6d) first. Tier none: `pnpm test` green on 5c296cd (2918 tests); on the synced tip 16 failures at load 24 (15 timeouts), all 13 files green on rerun. Codex: one P2, filed as RISA-1136, then clean. Report filed; to-test/2026-11-28-2156-fixes-perf.md; slice worktrees removed. Filed along the way: RISA-1128 (fixes-tooling: anchors treats trimmed slices as unmerged), RISA-1129, RISA-1130 (fixes-nit: the prompt cites a missing _Docs at landing_ heading), RISA-1136, RISA-1138 (fixes-tooling: the RISA-1031 test is load-sensitive). No doc folded at landing: the planner.md line moves to wave 2.

**Answered:** a105 (RISA-1122 dropped), a106 (RISA-1116 keeps orchestrators on Opus; only the slice and helper rules tighten, in `loops/docs/orchestrator.md`'s _Models_).

**Wave 2 regions agreed** with Capt Janeway (usage-aware-drain), 2026-11-28: their slices stay out of `loops/docs/planner.md`, `loops/docs/orchestrator.md`'s _Models_ section and its background-waits line, and `loops/prompts/orchestrator.sh`; message them before touching anything else in `loops/docs` (their slice 5 adds a clause to `loops/docs/recovery.md`'s _Resume after a limit_).

**Wave 2 starts with RISA-1132 and RISA-1133** (asked by the backlog session, Adm Hayes, 2026-11-28: urgent, main's project-data check fails since 4a62cb2, so no tooling test runs past it, Caretook's too; fixes-bug-urgent can't start while this topic runs). Write them as the first slices, ahead of the perf items, and tell Adm Hayes when they land. Then the perf items: RISA-1120 (planner sizing, `loops/docs/planner.md`), RISA-1117 (waits), RISA-1116 (Models: slice and helper rules only), the planner.md line for RISA-1121 (from slice 3's hand-off: in _The skeptic pass_, drop "or missing a `Blocked by`" and "or test budget", and say the planner runs `check-plan --plan` first), RISA-1129 (ls.sh's unbounded steps), RISA-1136 (Codex P2 on check-plan's keep-out sentences). Slice 4 found the orchestrator prompt's long stretches pinned word for word by `loops/prompt.test.mjs`.

**For the next session:**

- **Run `node loops/check-plan.mjs --plan plans/fixes-perf-plan.md` on new slices** (wave 1 added it): it exits 1 on a missing `Blocked by`, a running topic's hot file, or a slice over budget.
- **Commit _Status_ before `risa land`:** land refuses uncommitted changes; a docs-only commit keeps Codex's clean verdict.
- **Merge slices that regenerate `loops/sample-project/prompt-golden.txt` one after another,** and expect a full test run under high load to time out: rerun the failed files before calling it red.

## How to run this plan

- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; the wave's CI run (or `pnpm test` for a tooling-only wave) on the merged tip (plans/fixes-rules.md).
- **Hot files:** a fix touching a running topic's hot files (`risa backlog prd list`) waits for a later wave.

## Slice 1: risa status never hangs

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/status-extra.test.mjs

**Build (RISA-1031):** `risa status` (`loops/ls.sh`, then `loops/status-extra.mjs`) hung over two minutes in a project's main checkout at load 2, the morning its dispatcher had died; the cause is not confirmed. Find what in that path can block without bound when the dispatcher is dead or its files are stale (a lock or pid probe, a `ps`/`pgrep` scan, a git call that fetches or waits on a lock, hashing a large folder, a read of a pipe or a big log): reproduce it on a throwaway repo with a dead dispatcher's leftover files where you can. Bound each such step (a short timeout, or a cheaper probe), and when one is skipped have that part say so in one line instead of waiting (`status: <part> skipped after <n>s`). Keep the output otherwise unchanged. Leave `loops/prd.sh` and `loops/dispatch*` alone (usage-aware-drain's hot files): if the slow step lives there, reuse it behind your own timeout, or stop and say so in the hand-off. Write what you found to be the cause (or the candidates, if none reproduced) in the hand-off.

**Acceptance criteria:**

- Unit test (`loops/status-extra.test.mjs`): with a dead dispatcher's leftover files (a stale lock and pid) and the slow step stubbed to block, status returns within its bound and names the skipped part; with a live, healthy fixture, its output is as now.

## Slice 2: Smaller start-up output from anchors and doc

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/anchors.test.mjs

**Build (RISA-1114, part 1; slice 4 is part 2):** each role's first turns run `risa anchors` and `risa doc <role>`, and all their output is written to the 1h cache and re-read every turn after (measured on a project: anchors 17 calls $5.71, doc $3.80 in an afternoon). Measure each one's output in bytes on the sample project (`loops/sample-project`) first, then cut what the reader does not act on, keeping every rule: `loops/anchors.mjs` prints only misses, warnings and errors, plus one summary line, never a line per anchor found or a warning twice (today the budget warning prints twice); `loops/doc.mjs` prints no repeated preamble or link list the doc already carries. Leave `loops/docs/` and `loops/prd.sh` alone (usage-aware-drain's hot files). Put the before and after byte counts in the hand-off.

**Acceptance criteria:**

- Unit test (`loops/anchors.test.mjs`): a plan whose anchors all resolve prints the single summary line; a miss prints the miss and the summary; a budget warning prints once.
- Unit test (`loops/doc.test.mjs`): the trimmed output still carries every line the tests check.

## Slice 3: A script checks a draft plan before its skeptic

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/check-plan.test.mjs

**Build (RISA-1121):** a plan skeptic costs about $0.90 a pass, and a send-back costs a planning pass. Give the mechanical rules to a command run before it: extend `node loops/check-plan.mjs --plan <file>` (it already prints `planBudget`'s warnings and fields errors; reuse `loops/slice-fields.mjs`) to also flag, one line each with the slice number: a slice with no `Blocked by` field, a slice naming a file under a running topic's hot files (read them as `risa backlog prd list` does; reuse its reader, don't copy), and a slice over its files or checks budget; exit 1 on any. Have the planner's prompt (`loops/prompts/plan.sh`) run it on its draft and fix what it flags before the skeptic, and take those rules out of the plan skeptic's brief (`loops/skeptic.mjs`), which keeps only the judgement checks (asks that belong to the user, item needs left uncovered, slice size), still for a fresh agent reading cold. Leave `loops/docs/` alone (usage-aware-drain's hot files): the prompt carries the new step; say in the hand-off which line of `loops/docs/planner.md` should follow later.

**Acceptance criteria:**

- Unit test (`loops/check-plan.test.mjs`): a fixture plan with a slice missing `Blocked by`, one naming a running topic's hot file and one over budget prints one line for each and exits 1; a clean plan exits 0.
- Unit test (`loops/skeptics.test.mjs` or `loops/prompt.test.mjs`): the plan skeptic's brief no longer lists the mechanical rules, and the plan prompt names the check step.

## Slice 4: Smaller start-up output from prompt

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/prompt.test.mjs

**Build (RISA-1114, part 2):** each role's first turn reads `risa prompt …`, written to the 1h cache and re-read every turn after (measured on a project: $3.95 in an afternoon). Measure each role's prompt in bytes on the sample project first, then have the prompt builders (`loops/prompt-render.mjs`, `loops/prompts/*.sh`) say each thing once: a rule a role doc already states is pointed to (`risa doc <role>`), not restated, and nothing is said twice across `loops/prompts/shared.sh` and a role's own prompt. Keep every rule the reader acts on. Update the golden prompt (`loops/sample-project/prompt-golden.txt`). Leave `loops/docs/`, `loops/prd.sh` and `loops/prompts/plan.sh` alone (the first two are usage-aware-drain's hot files; slice 3 edits the last). Put each role's before and after byte counts in the hand-off. Over 12 files, stop and say so.

**Acceptance criteria:**

- Unit tests (`loops/prompt.test.mjs`, `loops/prompt-golden.test.mjs`): the trimmed prompts still carry every rule line the tests check, and the golden prompt matches.

## Slice 5: The project-data check takes inbox.repo in place of paths.inbox

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/config.test.mjs

**Build (RISA-1132, urgent):** with `inbox.repo` set, the project-data check still requires `paths.inbox`'s file (`plans/inbox.md: missing (paths.inbox)`), and removing `paths.inbox` from the config fails too. Main's own check fails on it since 4a62cb2, so no tooling test runs past it, Caretook's too. Make the check (`loops/config.mjs`, and the project-data check that reports it) need neither the key nor its file when `inbox.repo` is set, and have `backlog inbox to-repo` (`backlog/inbox-move.mjs`) drop `paths.inbox` from the config it writes. Fix Risa's own `risa.json` the same way if it carries both. Stay out of usage-aware-drain's hot files (`risa backlog prd list`).

**Acceptance criteria:**

- Unit test (`loops/config.test.mjs`): a config with `inbox.repo` and no `paths.inbox` passes the check; one with `inbox.repo` and a `paths.inbox` whose file is gone passes too; one with neither still names the missing inbox.
- Unit test (`backlog/inbox-move.test.mjs`): `inbox to-repo` leaves no `paths.inbox` in the config it writes.

## Slice 6: The inbox prompt renders for a project with inbox.repo

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/prompt-golden.test.mjs

**Build (RISA-1133, urgent):** prompt-render's inbox case fails for a project with `inbox.repo`: `loops/prompts/inbox.sh` looks for `backlog/inbox-store.mjs` under the rendered repo, which has no `backlog/`, so the golden prompt can't be regenerated there (the real `risa prompt inbox` works). Resolve the store CLI from Risa's install, never the project root (`loops/prompts/inbox.sh`, and `loops/prompt-render.mjs` if it sets the root). Regenerate the golden prompt only if it changes. Stay out of usage-aware-drain's hot files.

**Acceptance criteria:**

- Unit test (`loops/prompt-golden.test.mjs`): rendering the inbox prompt for a fixture project with `inbox.repo` and no `backlog/` folder succeeds and names the store CLI by its path in Risa's install.

## Slice 7: Docs: slices sized to one context, the Models rule, one wait

Stack: no · Reads: plans/fixes-rules.md · Tests: none · Blocked by: none · Check: pnpm docs:budget · Model: sonnet

**Build (RISA-1120, RISA-1116, RISA-1117's doc line, and slice 3's planner.md line for RISA-1121):** Markdown only, in the regions agreed with usage-aware-drain (2026-11-28): `loops/docs/planner.md`, and in `loops/docs/orchestrator.md` its _Models_ section and its background-waits line; no other part of `loops/docs/`.

- `planner.md`: the planner sizes each slice to finish in one context (under about 100k tokens): a cold start costs about 31k ($0.11 first turn, $0.28 first five), so splitting a slice that would pass 100k is cheaper than letting it grow (the top slices reached 180k). It marks a slice with no logic to work out (a rename, moving files, an edit spelled out line by line) `Model: sonnet`. In _The skeptic pass_, drop "or missing a `Blocked by`" and "or test budget", and say the planner runs `node loops/check-plan.mjs --plan <file>` on its draft first and fixes what it flags.
- `orchestrator.md` _Models_ (the user, ask a106: "Keep orchestrators on Opus; RISA-1116 only tightens the slice and helper rules"): orchestrators stay on Opus; a slice the plan marks `Model: sonnet` runs on Sonnet; reading CI or check logs, searches, summaries and backlog chores go to a Haiku helper with a tight brief; a thin or wrong result is redone on Opus. No more words than the section has now.
- `orchestrator.md`'s background-waits line: wait on a job with its one background wait (`risa wait`, `watch --wait`, `ci run --wait`, `review --wait`), never poll it; a turn woken by nothing new ends at once.

Trim at least as many words as you add; keep every rule.

**Acceptance criteria:**

- `pnpm format:check`, `pnpm docs:budget` and `pnpm docs:headings` pass; the sizing rule, the Sonnet mark, the check-plan step, the Models rule and the one-wait rule each appear once.

## Slice 8: One background wait in place of repeated checks

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/prompt.test.mjs

**Build (RISA-1117):** orchestrators and slices spend turns re-checking CI and slice state (361 check-only turns, about $14.66, measured 2026-11-28); each re-reads the whole context. `risa wait`, `risa watch --wait`, `risa ci run --wait` and `risa review --wait` already exist: make the prompts use them. In `loops/prompts/orchestrator.sh` (a region agreed with usage-aware-drain) and `loops/prompts/slice.sh`, say once: wait on a job with its one background wait, and never poll it with `sleep`, a loop of status calls or a repeated `risa status`/`gh run view` turn; a turn woken by nothing new ends at once. Fold the per-command "in the background" wording into that one line where it repeats. Update the tests that pin these lines word for word and the golden prompt (`loops/sample-project/prompt-golden.txt`). Stay out of usage-aware-drain's hot files.

**Acceptance criteria:**

- Unit test (`loops/prompt.test.mjs`): the orchestrator and slice prompts each carry the one-wait rule once and name no polling step; the golden prompt test passes.

## Slice 9: risa status bounds ls.sh's own steps

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/ls.test.mjs

**Build (RISA-1129):** after slice 1, `status-extra.mjs`'s parts are bounded, but `loops/ls.sh`'s own steps are not: git status per worktree, the `stackReady` and `testDb` hooks, `lease.sh` holders, the load gate, `df` in `disk_line`. Bound each the way `status-extra.mjs`'s `boundedParts` does (macOS has no `timeout` command: reuse that helper or a small node wrapper, never a new dependency), and when one is cut off print `status: <part> skipped after <n>s` in its place. Keep the output otherwise unchanged. Stay out of usage-aware-drain's hot files.

**Acceptance criteria:**

- Unit test (`loops/ls.test.mjs`): with a stubbed hook (or git) that blocks, status returns within its bound and names the skipped part; with nothing blocking, its output is as now.

## Slice 10: check-plan keeps the work files in a keep-out sentence

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/check-plan.test.mjs

**Build (RISA-1136):** `workFiles` in `loops/check-plan.mjs` drops every file in a sentence that also keeps the slice out of one ("Edit a.mjs and leave b/ alone" loses a.mjs), so a hot work file there goes unflagged. Drop only the files in the keep-out clause (from "leave", "keep out of", "don't touch" and the like to the clause's end), not the whole sentence.

**Acceptance criteria:**

- Unit test (`loops/check-plan.test.mjs`): "Edit a.mjs and leave b/ alone" keeps a.mjs as a work file and drops b/; a sentence that only keeps out still drops its files.
