# Plan: ci-churn-2

> Source PRD: [`plans/ci-churn-2-prd.md`](ci-churn-2-prd.md). User-story numbers (US) refer to it. Item RISA-1119, and RISA-1118's pricing (slice 5); the batch itself is `ci-churn-3`'s. Topic `ci-churn-2`.

## Status

**From the user:** none yet.

| Slice | Wave | State   | Merge into `prd/ci-churn-2` |
| ----- | ---- | ------- | --------------------------- |
| 1     | 1    | planned |                             |
| 2     | 1    | planned |                             |
| 3     | 1    | planned |                             |
| 4     | 2    | planned |                             |
| 5     | 1    | planned |                             |
| 6     | 2    | planned |                             |

## Architectural decisions

- **Tooling only:** `ci/` and `loops/` modules, Risa's own workflow and test setup. No new dependency. Additive data: the tier data's optional `waveTier`; Risa's own `risa.json` gains `paths.quarantine` (no project's config changes).
- **Pure rules, thin wiring:** the wave cap is a pure function beside the tier proposal in `loops/check-plan.mjs`; the gather (plan, landings) wraps it. The verdict writer's flake rule is pure over two reports.
- **Off means today:** no `waveTier` proposes as today; no rerun report writes the verdict as today; a missing quarantine skips nothing; ledger rows without causes count as first runs.
- **Hermetic tests:** throwaway git repos in the OS temp dir, fixture reports and transcripts; nothing reads a real `.loops`, `~/.claude` or GitHub.

## How to run this plan

