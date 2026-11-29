# Plan: ci-churn

> Source PRD: [`plans/ci-churn-prd.md`](ci-churn-prd.md). User-story numbers (US) refer to it. Items RISA-1190 and RISA-968; RISA-1118 and RISA-1119 are `ci-churn-2`'s, priced by slice 5. Topic `ci-churn`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through; land each green wave, ask only real questions). Models: slices 1, 2, 5 on opus (real logic).

**Wave 1** (slices 1, 2, 5): landed in main 2026-11-29 through PR #127 at tier unit (CI green bf6f1a5, run 46287402134; Codex out of credits, `--no-review`; unsynced tip, 1 main commit sharing no file). Report filed; to-test 2026-11-29-1214-ci-churn.md. RISA-968 done. Slice 1 changed one `loops/time-gate.test.mjs` case (`e2e` refused, now open names accept it; became the bad-name case). Slice worktrees removed.

**Wave 2** (slice 3, opus): landed in main 2026-11-29 as 5272551 through PR #128 at tier unit (CI green d354ca2, run 46288930479; Codex out of credits, `--no-review`; unsynced tip, 2 main commits sharing no file). Report filed; to-test 2026-11-29-1228-ci-churn.md. Slice 3 merged f52bf7b; worktree removed. `findTrunkVerdict` gives `{ verdict: null }` both for no match and for a run still going; the trunk name comes from the config (`branchKinds().trunk`), not `ci-blame.mjs`, to avoid a circular import.

**Wave 3** (slice 4, opus): 2026-11-29 resumed after interruption; sync needed no merge; slice 4 started.

**Next (wave 3):** slice 4 alone, agent spawned on opus 2026-11-29 (worktree ci-churn-4); watch running. Its agent should call `findTrunkVerdict` with an `accept` that checks `verdictMeets` the declared tier and `carries`. At its landing mark RISA-1190 done, add the PRD's one check-gate sentence to `orchestrator.md` (trim to fit), and note RISA-1118/RISA-1119 with `risa cost --ci`'s numbers for this topic. If `review` exits 4 (Codex out of credits), land with `--no-review`. Push with `risa pr ci-churn` before `land`. It's the last wave: `risa rm ci-churn` after.

| Slice | Wave | State   | Merge into `prd/ci-churn` |
| ----- | ---- | ------- | ------------------------- |
| 1     | 1    | merged  | 1ec8ad7                   |
| 2     | 1    | merged  | de49946                   |
| 3     | 2    | merged  | f52bf7b                   |
| 4     | 3    | started | —                         |
| 5     | 1    | merged  | 22bb8c2                   |

**Backlog:** RISA-968 done (wave 1). RISA-1190 claimed; `done` at slice 4's landing. RISA-1118 and RISA-1119 (`ci-churn-2`) noted with `risa cost --ci`'s numbers at wave 1 (1.84M CI tokens, 12.2%, 7 runs, 263k per run).

## Architectural decisions

- **Tooling only:** `ci/` and `loops/` modules and their tests. No new dependency, no `risa.json` key; the tier data gains three optional keys (`gates.defaults`, `gates.local`, `trunkTier`) and open measure names, all additive; one environment knob (`RISA_SYNC_CARRY`, `off` to turn the carry off).
- **Pure rules, thin wiring:** the carry's rule is in `ci/gate.mjs` `walkVerdicts`, which takes a new callback; `ci/ci-gate.mjs` `findGateVerdict` gathers the facts with git and the trunk lookup (`ci/ci-runs.mjs` `findTrunkVerdict`, slice 3). The walk never calls git or GitHub.
- **Fall back, never refuse:** anything the carry can't read (a verdict lookup that fails, a merge with no second parent) is "can't vouch", which is today's recheck, never an `unknown` exit.
- **Existing data reads the same:** tier data without `defaults` or `local` loads as today; cost ledgers without the `ci` field count as no CI.
- **Hermetic tests:** stub callbacks, fake git and GitHub, transcript fixtures in a temp folder; nothing reads a real `.loops`, `~/.claude` or GitHub.

## How to run this plan

