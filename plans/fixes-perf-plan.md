# Plan: fixes-perf

> Risa's standing fix topic for speed and load (and what each session costs). No PRD: this plan is the whole spec. One slice per backlog item, appended at each wave boundary; every slice reads [`plans/fixes-rules.md`](fixes-rules.md).

## Status

**From the user:**

- 2026-11-28 (ask a105, RISA-1122): "Drop it for now"
- 2026-11-28 (ask a106, RISA-1116): "Keep orchestrators on Opus; RISA-1116 only tightens the slice and helper rules"

**Landing mode:** run everything through (started run-through; land each green wave without asking, ask only real questions).

| Slice | Wave | Item      | Model | State                | Merge into `prd/fixes-perf` |
| ----- | ---- | --------- | ----- | -------------------- | --------------------------- |
| 1     | 1    | RISA-1031 | opus  | merged               | 1ecbbe8                     |
| 2     | 1    | RISA-1114 | opus  | merged               | a2759f3                     |
| 3     | 1    | RISA-1121 | opus  | merged (fix 2e299db) | d19b5a0                     |
| 4     | 1    | RISA-1114 | opus  | merged               | 5c296cd                     |

**Wave 1** (2026-11-28): the first plan for this topic. Slices 1, 2, 3, 4, all opus (RISA-1114 split in two: slice 2 anchors and doc, slice 4 the prompts). Worktrees made and agents spawned 2026-11-28; items claimed; hot files set; all four merged; `pnpm test` green on 5c296cd (156 files, 2918 tests); synced with main (7557e6d: backlog, CHANGELOG, package.json, risa.json only), `pnpm test` there hit 16 failures at load 24 (15 timeouts, and the RISA-1031 test filed as RISA-1138); all 13 files green on rerun (258 tests). PR #65: Codex had one P2 (RISA-1136, replied and resolved), then clean on 7557e6d. Landing. Gate: `risa tier` (tooling only: likely none, so `pnpm test`). Left for a later wave, in usage-aware-drain's hot files (`loops/docs`, `loops/prd.sh`, `loops/dispatch`): RISA-1116 (the Models rule, in `loops/docs/orchestrator.md`; it also runs against the user's 2026-11-28 choice for fixes-tooling, "Restart on opus at wave end", so it needs the user), RISA-1117 (waiting turns), RISA-1120 (slice sizing, `loops/docs/planner.md`). RISA-1122 (calibrate the usage meter) is a chore of two deliberate hours of spend, not code: it needs the user.

**Answered:** a105 (RISA-1122 dropped), a106 (RISA-1116 keeps orchestrators on Opus; only the slice and helper rules tighten, in `loops/docs/orchestrator.md`'s _Models_, a wave 2 region).

**Wave 2 regions agreed** with Capt Janeway (usage-aware-drain), 2026-11-28: their slices stay out of `loops/docs/planner.md`, `loops/docs/orchestrator.md`'s _Models_ section and its background-waits line, and `loops/prompts/orchestrator.sh`; message them before touching anything else in `loops/docs`. So RISA-1120 (planner sizing), RISA-1117 (waits) and RISA-1121's planner.md line can go into wave 2; RISA-1116 waits for a106.

**Wave 2 starts with RISA-1132 and RISA-1133** (asked by the backlog session, Adm Hayes, 2026-11-28: urgent, main's project-data check fails since 4a62cb2, so no tooling test runs past it, Caretook's too; fixes-bug-urgent can't start while this topic runs). Write them as the first slices, ahead of the perf items, and tell Adm Hayes when they land. Then the perf items: RISA-1120, RISA-1117, RISA-1116 (Models: slice and helper rules only), the planner.md line for RISA-1121 (from slice 3's hand-off: in _The skeptic pass_, drop "or missing a `Blocked by`" and "or test budget", and say the planner runs `check-plan --plan` first), RISA-1129 (ls.sh's unbounded steps), RISA-1136 (Codex P2 on check-plan's keep-out sentences).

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
