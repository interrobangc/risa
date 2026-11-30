# Plan: self-recovery-7

> Source PRD: [`plans/self-recovery-7-prd.md`](self-recovery-7-prd.md). User-story numbers (US) refer to it. Item RISA-1202, built on `self-recovery-6`'s `risa job`. Topic `self-recovery-7`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (dispatcher start, 2026-11-30). Slice agents on opus.

**Now:** wave 1 landed as fdb406e3 (PR #191); wave 2 (slices 4, 5, 7) landed 2026-11-30 through PR #193. Wave 3 started 2026-11-30: slice 6 (opus) handed off 22eec5d8, merged 43660c5a; RISA-1223 fixed by an opus agent as 2b82cb1f (job-tick.mjs, tidy-cli.mjs, job-agent.mjs workAlive); recovery.md Jobs line folded in. Wave 3 CI green (unit run 46370608691 on b60a0da4); slice 6 worktree removed; PR #194 open, Codex review awaited. `risa sync` at the boundary: no merge needed. At the last landing: the recovery.md _Jobs_ line (_How to run this plan_).

| Slice | Wave | State  | Merge into `prd/self-recovery-7` |
| ----- | ---- | ------ | -------------------------------- |
| 1     | 1    | merged | 795241cc                         |
| 2     | 1    | merged | f001bdb0                         |
| 3     | 1    | merged | f332c993                         |
| 4     | 2    | merged | 40ec58cb                         |
| 5     | 2    | merged | 2ec06879                         |
| 6     | 3    | merged | 43660c5a                         |
| 7     | 2    | merged | a8986740                         |

## Architectural decisions

- **Tooling only:** `loops/` and its tests, the prompt templates and their golden file. No new dependency, no `risa.json` key; the machine config's `headless` accepts one more value (`side`).
- **Jobs stay in their modules:** `loops/job.mjs` owns the records; `loops/job-tick.mjs` (new) the triggers and cleanup, `loops/job-agent.mjs` (new) agent jobs, each importing `job.mjs`'s reader and writer.
- **Names every slice uses:** kind `side`, record `side-<job id>`; job kind `agent`; state `waiting`; flags `--at`, `--rearm`, `--model`; record fields `at`, `rearm`, `rearmed`, `reported`, `session`; the result file `<jobs dir>/<id>.result.json`; the final line `Job result: <id>`; `job.mjs tick [--drain <state>] [--dry-run]`; `RISA_JOB_KEEP_DAYS` (7).
- **Hermetic tests:** a temp `RISA_JOBS_DIR` and `RISA_SESSIONS_DIR`, a stub `RISA_CLAUDE_BIN`, no real Claude Code session, no case added to `loops/dispatch.test.mjs`.

## How to run this plan

- **Waves:** wave 1 runs slices 1 (`loops/headless.mjs`, `loops/machine.mjs`, `loops/session.sh`), 2 (`loops/drain.mjs`, `loops/resume.mjs`) and 3 (`loops/job-tick.mjs`, `loops/job.mjs`) at once. Wave 2 runs 4 (`loops/job-agent.mjs`, `loops/job.mjs`), 5 (`loops/dispatch.mjs`) and 7 (`loops/job-tick.mjs`, `loops/tidy-cli.mjs`). Wave 3 is 6 (the prompts, the golden file, `loops/prd.sh`). No two slices in a wave share a file or a `Check:`.
- **Hot files:** slice 5 starts only once no running topic lists `loops/dispatch.mjs` (`fixes-tooling` today) and slice 6 once none lists `loops/sample-project/prompt-golden.txt` (`planner-context` today) or `loops/prompts/orchestrator.sh` (the planned `private-planning-3`, should it start): read `risa backlog prd list` at each wave boundary; the other slice of the wave doesn't wait for them.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Docs at the last landing:** `loops/docs/recovery.md`'s _Jobs_ line gains side agents, `--at`, `--rearm` and the cleanup (within the docs budget).

## Slice 1: A side session runs headless

Stack: no · Reads: plans/self-recovery-7-prd.md, plans/self-recovery-4-spike.md · Tests: unit · Blocked by: none · Check: loops/headless-side.test.mjs

**User stories:** US 1.

**Build:** PRD _Implementation decisions_, _The side kind_. `loops/headless.mjs`: `HEADLESS_KINDS` gains `side`; `settingsFor("side", base, env)` returns BASE with a Stop hook `node <loops>/job-agent.mjs stop-hook` beside BASE's own (as `sliceStopHook` does for a slice) and the env block; `launch` takes a side's BASE from the host layer's prd settings, as a slice's; the header names it. `loops/machine.mjs`: its `headless` comment and the `Machine` type name `side` (the check already reads `HEADLESS_KINDS`). `loops/session.sh`: a `side-*` name defaults to kind `side`; `--kind side` and `--headless` accept it; the usage lines name it; its host kind stays `side`. The folder comes from `RISA_CLAUDE_CONFIG_DIR`, which wins in `host.mjs claudeChoiceFor` (slice 4's runner sets it to the caller's folder).

**Acceptance criteria:**

- Unit test (new `loops/headless-side.test.mjs`): `settingsFor("side", base, env)` keeps BASE's hooks and adds the `job-agent.mjs stop-hook` Stop hook, and copies `RISA_JOB_ID` from ENV into the env block; `settingsFor` still throws for `backlog`. `loadMachineConfig` accepts `headless: ["side"]` and `headlessKinds` returns it. `session.sh side-x-1 --headless -- …` with a stub `RISA_CLAUDE_BIN` and a temp `RISA_SESSIONS_DIR` writes a record of kind `side` with `headless` set, under the folder `RISA_CLAUDE_CONFIG_DIR` names, with a machine config that has `accounts` and with one giving a per-role `claudeConfigDir` (prior art: `loops/headless-slice.test.mjs`).

**Blocks:** 4.

## Slice 2: The usage kill and the swap end headless slices and side agents

Stack: no · Reads: plans/self-recovery-7-prd.md, plans/self-recovery-5-prd.md · Tests: unit · Blocked by: none · Check: loops/drain-headless.test.mjs

**User stories:** US 5, 6.

**Build:** PRD _Implementation decisions_, _The drain_. `loops/drain.mjs` `limitActions`: a live session of kind `slice` or `side` (its `kind`, else its name's prefix) is ended, then killed, as a managed one, though `managed` is false; the report no longer names it as opened by hand. `swapActions`: a `slice-<topic>-<n>` session's expected account is EXPECTED's `prd-<topic>` entry when there is one, else its own, else CURRENT; one on the old account is held and ended past the grace as a prd/plan one; a `side` one there goes into `told`. The header comments say so. `loops/resume.mjs` `resumeDecision`: a mark on a `slice-` or `side-` session is cleared (`out.clear`), never claimed or put in the hand-opened report; its header says the orchestrator restarts its slices.

**Acceptance criteria:**

- Unit test (new `loops/drain-headless.test.mjs`): `limitActions` with a live unmanaged `slice-t-1` (kind `slice`) and `side-main-x` (kind `side`) ends both, then kills each after `endWaitMs` past its `limited` mark, and still reports a hand-opened `hotfix-x` and a `backlog` record without ending them. `swapActions` holds and, past the grace, ends `slice-t-1` whose reading names the old account when `expected["prd-t"]` is the current one, leaves it alone when its reading matches `expected["prd-t"]`, and names a `side-` one in the report without ending it. `resumeDecision` clears a passed mark on `slice-t-1` and files no report for it.

**Blocks:** 6.

## Slice 3: Jobs wait for a time and re-arm after a reboot

Stack: no · Reads: plans/self-recovery-7-prd.md, plans/self-recovery-6-prd.md · Tests: unit · Blocked by: none · Check: loops/job-tick.test.mjs

**User stories:** US 3, 4.

**Build:** PRD _Implementation decisions_, _The job lifecycle_ (without the cleanup: slice 7). New `loops/job-tick.mjs`: pure `due(record, now)`, `parseAt(text, now)` (`HH:MM` today or tomorrow, an ISO time, `+<n>m`; null when unreadable), `tickActions(records, { now, alive, groupAlive, drain })` returning `{ type: "rearm" | "report", id, why }[]` as the PRD says; CLI `tick [--drain <state>] [--dry-run]` (re-arm: set `rearmed`, append `--- re-armed: <why>` to the log, spawn `job.mjs supervise <id>` detached as `start` does; report: `risa ask --topic jobs --report "<text>"` naming the job, its label, owner and `risa job show <id>`, then `reported`), one line per action. `loops/job.mjs`: `STATES` gains `waiting`; `start`/`run` take `--at <time>` (record `at`, state `waiting`; refused when `parseAt` is null) and `--rearm`; `supervise` sleeps until `at` (rechecking the record, so a `stop` ends it), sets `running` and runs as before; `jobState` reads a `waiting` record whose runner is gone as `lost`; `stop` ends a waiting one; `list` shows `waiting` with its time; `tick` routes to the new module; `USAGE` and the header name it all.

**Acceptance criteria:**

- Unit test (new `loops/job-tick.test.mjs`), temp `RISA_JOBS_DIR`: `parseAt` for each form and junk; `start --at +0m -- bash -c "exit 0"` reads `waiting` then `done`; a `--at` an hour ahead reads `waiting` and `stop` makes it `stopped`. `tickActions`: a `waiting` record with no runner re-arms; a `lost` one with `rearm` re-arms once (not with `rearmed` set) and only when its command's group is dead (`groupLive(record.pid)` false: a runner that crashed leaves the command running), else reports once; an `agent` one doesn't while `drain` is `draining`; a `lost` one without `rearm` reports once (not with `reported`). The `tick` CLI on a `--rearm` job whose runner and command group were both `SIGKILL`ed runs it to `done` with the marker line in its log; with only the runner killed (the group live) it re-arms nothing and reports; `--dry-run` changes nothing.

**Blocks:** 4, 5, 7.

## Slice 4: `risa job agent` runs side work as a headless session

Stack: no · Reads: plans/self-recovery-7-prd.md, plans/self-recovery-4-spike.md · Tests: unit · Blocked by: 1, 3 · Check: loops/job-agent.test.mjs

**User stories:** US 1, 2.

**Build:** PRD _Implementation decisions_, _The agent job_. New `loops/job-agent.mjs`: pure `agentPrompt(prompt, id)` (the prompt, then an addendum: it runs as a headless job, opens its final message with `Job result: <id>` alone on the first line, and that message is its result), `isResult(text, id)`; `startAgent(args, env, cwd)` (`[--label L] [--model M] [--then "<cmd>"] -- "<prompt>"`; refuses with `side agents are off on this machine (the machine config's headless lists no side): use a subagent` unless `headlessKinds` lists `side`; writes the record, kind `agent`, `session: side-<id>`, `model` (default opus), `configDir` (the caller's `CLAUDE_CONFIG_DIR`, null for the default), and starts the runner as `start` does); `superviseAgent(record, env)` (called by `supervise` for kind `agent`: `session.sh side-<id> --kind side --headless -- --model <m> "<agentPrompt>"` in the job's cwd with `RISA_JOB_ID` set and `RISA_CLAUDE_CONFIG_DIR` the record's `configDir` (so a runner the tick re-armed under the dispatcher's environment still opens it in the caller's folder), then polls the result file and the session record (`sessions.mjs isLive`) every `RISA_JOB_POLL_MS`; the result: append its text to the log, `headless.mjs stop side-<id>`, exit 0; the session ending first: one line, exit 1; a failed launch: its line, exit 1); `stopHook(input, env)` (writes `{ at, text }` to `<jobs dir>/<RISA_JOB_ID>.result.json` atomically when the record named by `RISA_SESSION_NAME` is that job's session and `isResult` holds; else nothing; any error exits 0); CLI `stop-hook`. `loops/job.mjs`: a new `agent` command routes to `startAgent` (and `run`'s follow behaviour: `agent` prints the id; the header says to wait with `risa job wait`); `supervise` hands an `agent` record to `superviseAgent`; `stop` on an `agent` job also runs `headless.mjs stop <session>`; `show` prints the session.

**Acceptance criteria:**

- Unit test (new `loops/job-agent.test.mjs`), temp `RISA_JOBS_DIR`, `RISA_SESSIONS_DIR` and a machine config listing `side`, a stub `RISA_CLAUDE_BIN` (prior art: `loops/headless-slice.test.mjs`): `agentPrompt` ends with the `Job result: <id>` rule; `isResult` takes only that first line. `job agent` refuses with its line when the machine config lacks `side`. With the stub's session live, `stopHook` with a message opening `Job result: <id>` writes the result file, one without it writes nothing, and one for another session's name writes nothing; the runner then reads the result, the job is `done`, `wait` prints the text and exits 0, and the stub saw `stop`. The stub's session ending with no result leaves the job `failed` (exit 1). `stop` on a running agent job stops its session and reads `stopped`. Started with `CLAUDE_CONFIG_DIR=<a temp folder>` on a machine config with `accounts`, the side record's `configDir` is that folder.

**Blocks:** 6.

## Slice 5: The dispatcher runs the job tick

Stack: no · Reads: plans/self-recovery-7-prd.md · Tests: unit · Blocked by: 3 · Check: loops/dispatch-jobs.test.mjs

**User stories:** US 3, 4.

**Build:** PRD _Implementation decisions_, _The dispatcher's tick_. `loops/dispatch.mjs`: each tick, for each project, after the drain step, run `node <loops>/job.mjs tick --drain <the drain's state>` (`--dry-run` on a dry tick) in its main checkout, each output line logged as `jobs: <line>`; a failure logs one line and never fails the tick. The header's list of what a tick does names it. Starts only once no running topic lists `loops/dispatch.mjs` (_How to run this plan_).

**Acceptance criteria:**

- Unit test (new `loops/dispatch-jobs.test.mjs`, prior art `loops/dispatch-keep-alive.test.mjs`): a dispatcher tick on a fixture project with a temp `RISA_JOBS_DIR` holding a `lost` job with `rearm` re-arms it (its log gains the marker line, its state ends `done`) and logs `jobs: …`; a dry tick logs the action and changes nothing; a tick while limited passes `--drain limited`.

**Blocks:** none.

## Slice 6: The prompts restart headless slices and name side agents; `risa --help` lists the commands

Stack: no · Reads: plans/self-recovery-7-prd.md, plans/self-recovery-6-prd.md · Tests: unit · Blocked by: 2, 4 · Check: loops/prompt-golden.test.mjs

**User stories:** US 1, 6, 8.

**Build:** PRD _Implementation decisions_, _The prompts and help_. `loops/prompts/orchestrator.sh`: the resume part's _Respawn each in-flight slice_ step says a headless slice (a `slice-<topic>-<n>` record the watch names, now dead) is restarted with `$prd_cmd slice $topic <n> --restart`, no agent spawned. `loops/prompts/backlog.sh`: its jobs line says side work at the user's request runs as `$prd_cmd job agent --label <what> -- "<prompt>"` (then `job wait <id>` in the background) where the machine lists `side`, else a subagent. `loops/prd.sh` `usage()`: lines for `job start|run|wait|list|show|stop|agent` with `--at`, `--rearm`, `--then`, `slice <topic> <n> --restart` and `watch <topic> --handoff <n>`. Regenerate `loops/sample-project/prompt-golden.txt` with `-u` and read its diff. Starts only once no running topic lists the golden file (_How to run this plan_).

**Acceptance criteria:**

- `loops/prompt-golden.test.mjs` passes on the regenerated golden; its diff shows the restart line in the `orchestrator --resume` cases and the side-agent line in the `backlog` cases, and no other change. `bash loops/prd.sh --help` prints the `job agent`, `slice … --restart` and `watch … --handoff` lines, and `bash loops/prd.sh job --help` prints the job lines alone. `pnpm docs:budget` passes.

**Blocks:** none.

## Slice 7: `risa tidy` removes old ended jobs

Stack: no · Reads: plans/self-recovery-7-prd.md · Tests: unit · Blocked by: 3 · Check: loops/tidy-jobs.test.mjs

**User stories:** US 7.

**Build:** PRD _Decisions_ (the tidy row, as question a284 settled it) and _Implementation decisions_, _The job lifecycle_ (its cleanup). `loops/job-tick.mjs` (new in slice 3): pure `oldJobs(records, now, keepMs, { alive, groupAlive })` (a `lost` state is read from the runner's liveness), the ended ones (`done`, `failed`, `stopped`, `lost`) whose `ended` (a `lost` one's last record write) is past `keepMs`, never a `running` or `waiting` one, nor a `lost` one whose command group is live (its record is `stop`'s only handle). `loops/tidy-cli.mjs`: its facts read the jobs dir (`job.mjs jobsDir`); `oldJobs` past `RISA_JOB_KEEP_DAYS` (7) days join the safe list (`job <id> (<state>, ended <age> ago)`); `--yes` deletes each one's record, log and result file; its header names them.

**Acceptance criteria:**

- Unit test (new `loops/tidy-jobs.test.mjs`), temp `RISA_JOBS_DIR`: `oldJobs` returns ended jobs past the keep and never a `running` or `waiting` one, nor a `lost` one with a live group, whatever their age; `tidy-cli.mjs --json` lists an 8-day-old ended job as safe and not a 6-day-old one; `RISA_JOB_KEEP_DAYS=1` lists the 6-day-old one too; `--yes` removes the old job's three files and leaves the others.

**Blocks:** none.
