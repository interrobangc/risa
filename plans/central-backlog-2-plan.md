# Plan: central-backlog-2

> Source PRD: [`plans/central-backlog-2-prd.md`](central-backlog-2-prd.md). User-story numbers (US) refer to it. Items RISA-1169, RISA-1170 and RISA-1123. Topic `central-backlog-2`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through, 2026-11-29): start every ready slice, land each green wave, ask only real questions.

**Models:** slices on opus.

**Now:** wave 4 running: synced main (`--force`, d89b237); slice 6 worktree made (central-backlog-2-6), agent spawned on opus 2026-11-29; handed off 98e507d, merged 646662f; CI unit run 46273986000 red: loops/doc.test.mjs, a bare `prd archive` in slice 6's backlog.md trim; fix 8da0fdd merged (abf898c); CI unit run 46274822235 green on 32419c3; slice 6 worktree removed; RISA-1169 and RISA-1123 marked done; PR #115 open; Codex out of credits: landing with `--no-review`. Docs for waves 1-4 folded in by slice 6 (machinery.md, backlog.md). Waves 1 (995543c, PR #112), 2 (9b3d30f, PR #113), 3 (645dae3, PR #114, `--no-review`: Codex out of credits) are in main. Gate: tooling only (prompts, golden, docs): `risa tier`, else `pnpm test`. At the last landing mark RISA-1169 and RISA-1123 done, then `risa rm central-backlog-2`.

**Wave 3 notes for slice 6:** slice 3 skipped the PRD's "the record's end says `idle`" (session.sh doesn't clear a stale field): slice 6 may add it or the docs leave it out (RISA-1169 note). Its `onlyWaits` doesn't count `risa ask --wait` as a wait (holds open: conservative). `loops/dispatch-context.test.mjs` and `loops/dispatch-restart.test.mjs` keep their own module lists, like `dispatch-fixture.mjs`: a new dispatch.mjs import goes in all three.

**Wave 2 notes for later slices:** the dispatcher's sleep lists the own mailbox once a second (listMessages' day-old cleanup runs that often); `tick` returns `mail` (undelivered ids) from every return, untested on its own. The budget block sits inside the ranks overlay's condition; shares come only from the ranks it read (ranks off: shares 0); `digestsNow` added to fleet-budget.mjs.

