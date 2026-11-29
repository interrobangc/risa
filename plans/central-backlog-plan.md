# Plan: central-backlog

> Source PRD: [`plans/central-backlog-prd.md`](central-backlog-prd.md). User-story numbers (US) refer to it. Item RISA-794. Topic `central-backlog`.

## Status

| Slice | Wave | State   | Merge into `prd/central-backlog` |
| ----- | ---- | ------- | -------------------------------- |
| 1     | 1    | planned | —                                |
| 2     | 2    | planned | —                                |
| 3     | 3    | planned | —                                |
| 4     | 4    | planned | —                                |
| 5     | 4    | planned | —                                |
| 6     | 5    | planned | —                                |

**Backlog:** claim RISA-794 as slice 1 starts; it is `done` when slice 6 lands.

## Architectural decisions

- **The store module does every git step.** New code reads and writes the store only through `backlog/inbox-store.mjs` (`storeFor`'s `read`, `write` and the new listing). Store files are names at the store's root, `.json` only: an `.md` there would be listed as a project's inbox.
- **Three store files:** `<project>.status.json` (the digest, written only by that project's home dispatcher), `fleet-ranks.json` and `fleet-ledger.json` (written only from the door). `<project>` is always `storeNameOf` from `loops/peers.mjs`.
- **Every file carries `v: 1`.** A reader that meets another version, or a file that doesn't parse, reports it and carries on without that file: the fleet view skips the project, the overlay applies nothing.
- **Pure cores, thin edges.** The digest builder, the records codec and the overlay are pure functions. The tick, the CLI and the prompt only gather and call them.
- **The pick is not edited.** The overlay changes the facts handed to `pick` in `loops/dispatch-pick.mjs`; that file stays as it is.
- **No network in a prompt render or a pick.** Both read the store's last fetched copy (`fetch: false`).
- **Nothing changes without a store.** A project with no `inbox` group, or a machine with no store, behaves and renders byte for byte as today.
- **Hermetic tests:** a temp bare repo as the store, `RISA_INBOX_STORE` and `RISA_MACHINE_NAME` per fictional machine, a temp `RISA_MACHINE_CONFIG`; never the real `~/.risa`.

## How to run this plan

- **Waves:** 1 is slice 1, 2 is slice 2, 3 is slice 3, one at a time: each builds on the last one's module. Wave 4 runs slices 4 and 5 at once: slice 4 owns `loops/prompts/backlog.sh` and `loops/fleet.mjs`, slice 5 owns `loops/fleet-overlay.mjs` and the tick, and they share no file and no `Check:`. Wave 5 is slice 6 (the docs).
- **Each wave lands something usable:** after wave 2 `risa fleet` shows every project; after wave 3 the records exist and the front door can keep them by hand; after wave 4 dispatchers apply them.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** the row is `after=self-recovery-3`, because slices 1 and 5 each add one call to `loops/dispatch.mjs`, under that topic's hot prefix `loops/dispatch`. Keep each of those edits to one block at the place the slice names. Slice 2 adds one case to `loops/prd.sh` and one method to `backlog/inbox-store.mjs`; slice 4 adds one block to `loops/prompts/backlog.sh`. No slice touches `bin/risa`, `README.md` or `CHANGELOG.md` (`risa-next-5`'s), and none touches `loops/sample-project/prompt-golden.txt`.

## Slice 1: The digest, written by the home dispatcher

Stack: no · Reads: loops/home.mjs, loops/peers.mjs, loops/usage.mjs, loops/dispatch-watcher.test.mjs · Tests: unit, integration · Blocked by: none · Check: loops/fleet-digest.test.mjs

**User stories:** US 3, 4, 15.

**Build:** PRD _Implementation decisions_, _The digest_.

- `loops/fleet-digest.mjs` (new):
  - `digestOf(input)` (pure): builds the PRD's digest object from `{ project, machine, account, release, now, facts, choice, usage, items, charter }`, where `facts` is the tick's pick facts and `choice` its pick. It applies the caps (ask text 300, item title 100, charter 4,000) and then the 64 KB cut in the PRD's order, naming each cut part in `cut`.
  - `parseDigest(text, file)`: the object, or a thrown error naming the file for bad JSON or an unknown `v`.
  - `statusFileFor(project)`: `<project>.status.json`.
  - `digestDue(state, digest, now)` (pure): `"urgent"`, `"changed"`, `"heartbeat"` or null, by the PRD's three rules, from the hashes and time in `state`.
  - `digestStep({ store, project, state, build, now, dryRun })`: calls `build()` only when a write may be due by time, writes through `store.write`, and returns `{ lines, state }`. A dry run and a store failure each return one line and the state unchanged.
  - `charterOf(main, config)`: the text of `charter.md` in the folder of `config.paths.backlog`, or null.
- `loops/dispatch.mjs` `tick`: a new option `fleet` beside `home` (default: the new module), and one block after the pick. When `holds` is true, it calls `fleet.digestStep` with the project's store, the state's `fleet` entry and a `build` that gathers the account name, the release, the merged usage reading, the open items (`backlog list --json` through the existing `backlog` helper) and the charter. It writes the returned state with `updateState` (not on a dry run) and prints its lines after the home lines. A throw is one `fleet:` line.

**Acceptance criteria:**

- A new `loops/fleet-digest.test.mjs`:
  - Unit: `digestOf` carries each part from fictional facts; done rows are left out; an ask's text and an item's title are capped; a charter over the cap is cut and marked; a digest over 64 KB loses item titles first, keeps the counts and names the cut; `parseDigest` round-trips and refuses bad JSON and `v: 2`.
  - Unit: `digestDue` returns each of its four answers at the PRD's times.
  - Integration, a temp bare store: the first `digestStep` writes the file; a changed ask writes again after a minute and not before; a changed item count waits 5 minutes; nothing changed writes at 30 minutes; a dry run writes nothing and prints one line; an unreachable store returns one line and the old state.
  - The tick, in process as `loops/dispatch-watcher.test.mjs` runs one: with a stand-in `home` that holds the home and a stand-in `fleet`, the step is called once with a `build` that returns the fixture's rows; with the home away it isn't called.
- `loops/dispatch.test.mjs` and `loops/dispatch-home.test.mjs` pass unchanged.

**Blocked by:** nothing. **Blocks:** 2, 5.

## Slice 2: `risa fleet` shows every project

Stack: no · Reads: loops/fleet-digest.mjs, loops/peers.mjs, loops/message.mjs · Tests: integration · Blocked by: 1 · Check: loops/fleet.test.mjs

**User stories:** US 1, 2, 15.

**Build:** PRD _Implementation decisions_, _The fleet view_.

- `backlog/inbox-store.mjs`: a new method on `storeFor`'s object, `names({ fetch })`, returning every file name at the store's tip, sorted, fetching as `files` does. `files` is left as it is.
- `loops/fleet.mjs` (new):
  - `fleetOf({ main, env, fetch })`: finds the store (this checkout's `inbox` repo, else `findStoreRepo`, as the message command's `gather` does), reads every status file through `parseDigest`, and returns `{ projects, problems, outside }`: the digests by name, a line per unreadable file, and the machine config's repos with no inbox store.
  - `formatFleet(fleet, { now, project })`: the PRD's text, with the 45-minute stale mark.
  - The CLI: `--main <m> [--json] [--no-fetch] [<project>]`; exit 1 with one line when there is no store or the named project has no digest, 2 on a usage error.
- `loops/prd.sh`: a `fleet)` case that execs the module with `--main "$main"`, and its help lines under a new _Fleet_ heading after _Messages_.

**Acceptance criteria:**

- A new `loops/fleet.test.mjs`, with a temp bare store and two fictional projects' digests written by `digestStep`:
  - the text names both projects in name order with machine, account, release, age, lanes, usage, rows, the next pick, waiting asks and item counts;
  - `--json` prints both digests;
  - `fleet <project>` adds the charter text and the item list, and an unknown project exits 1;
  - a digest 50 minutes old carries the stale mark;
  - a malformed status file is one problem line and the other project still prints;
  - `--no-fetch` reads the last copy after the remote moved;
  - a machine config repo with no `inbox` group is in the closing line;
  - no store exits 1 with one line.
- `backlog/inbox-store.test.mjs` passes unchanged.

**Blocked by:** 1. **Blocks:** 3.

## Slice 3: Ranks, the ledger and the door

Stack: no · Reads: loops/fleet.mjs, loops/home.mjs, plans/risa-next-3-prd.md · Tests: unit, integration · Blocked by: 2 · Check: loops/fleet-records.test.mjs

**User stories:** US 5, 6, 7, 8, 9, 10.

**Build:** PRD _Implementation decisions_, _The records_.

- `loops/fleet-records.mjs` (new), pure:
  - `RANKS_FILE`, `LEDGER_FILE`; `parseRanks`, `renderRanks`, `parseLedger`, `renderLedger` (an absent file is the empty value; an unknown `v` throws).
  - `setRank(ranks, ledger, row)`, `dropRank(ranks, id, source)`, `ackRanks(ranks, ids, now)`, `ranksFor(ranks, project)`, `closedIn(ranks, digests)`.
  - `addPref(ledger, { text, scope, by, now })`, `dropPref(ledger, id, now)`.
  - `takeDoor(ranks, { project, machine, now })`, `doorIs(ranks, { project, machine })`.
  - Each refusal in the PRD's list throws a `FleetError` with its one line.
- `loops/fleet.mjs`:
  - The CLI's verbs `rank`, `rank drop`, `rank ack`, `ranks`, `prefer`, `prefer drop`, `prefs`, `door` and `door take`, as the PRD spells them. Each write is one `store.write` whose edit runs the codec on the tip's copy. A rank write reads the ledger and the digests first (for the cite and the project and topic checks). `by` is this machine, this checkout's store name and the session's name from the environment the way `loops/message.mjs` `send` reads it.
  - `formatFleet` gains each project's ranks beside its rows (closed ones marked), a **Decided for you** section (model rows with no `seenAt`, newest first, each with its why and the cited entry's text) and a line naming the door.
