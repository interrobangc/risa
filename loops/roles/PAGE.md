# Agent roles

The page accepted by rewrite-review on 2026-12-22 under the user's delegation (RISA-4803). Every change here is read against it.

**What it is:** agent roles says what each kind of agent is: what it gets (model, limits, tools, settings to drop, agent definitions, whether a person attends it), its prompt text from facts handed in, its docs, and its persona. It is text and tables: it gathers nothing, starts nothing and acts on nothing.

**Its door** (the only thing other code or projects may use):

- **Describe a role,** given the facts it depends on: the occasion (opened, reopened, rotated, requested, run as a job), the row's flags, the model already recorded, the project's and the machine's settings. It answers the model wanted per provider, the reviewer models of a role that reviews (in order, each with its effort; such a role has no usual model as a job: review picks one by who wrote the work), the context limits, the tools allowed and refused, what is dropped, the agent definitions, whether a person attends it, how it hands off, which role the kind counts as on each occasion, and the prefix of its name; and, from a name, its kind.
- **A kind's prompt,** given that kind's facts: the whole text, or a fault and nothing, never half a prompt.
- **A role's or a skill's doc,** whole or one section, with a project's additions, and the check of a project's own role docs.
- **Persona and label,** given the names already worn.
- **The preferences doc,** by its home: its text, its copy pulled, saved and shown, and the orders in it, each with what carries it.
- **Which role a prompt's text belongs to,** and which slice of a topic.
- **The command,** the same answers for shell callers.

The words `risa doc <role> [section]` and `--extras`, the skill names `risa:*` and the section headings a project merges into are part of the door. It reads these keys of a config handed to it: `roles.<role>` (`additions`, `replacement`, `context`, `session.keep`) and `builder.default`.

No model named for a provider means the account's own default there.

## What it must never know

Each rule prevents a mistake already made once.

- Which CLI can run a model, or how a CLI is told anything: it names what a role wants per provider as data; providers refuses what it cannot run. _Mistake: an `opus` default reached Codex (RISA-4044)._
- Whether a session starts, or anything live: slots, leases, waits, records, pids. _Mistakes: `prompt slice --continue` claims and waits for a slice slot inside prompt composing; an empty prompt opened a session with no orders (RISA-3557)._
- Where a fact comes from: rows, plans, hotfix records, peers, ranks, live waits, side-repo names are handed in by the caller. No read of backlog, sessions, jobs, fleet or landing.
- Which names other live sessions wear: the caller hands in the held names. _Mistake: the prompts' `flavor-line.ts` imported `sessions/captain.ts`._
- Jobs and sandboxes. _Mistake: a planner job's role rule lived in `job-agent.ts` (RISA-3754)._

**A lead** owns one area for the user until it is closed, and changes nothing itself: it asks the coordinator, and talks to the user in its own chat (RISA-1427, RISA-6049). It runs as a backlog-kind session, told from the others by the role in its record, with a planner's context limits. No kin of the machine that leads a project.

**Whom a person attends** turns on facts for three: a hotfix by its starter, a researcher and an extra backlog session by their mark (`attended`, RISA-5728).

**Others must never:** decide by a role's name. A model, a limit, a tool list, "tender and coordinator count as backlog", a name's prefix: each is asked of describe. _Mistakes: model tables copied into five areas; a test for `plan-` scattered through dispatch and `bye.ts`._ Nor compose a role's prompt themselves, nor tell a session's role by its prompt's opening words. And the base never imports this area: the role and flavor names are data it collects.

## How to abstract here

A fact a role's answer or prompt depends on is a value the caller hands in, and a missing one is a fault. A function here that takes facts and then reads one itself has failed this page. A new special case for a role is an entry in the table or a section chosen from a fact, never a test of a role's name elsewhere.

It reads its own Markdown, and the additions named in the config it is handed. **One exception:** the preferences doc, below.

## The preferences doc

It came from backlog (`backlog/PAGE.md`, RISA-4799): its home in the private store or the repo, and its copy in a worktree. `risa backlog prefs` stays a word: `loops/commands/backlog-front.ts` runs it. These two files alone may import the store.

**Its orders** (`orders.ts`, RISA-5777): each bullet at the left edge is one, and ends in what carries it: `[risa: <id>]`, `[code: <file>]` or `[agents only: <why>]`. `ordersIn` reads them, `aboutRisa` tells those about how Risa works, `unmarked` gives one without its mark. A save refuses an order with no mark, and asks the caller (`known`) whether what a new or changed one names is there: this area reads no backlog.

## The model of a session

One rule for a start, a restart and a hand-over (model-override, the user, 2026-12-29); the first that names one wins:

1. **The model asked for** at the start (`asked`), kept through every later start of the session.
2. **The model its topic's row sets** (`flagged`, `flags`): a lander row's setting, `builder-fable`, `builder-codex`, `planner-codex`, `design-fable`; of two that count for one role, the first in the table.
3. **The model it last ran on** (`recorded`), unless the row put it there and, read now, no longer does, or the machine's `agents` setting now names another program for its role. A row that can't be read (`flags: null`) takes nothing off.
4. **Its role's usual one.**

