# Messaging

The page rewrite-review accepted on 2026-12-22 under the user's delegation (the user has not read it). Every change here is read against it.

**What it is:** messaging carries a message from one session to another, wherever each runs, and makes sure it is not lost. It also keeps what a session said, turn by turn, where other machines can read it.

**Its door** (the only thing other code may use):

- **Send:** one message to an address (a session's name, `backlog`, `coordinator`, a role with its topic, another project or machine), a reply, a console's signed send, a hand-over's send; what came of it (delivered here, on the hub, in the outbox).
- **The mailbox:** a session's own, list, show, the marks (claimed, released, shown, done), the thread, what was sent, the move of a mailbox when a checkout moves.
- **The envelope:** a console's key, to tell its messages from a peer's. Signing, checking and the machine's key stay inside.
- **Transport:** the outbox read and its retry, the pickup and its watcher (start, stop, the record of one), a drop into a local mailbox.
- **The session side:** the sweep that posts new mail to a session, given how to post and who is live; the wait that blocks until there is mail (`WaitFacts`), given who is live and what is held, with its exit code and its end on a signal; mail as the lines a session reads.
- **The wait's tell:** the role a caller's wait names, told once when the wait ends.
- **The turn log:** `publishTurns`, a scan's new turns sent to the hub, given each project's rows and folders, with the cursors (`Cursor`) its caller keeps.
- **Hub operations** for the store to serve: the turns' (`turnsOps`), and the mailbox's, the messages' and the machine keys' (`mailOps`).

**Run by path:** nothing. The watcher, the mailbox's move, the stop of waits, a wait's tell and the message commands are fronts' among the commands: each needs a fact of sessions or fleet, which no module here may read.

## What it must never know

- What a message means, or what its sender is waiting for. _Mistake: the hold on a report message sat in the mailbox._ The rule is `loops/asks/report-hold.ts`'s; a wait is handed it (`held`).
- What a job is: a wait's tell is the caller's follow-up running a message command (`loops/commands/wait-tell.ts`), which hands in whether the backlog session is live and how a role names its sessions (`TellFacts`).
- A session's record, its heartbeat, whether it is live or headless, who the caller is. _Mistake: the sweep read the records._ The pickup, the sweep, the mailbox's move and the stop of waits are handed theirs (`PickupFacts`, `SweepTarget`, `MoveFacts`, the record's reader). The caller hands in the sessions it may address and the caller's own name.
- Where another project or machine lives. _Mistake: a send read the homes, the claims and the checkouts itself._ The route facts are handed in.
- The backlog's topics, or how a role names its sessions. _Mistake: a send read both, and wrote a topic's session names by hand._ Handed in.
- How a session is told inside its program (the inbox socket, the post). _Mistake: the sweep imported sessions' post, which imported the mailbox back._ The post is a callback (`Reading.post`; `loops/sessions/inbox-targets.ts` gives it).
- A release's version rules. _Mistake: the mailbox's move took landing's comparison._ It is `loops/shared/versions.ts`'s.
- What a notice is. _Mistake: the mailbox took its counter from the notice board._ A folder's counter is `loops/shared/folder-seq.ts`'s.

**Others must never:**

- Read or write a mailbox file, a mark or the outbox by hand, or name the watch lock. _Mistakes: the dispatcher's watcher named the lock itself; the hub's drill used outbox files._
- Decide where a message goes, or check a signature themselves.
- Reach past the door.

## How to abstract here

An address is resolved from facts handed in (`SendFacts`, `ConsoleFacts`, `Caller`; `loops/commands/message-facts.ts` gathers them, and `message-send.ts` beside it is the send with them gathered); another area's act (post to a session, write a record, hold a report) is a callback or a predicate. A fact that is slow to read or can fail is a function, called only where it is needed. One command's path is held here: the watcher is started as `loops/commands/message-pickup.ts`. Messaging imports providers' door for what a program's transcript holds, jobs' door for a wait's record, and nothing above.

## Not here yet

Each stays where it is, imports only the door, and waits:

- The notice board (`loops/asks/notices.ts`, `notice.ts`, `notice-gate.ts`), the report hold and window, `loops/asks/wait-states.ts` and the reports: attention's round.
- Which mail a session is shown and the inbox socket (`loops/sessions/context.ts`), the tender's mail (`tend.ts`, `tend-mail.ts`, `watch.ts`) and a Codex session's companion, which asks for the marks on a message: sessions' and dispatch's.
- Whether a session is live and where it can be posted to: sessions' round gives them; until then the fronts gather them.
- `coordinator_notes`: the round that builds dispatch.
- The file mailbox is carried as it is (RISA-3494), and so are `messages --wait` and `--stop` (RISA-4279).

## Imports

Messaging imports only the base (config, shared, and of the store the modules the seal names), providers' door and jobs' door, each named in the seal once something here needs it. Other code imports only its door. `pnpm contexts` fails on either, by `seal.json` in this folder.

## Formats that must not change

Older releases and risa-console read these.

- **Files:** `.loops/.messages/m<n>.json`, `.messages-to/<name>/`, `.on-hub`, `.moved`, `.waiting.json`, the watch lock, its start stamp and the watched-inbox record, `~/.risa/outbox/`, `machine.key`, `console.key`.
- **The hub:** the tables `messages`, `message_boxes`, `machine_keys`, `session_turns` and `session_drafts`, the `fleet_read` views and `console_*`, the channels `messages`, `turns` and `drafts`, and every operation's name.
- **The envelope:** its signature, the store ids, `wait:<id>:<key>`.
- **The commands:** `risa message` and `risa messages` with every flag (`--to`, `--reply`, `--thread`, `--sent --json`, `--console`, `--json`, `--held --json`, `--done`, `--wait`, `--stop`, `--move`); the watcher's `message-pickup.ts watch` and `drop-mailbox`.

## What keeps this page true

`seal.json` and `page.test.mjs` in this folder:

- **The door's names:** it exports only the listed ones, and loads with `require()`, the pickup, the watcher, the sweep, the move, a wait and its tell on a call.
- **The imports:** none but the base and the two doors, none past this door, and never the store's `hub-ops.ts`, which imports the door.
- **The words:** no module names another area's module, a session's heartbeat, a report or the homes file; two name the records folder, only to tell a checkout by its path (`wait-stop.ts`, `watch-start.ts`).
- **The entries:** no module here runs as a process.