- `loops/prd.sh`: the new verbs' help lines under _Fleet_.

**Acceptance criteria:**

- A new `loops/fleet-records.test.mjs`:
  - Unit, the codec: both files round-trip; each refusal (lanes on a topic row, order on a project row, an empty row, a `user` row with no cite or a dropped entry's, a model row with no `--cites`, a model write over a `user` row, a model drop of one); `order` shifts the project's other rows; a replaced row keeps its id and loses `seenAt`; `closedIn` marks a row whose topic the digest no longer lists.
  - Integration, a temp bare store, two fictional machines and two digests: `door take` on mac-a, then `prefer`, `rank` and `rank drop` succeed there and are refused on mac-b with a line naming the door; a rank for an unknown project and one for a topic not in the digest are refused; a `user` rank citing the entry stands against an `opus` write and yields to a `user` one; `rank ack` clears a row from **Decided for you**; `ranks --for` and `prefs` list what was written, `--json` too; `risa fleet` shows the ranks, the section and the door.
- `loops/fleet.test.mjs` passes, with its expected text updated only where the new sections add lines.

**Blocked by:** 2. **Blocks:** 4, 5.

## Slice 4: The front-door prompt

Stack: no · Reads: loops/peers.test.mjs, loops/prompt-render.mjs, docs/preferences.md · Tests: integration · Blocked by: 3 · Check: loops/fleet-prompt.test.mjs

**User stories:** US 11, 12, 15.

**Build:** PRD _Implementation decisions_, _The prompts_.

- `loops/fleet.mjs`: a verb `prompt-lines --main <m>` that reads the store's last fetched copy only (`fetch: false`) and prints the block: for the door's checkout, the PRD's front-door rule, as short bullets; for another project with live ranks, the one line; otherwise nothing. Any failure prints nothing and exits 0.
- `loops/prompts/backlog.sh`: **one new block**, after `messages_line` is set and before the final `cat`, that reads `node "$(dirname "$0")/fleet.mjs" prompt-lines --main "$main"` (stderr dropped) into `fleet_line`, and one `$fleet_line` reference in the final text after `$messages_line`, laid out so an empty value adds no line. No existing line changes.
- Keep the rule short: the prompt's budget is its length. It names the commands (`fleet`, `fleet prefs`, `fleet ranks`, `fleet prefer`, `fleet rank … --source opus --cites <id>`), the three HARD triggers as questions for the user, the never list by reference, and that charters are proposed, never written. It says `--source user` is only for a row that cites a ledger entry holding the user's own words: the code can't tell who is speaking, so this rule is what keeps a user row the user's.

**Acceptance criteria:**

- A new `loops/fleet-prompt.test.mjs`, with two `makeRepo` repos (`loops/sample-project/repo.mjs`) in a temp machine config and a temp bare store holding digests, a ledger and ranks:
  - the door's `prompt.sh backlog` carries the front-door rule with each command and the three triggers;
  - the other project's prompt carries one line with its ranks, their whys and the door's project and machine;
  - a project with no ranks, and a store with no door, render with no fleet line;
  - with no store the render is byte-equal to the render before this slice's block (the test renders with the block's command stubbed to print nothing and compares);
  - the render makes no network call: the store's remote is moved away before rendering and the block still prints from the last copy.
