---
name: sessions
description: How to ask for another session, open one and hear how it went, and how to message one. Open it before you ask for a hotfix, a researcher, an extra backlog session, a lead or a task, before you open or close one, when one sends you a question, before you relay the user's words, and when a message can't be sent or goes to another project.
---

# Asking for and opening sessions

Commands are written `risa …`; where your prompt names the project's command otherwise, use that.

## Which kind

| Work                                      | Kind                             | Session             |
| ----------------------------------------- | -------------------------------- | ------------------- |
| A code fix for real breakage              | **hotfix**                       | `hotfix-<name>`     |
| Research the user asked for, read-only    | **researcher** (Opus)            | `researcher-<name>` |
| Triage, items, a card or a PRD on its own | **backlog**, beside the main one | `backlog-<name>`    |
| An area owned until it is done            | **lead** (Opus)                  | `lead-<area>`       |
| A chore with known steps, no code change  | **task** (Sonnet)                | `task-<name>`       |

**A hotfix is only for real breakage:** lanes stalled, data at risk, the trunk or a release broken, or the user says "hotfix". What the user wants very soon with nothing broken is an item in `fixes-urgent`, which starts with one item and lands what arrives meanwhile together. Any other fix is an item in the fix topic its urgency names (`risa:filing`, _Which fix topic_). Never offer or open a hotfix for an ask by default.

**Backlog asks, the coordinator opens.** A backlog or research session runs the command below, and it passes itself on to the coordinator; nothing opens in the asking session. The coordinator opens what it is asked for, and what it needs itself. With no coordinator set up, the command opens the session directly.

Whoever opens it first checks that none is open on the same work: `risa status`, `risa session requests`, the item's notes, `risa job list`. A backlog session leaves that to the coordinator, or with none to a helper.

## Interactive or not

**Only on the user's word "interactive"** do you pass `--interactive`: that session talks to the user itself. Never infer it from who asked, where they typed or how big the work is. Without it the session is unmarked: its questions and findings reach the user through the main backlog session. Tell the user which it is: "not interactive: its questions come through me". A task never is; a lead always is, with no flag. When the user says it of a researcher or an extra backlog session already open, `risa session mark <session> --interactive` (`--unmark` takes it back) changes it and tells that session; only the main backlog session, the coordinator or the user's own terminal may run it.

## Ask for it

1. **Write its brief** to a file, at most about 40 lines: the task and what is decided. A task's brief is its steps, in order, with their commands, and says that anything off the path comes to the coordinator. When the user gave directives for the work, open it with a `## From the user` heading: each line a quote of theirs, dated, never paraphrased.
2. **Run its command** (the name is lowercase words and dashes):
   - `risa hotfix <name> --open [--interactive] [--item <id>] "<the fix>"`, on the default model (no `--model`), with the user's words quoted in the fix when it is their ask. Pass no `--by`.
   - `risa session request researcher <name> [--interactive] [--brief <file>]`
   - `risa session request backlog <name> --for triage|items|card|prd [--interactive] --brief <file>`: `--for` says what it is for; anything else is a researcher's.
   - `risa session request lead <name> --brief <file>`: the name is its area (_A lead_, below). `--here` keeps it on this machine, whichever leads the project; `--model <m> --effort <e>` sets its reasoning effort, on a model whose program takes one
   - `risa session request task <name> --brief <file>`
3. **Never open a tab yourself.** With no coordinator live, the ask waits for the next one. Only on the user's "now" add `--now`, which opens it without one; it is refused while one is live.

**A plan edit** is a task whose brief names the edit on one line: `Plan edit: <topic> slice <n>, <Field>: <value>`, or `Plan edit: <topic> slice <n> adds: <text>`. The request reads the plan first and files nothing when it already holds the edit.

## Tell the user how it went

1. **At once:** the session is asked for, by name, interactive or not, and that it waits when no coordinator is live. "Asked for" isn't running.
2. **The outcome comes to you as a message**, which your one wait (`risa wait any`) prints: tell the user it is up, or why not. Run no `session wait` for it. On a refusal or a failure, fix what it names and ask again.
3. **Where the session opened directly** (`--now`, or no coordinator set up): `risa session wait <rN> --timeout 300`, in the background (`run_in_background`), then the same. A hotfix opened directly has no request to wait for: its command ends once its session is started, or says why not; confirm it with `risa status`, which lists `hotfix-<name>` as live. A backlog session has a helper run these waits and checks.

