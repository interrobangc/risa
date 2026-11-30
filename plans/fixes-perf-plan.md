# Plan: fixes-perf

> Risa's standing fix topic for speed and load (and what each session costs). No PRD: this plan is the whole spec. One slice per backlog item, appended at each wave boundary; every slice reads [`plans/fixes-rules.md`](fixes-rules.md).

## Status

**From the user:**

- 2026-11-28 (ask a105, RISA-1122): "Drop it for now"
- 2026-11-28 (ask a106, RISA-1116): "Keep orchestrators on Opus; RISA-1116 only tightens the slice and helper rules"

**Landing mode:** run everything through (started run-through; land each green wave without asking, ask only real questions).

| Slice | Wave | Item | Model | State | Merge into `prd/fixes-perf` |
| ----- | ---- | ---- | ----- | ----- | --------------------------- |

No slice in flight (idle hand-over: wave 4 landed; nothing waiting for fixes-perf).

**Wave 4 landed** 2026-11-30 in main (3fd99be) through PR #195, tier unit (run 46389647668 green; land refused tier none for code under `loops/`, though `risa tier` said none before the sync), Codex out of credits (--no-review): slice 12 (RISA-1224, opus, 6794252; from Caretook's inbox). `pnpm test` 4099/4099 on the synced tip. Report filed; to-test/2026-11-30-0428-fixes-perf.md; slice worktree removed. No doc fold: the memo rule lives in its code comment.

**2026-11-29, wave 4 boundary:** RISA-1180 (CI unit shards) names `scripts/ci/shards.mjs` and `component-durations.json`, which exist only in Caretook (`~/git/caretook/caretook.com`); Risa's CI has no unit shards. Noted on the item; Adm Satie (backlog) agreed: RISA-1180 dropped and sent back to Caretook as B-863. Nothing waits for fixes-perf; idle, rotating to close.

**Wave 2 landed** 2026-11-28 in main (db98785) through PR #67, Codex clean, tier none, on an unsynced tip (main's 4 newer commits shared no file): slices 5 (RISA-1132, 29c92a2), 6 (RISA-1133, c1adbe6), 7 (RISA-1120, RISA-1116, RISA-1117 docs, RISA-1121's planner.md line; sonnet; bb470ca, fix 7f2da64), 8 (RISA-1117 prompts, aa39741), 9 (RISA-1129, 8e1701c), 10 (RISA-1136, 27099b8); the rest opus. `pnpm test`: 2930/2931, the one failure the load flake RISA-1138 (noted there). Report filed; to-test/2026-11-28-2231-fixes-perf.md; slice worktrees removed; Adm Ross (backlog) told the urgent pair landed. Docs folded in by slice 7 itself (planner.md, orchestrator.md _Models_ and _Capacity_).

**Wave 1 landed** 2026-11-28 in main (f35cdf0) through PR #65 (slices 1-4: RISA-1031, RISA-1114, RISA-1121).

**Answered:** a105 (RISA-1122 dropped), a106 (RISA-1116 keeps orchestrators on Opus; only the slice and helper rules tighten).

**Wave 3 landed** 2026-11-29 in main (dafd5f8) through PR #83, tier none, Codex out of credits (--no-review): slice 11 (RISA-1144, opus, 97947d3). `pnpm test` 3152/3153, load flakes in ask.test.mjs and recover-unattended.test.mjs (green alone; RISA-1171). Report filed; to-test/2026-11-29-0230-fixes-perf.md; slice worktree removed.

**For the next session:**

- **risa.json keeps `paths.inbox`** (eacec6d): the installed risa still requires it. Drop it once a release with RISA-1132 is installed (a small slice, or the backlog session's call).
- **Slice checks' tooling step runs the installed project-check**: until that release is installed, it fails on `plans/inbox.md: missing (paths.inbox)` on every slice; `pnpm test` on the merged tip is the gate.
- **A slice's `Check:` must name a test file**: a command (`pnpm docs:budget`) fails the quick check's unit step (RISA-1143); for a docs slice, run the docs checks directly.
- **Run `prettier --write` on the plan before committing _Status_**: an unformatted table fails every slice's static step.
- **Run `node loops/check-plan.mjs --plan plans/fixes-perf-plan.md` on new slices**: its "shares its Check file with slice 3/4" and the agreed-region hot-file lines are known noise.
- **Wave 2 regions agreed with Capt Janeway** (usage-aware-drain): planner.md, orchestrator.md's _Models_ and waits line, `loops/prompts/orchestrator.sh`; message them before touching other parts of `loops/docs`.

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

## Slice 11: The hotfix prompt takes the one-wait rule

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/prompt.test.mjs

**Build (RISA-1144):** the hotfix prompt (`loops/prompts/hotfix.sh`, its landing line) still says `` `ci run <tier> --wait` in the background `` per command. Fold it into the one-wait rule as slice 8 did for the orchestrator prompt (its _Wait, never poll_ line): say once that each job is waited on with its one background wait, never polled, and that a turn woken by nothing new ends at once; drop the per-command "in the background". Update the test that pins the old text (`loops/prompt.test.mjs`, near line 1105) and regenerate the golden prompt (`loops/sample-project/prompt-golden.txt`) after syncing (self-recovery-3 added a planner bullet there).

**Acceptance criteria:**

- Unit test (`loops/prompt.test.mjs`): the hotfix prompt carries the one-wait rule once and no per-command "in the background"; the golden prompt test passes.

## Slice 12: check-plan's wave depth runs in linear time

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/check-plan.test.mjs

**Build (RISA-1224):** `sliceWaves` in `loops/check-plan.mjs` (its `depth()`, about line 468) walks every `Blocked by` path with a copied seen set and no memo, so its cost grows about 3x per wave (14 waves take 1.2 s; a 21-wave plan takes minutes of CPU). It is reached by `check-plan --plan` and by `risa anchors` through `planBudget`. Memoize the depth per slice, keep the cycle guard, and never cache a result computed while inside a cycle. Keep every wave number it gives today.

**Acceptance criteria:**

- Unit test (`loops/check-plan.test.mjs`): a wide 20-wave fixture plan (several slices per wave, each blocked by every slice of the wave before) gets its waves right well under a second; a plan with a `Blocked by` cycle still ends and reports as now.