**For slice 3 (from slice 1's hand-off):** the keep-alive's `reset` (a session past the quick window with deaths > 0) deletes the whole `keepAlive.backlog` entry, `onDemand` mark included, so that session would never be closable; and a live not-standing session with nothing waiting returns the on-demand `none` before the reset check, so its deaths never reset. Slice 3 should keep the mark through the reset. Also: `homes` is null on a checkout with no inbox store, so a store repo ahead of it keeps it standing (conservative). `loops/dispatch-fixture.mjs` copies modules `dispatch.mjs` imports: a new one needs adding there.

| Slice | Wave | State  | Merge into `prd/central-backlog-2` |
| ----- | ---- | ------ | ---------------------------------- |
| 1     | 1    | landed | 03d3d0d                            |
| 4     | 1    | landed | 253a9f1                            |
| 2     | 2    | landed | 7aa4a7a                            |
| 5     | 2    | landed | 626f5a1                            |
| 3     | 3    | landed | e1c71fa, fix 24f84cd               |
| 6     | 4    | merged | 646662f                            |

**Backlog:** RISA-1169 is `done` when slices 1, 2, 3 and 6 have landed; RISA-1170 when slices 4 and 5 have; RISA-1123 at the PRD's landing, with the note the PRD's _Decisions_ table gives (no code: the inbox home and asks through the store already cover it).

## Architectural decisions

- **The reach stays (PRD _Decisions_, the hard condition).** No slice changes a message route, `loops/message.mjs`, `loops/messages.mjs`, `loops/peers.mjs` or Remote Control. Slice 2's wake only reads the mailbox; neither route (a local send, the pickup) is edited. A slice that finds it must do more stops and tells the orchestrator.
- **Lowering only, never stopping.** Nothing here raises a lane cap, starts a topic, or ends a session other than an idle on-demand backlog session. The pick (`loops/dispatch-pick.mjs`) has no diff.
- **Pure cores, thin edges.** `loops/on-demand.mjs` (new) and `loops/fleet-budget.mjs` (new) hold the decisions as pure functions; `loops/dispatch.mjs` gathers facts and acts, one block per slice at the place the slice names.
- **Nothing changes for a single-project machine.** No machine config, or a checkout it doesn't list, is a front door: the keep-alive behaves as today. With `RISA_BACKLOG_ON_DEMAND=off` likewise. A project with no store applies no budget.
- **The store module does every git step** (`backlog/inbox-store.mjs`, `storeFor`), reading the last fetched copy (`fetch: false`) in a tick. `fleet-budget.json` carries `v: 1`; another version, or a file that doesn't parse, applies nothing and says so once.
- **Hermetic tests:** temp bare stores, `RISA_MACHINE_NAME` and a temp `RISA_MACHINE_CONFIG` per fictional machine, fictional accounts, a stub Claude (`RISA_CLAUDE_BIN`); any test that commits under a temp HOME sets fictional `GIT_AUTHOR_*`/`GIT_COMMITTER_*` (Linux git won't guess an identity).

## How to run this plan

- **Waves:** wave 1 runs slices 1 (on-demand opens) and 4 (budget records) at once: they share no file. Wave 2 runs slices 2 (the wake) and 5 (the budget cap): both edit `loops/dispatch.mjs`, slice 2 only `runLoop` and its CLI call, slice 5 only the block after the ranks overlay in `tick`; keep to those. Wave 3 is slice 3 (the idle close). Wave 4 is slice 6 (prompts and docs).
- **Each wave lands something usable:** after wave 1, backlog sessions off the front door open only on a message (within a tick), and budgets can be recorded; after wave 2, a message opens one within seconds and the budget caps lanes; after wave 3 idle ones close; after wave 4 orchestrators reach a closed one and every doc says so.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `risa ci run unit` (Linux) on the merged tip for every wave (the fleet and dispatcher tests have failed on Linux only before).
- **Other topics:** `central-backlog` is done, so `loops/dispatch.mjs` and `loops/fleet*` are clear. `research-store` (running) holds `loops/sample-project/prompt-golden.txt`, `loops/prompts/backlog.sh`, `loops/docs/inbox.md`, `backlog/inbox-store` and `bin/risa`: no slice touches any of them but slice 6, which edits the golden file and so **starts only after `research-store` has landed** (sync first). No slice edits `loops/prompts/backlog.sh`: the fleet block comes from `loops/fleet.mjs`. `fixes-nit` (running, standing) holds `loops/dispatch.mjs` for two refusal strings and the header comment (RISA-1164) and the golden file: slices 1, 2, 3 and 5 keep to their named blocks and sync from `main` first; slice 6 also waits for `fixes-nit`'s current wave to land. `fixes-bug` (running) holds `loops/rotate`: no slice edits it.

## Slice 1: Backlog sessions off the front door open on demand

Stack: no · Reads: loops/home.mjs, loops/machine.mjs, loops/messages.mjs, loops/dispatch-keep-alive.test.mjs · Tests: unit, integration · Blocked by: none · Check: loops/on-demand.test.mjs

**User stories:** US 1, 2 (the open), 7.

**Build:** PRD _Implementation decisions_, _The front door and on-demand opens_.

- `loops/on-demand.mjs` (new):
  - `frontDoor({ main, machineConfig, env })` (pure over a loaded machine config): `{ standing: boolean, why }`. Standing when `RISA_BACKLOG_ON_DEMAND=off`, with no machine config, when the config doesn't list `main`, when `main`'s sessions folder has no `backlog` record yet (a local send can't route to it), or when `main` is the first repo in the machine config's full list (not only those with a store) whose work switch is on (read as home.mjs's `inboxKeeper` reads it, `RISA_WORK_SELF` aside) and whose project's home in the homes file is this machine or unclaimed (the homes facts the tick already has). Else not standing, the why naming the front door's repo.
  - `wakeOf({ undelivered })` (pure): `{ open: boolean, why }` from the mailbox's undelivered count (`1 message waiting`).
- `loops/keep-alive.mjs` `keepAliveDecision`: a new optional fact `onDemand: { standing, why, wake } | undefined` for the backlog kind. Not standing and `wake.open` false: `none` with `on demand: nothing waiting (<why>)`. Not standing and `wake.open`: the same open (or quick-death question) as today, except that `paused` (a pause or a drain) doesn't hold it; `off`, the work switch and `stopped` still do, and the tick passes nothing while usage-limited, with the decision carrying `onDemand: true` and the why `on demand: <wake.why>`. Absent: as today. The inbox kind ignores it.
- `loops/dispatch.mjs` `tick`, the keep-alive block: gather `frontDoor` (the machine config as the dispatcher already loads it) and the undelivered count (messages.mjs's `listMessages` on `ownMailbox(p.main, env)`, those with no delivered mark), pass `onDemand`; on an open whose decision has `onDemand: true`, write it into the keep-alive state entry beside `deaths` and `openedAt`.

**Acceptance criteria:**

- A new `loops/on-demand.test.mjs`:
  - Unit: `frontDoor` against fictional machine configs (none; not listed; no backlog record yet; first work repo; second work repo, with the first's work off and on; the first homed on another fictional machine in a homes file, so the second stands; a first repo with no store; the variable off); `wakeOf` with 0 and 2.
  - Unit: `keepAliveDecision` with `onDemand` standing (opens as today), not standing and empty (`none`, why says on demand), not standing with a message (opens, `onDemand: true`), and the inbox kind untouched.
  - The tick, through `loops/dispatch-fixture.mjs` as `loops/dispatch-keep-alive.test.mjs` does: a second-listed repo with an empty mailbox prints `keep-alive backlog: on demand: nothing waiting` and opens nothing; with one undelivered message it opens the session and its state entry has `onDemand: true`, also while paused and while draining, and not while limited.
- `loops/dispatch-keep-alive.test.mjs` and `loops/keep-alive.test.mjs` pass unchanged.

**Blocked by:** none. **Blocks:** 2, 3, 6.

## Slice 2: A new message wakes the dispatcher

Stack: no · Reads: loops/dispatch-restart.test.mjs, loops/messages.mjs, loops/message.test.mjs · Tests: unit, integration · Blocked by: 1 · Check: loops/dispatch-wake.test.mjs

**User stories:** US 2 (within seconds).

**Build:** PRD _Implementation decisions_, _The wake_.

- `loops/on-demand.mjs` `newMail(seen, undelivered)` (pure): whether any id in `undelivered` is not in `seen`.
- `loops/dispatch.mjs` `runLoop`: a new optional `woken: () => boolean` option. The sleep runs in steps of at most one second and ends early when `woken()` is true. The CLI's call passes one that lists `ownMailbox(main)` (messages.mjs's `listMessages`, the undelivered ones) and calls `newMail` against the ids the last tick saw, which the tick hands back (the keep-alive block already lists them, slice 1). An unreadable mailbox reads as nothing new. No message route is edited.

**Acceptance criteria:**

- A new `loops/dispatch-wake.test.mjs`:
  - Unit: `newMail` (empty, all seen, one new); `runLoop` with an injected `sleep` and `woken`: woken during the second step of a 60-second sleep, the next tick runs after about two steps, not sixty; never woken, it sleeps the whole interval; `once` ignores it.
  - Integration with a temp main checkout: a message written by a local `message` send (the local route, `createMessage` into the target's mailbox) and one written by `loops/message-pickup.mjs` `pickup` from a temp bare store each wake the loop once; a message already seen by the last tick doesn't wake it again.
- `loops/dispatch-restart.test.mjs`, `loops/message.test.mjs` and `loops/message-pickup.test.mjs` pass unchanged, and `loops/message.mjs` and `loops/message-pickup.mjs` have no diff.

**Blocked by:** 1. **Blocks:** 6.

## Slice 3: Idle on-demand sessions close

Stack: no · Reads: loops/bye.mjs, loops/dispatch-stuck.mjs, loops/heartbeat.mjs, loops/end-session.sh · Tests: unit, integration · Blocked by: 1, 2 · Check: loops/dispatch-keep-alive.test.mjs

**User stories:** US 3, 4, 5.

**Build:** PRD _Implementation decisions_, _The idle close_.

- `loops/on-demand.mjs` `idleDecision(facts)` (pure): facts `{ entry, record, standing, heartbeat, busy, undelivered, dirty, openAsks, now, idleMin }`. `close` only when the keep-alive entry has `onDemand: true`, the checkout isn't standing, the record is live, under the name `backlog` (never `backlog - <name>`), started within keep-alive.mjs's `START_GRACE_MS` after the entry's `openedAt` (else it is another session, such as one the user opened by hand after the on-demand one ended), not rotating, its last turn ended at least `idleMin` minutes ago (`RISA_BACKLOG_IDLE_MIN`, default 30) with no call running, `busy` false (no command but a wait under its claude: dispatch-stuck.mjs's `busyUnder`), nothing undelivered, no uncommitted backlog file, and no open question it filed. Else `none` with the first reason that held it.
- `loops/dispatch.mjs` `tick`, right after the keep-alive's open loop, not while limited or draining: gather those facts (the heartbeat with heartbeat.mjs's `readHeartbeats`; `dirty` and `openAsks` as `loops/bye.mjs` `gather` reads them for a backlog role: export the helpers it uses rather than copy them); when the keep-alive finds the marked session gone (no live record and no process) and opens nothing, drop the `onDemand` mark; on `close`, run the end command for `backlog` (end-session.sh, as the stuck watch's close does), delete the kind's keep-alive entry, and print `keep-alive backlog: closed (idle <n> min)`. A dry run prints the decision and ends nothing.

**Acceptance criteria:**

- In `loops/dispatch-keep-alive.test.mjs`, a new `describe("the idle close")`:
  - Unit `idleDecision`: closes when everything holds; each condition alone keeps it open (standing, no `onDemand`, a named session, a record started before `openedAt` or past the grace, rotating, 29 minutes, a running call, a busy command, an undelivered message, a dirty backlog file, an open question), its why naming that condition.
  - The tick, through the fixture with a stub end command: an idle on-demand session is ended once and its entry cleared, so the next tick with a message opens it again with `deaths: 0`; a front door's idle session and a session opened by hand are never ended, nor one opened by hand after an on-demand session ended (its mark dropped, or its start outside the grace); a dry run ends nothing.
- `loops/bye.test.mjs` passes unchanged.

**Blocked by:** 1, 2. **Blocks:** 6.

## Slice 4: Account budgets recorded

Stack: no · Reads: loops/fleet-records.mjs, loops/fleet.mjs, loops/fleet-records.test.mjs, loops/fleet-prompt.test.mjs · Tests: unit, integration · Blocked by: none · Check: loops/fleet-budget.test.mjs

**User stories:** US 8, 9 (the record), 11.

**Build:** PRD _Implementation decisions_, _The budget_ (its first two bullets).

- `loops/fleet-budget.mjs` (new): `BUDGET_FILE` (`fleet-budget.json`), `parseBudgets`, `renderBudgets`, `setBudget(budgets, { account, lanes, why, source, by, at }, { accounts })` (one per account, a set keeps its id, `lanes` 1 to `MAX_LANES` from `loops/fleet-records.mjs`, refused for an account no digest names or a model source replacing a `user` row) and `dropBudget` (the same rule). Errors are `loops/fleet-records.mjs` `FleetError`.
- `loops/fleet.mjs`: a `budget` verb in `VERBS` and its `USAGE` lines (list; `<account> <lanes> --why … --source …`; `<account> --drop`), one store write each, as `rank` does; the view gains a budget line per account (its lanes, each project's share and running lanes from the digests) and lists model-set budgets under **Decided for you** (`decidedForYou`'s caller). `promptLines`: the "Yours to decide" line's "the lane split within an account" becomes setting a budget and shares (`fleet budget`, `fleet rank <project> --lanes`), never a hand-set cap per project.

**Acceptance criteria:**

- A new `loops/fleet-budget.test.mjs`:
  - Unit: the codec (round trip, `v: 2` and bad JSON refused with the file named), set (new, replace keeps id), drop, a model replacing or dropping a `user` budget refused, an unknown account refused, lanes 0 and 20 refused.
  - The command against a temp bare store with two fictional machines' digests on one account: set, list (shares and running shown), drop; `risa fleet` shows the budget line and a model-set one under **Decided for you**.
- `loops/fleet-records.test.mjs` and `loops/fleet-prompt.test.mjs` pass (the latter updated only for the changed line).

**Blocked by:** none. **Blocks:** 5.

## Slice 5: Dispatchers keep an account within its budget

Stack: no · Reads: loops/fleet-overlay.mjs, loops/fleet-digest.mjs, loops/dispatch-pick.mjs · Tests: unit, integration · Blocked by: 4 · Check: loops/fleet-overlay.test.mjs

**User stories:** US 9 (the share), 10.

**Build:** PRD _Implementation decisions_, _The budget_ (its last bullet) and the _Decisions_ table's share and digest rows.

- `loops/fleet-budget.mjs`:
  - `applyBudget(facts, { project, account, budgets, digests, ranks, now })` (pure): with no budget for `account`, the facts unchanged. Else others = the digests of other projects whose `account` matches and whose `at` is under 60 minutes old (older ones left out, a note each); reserved = Σ max(their running count, their project row's `lanes` share, else 0); the cap becomes `max(own running, min(cap, budget − reserved))`; one note per effect (`budget b2 (user) caps risa at 1 lane: personal reserves 3 of 4 elsewhere`). Never raises the cap; never changes rows.
  - `budgetsNow({ store, env })`: from the last fetched copy; null with `RISA_FLEET_BUDGET=off` or no file; a thrown `FleetError` for an unreadable one.
- `loops/dispatch.mjs` `tick`: one block right after the ranks overlay's (inside its `home && holds === true` condition): read `budgetsNow` and the digests (the store's last fetched copy, as `loops/fleet.mjs` `fleetOf` reads them with `fetch: false`), call `applyBudget` on the overlay's facts, pick from the result; on a dry run print each note as `fleet: <note>`; an unreadable file is one `fleet:` line and no change. `loadFleet` adds both functions.

**Acceptance criteria:**

- In `loops/fleet-overlay.test.mjs`, a new `describe("the account budget")`, each case through the real `pick`:
  - Budget 4, another project on the account running 3: a planned row gives `no free slot (1 of 1 running)` with one running here, and the cap is 1 with none running.
  - A share: another project with share 2 running 0 reserves 2; this project's share 2 lets it start 2 under budget 4.
  - Lowering only: a budget above the cap changes nothing; already running more than the budget allows keeps the cap at the running count (nothing stops).
  - A stale digest (61 minutes) is left out with a note; another account's digest doesn't count; `RISA_FLEET_BUDGET=off` and no file change nothing; `v: 2` throws.
  - The tick, in process with stand-ins as the ranks overlay's tick case: a dry run prints the `fleet: budget …` note; an unreadable file prints one line and picks the table's own.
- `loops/dispatch-pick.mjs` has no diff.

**Blocked by:** 4. **Blocks:** 6.

## Slice 6: Orchestrators reach a closed backlog session, and the docs

Stack: no · Reads: loops/prompt-golden.test.mjs, loops/docs/orchestration.md, docs/preferences.md · Tests: integration · Blocked by: 1, 2, 3, 5 · Check: loops/prompt-golden.test.mjs

**User stories:** US 6, 12, and the docs for all.

**Build:** PRD _Implementation decisions_, _The prompts_. Starts only after `research-store` has landed, and `fixes-nit`'s current wave (_How to run this plan_).

- `loops/prompts/orchestrator.sh`, the check-in line: with no `backlog ($project_name)` session in ListAgents, send the choice and recommendation with `$prd_cmd message $project_name "<text>"`, which opens one; its reply comes back as a message.
- `loops/sample-project/prompt-golden.txt`: regenerated for that line only.
- `loops/docs/machinery.md`, _The dispatcher_: the keep-alive line says one backlog session per machine stands (the first work repo), the others open on a message or session request and close idle after 30 minutes (`RISA_BACKLOG_ON_DEMAND=off`, `RISA_BACKLOG_IDLE_MIN`), a delivered message wakes the dispatcher, and the account budget caps lanes after the ranks (`RISA_FLEET_BUDGET=off`). Trim as much as you add.
- `loops/docs/backlog.md`: one sentence in _Deciding what's next_: the backlog session the user talks to is the machine's front door; another project's is opened by messaging it, and lanes across an account are a budget plus shares.

**Acceptance criteria:**

- `loops/prompt-golden.test.mjs` passes with the regenerated golden; its diff is the check-in line alone.
- `pnpm docs:budget` and `pnpm docs:headings` pass.

**Blocked by:** 1, 2, 3, 5. **Blocks:** nothing.
