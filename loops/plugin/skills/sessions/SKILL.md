---
name: sessions
description: How to open another session and watch it start. Open it before you request a task, a researcher or a backlog session, or open a hotfix, and when one you opened sends you a question.
---

# Opening and watching sessions

Commands are written `risa …`; where your prompt names the project's command otherwise, use that.

## Which kind

| Work                                     | Kind                  | Who opens it        |
| ---------------------------------------- | --------------------- | ------------------- |
| A chore with known steps, no code change | **task** (Sonnet)     | the coordinator     |
| A code fix                               | **hotfix**            | the coordinator     |
| Research the user asked for, read-only   | **researcher** (Opus) | the backlog session |
| Triage, items, cards, PRDs               | **backlog**           | the backlog session |

While `risa coordinator` prints `coordinator: live`, the backlog session passes a task on (`risa message <project> --to coordinator "<text>"`), and its `risa hotfix <name> --open` passes itself on; with `coordinator: none` it opens them itself. Never a backlog session for a chore or for research. First check that none is open on the same work: `risa status | grep hotfix-`, `risa session requests`, the item's notes, `risa job list`.

## Open it

1. **Write its brief** to a file, at most about 40 lines: the task and what is decided. A task's brief is its steps, in order, with their commands, and says that anything off the path comes to you. When the user gave directives for the work, open it with a `## From the user` heading: each line a quote of theirs, dated, never paraphrased.
2. **Request it** (the name is lowercase words and dashes):
   - `risa session request task <name> --brief <file> --model sonnet`
   - `risa session request researcher <name> [--brief <file>]`
   - `risa session request backlog <name> --brief <file>`
   - a hotfix: `risa hotfix <name> --open "<the fix>"`, on the default model (no `--model`), with the user's words quoted in the fix when it is their ask. The coordinator adds `--by coordinator`; any other agent passes no `--by`.
3. **Never open a tab yourself:** the dispatcher's next tick opens a request. A paused or stopped dispatcher leaves it pending, so say so. Tell the user its name, `backlog - <name>`.

**A plan edit** is a task whose brief names the edit on one line: `Plan edit: <topic> slice <n>, <Field>: <value>`, or `Plan edit: <topic> slice <n> adds: <text>`. The request reads the plan first and files nothing when it already holds the edit.

## Confirm it started

"Requested" isn't running. After each request or open, run `risa session wait <rN>` (the id it printed) in the background (`run_in_background`), or confirm the session in `risa status --short` within 3 minutes. Act on `failed`: read why in `risa session requests`, fix that, and request it again. Message a running one with `risa message <project> --to backlog-<name> "<text>"`.

## A task's question

A task stops at anything its brief doesn't cover (a refusal, a failing step, a surprise) and sends it to the coordinator. Settle it from the brief and the state, and answer with `risa message <project> --to backlog-<name> "<text>"`. When code must change, open a hotfix and tell the task to wait for it or to end. What the never list names is the user's (`risa:asking`, or `risa doc asking`).

## This project's steps

!`risa doc sessions --extras || true`
