# Plan: fleet-placement

> Source PRD: [`plans/fleet-placement-prd.md`](fleet-placement-prd.md). User-story numbers (US) refer to it. Item RISA-1194. Topic `fleet-placement`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (run-through start, 2026-11-29): start every ready slice, land each green wave, ask only real questions.

**Models:** slices on opus (none marked sonnet).

| Slice | Wave | State   | Merge into `prd/fleet-placement` |
| ----- | ---- | ------- | -------------------------------- |
| 1     | 1    | landed  | 74575ea0, fix 43412f76, b4fd8726 |
| 2     | 2    | landed  | dc6f59f8                         |
| 3     | 3    | landed  | 54d588e5                         |
| 4     | 3    | landed  | a3e3e1df                         |
| 5     | 4    | landed  | 484ce5c0                         |
| 6     | 5    | started |                                  |

**Wave 1:** landed in main through PR #144 (2026-11-29, `--no-review`: Codex out of credits), report a241. Readiness is `risa fleet ready` (`loops/ready.mjs`, verb in `loops/fleet.mjs`); `risa ready` stays the land report (decided, ask a234, skeptic s77). Slice 1 worktree removed.

**Wave 2:** landed in main through PR #147 as b14b06ab (2026-11-29, `--no-review`: Codex out of credits; CI unit run 46309150936 green), report a246. Slice 2 worktree removed. Docs folded: machinery (the fleet bullet), inbox (the fleet's files).

**Wave 3:** landed in main through PR #150 as 64e85d57 (2026-11-29, `--no-review`: Codex out of credits; CI unit run 46311719543 green), to-test 2026-11-29-1631. Slice 3 and 4 worktrees removed. Docs folded: inbox (`fleet-claims.json`), machinery (fleet verbs, a start's account).

**Wave 4:** landed in main through PR #152 as 82862e5 (2026-11-29, `--no-review`: Codex out of credits; CI unit run 46313394807 green), report a254, to-test 2026-11-29-1648. Slice 5 worktree removed. Docs folded: machinery (a start's account: a dry one moves), by the slice.

**Wave 5:** (2026-11-29) backlog ingested (nothing new), synced (up to date), slice 6 worktree made (`.loops/fleet-placement-6`) and agent spawned on opus; watch running.

Slice 6 handed off (4ecdb66f, check passed) and merged as 89a8ffc4.

CI unit run 46315031757 green on 74fd9295; slice 6 worktree removed; sync not needed; PR #155 open; Codex out of credits (no review). Docs folded: machinery (the fleet bullet: claims, offers, lane claims).

Synced main (7c88594b, machinery doc conflict resolved), CI unit run 46316111535 green; landed in main through PR #155 as 829f9b8b (`--no-review`: Codex out of credits), to-test 2026-11-29-1715. **The PRD is done**; next is `fleet-placement-2`. Then the last landing and `risa rm fleet-placement`. Facts for it: `laneAccountsTick(p, …)` in `loops/dispatch.mjs` runs each tick after the machine-record step, before the pickup (put `laneStep` near it); it writes only this repo's own session records. `accountFactsOf` (private) gathers readings, drains, lanes per account, fleet records and this repo's live managed lanes. From slice 3: a refused `claimTopic` returns the same `claims` object; `applyClaims` takes no `now`.

**Backlog:** RISA-1194 stays `in-progress` after this topic: `fleet-placement-2` carries placement away from home, moving a lane at rotation and placed planners.

## Architectural decisions

- **The store is where machines meet.** Every new file is an inbox-store file written by the store module's `write` (a pure edit on the tip's copy, rebuilt on a moved tip, pushed without force): `<machine>.machine.json`, `fleet-claims.json`. Readers use the last fetched copy (`fetch: false`) in the tick.
- **The pick doesn't change.** `loops/dispatch-pick.mjs` is `fixes-tooling`'s hot file: claims change the pick's facts (as `applyRanks` and `applyBudget` do) and offers read its choice.
- **Deep modules, thin wiring.** Each slice puts its logic in one module with injected effects and tests it there; `loops/dispatch.mjs` only calls it in the tick.
- **Off switch:** `RISA_FLEET_PLACEMENT=off` turns off offers, claims, placement and the per-lane account (the records and `risa fleet ready` still work); with it off, the tick is today's.
- **Hermetic tests:** temporary bare stores, fictional projects, machines (`RISA_MACHINE_NAME`) and accounts; a test that commits under a temp HOME sets fictional `GIT_AUTHOR_*`/`GIT_COMMITTER_*`.

