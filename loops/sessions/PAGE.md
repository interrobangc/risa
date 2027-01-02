# Sessions

The page rewrite-review accepted on 2026-12-23 under the user's delegation (the user has not read it), on the stub of RISA-4782. Every change here is read against it.

**What it is:** sessions takes a request for a kind of agent with its parameters, starts it (asking agent roles what that kind of agent gets, then providers to launch it), hands back its id, and later ends, rotates and recovers it. It owns the record of every running session: a lasting seat by name, and an id per launch made before the process starts. It says, as a value, which sessions are live, which wait, and where each can be reached.

## Its door

The only thing other code may use. The code moves in by parts (RISA-5020); `seal.json` lists the names it exports so far.

- **The record:** read one or all, the names of those on disk, one that can't be read too (`recordNames`), write named fields (another area's own among them), drop one, when it last changed; the start claim; and the hold on a worktree while it is removed (`removal-hold.ts`, RISA-5882): a start or a rotation writes its own mark, then looks for the hold; the removal takes the hold, then looks for theirs, so one of the two always gives way. A rotation that found no hold goes on past a later one, which gives way to it.
- **A hotfix's opening** (`hotfix-opening.ts`, RISA-4768): the words it was opened with, for its code review, in the git folder of its own worktree, so they go with it. The start that holds the claim keeps them before it launches, and takes them back when the launch fails (`session.sh`, handed `RISA_HOTFIX_OPENING`); `keepOpening` for one with no session to start, `openingIn` to read them.
- **Liveness:** whether a record's session is live, being rotated or starting; whether one was ended for sitting idle, or ended itself with its topic at rest, which leaves its topic down, its worktree kept and its lane free (`downIdle`, `idleEndOf`, `idleDownTopics`; `idleBack` says what brings it back, `namesNothing` that the end named nothing): the mark is the dispatcher's to write, or a session's own end's, and the dispatcher's to take off when the end fails or the session is still live 5 minutes later, else the next start's to clear; the coordinator, the go-between (in a project that shares the main backlog chat, that chat, by its presence on the hub: commands' `main-chat-live.ts`) and the tender; the caller's own session.
- **Whether a role works anywhere** (`roleUp`, `rolesElsewhere`, `coordinator-live.ts`; lead-handover): live by this machine's records, else its seat on the hub beats for another machine. A hub that can't say leaves the records alone to tell. Who shares one machine's mailbox (`messages --wait`, the reports held for the tender) asks the records only.
- **Session facts** (`sessionFacts`, one value over the records, all or some named): each session's name, kind, topic, pid and start (`started`, a string: the record's field as it stands, absent when the record has none, never judged), and whether it is live and headless; asked by name, whether it runs and under which pid, when the user last typed, what it keeps in the background, and whether an ask waits under it. What reads the process table or a heartbeat runs when first asked for, once. Where to post, and the scans of a machine's sessions (`scanSessions`, `presenceFacts`, `processCwds`), load on a call.
- **What a session runs on** (`startChoice`, `start-choice.ts`), its model and that model's program together, asked by the dispatcher, a start by hand, a reopen and a rotation alike: agent roles says which model wins, by the row's flags the caller hands in (null: unread) and the record, whose `modelBy` says who chose it (`session.sh --model-by asked|row`; none, nobody).
- **What a session runs on now** (`liveModel`, `live-model.ts`, RISA-6329), on each row of `risa activity`, `risa context --all` and the hub's list: the full id its program gives (`wrote.model`), a switch made in the session followed. The record's `model` stays what it was started with.
- **The program of a start** (`programFor`, `program-choice.ts`), asked by `startChoice`, a job and a start with no record: the record's program for a session that has one (not once the machine's `agents` entry for its role, or its lack of one, names another: `programMoved`, RISA-4383; a model asked for or set by its row stays), else the program that runs the model asked for, else the machine's `agents` entry for the role, else the default one; `startRefusal` says before anything is made why that program can't run the start, and `modelProblems` what the machine check says of the models the settings name.
- **Start and reopen**, headless or hosted: which command brings a session back (`chooseFor`, `chooseMainFor`), handed what other areas know of its topic (`OpenFacts`, from `loops/commands/open-front.ts`). A model named on `open` or `rotate` (`--model`, checked by `named-model.ts` before anything ends) counts as asked for: it lasts until another is named or the topic closes, and `open` then never resumes the conversation. Whether a dead session goes on with its own conversation is one answer (`goesOn`, `saved-conversation.ts`), the opener's and the dispatcher's alike; an orchestrator or a planner whose role moved to another program never does. A hand-over asks what its next launch would be refused for (`launchRefusal`, `launch-facts.ts`) before it ends anything. A program's own words for a start are its adapter's (`startWords`); the one a script still adds is `session.sh`'s `--permission-mode`, to a start that names none.
- **A headless session for another area** (`startHeadless`, `stopHeadless`): it says what the session is, what it runs on and whose session it goes beside, with how an account is picked as a function; the answer is started, held by another session, or failed and why. Build's slices.
- **Ended background sessions** (`ended-jobs.ts`): one leaves its program's list once it is known to have ended, by the job its launch recorded, never by a name. An inbox session's job is kept at its launch (`.headless/inbox-jobs/`), and the dispatcher's tick asks `removeEndedInboxes`.
- **Whether a session is interactive** (`userFacing`, `captain.ts`, RISA-5728): whether it talks to the user itself, from its name, kind, role, starter and mark. The one answer for its persona, its prompt, `status` and the hub. The mark (`interactive`) is the user's word on the request; every start of a backlog kind writes it on the record, true or false, and a hand-over keeps it. A record with neither is from before there were marks and counts as interactive until it is handed over, unmarked from then on, which the main backlog session is told (`tellUnmarked`). An open one's mark is changed on the user's word (`session-mark.ts`, RISA-5749), by the main backlog session, the coordinator or their own terminal alone, never while it hands over. What is still to be told of either stays in the record (`markUntold`, `cameUnmarked`) until the message went, so the same command again sends one that failed, once. A hotfix has no mark: it is the user's when they started it. Nor has a lead, which always is interactive by its role (RISA-6049; its record says `false`, as a start takes no mark for one), and goes by its area, not by a person's name.
- **Away mode** (`away.ts`, RISA-5788): the fleet's one switch, the only reader and writer of the hub's `away-mode` row and of this machine's copy of it, `away.json` in the machine folder. The door says whether it is on (`awayNow`, by the copy when the hub can't be read; `refreshAway`, the dispatcher's each round), writes it (`nextAway`, `setAway`), says what the user's tap in risa-console does to it (`consoleFlip`, RISA-5792: nothing when it was written since, or is so already; judged by the hub's row alone, never the copy), and answers who may (`mayFlip`, of `callingSession`), and whose answer a card's is meanwhile (`cardAnswer`), the user's own where a session that brings their words gives them (`bringsTheirWords`).
  - **The guard** (`denyDialog`): refuses every AskUserQuestion call, away or not (RISA-6062): the console doesn't show a dialog, nothing outside the session can close it, and the session takes no message until it is answered. Its reason says what to do instead: by day, in a session that is interactive (`userFacing`), ask in text and file it after 30 seconds, or 10 minutes while the user talks with it; else file it. Three hooks give its answer, each before it writes anything of the call: the hand, the context watch, and build's for a headless slice. It is the one thing in a hook that asks the hub, only as a dialog is about to open, and for 3 seconds at most. Where the hub can't be read and the copy is missing or broken, the reason says so.
- **Requests** for a session: filed, listed, settled and withdrawn (`request-store.ts`), decided from values (`requestDecision`, `watchDecision`: the dispatcher hands in its start grace and why nothing opens), and worded (`request-text.ts`). `risa session` is `loops/commands/session-front.ts`'s. A backlog-kind session's is `asked` first: the coordinator opens it (`openRequest`), which makes it `pending` on its machine, and its asker's mailbox is told what came of it (`askerOf`, `askerText`).
- **The release cycle and the hand-over:** which standing sessions a new release restarts, handed the release and the landings (`loops/dispatch/cycle-facts.ts`); what a backlog-kind session asks for that is the coordinator's to do (`handOver`), handed the send: live or not while the project has one set up (`coordinatorKept`, `loops/shared/dispatch-names.ts`), a dispatcher restart only to a live one. Who asks is told by its own identity (`caller-identity.ts`), never by its checkout, so the user's terminal in the main checkout is no session.
- **An area's lead** (RISA-1427): its row on the hub (`area-leads.ts`, the only reader and writer of the kind `area-lead`) says it is open, whatever becomes of its session: dispatch brings that back, messaging keeps its mail. The row keeps what it was asked for with, its model, reasoning effort and the one machine it stays on, and each opening copies them to its record, where the launch reads the effort. Only `closeLead` ends one: its own `bye`, or `session close` on the user's word (`lead-close.ts`); a rotation or `risa end` doesn't. A session signs off only the lead its record's `leadRequest` opened, never a later one of the area; a lead's process may be another project's, so this project's records alone say that it is up. Its charter and record are two research notes (`leadNotes`), the charter saved and told by one command (`lead-charter.ts`): the row is marked first and has the text's hash, the user's words and who was told, so it decides between two; what a cut-off save left undone is said in `session leads`.
- **End and rotate:** what ending a session needs (`endCommand`, handed as `EndGiven` the topic's waiting items and whether it is at rest), a sign-off judged from values (`byeCommand`, handed what other areas know as `ByeGiven`), and the facts a hand-over goes on with (`rotateInto`, handed two answers of planning's as `IntoGiven`). Whether a topic closes in place of a hand-over is not sessions' to say: `rotate.sh` asks `loops/commands/close-verdict.ts` and acts on its exit code.
- **Phone chat** (`chatFacts`, handed to the courier): what of a session the courier may know, read off its record and its run file.
  - The run file (`chat-run.ts`): one a launch, reserved before a background one starts. Which conversation the launch holds, whether a turn is open, the takes under way, the messages the turn holds, what may never have been answered. No text. Every change is under one lock, never held across a call to the hub. One that can't be read costs its own session alone: that one takes no mail, and the courier reports the file to its project once.
  - What is still to be read (`chat-logs.ts`, in the same file): the conversations the launch held before a clear, and each finished turn's answer as a hash. Each goes once the courier's publisher has dealt with it, none for being one too many (but a file keeps the last 200 notes alone, for a machine with no courier); the file of a session that is over stays until then. For a project not switched on both are dropped at each pass.
  - The hand (`chat-hand.sh`, `chat-hand.ts`): the hook in every Claude launch that takes mail into the conversation at its next step. Its shell test ends it without a node start when there is nothing to do. The shell also says, last of all, that a message's text went out (`.given`): one without that was never surely in the turn, and is told.
  - The Codex hand (`codex-chat.ts`, in the companion): a session whose driver keeps a conversation file takes messages too. It looks for the flag every half second, hands each take to the thread as one `once` text whose id is the take's token, and settles it by what the driver tells: given once it `entered`; else waited for until its turn's end, an hour at most (a minute where Codex gave no answer), then told. The run file marks such a claim (`held`), so a look doesn't take its hand for gone (it gives a minute more than the hour, for a companion that is being started again), and tells the process started again by its pid, as there is no socket. A companion started again goes on with the wait that was left. Where no companion was up to bind the run file or to note a lost answer, the courier's look and its publisher's beat do both from what the driver left on the disk (`takeIn`, `chat-facts.ts`), never waiting for a run's lock, as every session's replies would wait with it; the courier's other changes to a run file wait for its lock with the thread free (`whenFree`), or leave the run to the next look; a launch neither can ask about is kept until 30 days after its conversation was last written, and told. A turn that opens leaves the one before its messages: each turn's end settles the messages given to that turn alone (`endTurnOf`), however late it is heard. Both hands take through `chat-take.ts`.
  - Whether a session takes chat: its program's sessions have a socket (`can.posts`), or its record has the field `chat`, which its driver's own spec says at a launch, a resume and a launch found again. A Codex session started by an older release has none and is refused.
  - A run file names its program, so a launch whose name another one has is still read as its own; as the file goes, so does a conversation file that is Risa's own copy (providers' `discard`).
  - Closing a run (`chat-close.ts`, `closeRun`: clear, wait or late): an end asked for by a replacement waits for the turn that holds a message, 3 minutes at most, under the 5 a rotating mark stands for. The first ask starts the limit and no later one does. `rotate-into.sh` waits (`rotate-facts.ts chat-close`); an account swap and the release cycle ask (`endWaits`), leave the session running, and the dispatcher's sleep ends when it may be ended (`endsWaiting`, `closeDue`); a session that hands over by ending itself uses `end --after-turn`. What waited ends that very process alone (`processIdOf`: launch and pid), never one that took its name meanwhile, its own launch resumed included; `--after-turn` is refused to a shell under no recorded session.
  - Not waited for: a plain `risa end` or `risa bye`, `risa rm`, a usage limit, a superseded launch, a crash. The courier tells what those leave.
