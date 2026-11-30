# Plan: fleet-placement-2

> Source PRD: [`plans/fleet-placement-2-prd.md`](fleet-placement-2-prd.md). User-story numbers (US) refer to it. Item RISA-1194. Topic `fleet-placement-2`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through, 2026-11-29): start every ready slice, land each green wave, ask only real questions.

**Models:** slices on opus (none marked sonnet).

| Slice | Wave | State  | Merge into `prd/fleet-placement-2` |
| ----- | ---- | ------ | ---------------------------------- |
| 1     | 1    | landed | 06d3fa71 (fe765387)                |
| 2     | 1    | landed | bbf4f90c (ce126ed5)                |
| 3     | 2    | landed | 0752d95a (d43a46b2)                |
| 4     | 3    | merged | d7d9d9a9 (cc13821d)                |

**Wave 1:** landed in main as e5ba0945 through PR #184 (2026-11-29; unit CI green, run 46353853095; Codex out of credits, landed `--no-review`; report filed; machinery doc updated). Notes for later slices: `RISA_FLEET_PLACEMENT=off` isn't read by `queueNow` or the verb (the dispatcher wiring in slices 3 and 4 owns it); `firstRunnable(queue, hereOf)` exists for `placeTick`; `away` and `gates.lanes` are computed where `gates` is built in `dispatch.mjs`.

**Wave 2:** synced 2026-11-29 (no merge needed); slice 3 merged as 0752d95a; unit CI green (run 46356239498, d21ee6b9); sync needed no merge; landed in main as ed37605d through PR #186 (2026-11-30; Codex out of credits, `--no-review`; report filed; machinery doc updated).

**Wave 3:** synced 2026-11-30 (no merge needed); slice 4 started 2026-11-30 (agent on opus), handed off (quick check green on cc13821d), merged as d7d9d9a9; unit CI green (run 46358895145, edd8b7c7; the first run failed only on the plan's formatting); sync needed no merge; PR #188 open; Codex out of credits (land `--no-review`); machinery doc updated by the slice. Landing waits on ask a304 (RISA-1220: move to fleet-placement-3, recommended and the default at 00:58, or fix here first). RISA-1220 (triaged, this topic) left for the user to review; not folded into slice 4. Slice 4 gates placement on slice 3's `laneCare` (`!laneCare`).

**Backlog:** RISA-1194's claim still names `prd/fleet-placement` (done); re-claiming with `--force` was refused by the permission guard, so it's left as is. RISA-1194 stays `in-progress` after this topic: `fleet-placement-3` carries moving a lane at rotation and placed planners.

## Architectural decisions

- **The store is where machines meet.** Placement reads the store's last fetched copy (digests, ranks, claims, machine records) and writes only through the claims module's store wrappers (`claimIn`, `dropIn`), each a compare-and-swap.
- **The pick doesn't change.** `loops/dispatch-pick.mjs` stays as it is: the away facts are an overlay on its facts, as `applyRanks`, `applyBudget` and `applyClaims` are.
- **Deep modules, thin wiring.** The logic lives in `loops/fleet-queue.mjs` (new) with injected effects and is tested there; `loops/dispatch.mjs` only calls it in the tick, in a region of its own (after the claims step).
- **Off switch:** `RISA_FLEET_PLACEMENT=off` turns off the queue's use, care away from home and placement; with it off, an away machine's tick is today's.
- **Hermetic tests:** temporary bare stores, fictional projects, machines (`RISA_MACHINE_NAME`) and accounts; a test that commits under a temp HOME sets fictional `GIT_AUTHOR_*`/`GIT_COMMITTER_*`.

## How to run this plan

- **Waves:** 1 (slice 1, the queue and its view; slice 2, the rotation gates away from home: they share no file), 2 (slice 3, the reopen away from home), 3 (slice 4, placement).
- **Each wave lands something usable:** wave 1 `risa fleet queue` and rotation of claimed lanes on any machine; wave 2 a dead claimed lane reopened on its machine; wave 3 a free machine takes an offer.
- **Care before placement:** no lane is placed (slice 4) before its machine rotates and reopens it (slices 2 and 3).
- **`loops/dispatch.mjs`** is edited by slices 2, 3 and 4, each in its own wave.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `risa ci run unit` on the merged tip for each wave.
- **Other topics:** `private-planning-3` is running and lists `loops/dispatch.mjs`; this row's `after=fleet-placement,private-planning-3` keeps every slice from starting until it is done, so sync from `main` before each slice. `check-plan.mjs` flags that file for slices 2 to 4 (it reads running topics, not the row order); the flags are left on purpose.

## Slice 1: The queue and `risa fleet queue`

Stack: no · Reads: loops/docs/inbox.md, loops/docs/machinery.md · Tests: unit · Blocked by: none · Check: loops/fleet-queue.test.mjs

**User stories:** US 1, 2.

**Build:** PRD _Implementation decisions_, _The queue_.

- `loops/fleet-queue.mjs` (new): a header comment in the fleet modules' style; `fleetQueue({ digests, ranks, claims, now })` (pure): every fresh digest's `offer` (the fleet view's freshness rule, `loops/fleet.mjs`'s stale mark), less topics with a running claim (`claimOf`), each `{ project, topic, at, needs, share, running }` (share: the project's rank row `lanes`, else 1; running: the digest's `lanes.running` topics and the project's running claims, counted once each), ordered by `running / share`, then `at`, then project. `runnableHere(entry, { machine, records, home, gate, laneRoom, tags, published, dispatcher })` (pure) → `{ ok, why }`: refused when `home` (the project's home machine) is this one, this machine's own record lists the project unready (its `why`) or not at all, `published` is false (the plan isn't on origin's trunk in this machine's fetched copy, `publishedPlan`), `dispatcher` says the project's dispatcher here can't act (no live pid in its `.loops/.dispatch.lock`, or paused, draining or limited in its `.loops/.dispatch.json`; `dispatcherHere(main)` (new) reads them), a `needs` tag is missing from `tags`, the load gate is busy, or `laneRoom` is full. `queueNow({ store, env, now })` reads the store's last fetched copy (`digestsNow`, `ranksNow`, `claimsNow`, `machinesNow`).
- `loops/fleet.mjs`: the verb `queue [--json]` in `VERBS` and `USAGE`: each entry in order with its project, topic, age, needs, share and this machine's verdict; an empty queue one line.
- `loops/prd.sh`: the `fleet` help line for `queue`.

