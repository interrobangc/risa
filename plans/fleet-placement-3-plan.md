# Plan: fleet-placement-3

> Source PRD: [`plans/fleet-placement-3-prd.md`](fleet-placement-3-prd.md). User-story numbers (US) refer to it. Items RISA-1217 (its moving half), RISA-1220, RISA-1194. Topic `fleet-placement-3`.

## Status

**From the user:** none yet.

**Models:** slices on opus (none marked sonnet).

| Slice | Wave | State   | Merge into `prd/fleet-placement-3` |
| ----- | ---- | ------- | ---------------------------------- |
| 1     | 1    | planned | —                                  |
| 2     | 1    | planned | —                                  |
| 3     | 2    | planned | —                                  |
| 4     | 3    | planned | —                                  |
| 5     | 2    | planned | —                                  |
| 6     | 3    | planned | —                                  |

## Architectural decisions

- **The store is where machines meet.** A move, a take and a routed ask are each a compare-and-swap through the store's write, as `claimIn` is; nothing reads another machine's disk. Each new store file has one writer per field: `<project>.<machine>.asks.json` that machine, `<project>.<machine>.answers.json` the home (entries) and that machine (`applied`); `<project>.answers.json` keeps its meaning.
- **Origin carries the branches.** A move pushes `prd/<topic>` and its slice branches (never forced); the taker makes its worktrees from origin's.
- **Nothing is deleted:** the old machine keeps a moved lane's worktrees and records and never runs the lane again; removal is the user's (`risa rm`).
- **A moving claim is still a running claim** (`state: "running"` plus `moving`), so an older release, the home's `applyClaims` and the lane step read it safely.
- **Deep modules, thin wiring.** The decisions live in `loops/fleet-move.mjs` (new) and `loops/fleet-away-asks.mjs` (new), pure and tested there; `loops/dispatch.mjs` only calls them.
- **Off switch:** `RISA_FLEET_PLACEMENT=off` turns off moving and the asks routing along with placement.
- **Hermetic tests:** temporary bare stores and origins, fictional projects, machines (`RISA_MACHINE_NAME`) and accounts; a test that commits under a temp HOME sets fictional `GIT_AUTHOR_*`/`GIT_COMMITTER_*`.

## How to run this plan

- **Waves:** 1 (slice 1, the resume fix; slice 2, the moving claim and worktrees from origin), 2 (slice 3, moving in; slice 5, asks published and copied home), 3 (slice 4, moving out; slice 6, answers back).
- **Each wave lands something usable:** wave 1 the RISA-1220 fix; wave 2 a placed lane's questions in the home's queue, and a taker for moving lanes (idle until wave 3: nothing marks a claim moving yet); wave 3 lanes move at rotation and answers reach placed lanes.
- **The taker before the hand-over:** no machine hands a lane over (slice 4) before every machine can take one (slice 3).
- **`loops/dispatch.mjs`** is edited by slices 1, 3, 4, 5 and 6. Slices sharing a wave edit separate regions: slice 3 the placement step, slice 5 a new step after the claims read and one before the answers step; slice 4 the rotation steps and the pick's session marks, slice 6 beside slice 5's steps. Merge the second of a wave after syncing the first.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `risa ci run unit` on the merged tip for each wave.
- **Other topics:** none running lists these files; `staging-ship` (held) lists `loops/land.sh`, `loops/prd.sh` and `loops/dispatch`: sync from `main` before each slice.

## Slice 1: The resume away from home opens only claimed lanes

Stack: no · Reads: loops/docs/machinery.md · Tests: unit · Blocked by: none · Check: loops/fleet-reopen.test.mjs

**User stories:** US 1.

**Build:** PRD _Implementation decisions_, _The resume away from home (RISA-1220)_.

- `loops/dispatch.mjs` `tick`: call `resumePrep` after the home step and the claims read (where `lanes` is known) and before the pick facts' sessions are marked; pass it `lanes` when `away` and placement is on, else none.
- `loops/dispatch.mjs` `resumePrep`: with `lanes`, keep only the stall marks and `resume.claimed` entries of `prd-<topic>` and `plan-<topic>` for a claimed topic, and leave the others in the state file untouched (not claimed, cleared or dropped); the sessions passed to `resumeDecision` are those lanes' only.
- `loops/dispatch.mjs` `laneSession`: matches `plan-<topic>` as well as `prd-<topic>`.