- **Waves:** wave 1 runs slices 1, 2, 3 and 5 at once (no shared file, four Check files). Wave 2 runs slices 4 (after 3: it reads `waveTier`) and 6 (after 1, which also changes `ci/write-verdict.mjs` and shares its Check file a wave apart, and 2, whose list it reads).
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing. Tier: `risa tier` proposes it (Risa has one tier, `unit`).
- **Other topics:** no running topic's hot file is touched (`fixes-tooling` holds `loops/dispatch-pick` and `loops/land-idle`; `fixes-bug` the fleet files). `loops/lib.sh` is hot for `staging-ship`, which is held: if it starts, slice 4 edits only `propose_tier`. Read `risa backlog prd list` at each wave boundary.
- **Docs at landing:** the PRD's _Notes_ (one sentence in the orchestrator's _The check gate_, done in slice 4; `waveTier` in the tier data's header, slice 3).
- **Backlog:** RISA-1119 `done` at the last landing. RISA-1118 already points at `ci-churn-3` (moved at this plan's landing); note slice 5's first numbers on it after its landing.

## Slice 1: Risa's CI reruns failed tests once and writes a flake verdict

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: ci/workflow.test.mjs

**User stories:** US 5.

**Build:** PRD _Implementation decisions_, _Flakes in Risa's own CI_ (the rerun and the writer). In `.github/workflows/ci.yml`: after the `check` step, a step that runs only when it failed and its JSON report names failed test files (an inline `node -e` printing them from the report), running `pnpm exec vitest run <files>` once with `RISA_CI_REPORT` pointing at a second file (`vitest-rerun.json`), `continue-on-error: true`; the verdict step passes it as `VERDICT_RERUN`. In `ci/write-verdict.mjs` `buildVerdict`: a new optional `rerun` report; when the kind is `file`, every failed test is named (a failed file with no named test, or a failure outside the tests, blocks the flake), and each of them passed in `rerun`, the kind is `flake` and `flaky` lists them as `{ job, file, name, brake: false }` (the shape of `ci/verdict.fixtures/branch-flake-beside-passed-rerun.json`; `releasePasses` refuses an entry without `brake: false`). `failed` keeps the first run's list, as the fixtures do, and `afterRerun` is `{ files, tests }` of what still failed on the rerun (empty lists for a flake; null with no rerun), the shape blame's `verdictFailures` reads; a test still failing makes it `file` as today. The header comment names `VERDICT_RERUN`. `main` reads it.

**Acceptance criteria:**

- Unit test (`ci/workflow.test.mjs`): `buildVerdict` with a report failing two tests and a rerun report passing both gives `flake` with both in `flaky` (each with `brake: false`), `failed` keeping both and `afterRerun` empty, read back by `readVerdict` and `verdictLines`, and that verdict passes `releasePasses`; one still failing in the rerun gives `file` with `afterRerun` naming it alone; a failing run whose report names no test gives `file`, with or without a rerun report; a green run ignores a rerun report.
- Unit test (same file): the workflow has the rerun step after `check`, conditional on its failure, with `continue-on-error`, and the verdict step's env names `VERDICT_RERUN`.
- The existing workflow tests pass unchanged.

**Blocked by:** nothing. **Blocks:** 6.

## Slice 2: Risa's known flakes are quarantined and skipped

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: loops/test-quarantine.test.mjs

**User stories:** US 6.

**Build:** PRD _Implementation decisions_, _Flakes in Risa's own CI_ (the quarantine). In `risa.json`: `paths.quarantine: "ci/quarantine.txt"`; new `ci/quarantine.txt` holding only a comment line saying what it is (the comment form `parseQuarantine` skips). New `loops/test-quarantine.mjs`: `listedTests(text)` (the parsed list as `file\tname` keys, empty for a missing file), a pure `skipsTest(listed, root, file, fullName)`, and a setup that, in a `beforeEach`, calls the test context's `skip()` when the running test's file (relative to the repo root) and full name are listed; it reads the list path from the checkout's `risa.json` once, at load, so the hermetic test env (which points the config at the fixture project) doesn't hide it. `vitest.config.mjs` adds it to each project's `setupFiles`, after the existing one.

**Acceptance criteria:**

- Unit test (`loops/test-quarantine.test.mjs`): `listedTests` parses a two-entry list and gives none for a missing file or a comments-only one; `skipsTest` takes a listed test and leaves an unlisted one in the same file, matching the file relative to the root.
- `pnpm test` passes with the comments-only list in place.

**Blocked by:** nothing. **Blocks:** 6.

## Slice 3: The tier data names a wave tier

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: ci/tier-data.test.mjs

**User stories:** US 1, 4.

**Build:** PRD _Implementation decisions_, _The wave cap_ (the tier data). In `ci/tier-data.mjs`: `waveTier` joins `OPTIONAL`; its problem (`waveTier: must be one of the tiers`) is checked as `trunkTier`'s is; the loaded data exposes `WAVE_TIER` (`null` when absent). The header comment documents it: a wave before its PRD's last proposes no higher than it; the last proposes the PRD's whole diff.

**Acceptance criteria:**

- Unit test (`ci/tier-data.test.mjs`): `waveTier: "components"` in data listing it loads with `WAVE_TIER` `components`; a tier the data doesn't list, or a non-string, is refused naming the key; data without it loads with `WAVE_TIER` null and reads as before (the existing cases unchanged).

**Blocked by:** nothing. **Blocks:** 4.

## Slice 4: A wave before the PRD's last proposes at most the wave tier

Stack: no · Reads: none · Tests: unit · Blocked by: 3 · Check: loops/check-plan.test.mjs

**User stories:** US 1, 2, 3, 4.

**Build:** PRD _Implementation decisions_, _The wave cap_. In `loops/check-plan.mjs`: a pure `waveProposal({ wave, whole, last, standing, waveTier })` (each proposal a `{ tier, reason }`): no `waveTier`, or `standing`, gives `wave`; the last gives the higher of `wave` and `whole` (reason: `the PRD's last wave: <whole's reason>` when `whole` is higher); not the last gives `wave` when it is at or below `waveTier`, else `{ tier: waveTier, reason: "capped at <waveTier>: not the last wave; the last runs <whole's tier>" }`. The `--propose` CLI gains `--branch <name>`: for a `prd/` branch with `WAVE_TIER` set, it gathers `last` (`loops/landed.mjs` `slicesLeft` over `git show <head>:plans/<topic>-plan.md`, read through the config's plans path; unreadable counts as the last) and `whole` (the proposal over this diff's files plus each earlier landing's: a new `loops/landed.mjs` `landingsOf(repo, branch, trunk)`, every trunk first-parent merge whose second parent is on the branch's own first-parent line, as `lastLanding` finds the newest, and each one's `git diff <merge>^1 <merge>` files), then prints `waveProposal`'s. The CLI also takes `--standing`, which proposes as today. In `loops/lib.sh` `propose_tier`: pass `--branch` when the tip names a branch (land and pr pass the branch name; the `tier` command passes a SHA, so `propose_tier` takes the branch as an optional third argument there, the current branch), and for a `prd/` branch pass `--standing` when the topic's registry row (`backlog_run prd list --json`, read as rm reads it) is flagged `standing` or the rows can't be read. One sentence in `loops/docs/orchestrator.md` _The check gate_ (trim to fit the budget).

**Acceptance criteria:**

- Unit test (`loops/check-plan.test.mjs`, `waveProposal`): no `waveTier` gives the wave's proposal; a non-last `full` wave with `waveTier` `components` gives `components` with the capped reason naming `full`; a non-last `unit` wave stays `unit`; the last wave of a `unit` diff whose PRD earlier landed `full` files gives `full` with the last-wave reason.
- Unit test (same file, CLI in a throwaway repo): a `prd/` branch landed twice into `main` with a plan having a `planned` slice proposes the cap; after the plan's rows all read `merged` it proposes the whole PRD's tier; a missing plan proposes uncapped; a `hotfix/` branch, data without `waveTier`, or a standing branch landed twice with no slice left (`--standing`) proposes its own wave's diff as today; `waveProposal` with `standing` gives `wave` whatever `whole` is.
- `loops/landed.mjs`'s existing tests pass unchanged; `pnpm docs:budget` passes.

**Blocked by:** 3. **Blocks:** nothing.

## Slice 5: risa cost --ci counts CI runs by cause

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: loops/cost.test.mjs

**User stories:** US 7.

**Build:** PRD _Implementation decisions_, _The CI runs' causes_. In `loops/cost.mjs`: where parsing counts the runs a message's `ci run` or `land` calls request, classify each in transcript order: `recheck` when a `sync` call (`CI_COMMAND`'s sync form) came after the previous run-requesting call in the same transcript, `rerun` when the previous one's tool result reads as a failure (its `is_error`, a non-zero exit line, or a verdict line whose kind isn't green or flake), else `first`. Rows carry optional `rechecks` and `reruns` counts beside `runs`; the summary adds `ciRechecks` and `ciReruns`; `formatCi` appends `(first n, recheck n, rerun n)`. The ledger keeps the fields; rows without them count all their runs as first. The header comment says so.

**Acceptance criteria:**

- Unit test (`loops/cost.test.mjs`): a transcript fixture with a `ci run`, then `sync`, then `land` counts one first and one recheck; a failing `ci run` result followed by another `ci run` counts one rerun; a ledger row with only `runs` counts as first runs; the `--ci` line shows the three counts; the existing cases pass with the line's new tail.

**Blocked by:** nothing. **Blocks:** nothing.

## Slice 6: The verdict names the quarantined tests

Stack: no · Reads: none · Tests: unit · Blocked by: 1, 2 · Check: ci/workflow.test.mjs

**User stories:** US 6.

**Build:** PRD _Implementation decisions_, _Flakes in Risa's own CI_ (the quarantine, the writer's part). In `ci/write-verdict.mjs` `buildVerdict`: a new optional `quarantine` input (the list's text); `quarantineList` is its parse (`parseQuarantine`), and `quarantined` gives each listed test's status in the report (`{ file, name, status }`, as blame reads them: `skipped` for one the setup skipped). `main` reads the list from the file `paths.quarantine` names in the checkout's `risa.json` (none: both stay empty). The header comment says so.

**Acceptance criteria:**

- Unit test (`ci/workflow.test.mjs`): `buildVerdict` with a two-entry list and a report where one listed test is skipped fills `quarantineList` with both and gives that one `status: "skipped"` in `quarantined`; with no list both stay empty; the verdict reads back through `readVerdict` and `verdictLines` prints the quarantined line; slice 1's cases pass unchanged.

**Blocked by:** 1, 2. **Blocks:** nothing.
