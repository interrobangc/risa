# PRD: ci-churn-2

> Items RISA-1119 (tests by layer: the full suite once per PRD, flakes that don't buy a rerun) and RISA-1118 (coordinated landings). This topic builds what RISA-1119 still needs and the count that prices RISA-1118; the batched landings themselves move to `ci-churn-3` (asked, below). Follows `ci-churn` (the sync carry, `risa cost --ci`). Topic `ci-churn-2`.

## Decisions

| Decision                                                                                                                                                                                                                                                                                              | Why                                                                                                                                                                                                                                                                                               | Source                                              | Cost to change later                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------- |
| Batched landings (RISA-1118) move to `ci-churn-3`, its row after this one; this topic gives `risa cost --ci` a count of each CI run's cause (first run, recheck after a sync, rerun after a failure) so the batch is priced after the sync carry                                                      | the carry landed today (018048f) and the item's note says to remeasure after it; Risa's orchestrators sync once per own wave, and the unsynced landing and the carry already cover a sync that shares no file. A merge queue is about five slices on its own, past the PRD limit with RISA-1119's | asked: as recommended (a212)                        | medium: the batch is a topic of its own either way    |
| A wave that isn't its PRD's last may land at a lower tier: the tier data's optional `waveTier` caps such a wave's proposal; the last wave's proposal is the highest of the PRD's whole diff (every landing of the branch so far, and this one)                                                        | RISA-1119's "the full suite runs once at PRD landing"; off unless a project sets the key, so no project's trunk guard changes until it opts in                                                                                                                                                    | decided by the skeptic (s68, a213: decided for you) | medium: one optional key and one rule in the proposal |
| "The last wave" is read from the branch's own plan: no slice left in its _Status_ table (the reading `rm` and the dispatcher already use). A plan that can't be read counts as the last: no cap                                                                                                       | the orchestrator needs no new flag, and a missing plan errs toward the full suite                                                                                                                                                                                                                 | assumed                                             | low                                                   |
| A standing topic (the `fixes-*` rows) is never capped and never proposes its whole history: each of its waves proposes its own diff, as today. A row that can't be read counts as standing                                                                                                            | a standing branch never restarts from the trunk and its plan has no slice left at each landing, so it would read every wave as the last and run its whole history's tier each time (`prd/fixes-bug` has 7 landings)                                                                               | assumed (skeptic s69)                               | low: one flag read                                    |
| A capped proposal names itself in its reason (`capped at <waveTier>: not the last wave; the last runs <tier>`), so land's report and the merge body carry it                                                                                                                                          | a user trying the trunk between waves can see what ran                                                                                                                                                                                                                                            | assumed                                             | low: one line                                         |
| Risa's own CI reruns the failed test files once; when every failed test passes on the rerun, the verdict is `flake` and names them in `flaky` (the gate already lands a flake outside the branch's files and `ci file` files it). A failure with no named test, or one that fails again, stays `file` | today Risa's verdict writer never writes `flake`, so any flaky test buys a full rerun of the tier; Caretook's writer already reruns                                                                                                                                                               | assumed (the item's words)                          | low: one workflow step and the writer                 |
| Risa quarantines its own known flakes: `paths.quarantine` in Risa's `risa.json` names `ci/quarantine.txt` (new, comments only), a test setup skips a listed test, and the verdict records the list and each listed test's status                                                                      | the item's "known flakes are quarantined"; `ci file` already writes the list for a project that names one, and drops an entry when its item finishes                                                                                                                                              | assumed                                             | low: Risa's own config, no project's                  |
| No change for a slice: a slice already runs only its own tests (RISA-1005, the slice check)                                                                                                                                                                                                           | the item's first need is built (read in `loops/check-hook.sh`, and ci-churn's _Decisions_)                                                                                                                                                                                                        | assumed                                             | none                                                  |

**The second plan skeptic (s70, send-back):** slice 1's flake shapes broke readers: `flaky` entries need `brake: false` (the release gate refuses others) and `afterRerun` is `{ files, tests }` of what still failed, as blame reads it. Fixed in slice 1, with a test that the flake passes the release gate; `risa tier`'s branch named. The plan is held for the user (two send-backs).

**The first plan skeptic (s69, send-back):** the cap read every wave of a standing topic as its last. Fixed: a standing row proposes as today (the row above), with a test in slice 4.

**Pricing at planning** (`node loops/cost.mjs report <topic> --ci`, landed topics on this machine): CI turns are 2.4% to 18.7% of a topic's tokens, 170k to 300k tokens per CI run (ci-churn 17%, 14 runs; central-backlog-2 14.7%, 30 runs; central-backlog-3 18.7%, 18 runs; risa-next-3-2 10.9%, 9 runs; self-recovery-4 8.3%, 10 runs). None of these says how many runs were sync rechecks: slice 5 counts that.

## Problem

Each wave of a PRD lands at the tier its diff proposes, so a project with a full tier (Caretook: unit, components, full, integration) runs the full suite at nearly every wave, while the item asks for it once per PRD. Risa's own CI never calls a failure a flake: one flaky test fails the run and buys a rerun of the whole tier, and Risa has no quarantine for its own known flakes. Batched landings (RISA-1118) can't yet be weighed: the price of a CI run in tokens is known, but not how many runs are rechecks after a sync now that the sync carry is in.

## Solution

