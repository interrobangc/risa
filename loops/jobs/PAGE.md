# Jobs

The page the user accepted on 2026-12-21. Every change here is read against it.

**What it is:** jobs runs a command so its caller doesn't have to stay alive for it: it keeps the command's record and log, waits on it, brings it back after a reboot, and runs the caller's follow-up when it ends. It also keeps a project's services running.

**Its door** (the only thing other code or projects may use): start, run, stop, list, show, wait; the record reader and `list --json` (versioned format); the env it hands a command: `RISA_JOB_ID`, `RISA_JOB_EXIT`, `RISA_JOB_LOG`; `risa service` restart, stop and status.

The record reader is `readRecord` and `readRecords`, and what a caller asks of a record they give: `jobState` (with `STATES` and `LIVE_STATES`), `liveWait` (is it a wait still looking), `comesBack` (will the tick start it again), `followUpOver` (is nothing of it left to run), `waitExitOf` (its exit), `tailLines` (its log's last lines), `resultOf` (a met wait's result, from its log) and `jobFolder` (its caller's files). They take whose jobs as `{ cwd }` or a known `{ main }`, with the env, and find the folder themselves; a record so read also gives its `log`'s path. `oldJobs` gives the ended jobs past their keep, for a tidy.

A command, a clean-up and a follow-up also get `RISA_JOBS_DIR`, the records' folder they were started from, so what they ask of jobs is asked of the same one.

A met wait's log holds the line `wait met: <result>`, which its follow-up reads through `RISA_JOB_LOG` (`resultOf`).

## What it must never know

Each rule prevents a mistake already made once.

- What an agent, a session, a role or a model is. _Mistake: agent jobs grew session starting, model tables and a Claude stop hook inside jobs._
- What it's waiting for: it knows time and "a command succeeded", nothing else. _Mistake: waits that read CI, reviews and commits themselves._
- Who is told when it ends: the caller's `--then` does that. _Mistake: a wait that delivers messages to mailboxes._
- Any other domain's files on disk. _Mistake: the lander reads job records and session files off disk instead of through a door._

## How to abstract here

Every special case a caller wants is a command the caller hands in. When a builder feels the urge to teach jobs about something new, that's the signal to add a hook instead.

## Modules

Record and door, runner, waits, tick, services. They move into this folder one at a time (RISA-4773); services' code is still in `loops/config/`. Here now:

- `door.ts`: all others import.
- `reader.ts`: the record reader others get. `record.ts`: a record's fields, files, state and exit. `list.ts`: `list` and `show`.
- `runner.ts`: the detached process that runs the command, writes its end and runs the follow-up. `control.ts`: starting, waiting on and stopping a job.
- `clean-up.ts`: the run of a caller's clean-up (`onLost`).
- `waits.ts`: a wait, which checks a time or a command until it passes: its start, its poll and its stop.
- `tick.ts`: what brings a job back after a reboot or a crash, and has a lost one heard of. `prune.ts`: the ended jobs past their keep.
- `command.ts`: `risa job`'s own commands; `job.ts` runs them, the runner and a wait's poll, as a process.

`risa job` itself is `loops/commands/job-front.ts`, which sends each command to the area that has it. `risa job watch` is `loops/commands/job-watch.ts`: it hands jobs the check for a condition (`ci/wait-check.ts`, `loops/landing/wait-check.ts`) and the follow-up that tells a role (`loops/asks/wait-tell.ts`). `risa job agent` is `loops/sessions/agent-job.ts`: it hands jobs a command that runs the session and the clean-up for when that is lost. The dispatcher runs the tick each time round, and `risa job tick` by hand, both with `loops/asks/job-lost.ts` to hear of a job (a report, a signal, or a wait's role told) and the jobs a lander still names to keep (`loops/dispatch/tick-jobs.ts`).

## Extension points

By the patterns in `docs/extension-patterns.md`:

- **Settings** (`settings.json`): the kill grace, the start grace and the days an ended job is kept by its end (`keepDays`); to come, the service restart policy (today's numbers as defaults).
- **Hooks:** a lost job (its caller's own clean-up, `onLost`, runs when a lost or killed job is stopped, when its command dies on a signal, and in the tick before its loss is reported; exit 75 asks to be run again); a job someone must hear of (the tick's `--on-lost`: exit 0 is told, any other is tried again next tick); a service's health, needs and preflight.
- **Env contract:** as in the door. `--on-lost` gets `RISA_JOB_ID`, `RISA_JOB_LOG`, `RISA_JOB_EVENT` (`lost`, `failed`: it couldn't start or died on a signal, `then-failed`: a wait's follow-up, given up), `RISA_JOB_WHY`, and `RISA_JOB_REBOOTED=1` when the machine started since the job did.

## Imports

Jobs imports only the base: the config context and the shared helpers. Other code imports only its door. `pnpm contexts` fails on either, by `seal.json` in this folder.

## What keeps this page true

`page.test.mjs`, on what `seal.json` lists:

- **The door's names:** it may export only the ones under `exports`, and the ones under `temporary`, each kept until the part of RISA-4773 it names.
- **The words:** no module here names an agent, a session, a role or a model; CI, a PR or a review; or a mailbox or `risa message`.