- **The context watch:** a session's size and limits, the reminder, the heartbeat of what each agent does. The hook (`context.ts`) hands the watch what it needs of other areas as functions (`HookFacts`): the watcher's start, the tender's wake, a slice's hand-off, where a plan is kept, whether a command is a heavy check that must queue (testing's `heavyRefusal`; a headless slice's own hook asks nothing of the kind).
- **A hook's event** (`hookSession`): the recorded session it is from, for an area whose own hook runs inside a session (build's, a slice's).
- **Names:** a session's name from its kind and topic, and back.
- **Agent jobs, the Codex companion, the prompt facts:** the _Receiving from_ sections below.

**Run by path** (`entries` in `seal.json`): every program a hook, a settings file, an older release or a script names under `loops/sessions/`, at the same path.

## What it must never know

- Which provider is behind a session, or a program's flags: providers knows. _Mistake: liveness rules per CLI inside sessions; `--model` and `--remote-control` written by hand at each start._
- What a role's prompt, docs or model table say: agent roles knows. _Mistake: model tables copied into `job-agent.ts`._
- Which work runs next or why: scheduling and dispatch know. _Mistake: rotate ran the dispatcher's pick and spent a wave's go._
- The dispatcher's state, lock or log.
- How the backlog, a plan, a landing or a check is stored. _Mistake: the sign-off read the registry and git's status of backlog files._
- How a message or an ask is stored: it takes their doors.

