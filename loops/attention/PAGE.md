# Attention

The page rewrite-review accepted on 2026-12-23 under the user's delegation (the user has not read it), on the stub of RISA-4784. Every change here is read against it.

**What it is:** attention puts questions, cards, reports and notices in front of the user, and brings back the answers.

## Its door

The only thing other code may use. The code moves in by parts (RISA-4986); `seal.json` lists the names it exports so far.

- **An ask:** file one (a question with its options, recommendation and default; a report; a card), read, list, rank, answer, settle a due default, dismiss, and what stands of it as a value (awaiting, answered, decided for you, dismissed, its `blocks` mark). An answer a session gave while away mode was on names it: `acceptedBy` on a card, `awayBy` on any other question, which is no go of the user's (RISA-5788); who may give one is sessions' rule, asked by the commands.
- **A checkout left behind** (`unseenFrom`, RISA-6350): one with old asks of its own in files while its project's are on the hub. `risa ask` files nothing there and says so; only `risa asks --move`, at the user's word, ends it.
- **The user's word** (RISA-5747): a question that is the user's (`isUsers`: marked, a card, or one that won't default) takes a session's answer only on what they said or a standing order of theirs, which the ask keeps (`said`, `onOrder`). One on an order is decided for them, and never approves a card or a tag proposal. Judged under the ask's lock, an answer from elsewhere included; who answers, and whether an order holds, is handed in. Exempt: a triager's settle, by its own rule, a card's `acceptedBy`, and the tender's close-out of an idle lane.
- **A report its filer keeps true:** every report of one asker, the archive's too (`reportsOf`), and its end once what it tells of is over (`endReport`): marked `ended`, where the tidy's end is marked `expired` and the user's dismissal is neither. Those on standing sessions have a topic of their own (`KEPT_TOPIC`), retired by age only; one the user dismissed is archived only once its filer ended it.
- **Reaching the user:** from handed-in facts of who is live and who waits, who tells the user of an ask as it is filed, which questions ring the phone (judged `now`, held for nobody, the user not typing), which asks are relayed and by whom, which are held for the tender or the coordinator, what is overdue; the marks of each. Only a console rings: the claim that lets one alone push a question, and its mark once sent (`asks.claimPush`, `asks.pushSent`); it touches none of the marks above.
- **The verdict:** the backlog session's word on whether a question needs the user now or can wait, and when one it didn't judge is shown anyway (`shownNow`; the hub's `ask_shows` is the same rule). Only `now` rings; it never says whose a question is (`needsUser`).
- **The wait:** wait for one ask's answer, watch for new ones.
- **Answers from elsewhere:** an answer given on another machine or in the console, applied here. One a session filed in away mode is judged again by the ask itself: a card takes only its `acceptedBy`, and an older release's dispatcher refuses every such entry (its `askedAt` is null, the ask's time in `sessionAskedAt`). The named session's `answer` in its own project is filed so too, so the user's earlier answer stands.
- **Reports:** send a report, file one (the backlog is called to file it, messaging to tell of it), the hold of a report for the tender, the signal. Handed in, as ports: the send, the run log, the backlog's notices, whether a commit is in a release.
- **The notice board:** raise, list, withdraw, the gate's lines for a session and for status.
- **The tidy:** expire, archive, mark overdue, given which topics are done and which commits landed.
- **Formats:** an ask's lines for a list, a review, an archive.
- **Phone notices** (`hub-phone.ts`): what rings the user's phone beside a question: a ping they asked for, an alarm for an outage, the line that says it is over, a usage warning. Its words come from who files it; its lapse, who may send it, and one open alarm per outage (by tag) are kept here. `ring`, `endAlarm` and `openAlarms` (`phone-ring.ts`) go to the hub, or with it down through the machine's own sender (`phone-send.ts`), which `checkSender` only asks whether it could; what rang so waits in `phone-kept.ts` until `fileRang` files it. They are no notices of the board and no `notice` asks. The devices signed up for pushes are one record (`PHONE_DEVICES`), stored as a console gives it and never read into.
- **Hub operations** for the store to serve: the asks', the answers', a console's push claims' and the phone notices'.

A listing is handed `owed`, whether an answered ask is still owed a look by whoever asked: it has no default, as a listing that forgot it would drop a late card in silence.

**Run by path** (`entries` in `seal.json`): the notice command, `notice.ts`. The ask, report and signal commands are fronts among the commands: each needs a fact of sessions, landing or jobs, which no module here may read.

## What it must never know

- How the backlog stores or matches an item, or what state a topic is in: it hands a report to backlog's door, and is told what became of it. _Mistake: the tidy read rows, archived topics and items, and judged a topic idle._
- How a message travels: messaging knows. _Mistake: a report imported a command's send._
- What an answer sets off: whoever asked knows. _Mistake: the listing read whether a card was answered as carded, and the card's gate judged a go._
- A session's record, its heartbeat, the process table, who the caller is. _Mistake: the relay looked for sessions by name in the records._
- What a skeptic is or how one is run: it keeps the verdict it is handed.
- What landed, or how a release is tagged. _Mistake: the tidy asked git for ancestors._ The rules on landing reports are carried, not to grow.
- What a job is. _Mistake: a lost job's report was put together here._

**Others must never:**

- Read or write an ask's file, the queue, the shown list or a notice's file by hand.
- Decide who relays or pushes an ask.
- Reach past the door.

## How to abstract here

Attention keeps the ask and decides how it reaches the user. Everything it needs to know about the world arrives as a value (the sessions, the done topics, the landed commits, a skeptic's verdict); a fact that is slow to read or can fail is a function, called only where it is needed. Everything an answer causes is the asker's, who reads the answer as a value. A new kind of thing to show the user is a kind of ask with a port, never a branch on who asked.

## Another project's asks

The main project's backlog session relays the questions of each project that shares it (RISA-1426). So where asks are kept is a value, `AsksAt`: a folder, or `{ project }`, that project's rows on the hub. Those are listed, read, answered, marked and dismissed from there, never filed. Which projects share and who may name one is commands' to say (`shared-asks.ts`), and who is live is handed in. Ids repeat across projects, so every list or file of ids holds the project too: `<project>/<id>`.

## Receiving from backlog

Filing a report and telling of it is one act, and attention's: it calls backlog to file and messaging to tell (RISA-4693). With unblock comes the reading of an ask's state, answered or dismissed, as a value (RISA-4799): dispatch gathers the states, and backlog judges what waits on them.

## Not here yet

Each stays where it is, imports only the door, and waits:

- The `ask`, `asks` and `answer` commands: fronts in `loops/commands/` (`ask-front.ts`, `ask-filing.ts`, `asks-front.ts`), with `ask-facts.ts`, which joins what sessions says of who is live with the backlog's rows.
- Dispatch's ask steps, sessions' tend, watch and wait-any: they take the door.
- Whether an ask holds its topic (`holdsTopic`): scheduling's round.
- `asks-import.ts`, the one-time move of a folder's asks to the hub: carried as it is, taken by its path, never through the door. It keeps imports from above (fleet, sessions and a store write).

Held, not built here: the restore drill and the pruning of archived asks (RISA-1540, RISA-1591), retiring the git fallback (RISA-1827), retiring the backlog session's relaying (RISA-3041), retracting an answer recorded in error (RISA-3955), an item waiting on a report (RISA-3215). The door must not block them.

## Imports

The base (config, shared, and of the store the modules the seal names), messaging's door and backlog's door, each named in the seal once something here needs it, and nothing above. Other code imports only its door. `pnpm contexts` fails on either, by `seal.json` in this folder.

## Formats that must not change

Older releases and risa-console read these.

- **An ask's files:** `.loops/.asks/a<n>.json`, `archive/`, `aside/`, `.on-hub`, `.queue/q<n>.json`, `.shown.json`, `.watch-seen.json`, the per-id and importing locks.
- **A notice's files:** `.loops/.notices/n<id>.json`, its counter `.seq` and `.seen/`.
- **On the machine:** `~/.risa/phone.json` (`phone-kept.ts`).
- **What a sender is handed:** one notice as JSON on stdin, `--devices <file>`, `--check`, and its exit codes (`phone-send.ts`).
- **The run log:** the `report` and `signal` events in `.run-log.jsonl`.
- **The hub:** the tables `asks`, `answers`, `ask_pushes` and `phone_notices`, the views `fleet_read.answers`, `fleet_read.asks_needs_user`, `fleet_read.asks_open`, `fleet_read.asks_ranked`, `fleet_read.phone_notices` and `fleet_read.reports_held`, the channel `asks`, and every operation's name.
- **The private store:** nothing now; an older release's `<project>.answers.json`, its name ending on the door (`ANSWERS_SUFFIX`), is only cleared (`risa db clear answers`).
- **The commands:** `risa fleet push` and its JSON; `risa ask`, `asks`, `answer`, `report`, `notice`, `notices`, `card`, `ping` and `alarm` with every flag.

## What keeps this page true

`seal.json` and `page.test.mjs` in this folder:

- **The door's names:** it exports only the listed ones, loads with `require()`, and what no hub call needs only on a call (the reports, the wait, the notice board, the report hold, what an ask says to an item that waits on it), and never reaches the store's `hub-ops.ts`, which imports it.
- **The imports:** none but the base and the two doors, and none past this door.
- **The words:** no module names another area's module, a session's heartbeat or records folder, the process table, a skeptic's record, a backlog file or a git ref; only `notice.ts` runs git, to read its branch.
- **The entries:** only the notice command runs as a process, and only the front door's glue and the landing script name it.
- **The move to the hub:** `asks-import.ts` alone imports from above, by the seal's `leaving`; the three files that take it are listed, and no module here is among them.
- **What moved:** no file names a module at its old place, but the listed ones that read an older release.
