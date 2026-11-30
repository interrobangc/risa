# Plan: central-backlog

> Source PRD: [`plans/central-backlog-prd.md`](central-backlog-prd.md). User-story numbers (US) refer to it. Items RISA-794 and RISA-1159. Topic `central-backlog`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through; land each green wave, ask only real questions).

| Slice | Wave | State  | Merge into `prd/central-backlog` |
| ----- | ---- | ------ | -------------------------------- |
| 1     | 1    | landed | 3eac23d                          |
| 2     | 2    | landed | 01df32c                          |
| 3     | 3    | landed | 77f6fd1                          |
| 4     | 4    | landed | c0c3c72                          |
| 5     | 5    | landed | a7a61af, fix 920c865             |
| 6     | 6    | merged | 9e9e170                          |
| 7     | 6    | merged | 2653e6f                          |

**Wave 1 (2026-11-29):** slice 1 worktree `.loops/central-backlog-1` on `slice/central-backlog/1`, agent spawned on opus (plan's Model). Handed off c447d58 (quick check passed), merged 3eac23d. Tier none (tooling only): `pnpm test` green on the merged tip (3171 tests); sync: up to date. **Landed** in main through PR #82 (`--no-review`: Codex out of credits), tier none; report a147; worktree removed.

**Wave 2 (2026-11-29, new session):** ingest found nothing new; sync: no merge needed. Slice 2 started: worktree `.loops/central-backlog-2`, agent spawned on opus; watch running. Handed off 491c5d9 (quick check passed), merged 77f6fd1. Tier none: `pnpm test` on the merged tip: two loaded runs each had one unrelated flake (recover-down-stuck, then land-unsynced; RISA-1175), both files green alone; sync: no merge needed. PR #89 opened; Codex out of credits (exit 4), landing `--no-review`. Docs at landing: none folded this wave, the plan puts the fleet docs in slices 6 and 7. **Landed** in main through PR #89 (`--no-review`: Codex out of credits), tier none, on an unsynced tip (main's 7 commits shared no file); report filed; worktree removed.

**Next (wave 4):** slice 4 (asks through the store), blocked by 3 only: ready. Start it at the next session (sync first). Slice 3's notes: `writeBrief` also takes `main` and returns `ok`; `briefPrompt` takes `outside` and `problems` (not in the basis); an unparseable stored brief is written over; `RANKS_FILE`/`LEDGER_FILE` exported from `loops/fleet-brief.mjs`, already hashed into the basis. Handed off d49ee72 (quick check passed), merged 01df32c. Tier none; sync: no merge needed. `pnpm test` on the merged tip: first run 12 failed (load, another PRD's checks), rerun green (3182). **Landed** in main as 0b367fd through PR #84 (`--no-review`: Codex out of credits), tier none, on an unsynced tip (main's 2 commits shared no file); report a148; worktree removed.

**Wave 3 (2026-11-29, new session):** ingest found nothing new; sync: no merge needed. Slice 3 started: worktree `.loops/central-backlog-3`, agent spawned on opus; watch running. Slice 2's notes for later slices: add a verb as a `VERBS` entry plus its `USAGE` lines; a first argument that isn't a verb is a project name; `--json` sends problems to stderr; the store lookup in `fleet.mjs` copies `message.mjs`'s (`storeRepoFor` isn't exported). Slice 1 added `targetOf` to `loops/fleet-digest.mjs`; a stand-in `fleet` must provide `targetOf`, `digestOf`, `charterOf`, `digestStep`. RISA-794 and RISA-1159 claimed.

**Wave 4 (2026-11-29, new session):** wave 3 confirmed in main as 69027e3; no cut-off landing. Ingest found nothing new for this topic; sync: no merge needed. Slice 4 started: worktree `.loops/central-backlog-4`, agent spawned on opus; watch running. Handed off 845307b (quick check passed, 16/16), merged c0c3c72. Tier none: `pnpm test` on the merged tip. Slice 4's notes: answered asks drop out of the digest (`listAsks`), so a late reply to a user-answered ask is refused as "the digest lists no ask"; `fleetOf` returns `answers`; `dispatch.mjs` `loadFleet()` adds `answersStep`; an `AskError` "is busy" is left unmarked for the next tick. `pnpm test` on c0c3c72: 3 load flakes at load ~28 (ask, recover-down, recover-unattended; noted on RISA-1171), all green alone. Sync merged main (8ba45a5); `pnpm test` there green (3259). PR #93; Codex out of credits (exit 4), landing `--no-review`, tier none. RISA-1159 marked done. Docs at landing: none folded (the fleet docs come with slices 6 and 7). Slice 4 worktree removed. **Landed** in main as 203f7d1 through PR #93 (`--no-review`: Codex out of credits), tier none, on an unsynced tip (main's 1 commit shared no file); report filed.

