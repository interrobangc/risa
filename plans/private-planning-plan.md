# Plan: private-planning

> Source PRD: [`plans/private-planning-prd.md`](private-planning-prd.md). User-story numbers (US) refer to it. Items RISA-1198. Topic `private-planning`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through). Slice agents on opus (slice 5 on sonnet, as the plan marks).

| Slice | Wave | State                                                                              | Merge into `prd/private-planning` |
| ----- | ---- | ---------------------------------------------------------------------------------- | --------------------------------- |
| 1     | 1    | landed (wave 1, PR #156, main 048fb959)                                            | fa57606f                          |
| 2     | 2    | landed (wave 2, PR #159, main 333bc510)                                            | 2f1987b4                          |
| 3     | 2    | landed (wave 2, PR #159, main 333bc510)                                            | fcb16bc9                          |
| 4     | 3    | landed (wave 3, PR #160, main 0d7fa9e)                                             | b4b5ecda                          |
| 5     | 4    | handed off faad37a5; small fix asked (restore "history stays", fleet help pointer) |                                   |

**Wave 2 landed** 2026-11-29 through PR #159 as 333bc510, tier unit (CI run 46317407217), `--no-review` (Codex out of credits), on an unsynced tip (main's 4 newer commits shared no file); report a261 filed; slice worktrees removed. Docs fold: none (slice 5 carries the docs).

Hand-over for slice 4 (from slices 1 and 2): `inbox-store.mjs` and `backlog-home.mjs` import each other statically (neither may call the other at load). `backlog.mjs` loads `backlog-home.mjs` dynamically, only with the setting on; the trunk's branch and merge checks are `checkTrunk()`; `writeBacklog(config, edit, message, { log, env, inbox })` takes `{ backlog, archive }` texts (`inbox: true` adds the store inbox file), `message` may be a function; `backlog path` still prints trunk paths. Slice 3: test fixtures copying `backlog/` also copy `backlog-home.mjs` and `inbox-store.mjs`; `registry.mjs` reads `prdsHeading` from the config loaded at module load (sample `## Topics`, this repo `## PRDs`): a test mixing in-process and CLI reads must match them.

**Wave 3 landed** 2026-11-29 through PR #160 (main 0d7fa9e), tier unit (CI run 46319171723), `--no-review` (Codex out of credits), on an unsynced tip (main's 5 newer commits shared no file); to-test 2026-11-29-1748; slice 4 worktree removed. Docs fold: none (slice 5 carries the docs).

Hand-over for slice 5: the docs must also say to run the move with no topic running (the guard covers unpulled machines; the doctor names stranded unpushed backlog commits). With an `inbox` group, every trunk backlog write now fetches the store once (`guardMoved`).

**Wave 4** 2026-11-29: `risa sync` needed no merge; slice 5 started (worktree `private-planning-5`, agent on sonnet). **Next:** merge it, open the PR and land (docs only: no CI tier or review; `pnpm test` gate), then `risa rm private-planning`.

**Backlog:** RISA-1198 is `done` when slice 5 lands.

## Architectural decisions

- **Off means today:** without `inbox.planning`, every command reads and writes the trunk as now; the existing backlog tests pass unchanged. One exception: with an `inbox` group, a trunk write first checks the store, best effort, for a moved backlog (slice 4's guard).
- **The store module stays the only code that runs git in the store;** the backlog's home (new, slice 1) is the only code that knows where the backlog lives. Every reader asks it.
- **A store write re-runs its change on the tip it builds on,** so a retry after another machine's push loses nothing; output and hooks run once, after the push.
- **No slice moves a real backlog:** the move is a command the user runs.
- **Hermetic tests:** temp bare remotes, `RISA_INBOX_STORE` and `RISA_CONFIG` in temp folders, a stubbed `gh`, as the store and inbox-move tests do. No test reads the real `~/.risa`.

## How to run this plan

- **Waves:** 1 (the key, the store's many-file write, the backlog's home); 2 runs slices 2 (the backlog command) and 3 (the readers) at once: no shared file, two Check files; 3 (the move, after 2: both edit `backlog/backlog.mjs`); 4 (docs).
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing. Tier: `risa tier` proposes it (`unit`).
- **Other topics:** `loops/config.mjs` is hot for the running `ci-churn-3`: slice 1 adds its key beside `inbox.repo` and its function beside `inboxStore` only. No slice edits `risa.json`, `loops/prd.sh`, `loops/dispatch.mjs` or `loops/docs/project-config.md`.
- **Docs at landing:** slice 5 carries them.

## Slice 1: The setting, a many-file store write and the backlog's home

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: backlog/backlog-home.test.mjs

**User stories:** US 1, 4, 8.

**Build:** PRD _Implementation decisions_, _The planning store_. `loops/config.mjs`: the optional boolean `inbox.planning` in the key list beside `inbox.repo` (named in the header comment); set without `inbox.repo` is the problem `inbox.planning: needs inbox.repo`, and with the store name `research` (the notes' folder) `inbox.planning: a project named research can't keep its backlog in the store`; exported `planningStore(config)` beside `inboxStore`, giving `{ repo, backlog: "<store>/backlog.md", archive: "<store>/backlog-archive.md" }` or null, `<store>` the project's store name: the inbox file's stem, the rule `storeNameOf` uses, computed in `config.mjs` so it imports nothing new. `backlog/inbox-store.mjs` `storeFor`: `writeFiles(files, edit, message, { log })`: EDIT gets `{ [file]: text | null }` and returns the same keys' new texts (null: unchanged); one commit with every changed file on the tip, fetched and rebuilt as `write` is (TRIES); null when nothing changed. The header comment names the planning folder; `files()` still lists the root only. New `backlog/backlog-home.mjs`: `backlogText(config, main, { fetch })` and `archiveText(config, main, { fetch })` (the store's copy with `planningStore`, else the main checkout's file; null when missing) and `writeBacklog(config, edit, message, opts)` (`writeFiles` on both store files). The store CLI's look-alike `pool` (`backlog/inbox-store.mjs` `cli`) reads through `backlogText`/`archiveText`.

**Acceptance criteria:**

- Unit test (new `backlog/backlog-home.test.mjs`, temp bare remote): `writeFiles` changing two files makes one commit touching exactly those two paths; after a second clone pushes meanwhile, it rebuilds on the new tip and the edit sees the new text; an edit returning nulls writes no commit.
- Same file: a config with `inbox.planning: true` and no `inbox.repo` fails to load naming `inbox.planning: needs inbox.repo`; `planningStore` is null without the key and gives the two `<store>/…` paths with it (an `inbox.file` of `other.md` gives `other/backlog.md`); a store name `research` with the key fails to load.
- Same file: `backlogText` reads the store's copy with the setting and the main checkout's file without; `files()` with `risa.md` and `risa/backlog.md` in the store is `["risa.md"]`.

**Blocked by:** nothing. **Blocks:** 2, 3.

## Slice 2: The backlog command reads and writes the store

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: backlog/backlog-store.test.mjs

**User stories:** US 2, 3, 4.

**Build:** PRD _Implementation decisions_, _The backlog command with the setting_. `backlog/backlog.mjs`: with `planningStore(config)`, `read` and `readArchive` go through `backlogText`/`archiveText`; `write` keeps the lock and, inside `writeBacklog`'s edit, parses the tip's texts, sets `archived`/`reserved`, runs CHANGE and `refreshStatuses`, and returns the rendered backlog and (when loaded) archive; the describe, `afterCommit` and any output run once after the push. The message is the trunk commit's subject, `By:` and `Statuses from git:` lines and `Backlog-Tool`/`Backlog-Ids` trailers. No `commitContents`, no amend, no pickup on this path; the branch and merge checks of the main checkout don't apply. `ingest` with the setting: the store inbox file is a third file of the same `writeFiles` commit, its filed lines dropped (no `settleStore`, no trunk fetch or push); `storeFindings`'s problem text says ingest removes them. `ci-file`: a changed quarantine is committed alone through `commitContents` (its `--push` pushes that commit). `doctor`: its trunk checks (hand edits, unpushed backlog commits) skip with the setting; `doctor --fix` drops the store inbox's filed lines in one store commit (keys from the store's backlog and archive, no `settleStore`). `archive`'s inbox edit leaves the unread trunk inbox copy alone with the setting. `commit`: prints `nothing to commit: the backlog is in the inbox store (<repo>)` and exits 0. The header comment says where the backlog lives with the setting.

**Acceptance criteria:**

- Unit test (new `backlog/backlog-store.test.mjs`, the CLI with `RISA_CONFIG` naming a temp project with `inbox.planning: true` and a temp bare store): `add` then `set … status=triaged` then `prd add t` leaves the item and the row in `<store>/backlog.md` in the store, `list` and `prd list` show them, and the project's trunk has no new commit.
- Same file: two writes from two clones of the store (the second built after the first pushed) both survive; `archive` moves a finished item into `<store>/backlog-archive.md` in the same store commit.
- Same file: `ingest` files a store inbox line, and one store commit holds the new item and the line's removal; `commit` prints the nothing-to-commit line.
- Same file: `doctor` reports nothing on a clean store backlog; with a filed line left in the store inbox, `doctor --fix` removes it in one store commit; `prd show` of an archived row finds it in the store's archive.
- Same file: `ci-file` with a quarantine change writes the item to the store and one trunk commit changing only the quarantine list.
- `backlog/backlog.test.mjs` and `backlog/inbox-ingest.test.mjs` pass unchanged.

**Blocked by:** 1. **Blocks:** 4.

## Slice 3: Readers find the backlog in the store

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: loops/planning-readers.test.mjs

**User stories:** US 5.

**Build:** PRD _Implementation decisions_, _Readers_. `loops/ask.mjs` (the registry read for the topic's row), `loops/cost.mjs` (the registry read) and `loops/planner-model.mjs` (drops its literal backlog path) read the registry text through the backlog's home `backlogText(config, main)` (slice 1).

**Acceptance criteria:**

- Unit test (new `loops/planning-readers.test.mjs`, a temp project and bare store): with `inbox.planning: true` and a `design` row only in the store's backlog, `planner-model.mjs` picks the design model for that topic; without the setting it reads the main checkout's file as before.
- Same file: the registry readers of `loops/ask.mjs` and `loops/cost.mjs` (through their exported helpers, or their CLI where none is exported) see a row that is only in the store.
- `loops/ask.test.mjs` and `loops/cost.test.mjs` pass unchanged.

**Blocked by:** 1. **Blocks:** 5.

## Slice 4: `risa backlog to-store`

Stack: no · Reads: none · Tests: unit · Blocked by: 2 · Check: backlog/backlog-move.test.mjs

**User stories:** US 6, 7.

**Build:** PRD _Implementation decisions_, _The move_. New `backlog/backlog-move.mjs`, on `backlog/inbox-move.mjs`'s model (its refusal checks, `pushBacklogAhead`, a trunk commit built on origin's tip from a temporary index, TRIES): `moveBacklog({ main, gitDir, store, remote, trunk, configRel, backlogRel, archiveRel, by })` refuses with no `inbox` group, with `inbox.planning` already set here or on origin's trunk, when `gh` doesn't say the store repo is private, or when the store holds either `<store>/` file (`<store>` from `planningStore` of the config with the key set); else writes origin's trunk copies of both files into the store with `writeFiles` (one commit; a missing archive stays missing), then one trunk commit sets `inbox.planning: true` in the config and removes both files, pushed without force. `backlog/backlog.mjs`: the `to-store` command (usage line in the header) calls it, prints both commits, then the pickup. **The switch-over guard** (PRD _The move_): on the trunk path, a project with an `inbox` group and the setting off checks the store (one fetch) before a write; best effort, as the reads are (no reach: the last fetched copy, else go ahead); when `<store>/backlog.md` is there, the write refuses with `the backlog moved to the inbox store (<repo>); run the pickup (dev-sync) and try again`, writing nothing. The doctor names local backlog-only commits not on origin's trunk once origin's trunk config sets the key (stranded: redo them after the pickup).

**Acceptance criteria:**

- Unit test (new `backlog/backlog-move.test.mjs`, temp origin and store, stubbed `gh`): the move leaves the store with origin's backlog and archive text byte for byte, and origin's trunk with one new commit that removes both files and sets the key; earlier trunk history is unchanged (same commit ids).
- Same file: each refusal (no `inbox` group, already set on origin, `gh` says public, a backlog already in the store) exits 1 and writes nothing to the store or the trunk.
- Same file: after the move, `list` through the CLI shows the same items as before.
- Same file: a second clone of origin that hasn't pulled the move runs `set` and is refused with the pickup line, and neither its trunk nor the store changes; after its pickup the same `set` lands in the store. With an unpushed backlog commit made before the move, its doctor names it as stranded.
- `backlog/backlog.test.mjs` and `backlog/inbox-move.test.mjs` pass unchanged (a trunk test with an `inbox` group gets the store check against its temp store).

**Blocked by:** 2. **Blocks:** 5.

## Slice 5: Docs

Stack: no · Reads: none · Tests: none · Blocked by: 3, 4 · Check: pnpm docs:budget && pnpm docs:headings && pnpm format:check · Model: sonnet

**User stories:** US 1, 6, 9.

**Build:** PRD _Solution_. `loops/docs/inbox.md`, in _Starting it_'s list, after "Moving to a store": one bullet: "**Planning in the store:** `inbox.planning: true` keeps the backlog, its PRD table and the archive in the store as `<store>/backlog.md` and `<store>/backlog-archive.md` (`<store>` the inbox file's stem); backlog commands write there, never the trunk. `{{backlog}} to-store` moves them (private store, one trunk commit drops them; history stays): run it with no topic running, once every machine has the release." Trim as much elsewhere in the file to stay in budget (no new heading). `CHANGELOG.md`: one line under the unreleased heading naming the key and the command.

**Acceptance criteria:**

- `pnpm docs:budget`, `pnpm docs:headings` and `pnpm format:check` pass; `risa doc inbox` prints the bullet.

**Blocked by:** 3, 4. **Blocks:** nothing.