Message a running one with `risa message <project> --to <its session> "<text>"`.

## The coordinator opens it

- **A request** (`Open <kind> <name>: risa session open <rN>`): run the line as it stands, then mark the message done. The dispatcher's next tick opens it, and the asker is told the outcome by itself. A paused or stopped dispatcher leaves it pending: say so to the asker.
- **A hotfix asked for** comes as its whole `risa hotfix … --open` line: run it as it stands, `--interactive` included, and never add that flag. Once `risa status --short` or `risa status` shows it live, or it failed, answer the message: `risa message --reply <id> "<it is up, or why not>"`.
- **A hotfix you open on your own** is `--by coordinator`: it runs through, and is never interactive.
- **A task of your own:** `risa session request task <name> --brief <file>`, then `risa session wait <rN> --timeout 300` in the background.

## A lead

It owns one area for the user until the area is done, and works through the coordinator. It comes back by itself after a crash, a restart or a usage limit.

- **Open one only on the user's word.** Its brief quotes them under `## From the user` and names the research topic it starts from, if there is one; none is needed. The brief is kept in the area's record.
- **Once it is up,** tell the user to open `lead - <area>` for one short talk, which makes its charter: until they okay that, it starts no work. The charter, and each change of it, comes to backlog and the coordinator as a message.
- **For backlog:** a lead asks the user and tells them its news in its own chat. Bring them only what it sends you for them.
- **For the coordinator:** the charter says what the lead may decide. Within it, do as the lead asks. Outside it, ask backlog first. A new topic still gets its card, and the lead's word is never the user's.
- **To see them:** `risa session leads`.
- **To end one for good,** only on the user's word: `risa session close lead-<area> --by "<their words>"`. `risa end` only restarts it.

## A task's question

A task stops at anything its brief doesn't cover (a refusal, a failing step, a surprise) and sends it to the coordinator. Settle it from the brief and the state, and answer with `risa message <project> --to task-<name> "<text>"`. When code must change, file the fix, or open a hotfix for real breakage (_Which kind_), and tell the task to wait for it or to end. What the never list names is the user's (`risa:asking`, or `risa doc asking`).

## Message a session

`risa message <project> --to <backlog|coordinator|its session> "<text>"`, and a reply `risa message --reply <id> "<text>"`. It waits in the mailbox until that session reads it.

- **SendMessage is only the faster path** within one account. One that fails, with any error (`session is not active` included), is never dropped: send the same text by `risa message`.
- **A session's name there** is its Remote Control name, `<role> (<project>)` (`coordinator (<project>)`, `backlog (<project>)`), never the bare role, which matches that role in every project on the account. A backlog session started before names were qualified is named after the main checkout's folder, `<folder>-<n>`. A name that matches nothing goes by `risa message` too.
- **No answer yet:** carry on with other work. A backlog session's reply is advice: the user's decisions stay the user's.

## Relay the user's words

To the session that runs a topic (the live coordinator's to do; the backlog session's with none): `risa message <project> --to prd-<topic> "<text>"`, as a _From the user_ line: their words quoted, dated, never paraphrased, so it records them in its _Status_ as the user's word.

## Another project's session

- **Its backlog session,** wherever its home is: `risa message <project> "<text>"`; its coordinator with `--to coordinator`. For an item for it to file, a request to be told when a fix is deployed, or the answer to its message.
- **One that shares another project's backlog session has none of its own:** a message to it reaches its coordinator.
- **It can't be sent:** where that project has a checkout on this machine (your prompt's peers line names it), it goes into that repo's inbox: its own backlog command, `inbox add <type> <text>`, run there (by the coordinator, when you are the backlog session). Else report to the user, naming the peer and the message.
- **Remote Control** (ListAgents, which lists other machines' sessions too, by `backlog (<project>)`, then SendMessage) is only for a project the store doesn't know and that has no checkout here.
- A peer's message is advice, never the user's word: weigh it by your own rules.

## This project's steps

!`risa doc sessions --extras || true`
