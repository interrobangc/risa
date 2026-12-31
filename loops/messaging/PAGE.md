# Messaging

The page rewrite-review accepted on 2026-12-22 under the user's delegation (the user has not read it). Every change here is read against it.

**What it is:** messaging carries a message from one session to another, wherever each runs, and makes sure it is not lost. It also keeps what a session said, turn by turn, where other machines can read it.

**Its door** (the only thing other code may use):

- **Send:** one message to an address (a session's name, `backlog`, `coordinator`, a role with its topic, another project or machine), a reply, a console's signed send, a hand-over's send; what came of it (delivered here, on the hub, in the outbox). A send or a reply to a researcher's old name (`backlog-<name>`) is refused, naming the `researcher-<name>` up here (`renamed`, RISA-5749), never sent on by itself.
- **The mailbox:** a session's own, list, show, the marks (claimed, released, shown, done), the thread, what was sent, the move of a mailbox when a checkout moves.
- **The envelope:** a console's key, to tell its messages from a peer's. Signing, checking and the machine's key stay inside.
- **Transport:** the outbox read and its retry, the pickup and its watcher (start, stop, the record of one), a drop into a local mailbox.
- **Which machine takes a row** (`deliverHere`, `dropDue`; `loops/messaging/deliver-here.ts` holds the whole rule and the pickup only calls it): a topic's orchestrator's or planner's row, the machine whose running claim holds the topic, else one where that session is live; `backlog` and `coordinator`, a machine where that session is live, and the row waits on the hub while none is (in a project that shares the main backlog chat a `backlog` row is its coordinator's, wherever it was sent: `readerOf`, RISA-1426); any other session, where it is live; no session, the lead. The lead drops a named session's row nobody took in 24 hours; a `backlog`, `coordinator` or unaddressed row is never dropped. No machine is a project's home, and every machine's watcher runs in the one mode.
- **Mail for an area's open lead** (RISA-1427) is taken in while its session is down, on any machine, and never dropped for its age: it comes back and reads it. Which leads are open is handed in (`openLead`, `leadOpen`); unread, a send is refused and nothing of theirs is dropped. A send to a project with no checkout here asks the same (`leadRequest`), and so does a reply, for which a lead opened after the message it answers is another lead. A message to an open lead names that lead's request (`lead`), as its session name is every later one's of the area: with another open it is dropped at the pickup, and from the mailbox before that one's session opens (`clearOtherLeads`), its sender told. A closed lead may still be up on one machine while its replacement is open on another: a pickup gives a row only to the lead it is for, by the request in the record of the session up there (`leadHere`, RISA-5970), and one that couldn't read which are open leaves a lead's rows on the hub (RISA-5969). A console's message to a lead goes over the hub too, from any checkout, naming the open one, and is refused as a send is when that one is closed. A message sent again while it waits in the outbox stays the first lead's (`putAgain`). A `keep` row for a lead goes to the lead, not to its sender's machine, but for a wait's word, which is for the session there that declared it. A lead's send to its own `backlog` is refused where the project shares another's chat, naming that one.
- **The session side:** the sweep that posts new mail to a session, given how to post and who is live; the wait that blocks until there is mail (`WaitFacts`), given who is live and what is held, with its exit code and its end on a signal; mail as the lines a session reads.
- **The wait's tell:** the role a caller's wait names, told once when the wait ends.
- **The turn log:** `publishTurns`, a scan's new turns sent to the hub, given each project's rows and folders, with the cursors (`Cursor`) its caller keeps. A turn is skipped only where the hub names its number as stored (`turns.stored`), so one that comes late is never lost; a thread's files go in the order they were written, but one that fails for ten minutes on end for a reason of its own (`Stuck`) holds the later ones no more and is told to its project once a day, by the caller (`StuckTurns`). A folder that can't be read is told of the same way, and its files wait. A file set aside is `turns.kept-`, a name releases before v0.64.0 don't know: they would take what a later file has gone past for sent, and remove it.
- **Phone chat** (on for no project until `risa courier project <name> on` puts its row in `console_projects`): messages the user sends from risa-console, in a mailbox of their own on the hub.
  - Its hub operations (`consoleOps`, `hub-console.ts`): send, cancel, look up, bind, take and the rest, each one transaction judged by the hub's clock. A message is given out once: no operation returns a claimed one's text, a take is known by its token, and one whose answer was lost is looked up by its ids (`console.taken`), never made again; a bad signature is noted in the run file until the hub has it rejected. `console.switch` turns a project on or off: off waits for the sends and appends under way (it locks `console_projects`, which each has read), then in one transaction refuses what still waits and empties `caught_up_at` of its conversations, so that a reader goes back to `session_turns`; on again, one is caught up at its file's next end, but for a conversation from before that switch whose file is Risa's own copy (`rereads`, a Codex one's), which may lack what was said until then: it stays in `session_turns`, also where a turn from before comes to that table only later; a claimed message stays as it is; `console.switched` tells which.
  - The courier (`runCourier`, `courier.ts`; its decisions, pure, in `courier-pass.ts`): one process a machine, that wakes the session a message is for, answers its hook's take, and tells the hub what may never have been answered. Its beat names each session here and, of one that may take no mail now, why (`closed`, `otherOwner`), so that risa-console can send it a message another way. It keeps nothing of its own: started again, it reads all from the run files and the hub.
  - The publisher (`run-publish.ts`), the courier's second loop, on a hub connection of its own: it reads each conversation's file as it grows, twice a second, and puts what is new on the hub. How far a conversation is stored is the hub's to say, what is left to read the run files'; a restart asks for both again. A conversation two names are on is its owner's alone (`ownerOf`), so only that name's runs and finished turns count. A last line with no newline is read only once its writer is gone. A conversation is `held` while a live run is on it; read to its end once none is, it is closed, and a run file goes only after that, or 30 days after the file's last write. Another file the conversation was in, an older run's or its own launch's before it moved, is read to its end too, without moving the hub's place, and keeps its run file until then; a launch that had the conversation in two files, or comes back to one it was done with, is read from the start.
  - Its hub operations (`runTurnsOps`, `hub-run-turns.ts`): `run_turns.append`, one transaction that stores what was read from one place to the next, marks the messages in it seen and moves the place, and answers the place where the writer had it wrong; for a project switched off it stores nothing and says `off`, which ends the publishing with no fault, and what is said from then on is in `session_turns` alone; `run_turns.positions`. A turn is known by its project, session name, entry id, block and text's hash, so a resumed or copied conversation adds nothing twice.
  - Which messages a hook's text holds is told by its first line alone (`takeMark`, `readTakeMark`), and that line proves a message seen: in the conversation, no more.
  - Its socket (`courier-socket.ts`; `askCourier` asks, `NoCourier` when none listens): a session's hook asks for its mail there, the console here sends, cancels and looks up.
  - Its envelope (`console-envelope.ts`), version 2: the project is signed too; version 3 is a message with pictures, each one's type and hash signed with it. The other path's (`envelope.ts`) is untouched.
  - **Pictures** (message-pictures, RISA-6059): a message may have up to four, or be pictures alone. No agent sends one, and a lost one is never sent again.
    - On the hub (`hub-pictures.ts`: the limits, the table) their bytes come with the message in one transaction, and go in the one that ends its wait: a take, a cancel, a refusal, an expiry, a switch to off. Each courier's expiry sweeps what an older release left. The table is unlogged and out of the nightly dump, so a crash of the database empties it. A dump made by a release before `PICTURES_SINCE` would copy those that wait: so the hub refuses every picture while a project's pin (its digest), a machine's state tender, or a checkout's or worktree's pin or the `risa` link there is older, and the reason names it. A sleeping machine's pins aren't known: a dump run by hand in an older worktree there, once it wakes and while a picture waits, still copies it.
    - A courier of an older release would hand on the text and lose the pictures. So a send is refused while the session's courier doesn't say it gives them (`CourierRun.pictures`), and such a message's `text` in the table is a stand-in too long for any older take (`STAND_IN`; its own is `caption`, which the view tells): that courier gives what was sent before it, and nothing from it on.
    - The courier's third loop (`courier-pictures.ts`), on a hub connection of its own, which a send with pictures uses too, fetches those of the messages a session here may take, piece by piece, checks and saves them; what the hub cuts off or the database cancels is asked for again for as long as the message waits. A take is given only the messages up to the first whose pictures aren't settled: a hook waits two seconds, too short to fetch one. One that the hub hasn't, that isn't as signed, or that can't be saved is lost: its message goes on and says so.
    - The agent gets a line for each in the message's text, its path or that it was lost, for which a take keeps `PICTURE_ROOM` characters each: so a hand of any release shows them.
    - The files (`picture-files.ts`, the one module that knows the folder) go 7 days after a message's last was written, a half-written one after an hour. That one rule is the courier's, at its start and each hour, and tidy's (`stalePictures`, `dropStalePictures`: only the files that were judged go, so one saved meanwhile stays), which counts and drops the hub's strays too (`console.strays`, `console.sweep`).
- **Hub operations** for the store to serve: the turns' (`turnsOps`), phone chat's (`consoleOps`, `runTurnsOps`), and the mailbox's, the messages' and the machine keys' (`mailOps`).
- **How long a turn is kept** (`KEEP_MS`): on the hub, and as long a conversation that can't be read is kept to be tried.

**Run by path:** nothing. The watcher, the mailbox's move, the stop of waits, a wait's tell and the message commands are fronts' among the commands: each needs a fact of sessions or fleet, which no module here may read.

## What it must never know

- What a message means, or what its sender is waiting for. _Mistake: the hold on a report message sat in the mailbox._ The rule is `loops/attention/report-hold.ts`'s; a wait is handed it (`held`).
- What a job is: a wait's tell is the caller's follow-up running a message command (`loops/commands/wait-tell.ts`), which hands in whether the backlog session is live and how a role names its sessions (`TellFacts`).
- A session's record, its heartbeat, whether it is live or headless, who the caller is. _Mistake: the sweep read the records._ The pickup, the sweep, the mailbox's move and the stop of waits are handed theirs (`PickupFacts`, `SweepTarget`, `MoveFacts`, the record's reader). The caller hands in the sessions it may address and the caller's own name.
- Which sessions run here, what a run file holds, how one is woken, or what a program's file says: the courier is handed it (`CourierFacts`, gathered by `loops/commands/courier-facts.ts`, sessions' part by its `chatFacts`).
- Where another project or machine lives, which machine leads a project or holds a topic's claim. _Mistake: a send read the homes, the claims and the checkouts itself._ The route facts are handed in, and so is where a project's mail goes (`Where`, in `PickupFacts`): whether this machine leads, and the machine whose claim holds a session's topic.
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

- Which mail a session is shown and the inbox socket (`loops/sessions/inbox-post.ts`, `inbox-socket.ts`), the tender's mail (`tend.ts`, `tend-mail.ts`, `watch.ts`) and a Codex session's companion, which asks for the marks on a message: sessions' and dispatch's.
- `coordinator_notes`: the round that builds dispatch.
- The file mailbox is carried as it is (RISA-3494), and so are `messages --wait` and `--stop` (RISA-4279).

## Imports

Messaging imports only the base (config, shared, and of the store the modules the seal names), providers' door and jobs' door, each named in the seal once something here needs it. Other code imports only its door. `pnpm contexts` fails on either, by `seal.json` in this folder.

## Formats that must not change

Older releases and risa-console read these.

- **Files:** `.loops/.messages/m<n>.json`, `.messages-to/<name>/`, `.on-hub`, `.moved`, `.waiting.json`, the watch lock, its start stamp and the watched-inbox record, `~/.risa/outbox/`, `machine.key`, `console.key`; the courier's lock `courier.lock` and its socket, whose path and requests (`take`, `send`, `cancel`, `lookup`) risa-console and the sessions of other releases use; `~/.risa/pictures/<16 hex of the message id's SHA-256>/<place from 1>.<png|jpg|webp|gif>`, whose paths agents are given.
- **The hub:** the tables `messages`, `message_boxes`, `machine_keys`, `session_turns` and `session_drafts`, phone chat's `console_mail`, `console_pictures`, `console_projects`, `console_conversations`, `couriers`, `run_turns` and `run_logs`, the `fleet_read` views (`console_mail`'s `pictures` is how many a message was sent with) and `console_*`, the channels `messages`, `turns`, `drafts`, `console` and `run_turns`, and every operation's name.
- **The envelope:** its signature, and version 2's (HMAC-SHA256 over the JSON array of version, path, project, id, to, text and sentAt), and version 3's, below, the store ids, `wait:<id>:<key>`.
- **A message with pictures, as risa-console sends it:** the socket's line `{ "v": 1, "ask": "send", "envelope": …, "pictures": [<base64>, …] }`, at most 12 MiB and whole within 5 seconds.
  - The envelope is version 2's with `version` 3 and `pictures`, a list of 1 to 4 `{ type, sha256 }` in the order of the base64: `type` is `image/png`, `image/jpeg`, `image/webp` or `image/gif`, `sha256` the file's, in lowercase hex. `text` may be blank.
  - Its signature is the hex HMAC-SHA256, under the console key, over the JSON array of version, path, project, id, to, text, sentAt and the list of `[type, sha256]`.
  - A picture takes at most 2 MB (2,097,152 bytes), and all that wait on the hub 100 MB. Over either, or with bytes that aren't of its type or hash, the whole message is `refused` with the `reason`. An envelope of the wrong shape is an error, and so is version 3 at an older courier: nothing was sent.
  - The answer is any send's. Sent again after no answer, the request is the same one, pictures and all.
- **The commands:** `risa courier` (`run`, `status`, `off`, `on`), `risa message` and `risa messages` with every flag (`--to`, `--reply`, `--thread`, `--sent --json`, `--console`, `--json`, `--held --json`, `--done`, `--wait`, `--stop`, `--move`); the watcher's `message-pickup.ts watch` and `drop-mailbox`.

## What keeps this page true

`seal.json` and `page.test.mjs` in this folder:

- **The door's names:** it exports only the listed ones, and loads with `require()`, the pickup, the watcher, the sweep, the move, a wait and its tell on a call.
- **The imports:** none but the base and the two doors, none past this door, and never the store's `hub-ops.ts`, which imports the door.
- **The words:** no module names another area's module, a session's heartbeat, a report or the homes file; two name the records folder, only to tell a checkout by its path (`wait-stop.ts`, `watch-start.ts`).
- **The entries:** no module here runs as a process.
