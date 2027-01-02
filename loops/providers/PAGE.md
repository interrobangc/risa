# Providers

The page accepted by rewrite-review on 2026-12-22 under the user's delegation (RISA-4804). Every change here is read against it.

**What it is:** providers runs an agent CLI for a caller: it launches, resumes, sends to, stops and finds a session of one CLI, reads what that CLI wrote (turns, size, usage, login signs), and knows what an account is and how to log one in. Each CLI is one adapter behind one interface; a third CLI is one new adapter and nothing else.

**Its door** (the only thing other code or projects may use):

- **A program's adapter,** by its id (a record that names none is the default program's); **the program that runs a model** (`programOfModel`: each adapter says which model names are its own, and a name none or two claim is refused), **why a start of a given shape can't run, before any launch** (`adapter.refusal`: the same rule its launch refuses by), and **what it can do:** remote control, live input, attach, skills, a sandbox, usage it reports, whether a service of its own runs its background sessions (and may move or drop one), a companion, whether it runs on any of the accounts the machine lists or on one of its own, agents a session starts itself, a permission mode, a socket for posts (and the hook events that show where it is), being woken by what it left in the background, and where a one-off's last message is. A program this release doesn't know can do nothing.
- **The words it is opened with,** read by the program that takes them, and made by it for a start (`startWords`, all but the prompt); the remote-control name on a process's line (`remoteName`); the command its record names; whether the one installed is new enough.
- **Launch, resume, stop, remove, attach, send.** A launch has one shape for every program: names, folder, prompt, model, effort, permission mode, tools, drops, agent definitions, plugin folder, hooks, environment, extra writable folders, account, and what taking posted mail needs. It takes no kind and no role. An adapter turns it into its own arguments, or refuses what it can't run. In a terminal the caller runs what the adapter answers: a command line and an environment. A resume of a program with no service of its own is handed a launch too, as one now would be: only the conversation's own stays (its thread, model, account and the variables the caller names, `keeps`), so access and hooks are never an older release's (RISA-6394).
- **Alive:** whether a session runs, and under which process now; which processes are ours, and which of ours another runs under; whose conversation a process holds, and an environment free of the session it was started from; the background job a shell runs in, and its stop; the finding of a launch whose caller died.
- **What a program's sessions ran,** where it has a driver here (`codex-commands.jsonl` in the launches' folder, `codex/commands.ts`): each command's start and end, its input and what was refused, no output, kept past the session. A session the caller gives `fullAccess` runs with no sandbox; who gets it is the caller's.
- **A one-off run,** and why the program itself is out by one that failed (`adapter.outage`: logged out, its allowance or credits used up, not installed; null for any other failure). An outage is noted once an account and machine (`noteOutage`, which gives its start to the one run that is to tell, `outageKey`, which names it, and `outageTold` once someone heard) until the program answers again (`clearOutage`): whom to tell is the caller's. A failure no adapter knows is counted a model (`noteFailure`), and is news from the third in a row until told (`failureTold`) or the model answers (`clearFailures`).
- **What a program wrote** (`adapter.wrote`): a session's turns and last lines, the model it runs on, its size, its usage, its login signs, whether it ends on a notification, a subagent's run and the commands refused in it; where its logs are; and how its files follow a moved checkout. The caller names the session or the folder; the adapter knows the file. **A hook's input** has one shape for every program.
- **A try** (`trySession`): one small real background session, opened, heard and always ended, to see that they work on this machine.
- **Accounts:** the current one and its state file; the folder a session gets, from the repo's pin, the account its record names (the caller hands it in) and the current one, and the environment it starts under; an account's links and set-up; a login the API refused; the fleet's account mode, one row on the hub (`fleetModeNow`, `fleetLock`, `readFleetMode`, `setFleetMode`). A fleet lock changes the order: the override variable, the account the record names, then the locked account, and neither the repo's pin nor the current account is reached. What starts a session asks `launchChoice` (and `startEnv`, which does), which refuses on a machine that doesn't list the locked account (`lockRefusal`); what only reads the choice asks `accountChoice`, which never refuses, and a hook passes `lock: false` so it makes no hub call. Whether a choice follows the current account is `followsCurrent`: one made by a pin, a record or the lock doesn't. Each program answers for its own (`adapter.account`): whether one is logged in, the line that logs it in, why a start on it is refused, its plan, the key that tells its account from any other's, and, where the program can be asked with no session open, its limits (`limits`: slow, and what it can't read is said, never a 0).
- **Claude's memory of a project:** made one with its store's copy, what that would do, retired, turned back, and the line that says what is left to move.
- **The command,** the same answers for shell callers, and whether the default program answers.

It never exports a test for one program's name. `risa account` stays a word: a front runs it.