## How to run this plan

- **Waves:** 1 (slice 1, readiness), 2 (slice 2, the machine record), 3 (slices 3, the claims, and 4, the account at start: they share no file), 4 (slice 5, the lane's account follows the swap), 5 (slice 6, the home side).
- **Each wave lands something usable:** wave 1 `risa fleet ready`; wave 2 each machine's record in the store; wave 3 `risa fleet machines`/`claims` and every start on the account with the most headroom; wave 4 a lane moves off a dry account at its rotation; wave 5 the home claims its starts and offers what it can't run (another machine takes the offers in `fleet-placement-2`).
- **`loops/dispatch.mjs`** is edited by slices 2, 4, 5 and 6, each in its own wave (slice 3 shares wave 3 with 4 and doesn't touch it).
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `risa ci run unit` on the merged tip for each wave.
- **Other topics:** `asks-relay` is running and lists `loops/dispatch.mjs`, `loops/context.mjs`, `loops/host.mjs` and `loops/prd.sh`, which slices 1 to 6 edit; this row's `after=asks-relay` keeps every slice from starting until it is done, so sync from `main` before each slice. `check-plan.mjs` flags those files (it reads running topics, not the row order); the flags are left on purpose. No slice touches `fixes-tooling`'s or `ci-churn`'s hot files.

## Slice 1: Readiness per project

Stack: no · Reads: loops/docs/machinery.md, loops/docs/project-config.md · Tests: unit · Blocked by: none · Check: loops/ready.test.mjs

**User stories:** US 2.

**Build:** PRD _Implementation decisions_, _Readiness_.

- `loops/ready.mjs` (new): `readinessOf({ main, env, probes })` → `{ project, ready, why: string[] }`, every failing check a line (checkout missing, not a git repo, config doesn't load, work switch off with its `why`, pinned release not installed, trunk dirty, not on the trunk branch, ahead of or behind origin by N). `probes` (git status, rev-list counts, release folder exists) default to real ones; `fetch` (default true) fetches origin's trunk first, best effort. `readyAll({ env })` runs it over `loadMachineConfig`'s repos. The CLI: `node ready.mjs [<project>] [--json] [--no-fetch]`, exit 1 when any is unready.
- `loops/prd.sh`: the `ready)` case and its help line.

**Acceptance criteria:**

- Unit test (`loops/ready.test.mjs`): a ready fixture repo with a clean trunk equal to a temp bare origin reads ready; each failing check alone reads unready with its line; ahead and behind name their counts; `--json` prints one object per repo; exit 1 on any unready.

**Blocks:** 2.

## Slice 2: The machine record

Stack: no · Reads: loops/docs/machinery.md, loops/docs/inbox.md · Tests: unit · Blocked by: 1 · Check: loops/fleet-machine.test.mjs

**User stories:** US 1.

**Build:** PRD _Implementation decisions_, _The machine record_.

- `loops/machine.mjs`: optional new `lanes` (a whole number, 1 to 12) and `tags` (a list of `[a-z0-9-]+`, no repeats) in `machineProblems`, the header comment, and `laneCapOf(machine)` (null when unset: no machine-wide cap) and `tagsOf(machine)`.
- `loops/fleet-machine.mjs` (new): `machineFileFor(name)`; `machineRecordOf({ machine, now, load, lanes, accounts, tags, projects })` (pure); `parseMachineRecord(text, file)` (refuses another `v`, naming the file); `machineDue(state, record, now)` (the digest's rules: changed and 5 minutes, else 30); `machineStep({ store, machine, state, build, now, dryRun })` as the digest's `digestStep` is; `machinesNow({ store, now })` (last fetched copy, a record over 60 minutes old left out); `runningLanes(machine)` (managed `prd` session records with a live pid over every configured repo's `.loops/.sessions`).
- `loops/dispatch.mjs`: the inbox keeper's dispatcher (`inboxKeeper`) runs `machineStep` each tick beside the digest, building from `readLoadGate`, `laneCapOf`, `runningLanes`, each account's merged reading (`accountsNow`), `tagsOf` and `readyAll({ fetch: false })`; its state under `machine` in the dispatcher's state file.

**Acceptance criteria:**

- Unit test (new `loops/fleet-machine.test.mjs`): machine.json with `lanes` and `tags` loads, bad values are refused one line each; a record builds from fictional facts; due fires on change after 5 minutes and on the 30-minute heartbeat; `machineStep` writes to a temp bare store and a second step with nothing changed writes nothing; `machinesNow` drops a 61-minute-old record; `runningLanes` counts only live managed `prd` records.

**Blocks:** 3, 4.

## Slice 3: The claims and the fleet views

Stack: no · Reads: loops/docs/inbox.md · Tests: unit · Blocked by: 2 · Check: loops/fleet-claims.test.mjs

**User stories:** US 4, 8.

**Build:** PRD _Implementation decisions_, _The claims_.

- `loops/fleet-claims.mjs` (new): `CLAIMS_FILE`, `parseClaims`, `renderClaims`; the pure edits `claimTopic`, `renew`, `land`, `drop` (each `(claims, args) → { claims, holder }`, never changing its input); `stale(claim, now)` (running, 20 minutes unrenewed); `applyClaims(facts, claims, { project, machine })` (pure, a note per effect); the store wrappers `claimIn(store, …)`, `renewIn`, `landIn`, `dropIn`, each one `store.write`; `claimsNow({ store })` (last fetched copy).
- `loops/fleet.mjs`: verbs, new `machines` (each record: load, lanes, accounts' percents, tags, unready projects with their reasons, a stale one marked) and `claims [drop <project>/<topic>]` (each claim, stale ones marked); `USAGE` lines.
- `loops/prd.sh`: the `fleet` help lines for the two verbs.

**Acceptance criteria:**

- Unit test (new `loops/fleet-claims.test.mjs`): each edit's cases (claim an unclaimed topic, refuse a held one naming the holder, replace a landed one, renew and land by the holder only, drop by anyone); `stale` at 19 and 21 minutes; `applyClaims` turns another machine's claim into a running row and a landed claim into a done row on a non-standing row and ignore it on a standing one, leaving this machine's own alone; a standing topic whose claim landed claims again; two writers racing `claimIn` on a temp bare store, one holds; `fleet machines` and `fleet claims` print the fixtures; `fleet claims drop` removes one.

**Blocks:** 6.

## Slice 4: Each start on the account with the most headroom

Stack: no · Reads: loops/docs/machinery.md · Tests: unit · Blocked by: 2 · Check: loops/account-headroom.test.mjs

**User stories:** US 5.

**Build:** PRD _Implementation decisions_, _Starts_ (the account).

- `loops/account.mjs`: `headroomAccount({ accounts, readings, fleet, budgets, lanesByAccount, drains, now })` (pure): among the machine's accounts, drop those stalled, at or over their drain line, or at their fleet budget's lanes; of the rest, the lowest of each one's highest window percent, a reading from any machine's record (`fleet`, by account name) counting when newer than the local one; unknown after known; ties to the machine config's order. Returns `{ account, why }` or null (no accounts).
- `loops/host.mjs` `claudeChoiceFor`: takes an optional `session` name; when that session's record has an `account` the machine config lists, its folder comes after `RISA_CLAUDE_CONFIG_DIR` and a repo's own pin, before the current account. The `claude-session` CLI takes the name as an optional third argument.
- `loops/session.sh`: passes the session's name to `host.mjs claude-session`.
- `loops/dispatch.mjs`: the `start` case picks with `headroomAccount` and writes `account` (and `accountAt`) into the session record it writes; the start's line names the account and why. With `RISA_FLEET_PLACEMENT=off` or no pick, no `account` (today's choice).

**Acceptance criteria:**

- Unit test (new `loops/account-headroom.test.mjs`): the lower account wins; a stalled, drained or budget-full account is passed over; a newer reading from another machine's record outweighs an older local one; unknown sorts after known; no accounts gives null; `claudeChoiceFor` with a session whose record names an account opens on it, a pin and `RISA_CLAUDE_CONFIG_DIR` still win, and an unlisted account name falls back to the current one.

**Blocks:** 5, 6.

## Slice 5: The lane's account follows the swap

Stack: no · Reads: loops/docs/machinery.md · Tests: unit · Blocked by: 4 · Check: loops/lane-account.test.mjs

**User stories:** US 6.

**Build:** PRD _Implementation decisions_, _The lane's account_.

- `loops/account.mjs`: `laneAccountStep({ lanes, accounts, readings, fleet, budgets, drains, swapLine, now })` (pure): for each live managed lane with a record `account` at or over the swap line, or stalled, the `headroomAccount` pick among the others; none when no usable other. Returns the record changes and one line each.
- `loops/context.mjs` `swapNotice`: when the session's record has an `account`, the account it would open on now is that one (not the machine's current); it tells the session once per `accountAt` how to hand off (`handOffLine`), as it tells one per swap today.
- `loops/dispatch.mjs`: each tick (placement on) runs `laneAccountStep` over the live managed lane records and writes each change (`account`, `accountAt`).

**Acceptance criteria:**

- Unit test (new `loops/lane-account.test.mjs`): a lane under the swap line keeps its account; one over it, or stalled, moves to the best other; none moves with no usable other; `swapNotice` with a record account compares against it and tells once per `accountAt`; a session with no record account is told as today.

**Blocks:** 6.

## Slice 6: The home claims and offers

Stack: no · Reads: loops/docs/machinery.md, loops/docs/inbox.md · Tests: unit · Blocked by: 3, 5 · Check: loops/fleet-home.test.mjs

**User stories:** US 3, 4, 7, 8.

**Build:** PRD _Implementation decisions_, _Offers and the queue_ (the offer), _Starts_, _A placed lane's end_.

- `loops/fleet-claims.mjs` (new in slice 3): `homeStep({ choice, offered, gate, laneRoom, published, claim, now })` (pure, `claim` injected): a start the home can run claims first (a topic it offered needs the claim; one it never offered starts when the store can't be reached); a start it can't run (load gate busy, or a set lane cap full) becomes the offer when `published` (its plan file on origin's trunk), its `at` kept while the topic stays the same. `laneStep({ lanes, claims, machine, renew, land, drop, merged, now })`: renews each live lane's claim due for it (5 minutes); for each gone lane, `land` when `merged` (its prd/ branch in origin's trunk), else `drop`; a landed claim is dropped once the home's row reads done.
- `loops/fleet-digest.mjs`: `digestOf` takes `offer` (`{ topic, at, needs }` or null; `needs` `["stack"]` when the plan has a `Stack: yes` slice) and writes it; the offer is an urgent part in `digestHashes`.
- `loops/dispatch.mjs`: at home, the new `applyClaims` on the pick's facts after the budget; `homeStep` before the `start` case (a refused claim skips the start, naming the holder); `laneStep` each tick; the offer into the digest; the offer's `at` in the dispatcher's state.

**Acceptance criteria:**

- Unit test (new `loops/fleet-home.test.mjs`): a free home claims and starts; a busy home offers and starts nothing, keeping `at` across ticks; an unpublished plan is never offered; an offered topic another machine claimed reads as running and isn't started; a landed claim reads as done until the row does, and a standing row ignores it; an unreachable store starts a never-offered topic and refuses an offered one; `laneStep` renews at 5 minutes, lands a gone lane whose branch is merged and drops one whose branch isn't; the digest carries the offer and a changed offer is urgent.

**Blocks:** none (`fleet-placement-2` follows).

## Follow-on: fleet-placement-2

Placement away from home, cut here on the user's word (ask a207): `loops/fleet-queue.mjs` `fleetQueue` and `placeTick` (PRD _Offers and the queue_), and lifting the home gate (reopen, rotation, the stuck watch, the land-idle backstop) for the lanes a machine holds a running claim for, tested through `loops/dispatch-fixture.mjs`. Then moving a running lane to another machine at rotation (its prd/ and slice branches pushed to origin, the claim moved) and placed planners.