A project may name a `waveTier`: a wave before its PRD's last proposes no higher than it, and the last wave proposes the highest tier of everything the PRD changed. Risa's CI reruns its failed tests once and writes a flake verdict when they pass, and its known flakes sit in a quarantine its tests skip. `risa cost --ci` says, per topic, how many CI runs were first runs, rechecks after a sync, and reruns after a failure.

## User stories

1. As a project with a full tier, I want a wave that isn't my PRD's last to land at my `waveTier`, so that the full suite runs once per PRD instead of once per wave (RISA-1119).
2. As the user, I want a PRD's last wave to run the highest tier of everything the PRD changed, so that the trunk still gets the full suite over the whole PRD before it is done (RISA-1119).
3. As an orchestrator, I want the proposal's reason to say when it capped a wave and what the last wave will run, so that the landing report and merge body record it (RISA-1119).
4. As a project that sets no `waveTier`, I want every proposal to read as today, so that nothing changes until I opt in (RISA-1119).
5. As an orchestrator in Risa, I want a test that fails and then passes on CI's rerun to give a flake verdict, so that it lands outside my files and is filed, not rerun at the whole tier (RISA-1119).
6. As the user, I want Risa's own known flakes quarantined and skipped, with the verdict naming them, so that a known flake buys no rerun at all (RISA-1119).
7. As the user, I want `risa cost --ci` to count each topic's CI runs by cause, so that batched landings (RISA-1118) are priced on numbers taken after the sync carry.

## Implementation decisions

### The wave cap

- **The tier data:** an optional `waveTier`, one of the proposed tiers the data lists (not `none`). Absent: no cap. Checked like `trunkTier`.
- **The proposal** (the check plan's tier proposal, which `risa tier`, `pr`, `ready` and `land` all read) learns a wave form: given the wave's proposal, the proposal over the PRD's whole diff, whether this is the last wave, and `waveTier`, it returns the last wave's highest of the two, or a non-last wave's lower of its own and `waveTier`, each with its reason. A pure function, tested alone.
- **The facts:** for a `prd/` branch whose registry row isn't `standing` (a standing row, or one that can't be read, proposes as today), the command side reads the branch's plan (`slicesLeft` on its `plans/<topic>-plan.md` at the tip: none left is the last; unreadable is the last) and the PRD's whole diff: the files of each earlier landing of the branch on the trunk (each trunk first-parent merge whose second parent is on the branch's own line, as `lastLanding` finds the newest) and of this wave. Any other branch, or no `waveTier`, proposes as today.
- **Below the cap** is still a declared tier below the proposal: `--why`, as today. The gate is unchanged: it waits for the tier the proposal gave.

### Flakes in Risa's own CI

- **The rerun:** after a failed `pnpm check` whose report names failed test files, the workflow runs those files once more with a second JSON report. Lint, format or docs failures name no test, so they get no rerun.
- **The writer:** given both reports, a run whose every failed test passed on the rerun is `flake`, its tests in `flaky` in the shape the readers take (`job`, `file`, `name`, `brake: false`), `failed` keeps the first run's list and `afterRerun` names what still failed (nothing); anything still failing, or a failure that names no test, is `file` as today.
- **The quarantine:** Risa's `risa.json` names `paths.quarantine` (`ci/quarantine.txt`, comments only to start). A setup file every test project runs reads the list from the checkout (before the hermetic environment points the config at the fixture) and skips each listed test by file and full name. The writer records `quarantineList` (the parsed list) and `quarantined` (each listed test's status in the report), the fields blame already reads.

### The CI runs' causes

- **Classify** each run a `ci run` or `land` call requests, in transcript order: a **recheck** when a `sync` came after the previous run in the same transcript, a **rerun** when the previous run's result read as a failure or refusal (a non-zero exit, or a verdict that isn't green or flake), else a **first** run.
- **The ledger** keeps the counts as optional fields on the rows; rows without them count as first runs. `--ci`'s line adds `first n, recheck n, rerun n`.

## Testing decisions

- **The wave cap:** unit tests of the pure wave proposal (last, not last, no `waveTier`, a wave already below the cap) and of the gather with a throwaway git repo holding a `prd/` branch landed twice and a plan with and without slices left (prior art: the check plan's proposal tests, `lastLanding`'s tests).
- **The tier data:** the data's problems for `waveTier` (prior art: the `trunkTier` cases).
- **The writer:** `buildVerdict` with fixture reports: all failures pass on the rerun (flake), one still fails (file), a failure naming no test (file, no rerun); and the quarantine fields (prior art: the workflow tests). The workflow's rerun step is read as the workflow tests read the file.
- **The quarantine setup:** a listed test is skipped, an unlisted one runs, a missing list skips nothing.
- **The causes:** transcript fixtures with a sync before a run, a failing run before a run, and a plain run (prior art: the cost tests).
- No test reads a real `.loops`, transcripts folder or GitHub.

## Out of scope

- Batched landings by window (RISA-1118): `ci-churn-3`, planned on slice 5's numbers.
- A `waveTier` for Caretook: Caretook's own tier data.
- Caretook's verdict writer and runner: they already rerun and quarantine.
- A slice's own check: built (RISA-1005).

## Notes

- **For `ci-churn-3`'s planner:** run `risa cost --ci` (with slice 5's causes) on topics landed after the carry, here and in Caretook, before writing the batch; if rechecks are a small share, say so and ask whether to drop RISA-1118.
- The docs at landing: the orchestrator's _The check gate_ gains the wave cap in one sentence (trim as you add); the tier data's header comment names `waveTier`.