- **Waves:** wave 1 runs slices 1, 2 and 5 at once (no shared file, three Check files). Wave 2 is slice 3 (after 1: both change `ci/tier-data.mjs`). Wave 3 is slice 4 (after 2 and 3: it calls the walk's callback and the trunk lookup; it shares `ci/ci.test.mjs` with 3, a wave apart).
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing. Tier: `risa tier` proposes it (tooling only).
- **Other topics:** no running topic's hot file is touched (`fixes-bug` holds `ci/release-gate`, not `ci/gate.mjs`). At each wave boundary read `risa backlog prd list`.
- **Docs at landing:** the PRD's _Notes_ (one sentence in the orchestrator's _The check gate_, trimmed to fit; the gates' data in `ci/tier-data.mjs`'s header, done in slice 1).

## Slice 1: The time gates' measures and fallbacks come from the tier data

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: ci/tier-data.test.mjs

**User stories:** US 5, 6.

**Build:** PRD _Implementation decisions_, _The time gates' data_. In `ci/tier-data.mjs`: `gatesProblems` accepts any measure name matching `^[\w-]+$` under `gates.measures` (the built-ins `MEASURES` keep their defaults), checks a new `gates.defaults` (`aim`, `cutoff`, `armed`, each optional, aim at most cutoff, no other key) and a new `gates.local` (a string naming a known measure, built-in or named; `modes` is refused on any other measure). The loader that builds `Gates` fills each measure from its own keys, then `gates.defaults`, then `DEFAULT_LIMITS`; `Gates` gains `local` (the local measure's name, default `LOCAL_MEASURE`), and `measures` lists every built-in and named measure; `measureForMode` reads `gates.local`. The header comment documents the two keys and open names. In `loops/time-gate.mjs`: the `--measure` check and its message read the measure names from the loaded gates, and the local-measure branch compares with `gates.local` instead of `LOCAL_MEASURE`.

**Acceptance criteria:**

- Unit test (`ci/tier-data.test.mjs`): a measure `e2e` under `gates.measures` loads with its limits; one with an unknown key or a bad name (`a b`) is refused naming it; `gates.defaults` `{ aim: 200, cutoff: 250 }` fills a measure that gives only `armed`, and a built-in left out; `defaults` with aim above cutoff, or a key `limit`, is refused; `gates.local: "e2e"` with `modes` on `e2e` loads and `measureForMode` maps a listed mode to `e2e`; `local` naming an unknown measure, or `modes` on a measure that isn't local, is refused; tier data with no `defaults` or `local` loads exactly as before (the existing cases unchanged).
- The existing `loops/time-gate.test.mjs` passes unchanged.

**Blocked by:** nothing. **Blocks:** 3.

## Slice 2: The verdict walk carries past a sync the trunk vouches for

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: ci/gate.test.mjs

**User stories:** US 1, 3.

**Build:** PRD _Implementation decisions_, _The sync carry_ (the pure walk). In `ci/gate.mjs` `walkVerdicts`: a new optional callback `vouches(sha)`, asked only for a step `changeOf` called a trunk sync (give `changeOf` a way to say so: it returns `{ tier, sync: true }` for a sync, or the tier string as today; keep a plain string meaning "not a sync"), returns `null` or `{ tip, kind, ranTier }`. A sync it vouches for adds no demand (rank 0) and is listed in the result's new `vouched` array (`{ sync, tip, kind, ranTier }`); `vouches` absent or returning null leaves the step as today. The `Walked` typedef and the header comment say so. `carries` is unchanged.

**Acceptance criteria:**

- Unit test (`ci/gate.test.mjs`, `walkVerdicts`): behind one sync of tier `full` with a green base verdict, `vouches` returning a green trunk tip gives the base verdict, no recheck (`need` is the declared tier, `carried` null) and one `vouched` entry; the same with `vouches` returning null asks for a fresh run as today; two syncs, one vouched and one bringing `integration` unvouched, ask for an `integration` recheck alone with the vouched one listed; a failing base verdict is still not carried past a vouched sync; `vouches` is never called for a non-sync step; the existing cases pass with no `vouches` given.

**Blocked by:** nothing. **Blocks:** 4.

## Slice 3: The trunk's own push runs give a verdict the gate can read

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: ci/ci.test.mjs

**User stories:** US 1, 7.