**Others must never:**

- Read, write or find a record, a start claim or a heartbeat by path.
- Read the process table to find a session.
- Judge liveness from a record's fields.
- Reach past the door.

## How to abstract here

Sessions knows seats and launches, never work. Everything about work arrives as a value or an answer (close or go on, the caps, what the reminder should tell), and everything others need of a session leaves as a value. A new kind of agent is a role and an adapter, never a branch here; a new thing to know about a session is a field of the facts, never a second reader of the record.

## Receiving from jobs

Agent jobs. An agent run as a job is a session that sessions starts and hands to jobs as a command; jobs never learns it is an agent. They arrived as a move, not a rebuild (RISA-4773): the model table and the provider branches are agent roles' and providers' to take, not to grow here. Sessions keeps the words `risa job agent`.

- `agent-job.ts`: starts the job, and is its command (`run`) and its clean-up (`lost`).
- `agent-job-result.ts`: the result's words and file, and what writes it from inside the session (the Stop hook, `one-shot`). `agent-job-prompt.ts`: the prompt with its addendum.
- `side-session.ts`: whether a job's side session runs, and its stop.

## Receiving from agent roles

Arrived (RISA-4803):

- The names live sessions already wear, read off its records and handed to agent roles for a persona: `captain.ts`.
- The account a launch opens on is providers' to choose (`launchChoice`, through `accountOf` and `onAccount` in `launch-facts.ts`): under a fleet lock on an account this machine doesn't list it throws, and the launch is refused. A fresh session under a name whose record holds another account follows the lock: `followLock` moves the record first, so all that reads where it runs agrees (RISA-6345); a conversation that goes on stays on its account. The context hook reads the choice with no lock (`lock: false`): it runs on every hook and must make no hub call. So it never tells a session of a swap its launch had seen (`swap-seen.ts`, the mark `RISA_SWAP_SEEN`): the launch knew the lock, and a fresh session would open on the same account.
- The words of a hand-off when a session moves to another account, chosen by what agent roles says of how the kind hands off: `handoff-line.ts`.
- The facts for the standing roles' prompts (backlog, inbox, recovery, tidy, tender, coordinator, researcher, lead, task, hotfix): `standing-prompt.ts` gathers them (the dispatcher's pid and the peers handed in, `StandingGiven`), `prompt-facts.ts` those every prompt takes, then agent roles is asked for the text. `risa prompt` is a front's (`loops/commands/prompt-front.ts`).