**Acceptance criteria:**

- Unit test (new `loops/fleet-queue.test.mjs`): a project further under its share sorts first; equal ratios sort by `at`; a stale digest's offer and a running-claimed topic are left out, a landed claim isn't; a project with no rank row has share 1; a project with a placed lane (a running claim the digest doesn't list) sorts by its true count, and one both list counts once; `runnableHere` gives each refusal its reason (an unpublished plan, a paused or dispatcher-less repo among them) and passes a ready machine with room; a paused repo's offer ranked first leaves the next runnable entry first; `fleet queue` prints fixtures from a temp bare store, `--json` one object per entry, an empty queue its line.

**Blocks:** 3, 4.

## Slice 2: Rotation of a claimed lane away from home

Stack: no · Reads: loops/docs/machinery.md · Tests: unit · Blocked by: none · Check: loops/fleet-away.test.mjs

**User stories:** US 3.

**Build:** PRD _Implementation decisions_, _Care away from home_ (the gates).

- `loops/dispatch-context.mjs` `rotationGate(kind, gates, topic)`: `RotationGates` gains `lanes?: string[]`; a session whose `topic` is in `lanes` is never gated by `project` (the inbox gate is unchanged). `contextDecision` passes the session's topic.
- `loops/dispatch-stuck.mjs` `stuckDecision` and `loops/land-idle.mjs` `landIdleDecide`: pass the session's (or entry's) topic to `rotationGate`.
- `loops/dispatch.mjs`: where the tick builds `gates`, with placement on and `away` (new: true only when the home step read the homes file and it names another machine as the project's home; the home step's catch and an `unknown` home leave it false), `lanes` is this machine's running claims for this project from the claims the tick already read (`claimsRead`, `homeMe`).

**Acceptance criteria:**

- Unit test (new `loops/fleet-away.test.mjs`): `rotationGate` lets a claimed topic's session through and still gates another topic's and the inbox's; `contextDecision`, `stuckDecision` and `landIdleDecide` with `gates.project` set act on a claimed lane's session and gate the rest; through `loops/dispatch-fixture.mjs` with a temp bare store holding another machine's home and this machine's running claim, a claimed lane past its context line is rotated and an unclaimed one is reported `isn't rotated here`; with `RISA_FLEET_PLACEMENT=off`, or a homes file that can't be read, both are gated.