**Build:** PRD _Implementation decisions_, _The trunk's verdicts_. In `ci/tier-data.mjs`: an optional `trunkTier` (one of `tiers`; default the first), checked with the other keys and exposed by `ciTiers()` as `TRUNK_TIER`; the header comment documents it. In `ci/write-verdict.mjs` `main`: a ref that isn't a `ci/` ref takes `TRUNK_TIER` instead of `TIERS[0]`. In `ci/ci-runs.mjs`: new `findTrunkVerdict({ sha, accept }, io)`, as `findVerdict` but over runs whose `headBranch` is the trunk (`trunkBranch()` from `ci/ci-blame.mjs`, or the config's `branches.trunk`) and `headSha` is `sha`: the newest finished, uncancelled one whose verdict is for `sha`, whole-tier and accepted; a run still going is no verdict; null when GitHub can't be read.

**Acceptance criteria:**

- Unit test (`ci/ci.test.mjs`): with a fake GitHub, `findTrunkVerdict` finds a push run on `main` for the commit and reads its verdict; a `ci/unit/x` run on the same commit isn't taken for it; a cancelled or still-going trunk run gives none; an unreadable run list gives null; tier data with `trunkTier: "nope"` is refused naming the key, and without it `TRUNK_TIER` is the first tier.
- The existing `ci/workflow.test.mjs` passes unchanged.

**Blocked by:** 1. **Blocks:** 4.

## Slice 4: The landing gate gathers the trunk's vouch and reports the carry

Stack: no · Reads: none · Tests: unit · Blocked by: 2, 3 · Check: ci/ci.test.mjs

**User stories:** US 1, 2, 3, 4.

**Build:** PRD _Implementation decisions_, _The sync carry_ (the command side, the report, the switch). In `ci/ci-gate.mjs` `findGateVerdict`: `changeOf` returns `{ tier, sync: true }` for a trunk sync; a new `vouches(sha)` that, unless `RISA_SYNC_CARRY` is `off`, takes the merge's files against its first parent and returns null when any is in `touched`, and is never asked for a sync whose `syncTier` is `none` (it adds no demand already); else it walks the trunk's first parent from the merge's second parent (at most 10 commits, stopping at the first whose own diff doesn't keep a verdict, `keepsVerdict` from `loops/check-plan.mjs`) and returns the first `findTrunkVerdict` (slice 3) that `verdictMeets` the declared tier and `carries` (from `ci/gate.mjs`); a lookup that returns null (GitHub unread) is null here too. In `gate`: one line per `vouched` entry (`carried past the sync <merge 8>: <trunk> <tip 8> was <kind> at <ranTier>`), and the `ranTier=` line it writes gains ` (carried past <tip 8>)` when any sync was vouched.

**Acceptance criteria:**

- Unit test (`ci/ci.test.mjs`, `ci gate and ci file`): with a fake git (a sync merge bringing a fake file x.ts, a branch touching a fake file y.ts) and a green push-run verdict on the trunk for the merge's second parent, the gate lands on the pre-sync verdict with no run requested, prints the carried line and writes `ranTier=` with `(carried past`; the same sync bringing y.ts requests a run as today; a second parent with no verdict requests a run as today; a second parent that is a backlog-only commit over a green trunk commit carries; `RISA_SYNC_CARRY=off` requests a run as today.
- The existing `carrying its green, with a recheck at integration` case passes unchanged.

**Blocked by:** 2, 3. **Blocks:** nothing.

## Slice 5: `risa cost --ci` prices the CI turns

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: loops/cost.test.mjs

**User stories:** US 8.

**Build:** PRD _Implementation decisions_, _The CI turns' price_. In `loops/cost.mjs`: `parseTranscript` marks a row `ci: true` when its message has a Bash `tool_use` whose command matches a CI or sync command (`ci run`, `ci gate`, `ci status`, ` sync`, `land` as a risa or prd command, through one exported pattern `CI_COMMAND`), and marks the next assistant row of that transcript too; `runs: n` on a row counts its `ci run` and `land` calls. `mergeRows` and the ledger keep both fields (optional). `summarise` adds `ci` (the four counts over marked rows), `ciShare` (their share of all tokens) and `ciRuns`; new `formatCi(topic, summary)` prints one line per topic (`<topic>: CI turns <tokens> (<share>%), <runs> runs, <tokens/run> per run`). `main` takes `--ci` on `report` (with or without a topic; with `--json` the fields are in the JSON). The header comment names `--ci`.

**Acceptance criteria:**

- Unit test (`loops/cost.test.mjs`): a fixture transcript with a `risa ci run unit --wait` message, the message after it, and two others marks the first two `ci`, with `runs: 1`; a `land` message counts a run; a `git status` message isn't marked; `summarise` gives the CI tokens, a share of 50% for that fixture and the tokens per run; a ledger row without `ci` counts as not CI; `formatCi` prints the line; `report --ci` on a temp main with one topic prints it.

**Blocked by:** nothing. **Blocks:** nothing.