## Receiving from providers

Arrived (RISA-4804): the Codex companion, `codex-companion.ts`, the command a Codex session's driver starts and talks with (`loops/providers/PAGE.md`). It reads the session's mail and its record, and passes on what the driver tells: a reading, a size, a draft, a denial. `codex-answers.ts` tells its idle thread the answers to the questions the session filed, as no background wait does there; what it told is in the one wait's heard file. `companion-gone.ts` reports one that kept dying, from the session's hook.

Not here yet:

- Whether a record is live. Providers says whether the program runs, and gives the fields it knows; sessions writes them in the record and judges it.
- A session's context size: providers reads it, sessions keeps it.

## Not here yet

Each stays in this folder, belongs to another area by `docs/context-map.json`, takes the door, and waits:

- `slice-context.ts`: build's hook, thin, at the path `RISA_CONTEXT_HOOK` names it by.

Ours, but not judged here: `research.ts`, which has no home named; the dispatcher's own fields in the record (`lander`, `landerBack`, `account`, `accountAt`), set through the door by name.

## Imports

The base (config, shared, and of the store the modules the seal names), and the doors of roles, providers, messaging, jobs and attention. Three more doors are a true need, each of a program run by path with nobody above it: fleet's (the Codex companion and the hook wake the tender), usage's (the companion passes a reading on), the backlog's (a job's one-shot run is let into its queue folder). Testing's is loaded by the context hook alone, at a Bash call, which waits for its answer (RISA-6020): a process of its own would cost every call its start. Build's door is loaded by the context hook alone, at an orchestrator's subagent's stop, to write that slice's hand-off. Two modules of areas past their round are taken by name: `loops/landing/run-log.ts` (the heartbeat logs a conversation's id) and `loops/review/skeptic-agents.ts` (a start by path gives the session its skeptics). All three run where one more process is too slow. What `leaving` names goes with its part or its area's round. `pnpm contexts` fails on any other, by `seal.json` in this folder.