**Acceptance criteria:**

- Unit test (`loops/fleet-reopen.test.mjs`, extended): through `loops/dispatch-fixture.mjs` with a temp bare store holding another machine's home and this machine's running claim, an unclaimed session and the claimed lane both stalled on a limit whose reset has passed (the unclaimed one's claim older): the claimed lane is reopened within one tick, and the unclaimed session's stall mark and resume claim are left as they were; at home, both resume one a tick as before; with `RISA_FLEET_PLACEMENT=off` the away machine resumes neither.

**Blocks:** 3, 5.

## Slice 2: The moving claim and worktrees from origin

Stack: no · Reads: loops/docs/inbox.md, loops/docs/machinery.md · Tests: unit · Blocked by: none · Check: loops/fleet-move-claims.test.mjs

**User stories:** US 2, 4.

**Build:** PRD _Implementation decisions_, _Claims for a moving lane_, and _Moving in_ (the worktree command's `--from-origin` only).

- `loops/fleet-claims.mjs`: `moveOut`, `take`, `release`, `stay` (pure, as `renew` and `drop` are: `(claims, args) → { claims, holder }`), and `moveOutIn`, `takeIn`, `releaseIn`, `stayIn` (store wrappers through `writeClaims`); `movingSince(claim)` and `MOVE_WAIT_MS` (10 minutes); the header comment's claim shape gains `moving?: { at, from }`. `renew`, `land`, `drop`, `stale` and `applyClaims` unchanged in behaviour for a moving claim.
- `loops/new.sh`: `--from-origin` for `prd` and `slice`: fetch the branch from origin, make the local branch at origin's tip or fast-forward an existing one to it, refuse (nothing made) when the local branch has commits origin's lacks or origin has no such branch; then the worktree as today.

**Acceptance criteria:**

- Unit test (new `loops/fleet-move-claims.test.mjs`): `moveOut` by the holder sets `moving` and by another machine refuses; `take` of a moving claim sets machine and account and clears `moving`, and of a claim not moving refuses naming the holder; `release` by the holder puts the claim back to moving with the given `from`; `stay` clears `moving` and sets the machine for the machine in `moving.from` only; `applyClaims` and `stale` read a moving claim as running; a store with two takers racing on one moving claim gives it to one; `new.sh prd <topic> --from-origin` in a throwaway repo with a bare origin makes the worktree at origin's tip, fast-forwards a local branch behind it, and refuses a local branch ahead of it and a branch origin lacks.

**Blocks:** 3.

## Slice 3: Moving in

Stack: no · Reads: loops/docs/machinery.md, loops/docs/inbox.md · Tests: unit · Blocked by: 1, 2 · Check: loops/dispatch-move.test.mjs

**User stories:** US 2, 4.

**Build:** PRD _Implementation decisions_, _Moving in_.

- `loops/fleet-queue.mjs`: `fleetQueue` adds each fresh project's moving claims as entries `{ kind: "move", project, topic, at: moving.at, from }` ahead of the offers (now `kind: "start"`), oldest first; `runnableHere` for a move skips the home refusal, checks origin's `prd/<topic>` in the fetched copy instead of `published`, and refuses where this machine has a worktree of the topic; `placeTick` for a move calls `take` in place of `claim`, then the trunk steps, then `open`, and on a failure after the take calls `release` in place of `drop`: the worktrees it made this tick removed (`git worktree remove`, made by this take only), then the claim back to moving with the original `from` kept (`release` in slice 2's claims edits); `formatQueue` shows the kind.
- `loops/dispatch.mjs` `placeStep`: for a move, `take` through `takeIn` (the headroom account); `open` as `new.sh prd <topic> --from-origin`, `new.sh slice <topic> <n> --from-origin` for each `slice/<topic>/<n>` on origin not merged into `prd/<topic>`, the session record, then the reopen's open (`open-session.sh` on the worktree, the orchestrator's resume); `release` through `releaseIn`. The lane step's `claimed` for this tick is the moved topic.

**Acceptance criteria:**

- Unit test (new `loops/dispatch-move.test.mjs`): `fleetQueue` puts a moving claim ahead of every offer and a stale project's not at all; `runnableHere` passes a move on its home and refuses one with no origin branch or with a worktree of the topic here; `placeTick` for a move takes, opens, and on a failed open removes what it made and releases with the original `from`; after such a release the original machine's `moveBack` takes the lane back past the wait; through `loops/dispatch-fixture.mjs` with a temp bare store and origin (the moving claim written by the test through slice 2's `moveOutIn`), a free machine takes another machine's moving lane, runs `new.sh` with `--from-origin` for the lane and its unmerged slice, and opens `prd-<topic>` on its worktree; a take refused (another machine won) does nothing; `fleet queue` lists the move first with its kind; off, nothing is taken.

**Blocks:** 4.

## Slice 4: Moving out at rotation

Stack: no · Reads: loops/docs/machinery.md, loops/docs/orchestrator.md · Tests: unit · Blocked by: 3 · Check: loops/fleet-move.test.mjs

**User stories:** US 2, 3, 4, 5, 7.

**Build:** PRD _Implementation decisions_, _Moving out_.

- `loops/fleet-move.mjs` (new): a header comment in the fleet modules' style; `moveDecision({ gate, placing, store, claim, machine, sessions, journals, asks, plan, dirty })` (pure) → `{ move, why }`: move only with the load gate busy, placement on, an inbox store, this machine's running claim not already moving, no worktree of the lane or its slices dirty, no live `slice-<topic>-*` session, no landing journal for the topic, no open question from `prd-<topic>`, and a store topic's pulled plan saved. `moveBack({ claim, machine, now })` (pure): `stay` once moving past `MOVE_WAIT_MS`, for the machine named in `moving.from` (the holder, or the original machine after a failed take). `keptLane({ claim, machine, worktrees })` (pure): when another machine holds the claim, the lane's worktrees still here. A command line: `out <topic>` (push `prd/<topic>` and each slice branch with a worktree to origin, never forced, then `moveOutIn`; exit 1 naming the step on a refusal).
- `loops/rotate.sh` and `loops/rotate-into.sh`: `--move`: after step 2 ends the old session, run `fleet-move.mjs out <topic>`; on success exit without opening (one line: `moved: offered to the fleet`); on failure open the session as step 3 does, with one line saying why. The header comments say so.
- `loops/dispatch.mjs`: the context, stuck and land-idle rotations of a `prd-` lane ask `moveDecision` (from the tick's gate, claims read, facts and each worktree's `git status`) and pass `--move` on `move`; a session whose claim is moving, or held by another machine, is marked so the pick neither reopens nor rotates it, home or away; each tick `moveBack` (then `stayIn`), and `keptLane` reported once a topic (a report ask naming the taker and `risa rm`). Dry run: `fleet: would move …`, no push or store write.

**Acceptance criteria:**

- Unit test (new `loops/fleet-move.test.mjs`): `moveDecision` refuses each case with its reason (a dirty slice worktree among them) and moves a quiet lane on a busy machine; `moveBack` stays only past the wait; `keptLane` names the kept worktrees only once another machine holds the claim; `fleet-move.mjs out` in a throwaway repo with a bare origin and store pushes the branches and marks the claim, and a rejected push leaves the claim as it was; through `loops/dispatch-fixture.mjs`, a busy machine's context rotation of a quiet claimed lane runs rotate with `--move`, and a free one's or a dirty one's without it; a moving lane's dead session isn't reopened until the wait passes, then it is; on the home, a lane whose claim another machine holds, with its old worktree and dead record kept, is never reopened and is reported once; with `RISA_FLEET_PLACEMENT=off` no rotation moves.

**Blocks:** none.

## Slice 5: A placed lane's asks reach the home's queue

Stack: no · Reads: loops/docs/inbox.md, loops/docs/machinery.md · Tests: unit · Blocked by: 1 · Check: loops/fleet-away-asks.test.mjs

**User stories:** US 6, 7.

**Build:** PRD _Implementation decisions_, _Asks routing_ (published and copied home).

- `loops/fleet-away-asks.mjs` (new): a header comment in the fleet modules' style; the file `<project>.<machine>.asks.json` (`parseAwayAsks`, `renderAwayAsks`); `awayAsksOf(asks, { published })` (pure): every listed ask (until answered, settled, dismissed or archived) whose session is a lane's this machine published before or claims now (`prd-<topic>`, `plan-<topic>`; `published` the topics this machine's file already carries), so a lane's report filed after it landed stays published, each with the digest's ask fields plus `answer`, `answeredAt`, `defaulted`, `doneAt`; `copyPlan({ local, files, machine: here })` (pure): for each other machine's file, the copies to create (`via: { machine, id }`), update (the original's answer or dismissal) and dismiss (dismissed, expired or archived at the original: never because a lane's claim ended). `publishStep` and `copyStep` (store reads and writes injected).
- `loops/asks.mjs`: `via` is a valid field; `settleDue` and `toPush`'s defaulting skip a copy's own default (the original's machine defaults it); a copy is otherwise listed, relayed and pushed as any open question.
- `loops/dispatch.mjs`: away with placement on, `publishStep` after the claims read while it has claimed lanes or published asks still listed (a write only when the asks changed); at home (`holds`), `copyStep` before the answers step.

**Acceptance criteria:**

- Unit test (new `loops/fleet-away-asks.test.mjs`): `awayAsksOf` keeps only claimed lanes' asks; `copyPlan` creates a copy once, updates it with the original's answer, dismisses it when the original is dismissed or archived, and leaves the home's own asks alone; a report filed after its lane landed (the claim gone, another lane still claimed or none) stays published and its copy stays listed; a copy isn't defaulted by `settleDue` past its `defaultAt`; through `loops/dispatch-fixture.mjs` with a temp bare store, a question filed by a claimed lane's session away is published, and the home's tick lists a copy with `via`; with `RISA_FLEET_PLACEMENT=off` nothing is published.

**Blocks:** 6.

## Slice 6: Answers reach the placed lane

Stack: no · Reads: loops/docs/inbox.md · Tests: unit · Blocked by: 5 · Check: loops/fleet-away-answers.test.mjs

**User stories:** US 6.

**Build:** PRD _Implementation decisions_, _Asks routing_ (the way back).

- `loops/fleet-away-asks.mjs` (slice 5's): the file `<project>.<machine>.answers.json` (`parseBack`, `renderBack`: `{ v: 1, answers: [{ id, askedAt, kind, reply, at, applied }] }`); `backPlan({ local })` (pure): copies answered or dismissed by the user at home and not yet sent (`sentAt`; a copy dismissed because its original was is never sent), each an entry for its machine's file; `backStep` writes them (one store write per machine) and marks the copies sent; `applyBackStep` (away): applies its own file's unapplied entries through `answerAsk` and `dismissAsk` (an ask already answered alike, or dismissed for a `done`, is `ok: true`), then marks them `applied` in one write.
- `loops/dispatch.mjs`: at home, `backStep` after `copyStep`; away with claimed lanes and placement on, `applyBackStep`. The shared answers module and file are unchanged.

**Acceptance criteria:**

- Unit test (new `loops/fleet-away-answers.test.mjs`): `backPlan` sends an answered and a dismissed copy once and never the home's own asks; `applyBackStep` applies only its own machine's file and leaves `<project>.answers.json` untouched; a retried entry already applied alike is `ok: true`; through `loops/dispatch-fixture.mjs` with a temp bare store and two fictional machines, an answer to the home's copy reaches the away ask as its answer and the waiting session's `--wait` prints it; with `RISA_FLEET_PLACEMENT=off` the away machine applies nothing.

**Blocks:** none.

## Follow-on: fleet-placement-4

Placed planners: a planner on a machine that isn't its project's home, its plan branch landed through origin (the home's offer naming a planner, the plan branch pushed and landed at home). Cut here: a PRD stays small, and a placed planner's questions need this topic's asks routing first.