The tender, the coordinator and the inbox have neither 1 nor 3, a slice only 4, a recovery session only 3. On a program Risa names no models for, the machine's entry comes before 3. The answer names who chose the model (`modelBy`: `asked`, `row` or none); the session's record keeps that and hands it back as `recorded.by`, and nothing but `describe` judges it. A conversation that is resumed keeps its own model.

## Where today's programs disagree

Kept as they are, each answer in the table under the occasion that tells them apart. Settling one is RISA-4812's, held for the user's pick.

- **A review's model:** Opus as an agent job; Sonnet for the lander's review.
- **No role or recorded model:** an agent job gets Sonnet; a session opened again gets Opus.
- **A recovery session with no recorded model:** the account's default.
- **A machine's `agents` entry for Claude:** its model counts for a one-shot job; a session opened, rotated or started by the dispatcher ignores it. A Codex entry's counts for both. A model named at a start (`--model`) wins over the entry for a job, and its program is the model's.
- **The tender and the coordinator:** roles of their own for limits and drops; the backlog's for the login and for the account a start opens on. A running one whose account is looked up, or a closed one opened again, counts as its own role.
- **A side session's settings:** headless, it gets the orchestrator's settings file, permissions included; in a tab, only that file's hooks and status line.
- **A slice's, the tender's and the coordinator's settings:** a slice gets the settings file headless and none in a tab; the tender and the coordinator get it in a tab and none headless.
- **A planner's role:** `planner` for limits, drops and the login; `topic-planner` in the machine's `agents`, where `planner` is the one-shot job.
- **A session's kind from its name:** a start knows every kind; a rotation knows the planner, orchestrator, slice, inbox and backlog, and refuses the rest.

## Not agent roles'

- `risa prompt <kind>` as a command: it stays a word. The area that starts the kind gathers the facts, does any act first, then asks for the text: sessions for the standing roles, build for the topic roles. The skeptic's brief is review's.
- Filling a text's marks and reading its headings: the base's.
- The short texts code fills for one job (the lander's review, a version bump): they are orders for a job, and belong to the area that owns it.
- Which kinds are kept alive, watched or counted: dispatch's, sessions' and cost's. That is a session's life, not what a role is.
- Session names and start reading: sessions'. The slice's brief and fields: build's.
- Which program runs a model: providers'. Agent roles says which model a role wants; the caller asks which program runs it.
- Writing settings files and start commands: providers'.

## Modules

- `door.ts`: what others import.
- `docs.ts`: a role's or a skill's doc, and the check of a project's own.
- `doc.ts`: the `risa doc` process, on the config it loads.
- `table.ts`: the role table, data alone: each role's and session kind's models, by provider and occasion.
- `names.json`: the kinds, the headless ones, the machine's agent roles and the flavors, collected by the base (`config/names.ts`), which names no role itself.
- `describe.ts`: what a role gets, what it counts as, and a session's name read and made, from the table and the facts handed in.
- `role.ts`: the same as a process, for shell callers: every fact by argument, or a session's name.
- `prefs-home.ts`, `prefs-copy.ts`: where the preferences doc lives, and its copy in a worktree.
- `persona.ts`: the flavor packs, who a session is given the names already worn, its label, and its line, whose words are `persona.md`.
- `prompt.ts`: a kind's prompt from its facts: the standing roles' (backlog and its guide, inbox, recovery, tidy, tender, coordinator, researcher, lead, task, hotfix) and the topic roles' (planner, orchestrator, builder, slice). A prompt holds who the session is, its rules and guards and when to open each skill; the steps are the skills' (`loops/plugin/skills`), and each kind has a word limit (`loops/commands/prompt-size.test.mjs`).
- `compose.ts`: how a prompt is put together: its values, the sections it chose, and the rules several share.
- `kinds/`: each kind's facts and the sections they turn on.
- `words/`: each kind's words, and `shared.md`, the rules several print.
- `opening.ts`: which role a prompt's text belongs to, by how that role's own words open, and which slice's agent it was given to.

`seal.json` names the files run by path, `doc.ts` and `role.ts`, as `entries`.

**Names still written out elsewhere, on purpose:** a line that shows a person a command or makes a name from a topic it already holds (`prd-<topic>`); `rm.sh` and `rotate.sh`, shell that would pay a process start for one prefix; and `session.sh`'s hotfix conversation id and orchestrator's builder field, which are what a session's record holds, not what a role gets. A step a session or a job takes by its kind stays with that step: what `bye` checks, what a request needs, which folders a planner's job may write.

`loops/docs/` and `loops/plugin/skills/` are this area's too. They stay where they are: sessions, the size budget and the projects' configs name those paths.

## Imports

Agent roles imports only the base: the config context, the shared helpers and, for the preferences doc, access to the private store. Other code imports only its door.

## What keeps this page true

`seal.json` and `page.test.mjs` in this folder:

- **The door's names:** it exports only the listed ones, and temporary ones, each kept until the part it names.
- **The imports:** none but the base, and none past the door.
- **The words:** no module names a lease, a slot, a pid, a record, a mailbox, `risa backlog`, a provider's program or a flag of one. Two things pass: TypeScript's `Record<` type, and a provider's id as a key of the role table's data, alone or ending a row's flag (`builder-codex`). The check reads the modules and not the Markdown: a prompt's words name commands.
- **A model's name** in quotes outside the table and providers fails the build, but for a short written list (prices, checks of a typed model): `pnpm models:check`, `loops/checks/model-names.ts`.