**Wave 5 (2026-11-29, new session):** no cut-off landing; git matches _Status_. Ingest found nothing new for this topic; sync: no merge needed. Slice 5 started: worktree `.loops/central-backlog-5`, agent spawned on opus (a first spawn went out without its brief, did nothing and was stopped; respawned with the full prompt); watch running. Handed off 11372bc (quick check passed, 13/13), merged a7a61af. Tier none: `pnpm test` on the merged tip. Slice 5's notes for 6 and 7: `cites` is a list; a set replaces the whole row (`hold` true, false or null); order stays contiguous per project; `closedIn` closes a topic row only when its project's digest is present and lacks the topic (the overlay must skip closed rows itself); `MAX_LANES` 19; `fleet-brief.mjs` keeps its own `RANKS_FILE`/`LEDGER_FILE` (a test asserts they match).

**Next (wave 6, the last):** slices 6 (dispatchers apply the ranks) and 7 (the fleet rule in the prompt, and the docs), at once; both blocked only by merged slices: ready. Sync first. **Gate wave 6 on `risa ci run unit` (Linux), never tier none:** waves 2-4's tier-none landings let Linux-only fleet test failures reach main (fixed in wave 5). Tell both slice agents: any test that runs a store-writing CLI under a temp HOME sets fictional `GIT_AUTHOR_NAME/EMAIL` and `GIT_COMMITTER_NAME/EMAIL` (Linux git won't guess an identity). After wave 6 lands: fold the docs, `risa backlog done RISA-794`, `risa rm central-backlog`.

