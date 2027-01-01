# Backlog

The page accepted by rewrite-review on 2026-12-22 under the user's delegation (RISA-4799). Every change here is read against it.

**What it is:** backlog holds future and historical work, as items and topics, and the order of that work. It calls nobody: senders call it.

**Its door** (the only thing other code or projects may use):

- **Items:** list, show, add, set, note, claim, release, done and reopen; and the statuses of another project's items on the hub, by their numbers (`hubStatuses`). A blocked item waits on an item, an ask, a message of a mailbox here, or a message sent elsewhere by its hub id (`isSentId`).
- **Topics:** rows with their items, show, set, sweep, archive, the hold text.
- **Ranks:** the order, holds and lane counts set across the fleet: read, checked, set, dropped, written back, and which are closed, given the open topics by project (`ranks.ts`). The caller reads and writes the store's file.
- **Inbox:** add, list, move, edit, remove, and the count of new lines.
- **The filing queue:** its unfiled entries, whether one is still queued (`stillQueued`), and its folder (`queueFolder`).
- **Unblock:** what the blocked items wait for, and their flips, given those states, each met, dropped, parked (over, with no go for the work), open or unknown; and the state a wait on an item has by its status (`waitOnItem`).
- **A change with a file of the caller's on the trunk,** which the caller judges: CI's filing.
- **A report's filing** (`fileReport`), given what the report says, what names it, where a new item goes (a fix topic that isn't open, in a project with no open one: the inbox) and whether a finished item's fix has reached the reporter: noted, reopened or added in one act, or nothing filed and what looks like it, or is named in its title, given back. A rerun finds what an earlier one filed.
- **Notices** a caller must send, given with every read made in its process and by the command, each with the ids it tells of; what of one is still to tell (`telling`), asked just before the send; and the word that it was told (`told`). One never said to be told comes back with a later run, under the same id, so sending it twice makes one message.
- **Questions of a row, an item or a path:** is it finished, is it held and why, is it a checkpoint, its flags, the ids in a commit's subject, whether a path is one of the backlog's, which home a project is on.
- **The reads a caller makes in its own process,** as the command would, with no process started but git: the dispatcher tick's (`tickRead`), a slice start's (`sliceRead`), one topic's items (`topicItems`), the topics on hold (`heldTopics`), and a close-out's with its sweep (`closeOut`). For a loop that holds a hub connection, the open topics (`openTopicsOn`): from the hub, the checkout or, while its last good fetch is under five minutes old, the store's clone; past that it says it can't tell. It never fetches.
- **The command,** the same door for other processes: `risa backlog`, with `--json`. A front runs it, `loops/commands/backlog-front.ts`, and hands in the config, the command line, the environment and the folder, which topics have a plan, the area map, which release each machine runs (for `to-hub`) and the words of other areas; it sends the notices, then ends the command. `to-store`, `unblock` and `ci-file` are such words: the backlog gives each its own half, and refuses it run alone.

Other code gets parsed items and rows, never the text. Every call is handed its config. `door.ts` loads with `require()`, so nothing it reaches has a top-level await, and what is large or reads the project's config as it loads is loaded on a call.

## What it must never know

Each rule prevents a mistake already made once.

- How asks or messages are stored or numbered. _Mistake: unblock's message ids collided across mailboxes (RISA-4462)._
- What an ask's answer means. _Mistake: a dismissed ask sent its item back into a running topic (RISA-4570)._
- Who is told of anything: it returns the lines, the caller sends. _Mistake: a filed report's tell and write came apart (RISA-4693); so the caller's file-and-tell is one act._
- The caller's process config. _Mistake: the tick's in-process read used stale config (RISA-4473, RISA-4578)._
- What runs next, lanes, or the pick: scheduling's. Nor what a mark on a row means for a start: it keeps `needs-<id>` and one `on-<machine>`, and lists who offers each as told.

**Others must never:** parse backlog text or name its files. _Mistakes: `rm`'s tests listed backlog modules (RISA-4577); about 15 files parsed the text themselves; two named `plans/backlog.md` by hand, so a project's own path was missed._

## How to abstract here