**Blocks:** 3.

## Slice 3: Reopen, ask and resume of a claimed lane away from home

Stack: no · Reads: loops/docs/machinery.md · Tests: unit · Blocked by: 1, 2 · Check: loops/fleet-reopen.test.mjs

**User stories:** US 3, 4.

**Build:** PRD _Implementation decisions_, _Care away from home_ (the reopen).

- `loops/fleet-queue.mjs` (slice 1's): `awayFacts(facts, { lanes })` (pure): the pick's facts with rows, worktrees and sessions reduced to the claimed topics' and nothing startable or plannable (each kept row marked so the pick won't start or plan it), never changing its input.
- `loops/dispatch.mjs`: in the home gate's region, when `away` (slice 2's) is set, placement is on and `lanes` (slice 2's) isn't empty, pick over `awayFacts(pickFacts, { lanes })`; take that choice when its action is `reopen`, or `ask` (the pick's question after `MAX_REOPENS`) whose topic is claimed; a `resume` choice (the resume step's open) whose session's topic is in `lanes` passes the home gate too. Any other action is held by the gate as today. Export whether the tick took such an action, for slice 4.

**Acceptance criteria:**

- Unit test (new `loops/fleet-reopen.test.mjs`): `awayFacts` keeps only claimed rows and their sessions and leaves its input alone; the pick over it never starts or plans; through `loops/dispatch-fixture.mjs`, an away machine with a dead claimed lane reopens it (`open-session.sh` called on its worktree), past the reopen limit files the reopen ask, with a claimed lane stopped on a usage limit resumes it after the reset, with a dead or limited unclaimed session reopens and resumes nothing, and with a startable row starts nothing; off, nothing reopens.

**Blocks:** 4.

## Slice 4: Placement

Stack: no · Reads: loops/docs/machinery.md, loops/docs/inbox.md · Tests: unit · Blocked by: 3 · Check: loops/dispatch-place.test.mjs

**User stories:** US 5, 6, 7.

**Build:** PRD _Implementation decisions_, _Placement_.

- `loops/fleet-queue.mjs`: `placeTick({ project, queue, here, claim, fastForward, ready, start, drop, now })` (pure, effects injected; `here` the `runnableHere` facts): the first runnable entry; another project's: nothing; this project's: `claim` (refused: one line naming the holder), then `onTrunk`, `fastForward`, `ready`, `start`, a failure after the claim calling `drop` and naming the step. Returns `{ placed, lines }`.
- `loops/dispatch.mjs`: with placement on, `away` (slice 2's), not paused, draining or limited, after the claims step, and only when the tick took no reopen, ask or resume of a claimed lane (slice 3): `placeTick` over `queueNow`, with `claim` through `claimIn` (the start's account from `startAccountOf`), `onTrunk` from live probes (the main checkout clean and on the trunk branch, as `loops/ready.mjs` checks), `fastForward` the trunk only (`git merge --ff-only` from origin's trunk, run only past `onTrunk`), `ready` through `readinessOf({ fetch: false })`, `drop` through `dropIn`; a placed topic becomes the tick's `start` choice past the home gate for this tick only, and the lane step's `claimed`. A failed start in the start case drops the claim. Dry run: `fleet: would place …`, no store write.

**Acceptance criteria:**

- Unit test (new `loops/dispatch-place.test.mjs`): `placeTick` claims and starts the first runnable entry, does nothing for another project's, does nothing past a refused claim, and drops on a checkout off the trunk or dirty (no fast-forward run), a failed fast-forward, an unready project or a failed start; through `loops/dispatch-fixture.mjs` with a temp bare store holding another machine's home and its offer, the away machine claims, makes the worktree and opens `prd-<topic>` on the headroom account; with the main checkout on another branch nothing moves and the claim is dropped; a tick that reopens a claimed lane places nothing; paused, limited, a busy load gate, a homes file that can't be read or `RISA_FLEET_PLACEMENT=off` places nothing; `--dry-run` writes no claim.

**Blocks:** none (`fleet-placement-3` follows).

## Follow-on: fleet-placement-3

Moving a running lane to another machine at rotation (its prd/ and slice branches pushed to origin, the claim moved, the worktree made from origin's branch) and placed planners (a planner on another machine, its plan branch landed through origin). Cut here: a PRD stays small.