- `loops/prompt-golden.test.mjs` passes with `loops/sample-project/prompt-golden.txt` unchanged.

**Blocked by:** 3. **Blocks:** 6.

## Slice 5: Dispatchers apply the ranks

Stack: no · Reads: loops/dispatch-pick.mjs, loops/fleet-records.mjs, loops/dispatch-watcher.test.mjs · Tests: unit, integration · Blocked by: 1, 3 · Check: loops/fleet-overlay.test.mjs

**User stories:** US 13, 14, 15.

**Build:** PRD _Implementation decisions_, _The overlay_.

- `loops/fleet-overlay.mjs` (new):
  - `applyRanks(facts, ranks, project)` (pure): returns `{ facts, notes }` by the PRD's three effects. It copies what it changes and never mutates its input. A held row gets `state: "hold"` and `held: { date, why }` with the why `fleet rank <id> (<source>): <why>`, so the dry run's hold text names the rank. A row whose topic is running (a `running` state, or a `prd/` worktree in the facts) is left alone. Ranks for other projects, and rows whose topic isn't in the facts, are ignored.
  - `ranksNow({ store, env })`: the parsed ranks from the store's last fetched copy; null with `RISA_FLEET_RANKS=off` or no file; a thrown error for an unreadable one.
- `loops/dispatch.mjs` `tick`: one block just before `let choice = pick(facts)`. When `holds` is true, it reads `fleet.ranksNow`, calls `fleet.applyRanks` and picks from the returned facts; the digest step still gets the table's own rows and this pick. On a dry run it prints each note as `fleet: <note>`. The dry run's hold text (the block after the pick that reads each held row's date and reason) reads the overlay's facts, so a rank's hold shows its reason. An unreadable file is one `fleet:` line and the facts unchanged. The slice-1 `fleet` option carries both new functions (the default object gains them).

**Acceptance criteria:**

- A new `loops/fleet-overlay.test.mjs`:
  - Unit, each run through the real `pick` too: an `order` rank makes the second planned row start first; a topic `hold` passes that row over with the rank named in its reason and the next row starts; a project `hold` starts and plans nothing new while a running topic stays `running`; `lanes: 1` with one topic running gives `no free slot (1 of 1 running)`; `lanes` above the dispatcher's cap changes nothing; a closed rank and another project's rank change nothing; the input facts are unchanged after the call.
  - `ranksNow`: off by the variable, null with no file, a throw on `v: 2`.
  - The tick, in process with stand-ins as slice 1's case: with the home held and a hold rank, a dry run prints the `fleet:` note and picks the next row; with the home away, and with an unreadable file, the pick is the table's own (and the unreadable case prints one line).
- `loops/dispatch-pick.test.mjs` passes unchanged, and `loops/dispatch-pick.mjs` has no diff.

**Blocked by:** 1, 3. **Blocks:** 6.

## Slice 6: The docs

Stack: no · Reads: plans/central-backlog-prd.md · Tests: none · Blocked by: 4, 5 · Check: none (Markdown: `pnpm format:check`, `pnpm docs:budget`, `pnpm docs:headings`)

**User stories:** US 1, 4, 10, 13.

**Build:** the PRD's _Solution_ and _Notes_ are the source.

- `loops/docs/backlog.md`, _Deciding what's next_: two or three sentences on the front door. Say that one project's backlog session holds the door (`{{prd}} fleet door`), that it reads every project from `{{prd}} fleet`, that it records the user's words (`fleet prefer`) and its decisions (`fleet rank`), and that every other backlog session sees its project's ranks in its prompt.
- `loops/docs/machinery.md`, _The dispatcher_: one bullet. The home dispatcher writes the project's digest to the store at the PRD's rate and applies the project's ranks before the pick (order, holds, a lower lane cap; `RISA_FLEET_RANKS=off`; an unreadable file applies nothing).
- `loops/docs/inbox.md`: where it lists the store's files, add the three new ones and who writes each, and the charter's place (beside the backlog file, the user's).
- Trim as much as you add, to stay in the docs budget. The project's top-level readme is left alone: it is `risa-next-5`'s hot file, and `risa fleet`'s help text covers the commands.

**Acceptance criteria:**

- `pnpm format:check`, `pnpm docs:budget` and `pnpm docs:headings` pass.
- Each of the three files names `fleet` and the PRD's _Notes_ steps to start using it are in `loops/docs/backlog.md`.

**Blocked by:** 4, 5. **Blocks:** nothing.