## What it must never know

Each rule prevents a mistake already made once.

- What a role is or gets: launch takes the model, tools, drops and agent definitions as lists from the caller (who asked agent roles). _Mistake: the launch arguments choose by kind inside `session.sh`; settings per kind built twice (`host.ts`, `headless.ts`)._
- Mailboxes, topics, the tender, the hub (but the one row that is the fleet's account mode, `fleet-mode.ts`): an adapter that must take mail into a turn or tell someone at a turn's end runs commands the caller hands in. _Mistake: the Codex driver claims, delivers and releases mail itself and wakes the tender._
- Where readings are kept: an adapter returns usage and size readings; the caller stores them. _Mistake: the driver writes usage's and context's files._
- Lanes, budgets and which account a lane gets: scheduling's placement. Providers knows what an account is, its links, login and env only. _Mistake: a record's account outranked a swap (RISA-1508)._
- The environment its starter happens to carry. _Mistake: an inherited `CLAUDE_CONFIG_DIR` opened sessions on the wrong account (RISA-4379)._

**Others must never:** branch on a CLI's name, build a launch or resume command, match a CLI's processes, end one by signal, or read a CLI's files. _Mistakes: missed background sessions (RISA-4463, RISA-4491); the job host resumed a session ended by signal (RISA-4382, RISA-4340); five areas read `.claude.json`, transcripts and driver state themselves._ They ask what a program can do, not which one it is.

## How to abstract here

What one program needs and another doesn't is a capability to ask about, or a command the caller hands in. A test of a program's name outside its adapter, or a launch that takes a kind, has failed this page. A made-up third program in the door's tests, one file and no other change, is the proof.

## The companion

A session's driver has mail to take in and things to tell, and knows neither a mailbox nor a record. Its launch names a command, the companion. The driver starts it, talks with it in JSON lines, one object a line, and ends it when it ends itself.

- **The driver tells,** of the session's own thread alone (a helper agent's, Codex's own, has only its commands on record, its sandbox denials and its refused login told; RISA-6373): first whose session it is; then a turn's start and end, idle (and when it has been idle long enough to be woken), a draft stored, a usage reading, a size, a sandbox denial, a text taken or refused. Its first line names the thread, the running turn and the launch's conversation file.
- **It is told:** a text to take, with an id; that an idle thread may be woken; or that the session is over, with why. Before a text, a note to hold under its id until that text is settled: what a companion needs to finish or give back its claim if it dies.

A text may be handed over **once** (`once`): one that must never reach the thread twice. After a failed steer it starts a turn only where the program itself refused it as its turn was over. It is told as `refused` only where the program surely never had it, `unsure` where it may have, and `entered` once the program says it is in the thread and its line is in the conversation file, from which the hub marks it seen; nothing undoes that. One that is in the thread while its line can't be written yet is told as `confirmed`, which ends any wait but that one. A turn's end waits until each of its texts' lines is in that file or given up. It names the once texts given to that turn, which of them entered, and its last answer, by id and hash. An answer that can't be written at once is told too (`unsaved`), before the driver tries again, and a note of it is left beside the file, or in a folder of its own (`.chat-lost`) where that one takes none (`chat-lost.ts`), for when no companion is up: whoever hears it looks for it in the file 10 seconds later, when no more tries are made. Such an end and such an answer are told again at each start of the companion until it says it has them. Any other text keeps the rule before: what follows is of those.

A companion that dies is started again, and is told the notes not settled and how far each text came: it gives back what the driver never took. One that keeps dying is logged and given up, and its starter hears of it: the driver's state says so. The session goes on without it. While anything is owed to it, a turn's end or a text not settled, it is tried again every five minutes. When its idle thread is next due, the driver tries the companion once more, and wakes by itself if that dies too, a few times at most until the companion itself says to go on: each turn is paid for, and nobody can say whether the session is over. After that it only keeps trying the companion. A driver that dies after its CLI took a text and before it said so gives the claim back, so a resumed session may see that text twice.

## Claude's memory

It came from backlog (`backlog/PAGE.md`, RISA-4799): its copy to the private store, its retirement, and the check that keeps retired memory off, which a launch runs by path. `risa backlog memory` stays a word: `loops/commands/backlog-front.ts` runs it, and says where the preferences live. These files alone may import the store, and may name the config's `inbox` group and that command.

## Kept for sessions already running

A session outlives a release: the next one still finds, stops and resumes it, on the same account. So these names and shapes stay:

- `.headless/<name>.*` and what the driver answers on its socket; `account.json`; `login-refusals/`.
- The record's fields `cli`, `bgId`, `configDir`, `account`, `sessionId`, `pid`, `started`, `launchId` and `settingsFile`. The record is sessions': an adapter hands back the fields it knows and writes none.
- `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and every `RISA_*` name.
- The path of each hook script a settings file names.

**A reader outside Risa:** risa-console reads Claude's transcripts, found by the heartbeat's `transcript` field. The field and what it points to stay until the console asks Risa instead.

## Not providers'

- Choosing an account for a lane: scheduling's.
- The account facts fleet publishes: fleet's.
- A plan's label and its drain line: dispatch's.
- A session's record, and whether a record is live: sessions'. Providers answers for the program.
- A process that is nobody's in particular (the table, a start time, ending a tree): the base's.
- Which model a role wants: agent roles'; the caller asks which program runs it.
- Prices, a topic's share, the ledgers and the stored readings: usage's.
- Codex as the reviewer of a pull request: review's.

## Modules

- `adapter.ts`: the one interface.
- `adapters/<id>.ts`: one file a program, `claude.ts` and `codex.ts`. No list names them.
- `codex/`: the Codex adapter's driver, a process a session. `driver.ts` runs the thread; `app-server.ts` and `rpc.ts` talk to the CLI, `control.ts` answers its socket, `companion.ts` runs the companion, `wake.ts` times an idle thread and knows the driver's own words from a person's (`driverWrote`), `turns.ts` keeps its turns and draft, `chat-file.ts` writes the launch's conversation file (each message under its ids; one that can't be written in 5 seconds is given up) and `chat-read.ts` reads it for the courier's publisher, `turn-facts.ts` knows what became of each turn's texts, `owed-texts.ts` has the next turn go on with what one cut off by a refused login was given, `files.ts` names its files, `hooks.ts` writes its hooks (a thread whose hooks Codex can't list or trust isn't started, RISA-6389), `home.ts` and `login.ts` know its home and login, `limits.ts` asks an app-server of its own for the account's limits, `words.ts` reads and makes the words a session is opened with, `outage.ts` reads why a failed run says it is out, `log.ts` reads the CLI's log and limits, `wrote.ts` answers what is asked of them.
- `claude/`: Claude Code's own. `home.ts` knows its folder, state file, environment and trusted folders, `login.ts` its login, `limits.ts` asks its `/usage` for an account's limits, `words.ts` reads and makes the words a session is opened with, `version.ts` says whether it is new enough, `settings.ts` makes the settings a session is launched with, `links.ts` what a backup account shares with the main one. `logs.ts` finds its logs, `turns.ts`, `usage.ts` and `agent-run.ts` read one, `move.ts` renames what names a moved checkout, `wrote.ts` answers with them. `try-session.ts` opens the one small session of a try.
- `accounts.ts`: the current account and its state file, the folder a session gets, the environment it starts under.
- `fleet-mode.ts`: the fleet's account mode, the only reader and writer of the hub's `account-mode` rows; what a mode means for a start is scheduling's.
- `login.ts`: what is asked of a program's accounts, and how long an answer is kept; `login-refusals.ts` keeps the logins the API refused.
- `ask-run.ts`: what the programs' askings of an account's limits share.
- `outages.ts`: which programs are out on this machine, by account, and which models keep failing for a reason nobody knows.
- `transcripts.ts`: what is asked of what a program wrote (`launchLog` and `lost`: what a driver left on the disk of a launch, by which sessions knows its conversation with no companion up; `discard` removes a conversation file that is Risa's own copy, once sessions says nobody needs it; a program whose files are its own has none); `log-lines.ts` reads a log as it grows, for each of them; `hook-input.ts` reads a hook's input.
- `memory-copy.ts`, `memory-retire.ts`, `memory-retired.ts`: Claude's memory in the store, its retirement, and whether it is retired.
- `processes.ts`: whose process a command line is, over every program: the lists, the walk up, the conversation one holds, the caller's own background job, a launch left running.
- `command.ts`: the door's answers for shell callers.
- `registry.ts`: which programs there are, by the folder's file names (`loops/config/names.ts` reads them, so the machine's config knows the ids without loading one), each loaded when first asked for; what one can do, and which run on the machine's accounts.

## Imports

Providers imports only the base: the config context, the shared helpers and, for the memory, access to the private store; and, for the fleet's account mode, the store's `hub-kinds.ts` and `hub-outage.ts`, loaded on a call. Other code imports only its door.

## What keeps this page true

`seal.json` and `page.test.mjs` in this folder, which come with the door:

- **The door's names:** it exports only the listed ones, and temporary ones, each kept until the part it names.
- **The imports:** none but the base, and none past the door.
- **The words:** no module names a role or a kind, a mailbox, the tender, a topic, a lane or a budget.
- **A program's id** in quotes or tested in a shell script, outside this folder and a short written list fails the build (`loops/checks/provider-names.ts`).