**Wave 6 (2026-11-29, new session):** no cut-off landing; git matches _Status_. Ingest found nothing new; sync: no merge needed. RISA-1177 (fleet tests red on Linux) marked ready at 13a37f9 (wave 5's fix). Slices 6 and 7 started: worktrees `.loops/central-backlog-6` and `-7`, one agent each on opus, told the Linux git-identity rule; watch running. Slice 6 handed off 3612295 (quick check passed, 15 tests), merged 9e9e170; its notes: a topic `hold: false` exempts it from a project hold; holds cover `replan` rows too; machinery.md trimmed to exactly its budget. Slice 7 handed off 48efc93 (quick check passed), merged 2653e6f. CI unit: first run failed on prettier in this plan (my table edit), fixed 5d2c644; rerun green (run 46249180843). Sync: no merge needed. Docs at landing: slices 6 and 7 wrote the fleet docs (machinery, backlog, inbox), each at its budget; nothing more to fold.

**Backlog:** RISA-1159 is `done` when slice 4 lands, RISA-794 when slices 6 and 7 have. No new items for this topic at wave 1's ingest.

**Open:** `risa anchors` lists files later slices read that earlier slices create (expected, exit 0).

## Architectural decisions

- **The reach stays (PRD _Constraints_).** No slice edits `loops/message.mjs`, `loops/message-pickup.mjs`, `loops/peers.mjs` or the peers and messages lines of the backlog prompt, and no record stands in for a message to a live agent. A slice that finds it must touch one of them stops and tells the orchestrator.
- **The store module does every git step.** New code reads and writes the store only through `backlog/inbox-store.mjs` (`storeFor`'s `read`, `write` and the new listing). Store files are names at the store's root, `.json` only: an `.md` there would be listed as a project's inbox.
- **Five store files:** `<project>.status.json` (the digest, written only by that project's home dispatcher), `<project>.answers.json` (entries added from anywhere, marked applied only by the home dispatcher), `fleet-brief.json`, `fleet-ranks.json` and `fleet-ledger.json` (written from any configured checkout). `<project>` is always `storeNameOf` from `loops/peers.mjs`.
- **Every file carries `v: 1`.** A reader that meets another version, or a file that doesn't parse, reports it and carries on without that file: the fleet view skips the project, the answer step applies nothing, the overlay applies nothing.
- **One module per step, one command file.** `loops/fleet-digest.mjs`, `loops/fleet-brief.mjs`, `loops/fleet-asks.mjs`, `loops/fleet-records.mjs` and `loops/fleet-overlay.mjs` each hold a step's logic. `loops/fleet.mjs` is the view and the command line: a slice adds its verbs and its usage lines there and nothing else.
- **Pure cores, thin edges.** The digest builder, the brief's basis and prompt, the two codecs and the overlay are pure functions. The tick, the CLI and the prompt only gather and call them.
- **The pick and the asks queue are not edited.** The overlay changes the facts handed to `pick`; the answer step calls `answerAsk` and `dismissAsk` as they are. `loops/dispatch-pick.mjs`, `loops/asks.mjs` and `loops/ask.mjs` have no diff.
- **No network in a prompt render, a pick or the answer step's read.** Each reads the store's last fetched copy (`fetch: false`).
- **Nothing changes without a store.** A project with no `inbox` group, or a machine with no store, behaves and renders byte for byte as today.
- **Hermetic tests:** a temp bare repo as the store, `RISA_INBOX_STORE` and `RISA_MACHINE_NAME` per fictional machine, a temp `RISA_MACHINE_CONFIG`, a stub for the Claude CLI (`RISA_CLAUDE_BIN`); never the real `~/.risa`, never a real Claude.

## How to run this plan

- **Waves:** slices 1 to 5 run one at a time, a wave each: 2 to 5 each add verbs to `loops/fleet.mjs`. Wave 6 runs slices 6 and 7 at once: slice 6 owns `loops/fleet-overlay.mjs`, the tick and `loops/docs/machinery.md`; slice 7 owns the prompt block, `loops/fleet.mjs` and the other two docs. They share no file and no `Check:`.
- **Each wave lands something usable:** after wave 2 `risa fleet` shows every project; after wave 3 the brief; after wave 4 any project's ask is answered from anywhere; after wave 5 the records exist and are kept by hand; after wave 6 dispatchers apply them and every backlog session knows the job.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** the row is `after=self-recovery-3`, because slices 1, 4 and 6 each add one call to `loops/dispatch.mjs`, under that topic's hot prefix `loops/dispatch`. Keep each of those edits to one block at the place the slice names. Slice 2 adds one case and one help line to `loops/prd.sh` and one method to `backlog/inbox-store.mjs`; slice 7 adds one block to `loops/prompts/backlog.sh`. No slice touches `bin/risa`, `README.md` or `CHANGELOG.md` (`risa-next-5`'s), any file under `asks-relay`'s `loops/ask` prefix, or `loops/sample-project/prompt-golden.txt`. `research-store` (planned, no `after`) may run beside this topic and shares three hot files: in `backlog/inbox-store.mjs` slice 2 adds only the `names` method, in `loops/prompts/backlog.sh` slice 7 adds only its one block, and in `loops/docs/inbox.md` slice 7 adds only entries to the list of store files. Keep to those regions.

## Slice 1: The digest, written by the home dispatcher

Stack: no · Reads: loops/home.mjs, loops/peers.mjs, loops/usage.mjs, loops/dispatch-watcher.test.mjs · Tests: unit, integration · Blocked by: none · Check: loops/fleet-digest.test.mjs

**User stories:** US 3, 4, 18.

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

**Blocked by:** nothing. **Blocks:** 2, 6.

## Slice 2: `risa fleet` shows every project

Stack: no · Reads: loops/fleet-digest.mjs, loops/peers.mjs, loops/message.mjs · Tests: integration · Blocked by: 1 · Check: loops/fleet.test.mjs

**User stories:** US 1, 2, 18.

**Build:** PRD _Implementation decisions_, _The fleet view_.

- `backlog/inbox-store.mjs`: a new method on `storeFor`'s object, `names({ fetch })`, returning every file name at the store's tip, sorted, fetching as `files` does. `files` is left as it is.
- `loops/fleet.mjs` (new):
  - `fleetOf({ main, env, fetch })`: finds the store (this checkout's `inbox` repo, else `findStoreRepo`, as the message command's `gather` does), reads every status file through `parseDigest`, and returns `{ store, projects, problems, outside }`: the digests by name, a line per unreadable file, and the machine config's repos with no inbox store.
  - `formatFleet(fleet, { now, project })`: the PRD's text, with the 45-minute stale mark. Each waiting ask prints its id.
  - The CLI: `--main <m> [--json] [--no-fetch] [<project>]` and `help` (the usage, from one `USAGE` text later slices extend); exit 1 with one line when there is no store or the named project has no digest, 2 on a usage error. Verbs are looked up in one table, so a later slice adds an entry.
- `loops/prd.sh`: a `fleet)` case that execs the module with `--main "$main"` and the arguments, and one help line under a new _Fleet_ heading after _Messages_, pointing at `fleet help`.

**Acceptance criteria:**

- A new `loops/fleet.test.mjs`, with a temp bare store and two fictional projects' digests written by `digestStep`:
  - the text names both projects in name order with machine, account, release, age, lanes, usage, rows, the next pick, waiting asks with their ids, and item counts;
  - `--json` prints both digests;
  - `fleet <project>` adds the charter text and the item list, and an unknown project exits 1;
  - a digest 50 minutes old carries the stale mark;
  - a malformed status file is one problem line and the other project still prints;
  - `--no-fetch` reads the last copy after the remote moved;
  - a machine config repo with no `inbox` group is in the closing line;
  - no store exits 1 with one line; `fleet help` prints the usage.
- `backlog/inbox-store.test.mjs` passes unchanged.

**Blocked by:** 1. **Blocks:** 3.

## Slice 3: The fleet brief

Stack: no · Reads: loops/fleet.mjs, loops/host.mjs, loops/drain.mjs, loops/recover.sh · Tests: unit, integration · Blocked by: 2 · Check: loops/fleet-brief.test.mjs

**User stories:** US 5, 6, 18.

**Build:** PRD _Implementation decisions_, _The brief_.

- `loops/fleet-brief.mjs` (new):
  - `BRIEF_FILE`; `parseBrief(text)` and `renderBrief(brief)` for the stored record (an absent file is null; an unknown `v` throws).
  - `basisOf(digests, { ranksText, ledgerText })` (pure): the PRD's hash. It never reads a digest's `at` or `usage`.
  - `briefDue(stored, basis, { force })` (pure): `"none"`, `"changed"`, `"forced"` or null.
  - `briefPrompt({ digests, ranksText, ledgerText, previous, now })` (pure): the prompt, with the PRD's sections and rules spelled out, each project's item list cut to 40 titles and the whole cut to the size cap (item lists first), saying what it cut.
  - `writeBrief({ fleet, env, now, force, run })`: reads the two records' raw text from the store when present (their names are the PRD's; the files arrive with slice 5), decides, refuses while this account's drain state is limited (the reading the tick uses; `probeAllowed`), calls `run(prompt)` and writes the record in one `store.write`. It returns `{ text, wrote, line }`.
  - `runClaude(prompt, { env, main })`: one print run of the Claude CLI on Opus with no tools and no saved session, the prompt on stdin, a 5-minute timeout, through the host module's `claudeBin` and the account choice a new backlog session here would get (`claudeChoiceFor`, `claudeEnv`). Confirm the flag names against the installed CLI's help and name them in the header comment.
- `loops/fleet.mjs`: the verb `brief [--force] [--no-fetch]` and its usage lines. It prints the brief's text, led by one line: written now and why, or written when and where with nothing changed since, or the failure (exit 1, the stored text still printed and marked out of date).

**Acceptance criteria:**

- A new `loops/fleet-brief.test.mjs`:
  - Unit: `basisOf` is unchanged by a new `at` and a new usage percent, and moves for a changed row state, a new ask, an item's status, a charter edit and a changed ledger text; `briefDue` returns each answer; `briefPrompt` names each section, each project, an ask's options and recommendation, the previous brief's text, and cuts item lists past the cap, saying so.
  - Integration, a temp bare store with two digests and a stub Claude (`RISA_CLAUDE_BIN`) that records its arguments and stdin and prints fixed Markdown: the first `fleet brief` runs the stub once (Opus, no tools, the prompt on stdin), writes the record with the basis and prints the text; a second run doesn't call the stub and prints the stored text with the unchanged line; after one digest's row changes it writes again; `--force` writes with nothing changed; a stub that exits 1, and one that prints nothing, write nothing and exit 1 with the old text marked; a limited drain state refuses without calling the stub; a second fictional machine reads the brief the first wrote.
- `loops/fleet.test.mjs` passes unchanged but for the usage text.

**Blocked by:** 2. **Blocks:** 4, 7.

## Slice 4: Asks answered through the store

Stack: no · Reads: loops/asks.mjs, loops/ask.mjs, loops/fleet.mjs, loops/home.test.mjs · Tests: unit, integration · Blocked by: 3 · Check: loops/fleet-asks.test.mjs

**User stories:** US 7, 8, 9, 14, 18.

**Build:** PRD _Implementation decisions_, _Asks through the store_.

- `loops/fleet-asks.mjs` (new):
  - `answersFileFor(project)`; `parseAnswers`, `renderAnswers` (an absent file is the empty value; an unknown `v` throws).
  - `addAnswer(answers, digest, { id, kind, reply, by, now })` (pure): the new value, or a thrown `FleetError` with the PRD's one line for each refusal. It copies `askedAt` from the digest's ask and drops applied entries older than 7 days.
  - `applyAnswers(answers, { asksDir, now })`: for each entry with `applied` null, finds the local ask (`getAsk`) and checks its `askedAt`, then calls `answerAsk` or `dismissAsk`; returns `{ marks, lines }`, a mark being `{ n, at, ok, line }`. An `AskError` is `ok: false` with its message; an ask already answered with the same reply is `ok: true`.
  - `answersStep({ store, project, asksDir, now, dryRun })`: reads the file with `fetch: false`, applies, and writes the marks in one `store.write` whose edit sets `applied` by `n` on the tip's copy. Nothing to apply writes nothing. A dry run prints what it would apply; a store failure is one line.
- `loops/fleet.mjs`: the verb `answer <project> <ask id> <option number or text…> | --done` (one `store.write` whose edit runs `addAnswer` on the tip's copy, with the project's digest read first; `by` is this machine, this checkout's store name and the session's name from the environment, as `loops/message.mjs` `send` reads it), its usage lines, and in `formatFleet` a line under a project for each answer not yet applied and each refused one.
- `loops/dispatch.mjs` `tick`: one block after the home step's block and the watcher's. When `holds` is true, it calls `fleet.answersStep` with the project's store and `p.asks`, and prints its lines with the home lines. When it applied anything, the block re-reads the tick's asks (`facts.asks = listAsks(p.asks)`, as the settled-defaults block does), so this tick's pick sees the answer. A throw is one `fleet:` line. The slice-1 `fleet` option's default object gains the function.

**Acceptance criteria:**

- A new `loops/fleet-asks.test.mjs`:
  - Unit, the codec: the file round-trips; each refusal (no digest, an ask the digest doesn't list, a reply for a report, a reply for an answered or defaulted ask, a second entry while one waits); `--done` is accepted for a report and for an answered ask; old applied entries are dropped.
  - Integration, a temp bare store, a temp asks folder and two fictional machines: a question filed with `createAsk` on mac-a and in its digest is answered by `fleet answer` on mac-b; mac-a's `answersStep` answers the local ask (its file shows the reply and `ask --wait` prints it), and the store's entry is marked `ok`; an option number resolves as the local command's does; `--done` dismisses a report; an entry whose `askedAt` doesn't match the local ask is `ok: false`; an answer to an ask that has since defaulted is `ok: false` with the queue's line and `risa fleet` prints it; a step whose mark write fails applies nothing twice on the next run; a dry run changes nothing.
  - The tick, in process with stand-ins as slice 1's case: with the home held the step is called once with the asks folder; with the home away it isn't.
- `loops/asks.test.mjs` and `loops/ask.test.mjs` pass unchanged, and `loops/asks.mjs` and `loops/ask.mjs` have no diff.

**Blocked by:** 3. **Blocks:** 5, 7.

## Slice 5: Ranks and the ledger

Stack: no · Reads: loops/fleet.mjs, loops/fleet-asks.mjs, plans/risa-next-3-prd.md · Tests: unit, integration · Blocked by: 4 · Check: loops/fleet-records.test.mjs

**User stories:** US 10, 11, 12, 13, 14.

**Build:** PRD _Implementation decisions_, _The records_.

- `loops/fleet-records.mjs` (new), pure:
  - `RANKS_FILE`, `LEDGER_FILE`; `parseRanks`, `renderRanks`, `parseLedger`, `renderLedger` (an absent file is the empty value; an unknown `v` throws).
  - `setRank(ranks, ledger, row)`, `dropRank(ranks, id, source)`, `ranksFor(ranks, project)`, `closedIn(ranks, digests)`, `decidedForYou(ranks, ledger, digests)`.
  - `addPref(ledger, { text, scope, by, now })`, `dropPref(ledger, id, now)`.
  - Each refusal in the PRD's list throws a `FleetError` with its one line.
- `loops/fleet.mjs`:
  - The verbs `rank`, `rank drop`, `ranks`, `prefer`, `prefer drop` and `prefs`, as the PRD spells them, with their usage lines. Each write is one `store.write` whose edit runs the codec on the tip's copy. A rank write reads the ledger and the digests first (for the cite, the project and the topic checks). `by` is read as slice 4's is.
  - `formatFleet` gains each project's ranks beside its rows (closed ones marked) and the **Decided for you** section.

**Acceptance criteria:**

- A new `loops/fleet-records.test.mjs`:
  - Unit, the codec: both files round-trip; each refusal (lanes on a topic row, order on a project row, a row with none of the three, an empty why, an unknown source, a cite naming no entry, a model write over a `user` row, a model drop of one); a row with no cite is accepted for every source; `order` shifts the project's other rows; a replaced row keeps its id; `closedIn` marks a row whose topic the digest no longer lists; `decidedForYou` lists live model rows newest first and leaves out user rows and closed ones.
  - Integration, a temp bare store, two fictional machines and two digests: `prefer`, `rank` and `rank drop` succeed from both machines, each row naming its writer; a rank for an unknown project and one for a topic not in the digest are refused; a `user` rank stands against an `opus` write and yields to a `user` one; a `user` re-set of a model row takes it out of **Decided for you**; `ranks --for` and `prefs` list what was written, `--json` too; `risa fleet` shows the ranks and the section.
- `loops/fleet.test.mjs` passes, with its expected text updated only where the new sections add lines. `loops/fleet-brief.test.mjs` passes unchanged: the brief already reads both files' text.

**Blocked by:** 4. **Blocks:** 6, 7.

## Slice 6: Dispatchers apply the ranks

Stack: no · Reads: loops/dispatch-pick.mjs, loops/fleet-records.mjs, loops/dispatch-watcher.test.mjs · Tests: unit, integration · Blocked by: 1, 5 · Check: loops/fleet-overlay.test.mjs

**User stories:** US 16, 17, 18.

**Build:** PRD _Implementation decisions_, _The overlay_.

- `loops/fleet-overlay.mjs` (new):
  - `applyRanks(facts, ranks, project)` (pure): returns `{ facts, notes }` by the PRD's three effects. It copies what it changes and never mutates its input. A held row gets `state: "hold"` and `held: { date, why }` with the why `fleet rank <id> (<source>): <why>`, so the dry run's hold text names the rank. A row whose topic is running (a `running` state, or a `prd/` worktree in the facts) is left alone. Ranks for other projects, and rows whose topic isn't in the facts, are ignored.
  - `ranksNow({ store, env })`: the parsed ranks from the store's last fetched copy; null with `RISA_FLEET_RANKS=off` or no file; a thrown error for an unreadable one.
- `loops/dispatch.mjs` `tick`: one block just before `let choice = pick(facts)`. When `holds` is true, it reads `fleet.ranksNow`, calls `fleet.applyRanks` and picks from the returned facts; the digest step still gets the table's own rows and this pick. On a dry run it prints each note as `fleet: <note>`. The dry run's hold text (the block after the pick that reads each held row's date and reason) reads the overlay's facts, so a rank's hold shows its reason. An unreadable file is one `fleet:` line and the facts unchanged. The slice-1 `fleet` option's default object gains both functions.
- `loops/docs/machinery.md`, _The dispatcher_: one bullet. On the machine that holds a project's home, the dispatcher writes the project's digest to the store at the PRD's rate, applies answers given through the store to the local asks, and applies the project's ranks before the pick (order, holds, a lower lane cap; `RISA_FLEET_RANKS=off`; an unreadable file applies nothing). Trim as much as you add, to stay in the docs budget.

**Acceptance criteria:**

- A new `loops/fleet-overlay.test.mjs`:
  - Unit, each run through the real `pick` too: an `order` rank makes the second planned row start first; a topic `hold` passes that row over with the rank named in its reason and the next row starts; a project `hold` starts and plans nothing new while a running topic stays `running`; `lanes: 1` with one topic running gives `no free slot (1 of 1 running)`; `lanes` above the dispatcher's cap changes nothing; a closed rank and another project's rank change nothing; the input facts are unchanged after the call.
  - `ranksNow`: off by the variable, null with no file, a throw on `v: 2`.
  - The tick, in process with stand-ins as slice 1's case: with the home held and a hold rank, a dry run prints the `fleet:` note and picks the next row; with the home away, and with an unreadable file, the pick is the table's own (and the unreadable case prints one line).
- `loops/dispatch-pick.test.mjs` passes unchanged, and `loops/dispatch-pick.mjs` has no diff.
- `pnpm docs:budget` and `pnpm docs:headings` pass.

**Blocked by:** 1, 5. **Blocks:** nothing.

## Slice 7: The fleet rule in the prompt, and the docs

Stack: no · Reads: loops/peers.test.mjs, loops/prompt-render.mjs, docs/preferences.md, loops/fleet-records.mjs · Tests: integration · Blocked by: 3, 4, 5 · Check: loops/fleet-prompt.test.mjs

**User stories:** US 15, 18.

**Build:** PRD _Implementation decisions_, _The prompts_, and _Constraints_.

- `loops/fleet.mjs`: a verb `prompt-lines --main <m>` that reads the store's last fetched copy only (`fetch: false`) and prints the block: the PRD's fleet rule as short bullets when the store holds at least one digest, then the one line of this project's live ranks when it has any. Any failure prints nothing and exits 0.
- `loops/prompts/backlog.sh`: **one new block**, after `messages_line` is set and before the final `cat`, that reads `node "$(dirname "$0")/fleet.mjs" prompt-lines --main "$main"` (stderr dropped) into `fleet_line`, and one `$fleet_line` reference in the final text after `$messages_line`, laid out so an empty value adds no line. No existing line changes: the peers lines and the messages line stay word for word.
- Keep the rule short: the prompt's budget is its length. It names the commands (`fleet brief`, `fleet`, `fleet answer`, `fleet prefer`, `fleet rank … --source opus`), says an answer is the user's and `--source user` is only for a decision the user stated, names the three HARD triggers as questions for the user, the never list by reference, that charters are proposed and never written, and that anything to be done on another machine still goes to its backlog session by the message command.
- `loops/docs/backlog.md`, _Deciding what's next_: two or three sentences. Any backlog session in a project with a store is the front door: it reads `{{prd}} fleet brief` and `{{prd}} fleet`, relays the user's answer to another project's ask (`fleet answer`), records the user's words (`fleet prefer`) and its decisions (`fleet rank`), and still messages a peer to have anything done on its machine. Add the PRD's _Notes_ steps to start using it.
- `loops/docs/inbox.md`: where it lists the store's files, add the five new ones and who writes each, and the charter's place (beside the backlog file, the user's).
- Trim as much as you add in each doc, to stay in the docs budget. The project's top-level readme is left alone: it is `risa-next-5`'s hot file, and `risa fleet help` covers the commands.

**Acceptance criteria:**

- A new `loops/fleet-prompt.test.mjs`, with two `makeRepo` repos (`loops/sample-project/repo.mjs`) in a temp machine config and a temp bare store holding digests, a ledger and ranks:
  - a project with ranks renders `prompt.sh backlog` with the fleet rule (each command, the three triggers, the message line for work on another machine) and its ranks line with each why and writer;
  - a project with no ranks renders the rule and no ranks line;
  - a store with no digest, and no store, render byte-equal to the render before this slice's block (the test renders with the block's command stubbed to print nothing and compares);
  - the peers lines and the messages line are in every render, unchanged;
  - the render makes no network call: the store's remote is moved away before rendering and the block still prints from the last copy.
- `loops/prompt-golden.test.mjs` passes with `loops/sample-project/prompt-golden.txt` unchanged.
- `pnpm format:check`, `pnpm docs:budget` and `pnpm docs:headings` pass; each of the two docs names `fleet`.

**Blocked by:** 3, 4, 5. **Blocks:** nothing.