**The commands its scripts start**, each because a script can be handed no function:

- `launch-facts.ts`: build's `handoff-hook.ts`, a slice's Stop hook, in the settings it writes: the program that writes its hand-off.
- `rotate.sh`: `rotate-front.ts` (the plan's saved state, outstanding runs and rows), `slice-front.ts live` (whether a slice's own session is live), `close-verdict.ts` (close or go on), `rm.sh` (the close itself), `hand-start.ts` (whether this machine may make a lost worktree again, and its claim) and `new.sh` (a topic's worktree made again when its folder is gone and origin has its branch) and `stack-lib.sh`.
- `rotate-into.sh`: `rotate-front.ts` (the hand-over's facts, a slice's slot), `slice-front.ts start` (a slice's next session), `prompt.sh` (the next session's prompt), `session-front.ts unmarked` (the main backlog session told of a session that came out unmarked), `cli.ts` (`risa inbox`, checked, then run) and the store's `brief-home.ts` (where a brief is kept).
- `end-session.sh`: `end-front.ts` (the waiting ids) and `message-pickup.ts` (drops the ended session's mailbox).
- `open-session.sh`: `open-front.ts` (what other areas know of the topic).
- `session.sh`: `cost-front.ts` (what the session spent) and planning's `builder-topic.ts` (whether its topic has a builder).

## Formats that must not change

Older releases, running sessions and risa-console read these.

- **The record:** `.loops/.sessions/<name>.json` and every field, `<name>.pending`, `.rotate.log`, `.hand-off.log`, `.end.log`. Any other file there never ends in `.json`: each release reads those as records. `.ended-index`, the ended ones a listing needn't open again (`readUnended`), is a cache, free to go.
- **The heartbeat:** `.loops/.heartbeat/<name>/{session,<agent>}.json`. **Sizes:** `.context/`.
- **Phone chat's:** `.loops/.chat/<name>/`: `<launch>.json` (`v` 1), `.bound`, `.asking`, `.stops` and a token's `.giving` or `.given`, `mail`, `lock`. Sessions and couriers of two releases read the same ones.
- **A request:** `.requests/<id>.json`, its lock and brief; `.briefs/<name>.md`.
- **An agent job's:** `result.json`, `last.md`, `pids.json`.
- **The hub:** `session_requests` and `coordinator_notes`; the views `fleet_read.sessions`, `session_list`, `session_records` and `away_mode`, and its channel `away`, told on each write of the `away-mode` row.
- **The command lines a session is found by:** `session.sh <name>`, the remote name, a resumed conversation.
- **The `RISA_SESSION_*` and `RISA_CONTEXT_*` variables**, every program's path here, and every `risa` word with its flags.

## What keeps this page true

`seal.json` and `page.test.mjs` in this folder:

- **The door's names:** it exports only the listed ones, loads with `require()`, with no config or a broken one too, and never reaches the store's `hub-ops.ts`; what reaches the hub loads on a call.
- **The imports:** none but those above, and none past the door.
- **The folders:** no file outside builds a record's or a heartbeat's path but the listed ones, each with its reason.
- **The process table:** no front reads it for a session.
- **A program's flags:** no module here names one.
- **Other areas' files:** no module here names the dispatcher's files, the backlog's or, but for a sign-off's own branch, a git ref.
- **The entries:** only the listed modules run as a process, and no script here starts a program of an area above but the ones listed.