A fact of another area is a value the caller hands in: the states of what is waited for, the topics that have a plan, the area map, who claims a topic, which release a machine runs, what the machines working on the project offer (`offering`; not handed in, a marked row says it can't be told), why nothing can wait on an id of another's (`waitRefusal`; not handed in, any well-formed wait is taken), which items carry a standing order of the user's (`orderItems`, which every run must be given: such an item never goes into a topic on hold, nor does any while an order can't be read, and a hold lists those it catches). A command that needs one and wasn't given it refuses; it never guesses: `backlog.mjs` run by itself gives no topic's state where the plans are in the store, nor the hot paths of a topic that claims an area where the repo has a map. When a builder feels the urge to read another area, that's the signal to add a value to hand in instead.

## Three homes, one write path

A project's backlog is in the hub, in the private git store, or in files on its trunk. A change is a function from the current copy to the next, which the home runs again on a newer copy. Only the hub queues a write it can't make.

A read may say which items it wants (`Wanted` in `hub-home.ts`): all, those not archived, one topic's that aren't archived, or none. The hub gives no others; the other homes give their whole text, so a reader filters all the same. A narrowed copy is only read, and marked so (`narrowed`): a write reads the whole again and refuses such a copy, which would drop every item it wasn't given.

## Kept on purpose

- The one-time moves (`to-store`, `to-hub`, `inbox to-repo`) are kept until every project is on the hub, then deleted.
- A rank's `lanes` is a number backlog keeps and never reads: its caller checks it, and that what a rank cites exists.
- The lock keeps its folder, its guard and both its ages: a worktree on an older release shares it.

## Not backlog's

- Access to the private store, the lock and the hub's SQL: the base's.
- `risa report` and signal, but for the filing: attention's.
- Gathering what unblock judges: dispatch's.
- Plans: planning's. Preferences: agent roles'. Memory: providers'. Landing reports: landing's.
- The rank overlay and the lane cap: scheduling's.
- CI's filing: testing's.

## Modules

`door.ts` is what others import; `reads.ts`, the parsed reads; `questions.ts`, what is asked of a row or an item with no config. `items.ts`, `topics.ts` with `topic-checks.ts` and `topic-rows.ts`, and `ranks.ts` hold the items, the topics and the ranks: pure, each function handed what it needs of the project's config as a `Form` (`form.ts`), so two projects are read in one process. `inbox/` holds the inbox: its format, its edits, the merge a sync runs, the writer to the trunk and the store's own command. `moves/` holds the one-time moves. `storage/` holds where a backlog is kept and how it is written: `homes.ts` finds the home and reads a `Copy`, which is handed on; `hub-home.ts`, `store-home.ts` and `trunk-home.ts` are the three homes; `write.ts` is every write's one path; `queue.ts` and `drain.ts` are the filing queue; `rows.ts`, `confirm.ts`, `frozen.ts` and `amend.ts` serve them. `unblock.ts` holds what becomes of a blocked item, `trunk-filing.ts` a change with its caller's file, `notices.ts` what a caller must tell.

A run (`run.ts`) is what every act is given: the config, the environment, who writes, git; `opening.ts` opens one on one hub connection. `statuses.ts` holds what git says of an item, `topic-facts.ts` the topics as the project stands, `changes.ts` the six changes that queue, each a plan. `command.ts` is the command: `arguments.ts` reads its line, `command-items.ts`, `command-topics.ts`, `doctor.ts` and `inbox/` run its words, and `backlog.mjs` is its thin entry, whose header is the usage. `tick-read.ts` holds the reads made in a caller's process, `report-filing.ts` a report's filing.

## Imports

Backlog imports only the base: the config context, the modules of `loops/store/` that `seal.json` names (the hub's SQL and the way to it; access to the private store) and the shared helpers, the lock among them. Other code imports only its door.

## What keeps this page true

`seal.json` (`entries` in it names the files other code runs by path) and `page.test.mjs` in this folder:

- **The door's names:** it exports only the listed ones.
- **The imports:** none but the base, and none past the door. `pnpm contexts` fails on either.
- **The words:** no module names an ask's, a message's or a mailbox's module, a lane or the pick, but `ranks.ts` its `lanes`.
- **Outside:** no other code names a backlog file by hand, calls a backlog parser or names a module here but the door; `page.test.mjs` lists the few that do, each with its reason, and a check that only lists one by path. A test outside takes the door, a `test-` helper here, or `loops/test-support/backlog-text.ts`.
