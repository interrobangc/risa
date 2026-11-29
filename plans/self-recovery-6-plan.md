# Plan: self-recovery-6

> Source PRD: [`plans/self-recovery-6-prd.md`](self-recovery-6-prd.md). User-story numbers (US) refer to it. Item RISA-913, built on `self-recovery-4`'s headless launcher and `self-recovery-5`'s headless slices. Side agents and the dispatcher's part go to the follow-on topic `self-recovery-7`. Topic `self-recovery-6`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through): start every ready slice, land each green wave, ask only real questions.

**Models:** slices on opus (all carry real logic or prompt wording to work out).

| Slice | Wave | State                                                                               | Merge into `prd/self-recovery-6` |
| ----- | ---- | ----------------------------------------------------------------------------------- | -------------------------------- |
| 1     | 1    | landed in main as 02a05a75 (PR #151, unit green, --no-review: Codex out of credits) | 23a33718                         |
| 2     | 2    | landed in main as eea1dbe6 (PR #154, unit green, --no-review: Codex out of credits) | c80746b2                         |
| 3     | 2    | landed in main as eea1dbe6 (PR #154, unit green, --no-review: Codex out of credits) | c649ef2a                         |
| 4     | 3    | pending                                                                             | —                                |

**Backlog:** RISA-913 claimed (prd/self-recovery-6); `done` after 4.

**Next:** wave 3: slice 4 (opus), after `risa backlog ingest`/`list`, `risa backlog prd list` (hot-file clash with `queue-tender`/`asks-relay-2` on `loops/prompts/backlog.sh` and the golden if either is running) and `risa sync`. Then `risa backlog done RISA-913`, land, `risa rm self-recovery-6`. Docs at wave 2's landing: `--then` folded into `loops/docs/recovery.md`'s Jobs line. Boundary checks done 2026-11-29: ingest nothing new, no new self-recovery-6 items (RISA-1202 is self-recovery-7), no hot-file clash; `risa sync` needed no merge. Then: merge 2, 3 in order, `risa ci run <tier>`, PR, review, land, rotate.

**Notes:** slice 3 also edited `loops/prompt.test.mjs` (4 assertions, 2 new cases) and trimmed `loops/docs/loop.md` to fit its budget; the green-wave bullet still names `risa wait check`, and `ci run`/`review --wait` bullets are unwrapped (the shared wait rule covers them). Slice 2: `loops/docs/recovery.md`'s Jobs line doesn't name `--then` yet (slice 4 or the landing docs fold it in); while a follow-up runs the job already reads done/failed, so `stop` doesn't end the follow-up. Slice 1: the sample project's `risa serve` hook starts no process (writes a port only), so the PRD's `risa serve` row stays "assumed" until a real project's hook is looked at.

## Architectural decisions

- **Tooling only:** `loops/` and its tests, `bin/risa`, the prompt templates and their golden file, two area docs (`loops/docs/recovery.md`, `loops/docs/loop.md`). No new dependency, no `risa.json` key, no machine-config key.
- **One module owns jobs:** `loops/job.mjs` (new) is the only file that writes or reads `.loops/.jobs/`; slice 2 extends it, the prompt slices only name its CLI.
- **Names every slice uses:** the command `risa job` (`start`, `run`, `wait`, `list`, `show`, `stop`), routed in `bin/risa`; the records `<main checkout>/.loops/.jobs/<id>.json` and logs `<id>.log` (`RISA_JOBS_DIR` moves them); the owner `RISA_SESSION_NAME`, else the worktree's name, else `main`; the states `running`, `done`, `failed`, `stopped`, `lost`; `--then "<cmd>"` with `RISA_JOB_ID`, `RISA_JOB_EXIT`, `RISA_JOB_LOG`.
- **No hot file of a running topic:** no slice edits `loops/prd.sh`, `loops/dispatch.mjs`, `loops/session.sh`, `loops/machine.mjs`, `loops/context.mjs`, `loops/host.mjs`, `loops/land.sh`, `loops/config.mjs` or `loops/docs/machinery.md` (`fleet-placement`, `fixes-tooling`, `ci-churn-3`).
- **Hermetic tests:** a temp `RISA_JOBS_DIR`, short shell commands as jobs, no real Claude Code session, no case added to `loops/dispatch.test.mjs`.

## How to run this plan

- **Waves:** wave 1 is slice 1 (the runner: `loops/job.mjs`, `bin/risa`, `loops/docs/recovery.md`). Wave 2 runs slices 2 (`loops/job.mjs`) and 3 (`loops/prompts/orchestrator.sh`, `loops/prompts/slice.sh`, the golden file, `loops/docs/loop.md`) at once. Wave 3 is slice 4 (`loops/prompts/backlog.sh`, `loops/prompts/hotfix.sh`, `loops/prompts/inbox.sh`, the golden file), after 2 and 3. No two slices in a wave share a file or a `Check:`.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** at each wave boundary read `risa backlog prd list`; a slice whose files a running topic newly holds waits for a later wave.
- **After:** `self-recovery-7` (side agents as headless sessions, triggers the dispatcher fires, its handling of headless slice records, job cleanup in `risa tidy`, the `risa --help` lines).

## Slice 1: `risa job` runs a command that outlives its session

Stack: no · Reads: plans/self-recovery-6-prd.md, plans/self-recovery-4-spike.md · Tests: unit · Blocked by: none · Check: loops/job.test.mjs

**User stories:** US 1, 2, 3, 7.

**Build:** PRD _Implementation decisions_, _The job runner_ (without `--then`: slice 2). New `loops/job.mjs`: pure `jobState(record, runnerAlive)`, `ownerOf(env, cwd, main)`, `newId(owner, now)`, and the record's reader and atomic writer (a temp file, then rename). The main checkout from `git rev-parse --git-common-dir` of the cwd; the folder `RISA_JOBS_DIR`, else `<main>/.loops/.jobs`. CLI: `start [--label L] -- <cmd…>` writes the record (`running`), spawns `node job.mjs supervise <id>` detached (`detached: true`, stdio ignored, `unref`), waits until the runner has written its `runnerPid` and prints the id; `supervise <id>` spawns the command in its own process group with stdout and stderr appended to the log, records `pid`, passes a `TERM` it gets to the group, and on exit writes `ended`, `exit`, `signal` and the state; `run` is `start` then `wait`; `wait <id> [--timeout S]` prints the log from its start and follows it until the record ends (polling every `RISA_JOB_POLL_MS`, default 1000), then exits with the job's code (a signal: 128 + its number), `lost` exits 1 with one line, the timeout 75; `list [--mine] [--all] [--json]` (one line each: id, state, age, label; `--mine` the caller's owner; without `--all` running ones and those ended in the last day); `show <id>` (the record's fields and the log's last 30 lines); `stop <id>` (TERM the group, KILL after `RISA_JOB_KILL_GRACE`, default 10 s, state `stopped`). A runner alive is its pid live with `runnerCmd` in its command line (as `lease.sh` guards a reused pid). Usage on no or an unknown subcommand, exit 1. `bin/risa`: `risa job …` runs `node loops/job.mjs`, before `prd.sh`, as `risa research` does. `loops/docs/recovery.md`: one bullet, _Jobs_: what outlives a session, where the records are, `risa job list --mine` and `wait` to re-attach.

**Acceptance criteria:**

- Unit test (new `loops/job.test.mjs`): `jobState` for each state, `lost` for a running record whose runner is gone and for a reused pid; `ownerOf` takes `RISA_SESSION_NAME`, else the worktree's name, else `main`. With a temp `RISA_JOBS_DIR`: `start -- bash -c "echo hi; exit 3"` prints an id at once; `wait <id>` prints `hi` and exits 3; the record reads `failed`, `exit: 3`. A job started by a child process that is then killed still finishes and writes its result (it outlives its starter). `SIGKILL` to a running job's runner makes `list --json` read `lost` and `wait` exit 1. `stop` on a `sleep 30` job ends it and its children within the grace and reads `stopped`. `wait --timeout 1` on a running job exits 75. `list --mine` shows only the caller's owner's jobs. `risa job list` through `bin/risa` runs the new runner. The hand-off says whether the sample project's `risa serve` (the stack hook's server) outlives the shell that started it (a manual look, no test), for the PRD's `risa serve` row.

**Blocks:** 2, 3.

## Slice 2: A job carries its follow-up action

Stack: no · Reads: plans/self-recovery-6-prd.md · Tests: unit · Blocked by: 1 · Check: loops/job-then.test.mjs

**User stories:** US 4.

**Build:** PRD _Implementation decisions_, _The follow-up_. `loops/job.mjs` (new in slice 1): `start` and `run` take `--then "<cmd>"` (kept in the record as `then.cmd`); `supervise`, once the command ends and its result is written, runs it with `bash -c` in the job's cwd with `RISA_JOB_ID`, `RISA_JOB_EXIT` and `RISA_JOB_LOG` set, appending a line `--- then: <cmd>` and its output to the log, then writes `then.exit`; a `stopped` job runs none. `wait` returns once `then.exit` is written when the record has a `then`. `show` prints the follow-up and its exit. The header names it.

**Acceptance criteria:**

- Unit test (new `loops/job-then.test.mjs`), temp `RISA_JOBS_DIR`: `start --then 'echo "$RISA_JOB_EXIT" > <file>' -- bash -c "exit 4"` writes `4` to the file with the job's id in `RISA_JOB_ID`; the record reads `failed` (the command's exit, not the follow-up's) and `then.exit: 0`; `wait` exits 4 only after the follow-up ran, and its output shows the marker line. A follow-up that exits 2 leaves the job `done` for a command that exited 0, with `then.exit: 2`. A job that is `stop`ped runs no follow-up. The follow-up still runs when the process that started the job is killed first.

**Blocks:** 4.

## Slice 3: The orchestrator and slice prompts run long work as jobs and know headless slices

Stack: no · Reads: plans/self-recovery-6-prd.md, plans/self-recovery-5-prd.md · Tests: unit · Blocked by: 1 · Check: loops/prompt-golden.test.mjs

**User stories:** US 2, 5, 6.

**Build:** PRD _Implementation decisions_, _The prompts_. `loops/prompts/orchestrator.sh`: its "wait, never poll" bullet names `risa job run --label <what> -- <command>` (with `run_in_background`) for the check, the landing and CI waits, and `risa job wait <id>` as their one wait; the run-a-wave bullet says that when `risa slice` prints `started headless`, it spawns no agent for that slice; the watch bullet's restart for a headless slice is `risa slice <topic> <n> --restart` and its nudge a SendMessage to the name the watch prints, and a `handoff` action is read with `risa watch <topic> --handoff <n>`; the resume part (`--resume`) first runs `risa job list --mine` and re-attaches each running job before running any check or landing again, and reads an ended one with `risa job show <id>`. `loops/prompts/slice.sh`: the check line runs `risa job run --label "slice check" -- risa check --quick "slice hand-off"` in the background and waits with `risa job wait <id>` (not `risa wait check`); its `--continue` part re-attaches with `risa job list --mine` first. `loops/docs/loop.md`: its _Background_ line says the same (within the docs budget). Regenerate `loops/sample-project/prompt-golden.txt` with `-u` and read its diff: only these lines change.

**Acceptance criteria:**

- `loops/prompt-golden.test.mjs` passes on the regenerated golden; its diff shows the job lines in each `orchestrator` and `slice` case, the headless-slice lines in the `orchestrator` cases, and `risa job list --mine` in the `--resume` and `--continue` cases, and no other change. `pnpm docs:budget` passes.

**Blocks:** 4.

## Slice 4: The backlog, inbox and hotfix prompts run long work as jobs

Stack: no · Reads: plans/self-recovery-6-prd.md · Tests: unit · Blocked by: 2, 3 · Check: loops/prompt-golden.test.mjs

**User stories:** US 2, 4, 5.

**Build:** PRD _Implementation decisions_, _The prompts_, in the wording slice 3 settled. `loops/prompts/backlog.sh`: a bullet beside the messages watch: a CI wait or deploy watch (staging included) runs as `risa job start --label <what> --then '<follow-up>' -- <watch command>`, the follow-up a `risa message <this project> "<line>"` when the session must hear of it (it wakes the backlog session through its messages watch), so a hand-off never needs its brief to re-arm a watch; a fresh session (brief or none) runs `risa job list --mine` first and re-attaches. `loops/prompts/hotfix.sh`: its "wait, never poll" bullet as the orchestrator's (check and landing through `risa job run`, re-attach on a continue). `loops/prompts/inbox.sh`: the re-attach line for a fresh inbox session. Regenerate `loops/sample-project/prompt-golden.txt` with `-u` and read its diff.

**Acceptance criteria:**

- `loops/prompt-golden.test.mjs` passes on the regenerated golden; its diff shows the job lines in the `backlog` (each flag), `hotfix` and `inbox` cases and no other change; `loops/inbox-prompt.test.mjs` and `loops/flavor-prompts.test.mjs` still pass.

**Blocks:** none.
