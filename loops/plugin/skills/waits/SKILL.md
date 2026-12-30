---
name: waits
description: How to run long work and wait for things. Open it before a command likely past two minutes, before you wait on a commit, a CI run, a review, a time or another topic's work, when the coordinator tells you to keep a wait, and when nothing is left to do but wait.
---

# Long work and waits

Commands are written `risa …`; where your prompt names the project's command otherwise, use that.

Your prompt's one wait (`risa wait any`) hears of every job, answer and message of yours. This is how to start what it hears of. A slice's agent has no such wait: _A slice's waits_, below.

## Long work is a job

- **A command likely past about two minutes** (a check, the landing, a CI or review wait, a deploy watch): `risa job start --label <what> -- <command>`. It returns at once, outlives your session, and your one wait ends with it.
- **A follow-up when it ends:** `--then "<command>"`. When a session must hear of the result, the follow-up is `risa message <project> "<line>"`: it wakes the backlog session, or the next one.
- **A job already there is never started again:** run `risa job list --mine` first. A `running` one ends your one wait; `risa job show <id>` reads an ended one's result.
- **While a coordinator is live,** a CI, deploy or Codex wait of the backlog session's is the coordinator's: pass it on.
- **Side work for an agent beside you, at the user's request** (the backlog session): `risa job agent`, so your hand-off doesn't cut it off. It runs on Sonnet; give `--model opus` to work the user will talk to or that needs judgment. Where `job agent` refuses, use a subagent.

## Declare a wait

A wait on a commit reaching the trunk, a CI result, a PR review or a time is declared, never a hand-written loop:

`risa job watch --for <condition> --tell <role>`

- **The condition:** `commit:<text>`, `ci:<sha>`, `review:<topic>`, `job:<id>`, or `time:<when>`. It is required. For a command's success the condition comes last, every other option before it: `risa job watch --tell <role> --for cmd -- <command>`.
- **Whom it tells:** `orchestrator:<topic>` is the session that runs the topic, a builder too, you or your successor. `backlog` is the backlog session. A wait you declare wakes you; one the coordinator declares wakes the coordinator.
- **When your topic stands still on it,** add both names: `--blocked "<the step that waits>" --meanwhile "<the other work under way>"`. Only with both does the dispatcher read it as a wait by order: its stuck alarm stays quiet, and if you end this session yourself the wait holds your reopen while it lives. Without them it reads a stall.

## A wait you are told to keep

The coordinator's word, or another topic's landing first: declare it as above with both names, `--for commit:<text>`, or `--for time:<when>` when there is no commit to wait for.

## Blocked by another topic's work or a backlog item

Don't stall.

1. Ask that topic's session, if it has one, to message you when the work lands in the trunk: `risa message <project> --to prd-<its topic> "<text>"`, naming yours (`--to prd-<topic>`).
2. Declare the wait with both names: `risa job watch --for commit:<text> --tell orchestrator:<topic> --blocked "<step>" --meanwhile "<other work>"`. Whichever comes first wakes you.
3. Go on with what isn't blocked. Once woken, `risa sync` and carry on.

## A slice's waits

- **A command likely past about two minutes,** other than its check (`risa:check` has that one): `risa job run --label <what> -- <command>` in the background (`run_in_background`). Its notification ends the wait.
- **Something outside the slice** (an outage clearing, a commit reaching the trunk): `risa job watch --for <condition> --tell orchestrator:<topic>`, then the `risa job wait <id>` line it prints, in the background. The slice watch reads it as a known wait; the dispatcher does only with `--blocked` and `--meanwhile`.
- `--tell` names what the watch tells, not an agent: never use it to ask your orchestrator something.
- **A background job waits only for its notification:** no `sleep`, no loop of status calls, no repeated `risa status` or `gh run view`. A turn woken by nothing new after your hand-off ends at once.

## An idle lane

The dispatcher frees a builder's lane that sits idle:

1. **Idle 15 minutes** with nothing you wait on: it messages you to carry on.
2. **Idle 15 more, 15 on a question that holds the topic, or an hour on anything:** it tells you, then ends the session. Stop there, and never run `risa bye`: a session that signs off isn't brought back.
3. **Nothing is lost.** The worktree and branch stay, and a fresh session goes on there on the answer, the wait's end, a message or new work.

So keep _Status_ and your commits up to date, and while one step is blocked do the work that isn't. With nothing left to build, or something named holding all that is: commit, save the plan, mark your messages done, then `risa end`, never `risa bye`.

## This project's steps

!`risa doc waits --extras || true`
