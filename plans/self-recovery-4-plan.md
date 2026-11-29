# Plan: self-recovery-4

> Source PRD: [`plans/self-recovery-4-prd.md`](self-recovery-4-prd.md). User-story numbers (US) refer to it. Item RISA-438, planned from [`plans/self-recovery-4-spike.md`](self-recovery-4-spike.md). RISA-912 and RISA-913 went to the follow-on topic `self-recovery-5`, after this one. Topic `self-recovery-4`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through; land each green wave, ask only real questions).

**Now (2026-11-29):** wave 1 landed in main as 1f3d266 (PR #123, unit green run 46283466005; Codex out of credits, landed --no-review; report filed). Wave 2 started: slices 2, 3, 4, 5 worktrees made and one agent each spawned, all on opus; watch running. Slice 2 merged (752f42c); its gap filed as RISA-1191 (prd=self-recovery-4, triaged, for the user to review). Slice 4 handed off d93114d (rotate-into.sh headless path for prd-* only; plan-* still refused as before; it clears headless fields before its tab fallback, since session.sh tab path does not; told slices 3 and 5). Slice 3 merged f5e3676 (covers the field clearing; headless reopen prints `Reopened … headless`, dispatch.mjs does not parse opener output), slice 4 merged 19122c9. Slice 5 merged (endSession helper stops headless records; start case clears stale headless fields; end-before-resume path untested, stop runs from dispatcher HERE not launchBin). Wave 2 gate: first unit run 46284944865 failed on prettier (the Status table, the orchestrator's edit); fixed; rerun 46285077315 green on 47a183e. Slice worktrees removed; sync needed no merge. PR #125 open; Codex out of credits (review exit 4), landing --no-review. Docs at landing: nothing to fold, by the plan's decision (no prompt or role doc changes; rules live in the changed files' headers). Boundary checks: ingest had nothing new; no new items for self-recovery-4; fixes-nit idle (slice 5 clear); sync needed no merge. Slice 1 notes for wave 2: settings file is `<sessions dir>/.headless/<name>.settings.json` (record field `settingsFile`); `headless` is stored as the string `"true"` (test truthy); `configDir` is always a path, `~/.claude` for the default (slice 3 must resolve the host default the same way); every headless.mjs failure exits 1. RISA-438 stays in progress until wave 3 lands.

| Slice | Wave | State   | Merge into `prd/self-recovery-4` |
| ----- | ---- | ------- | -------------------------------- |
| 1     | 1    | landed  | 116de6f (main 1f3d266)           |
| 2     | 2    | merged  | 752f42c                          |
| 3     | 2    | merged  | f5e3676                          |
| 4     | 2    | merged  | 19122c9                          |
| 5     | 2    | merged  | cd3496e                          |
| 6     | 3    | planned |                                  |

## Architectural decisions

- **Tooling only:** `loops/` and its tests. No new dependency and no `risa.json` key. One optional machine config key (`headless`); with it absent nothing changes on any machine.
- **One module knows Claude Code's background commands:** `loops/headless.mjs` (new, slice 1) is the only code that runs `claude --bg`, `agents --json`, `stop` and `attach` or reads their output. Every other slice calls its CLI; none edits it.
- **The record is the truth:** a headless record names the real pid (from `agents --json`), its `ps` start, the `sessionId` the launcher chose, the `bgId` and the `configDir`. `isLive` is unchanged.
- **Never `--continue`, never a resume with flags** (each starts a copy without the saved options): a dead headless session comes back with `--bg --resume <sessionId> "<prompt>"` only.
- **No prompt and no role doc changes:** rules go in the header comments of the files they change; `loops/sample-project/prompt-golden.txt` must not change.
- **Hermetic tests:** a stub claude (`RISA_CLAUDE_BIN`) answering `--bg`, `agents --json`, `stop` and `attach` as the spike saw them and logging its arguments; temp `RISA_SESSIONS_DIR`, `RISA_MACHINE_CONFIG`; no case added to `loops/dispatch.test.mjs`; no real Claude Code session.

## How to run this plan

- **Waves:** wave 1 is slice 1 (the module and the launcher). Wave 2 runs slices 2, 3, 4 and 5 at once: 2 changes `loops/heartbeat.mjs`, `loops/context.mjs`, `loops/usage.mjs`; 3 `loops/open-session.mjs`, `loops/open-session.sh`, `loops/end-session.sh`; 4 `loops/rotate-into.sh`; 5 `loops/machine.mjs`, `loops/dispatch.mjs`. They share no file or `Check:`, and none edits `loops/headless.mjs`. Wave 3 is slice 6 (`loops/ask.mjs`, `loops/asks.mjs`, `loops/dispatch.mjs`, after 5).
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** no slice touches a running topic's hot files today (`risa-next-3-2`, `fixes-bug`, `research-store`). `fixes-nit` (standing) holds `loops/dispatch.mjs` whenever it runs: slices 5 and 6 touch it, one per wave. At each wave boundary read `risa backlog prd list`: a slice whose files a running topic newly holds waits for a later wave, and no slice starts that would touch two running topics' hot files.
- **Turning it on:** only after the landing, by the user: `"headless": ["plan"]` at the top of `~/.risa/machine.json`, then `["plan", "prd"]`.
- **After:** `self-recovery-5` (RISA-912, RISA-913) builds on `session.sh --headless`.

## Slice 1: Launch a session headless and record it

Stack: no · Reads: plans/self-recovery-4-prd.md, plans/self-recovery-4-spike.md · Tests: unit · Blocked by: none · Check: loops/headless.test.mjs

**User stories:** US 1, 3.

**Build:** PRD _Implementation decisions_, _The headless module_, _The launcher_ and _The session records_. New `loops/headless.mjs`: pure `settingsFor(kind, base, env)` (the kind's settings JSON from the host layer's settings for that kind, plus an `env` block: `RISA_SESSION_NAME`, `RISA_SESSIONS_DIR`, `RISA_CONTEXT_HOOK`, `RISA_SESSION_ID`, `RISA_SESSION_PID: ""`, every other `RISA_*` and `PATH` from `env`), `parseBg(text)` (the id from `backgrounded · <id> · <name>`), `rowFor(rows, { sessionId, name })`, `recordFields(row, startedMs, configDir)`; a CLI with `launch <name> <kind> --display <d> -- <claude args…>` (makes the UUID, writes `<sessions dir>/<name>.settings.json`, runs `claude --bg --name <d> --session-id <uuid> --settings <file> …`, polls `agents --json` every second for up to `RISA_HEADLESS_WAIT` (30) s, reads the pid's start with `ps -o lstart=`, prints the fields as `key=value` lines; on failure stops any row it found and exits 1 with one line); `launch <name> --resume` (the resume mode: reads the record's `sessionId` and `configDir`, runs only `claude --bg --resume <sessionId> "<prompt>"` under that folder, with no `--name`, `--session-id` or `--settings`, matches the row by that `sessionId`, and prints the new pid and start, keeping `sessionId`, `bgId` and the settings file), `stop <name>` and `attach-line <name>`. `loops/session.sh` takes `--headless`, and `--headless --resume` (then its only claude arg is the prompt, and it adds no `--settings`, `--name` or Remote Control name of its own): same steps as today up to the launch, then `headless.mjs launch` (with `--resume` when given) with the args, writes the record through `sessions.mjs set` (`headless=true` and the printed fields, plus today's fields), and exits 0, or 1 with the launch's line. Its header, and the record's field list in it, name the new fields (`sessions.mjs` stores any field; its code is unchanged).

**Acceptance criteria:**

- Unit test (`loops/headless.test.mjs`, new): `settingsFor` keeps the kind's hooks and status line and carries the env block, with the daemon-style `RISA_SESSION_PID` emptied; `parseBg` reads the spike's line and returns null on others; `rowFor` prefers the session id, falls back to the name, ignores interactive rows. With the stub claude: `session.sh plan-T --headless -- --model opus --remote-control plan-T "<prompt>"` exits 0 at once, passes `--bg`, `--name`, `--session-id` and `--settings` to claude, and writes a record with `headless`, the row's pid, the `ps` start, `sessionId`, `bgId`, `configDir`, `kind: plan`, the model and the remote name; a stub whose `--bg` exits 1 (`Workspace not trusted`) makes `session.sh` exit 1 with that line and no live record; a row that never appears is stopped, exit 1. `session.sh plan-T --headless --resume -- "<prompt>"` on a dead headless record makes the stub see exactly `--bg --resume <sessionId> "<prompt>"`, matches the row by the record's `sessionId`, and records the new pid with `sessionId` unchanged. `headless.mjs stop plan-T` runs `claude stop <bgId>` and writes `ended`; `attach-line plan-T` prints the attach command under the record's config folder.

**Blocks:** 2, 3, 4, 5.

## Slice 2: Hooks, the heartbeat and the usage reading know a headless session

Stack: no · Reads: plans/self-recovery-4-prd.md · Tests: unit · Blocked by: 1 · Check: loops/headless-hooks.test.mjs

**User stories:** US 4.

**Build:** PRD _Implementation decisions_, _The hooks_. In `loops/heartbeat.mjs`, a new exported `sessionPidFor(env, record, input)`: `RISA_SESSION_PID` when set and equal to the record's pid (today's rule); else, with the record marked `headless`, the record's pid when the input's `session_id` equals `RISA_SESSION_ID` and the record's `sessionId`; else null. `recordHeartbeat` uses it; `loops/context.mjs` `runHook` and `loops/usage.mjs`'s status-line `pidOf` take the session's pid from it (the status line reads the record by `RISA_SESSION_NAME` as the hook does). Each header says the rule once.

**Acceptance criteria:**

- Unit test (`loops/headless-hooks.test.mjs`, new): with a headless record and `RISA_SESSION_PID` empty, a PostToolUse input with the record's `session_id` writes the heartbeat under the record's pid, `runHook` records the size, and the status line writes `.usage/<name>.json` with the record's pid; an input with another `session_id` (a copy, or the daemon's other session) writes nothing; a tab record with `RISA_SESSION_PID` behaves as before.

**Blocks:** nothing.

## Slice 3: Open, end and reopen a headless session

Stack: no · Reads: plans/self-recovery-4-prd.md · Tests: unit · Blocked by: 1 · Check: loops/headless-open.test.mjs

**User stories:** US 5, 6.

**Build:** PRD _Implementation decisions_, _Open, end and reopen_. `loops/open-session.mjs` `chooseCommand` (and `chooseFor`) for a headless record: live → mode `attach`, command `headless.mjs attach-line <name>`'s line; dead, not rotating → mode `resume`, command `cd <dir> && session.sh <name> --headless --resume [--auto] [--managed] -- "<resume prompt>"` (slice 1's resume mode); dead and rotating, or dead with the record's `configDir` not the folder the session now gets (`host.mjs` `claudeChoiceFor` for its kind) or no transcript of its `sessionId` under that folder's projects (`claudeProjects`) → mode `fresh`, the fresh command with `--headless`; `--carry-on` makes the prompt `carryOnPrompt`'s, in `resume` as in `continue`. `loops/open-session.sh`: `attach` opens its line in a tab (or prints it with `--print`), as `continue` does; `resume` and a headless `fresh` run the command in the calling shell (no tab), printing `Reopened <name> headless (…)`; when that fails, it opens the tab command for a fresh session with the resume prompt (today's), saying `headless reopen failed (<its line>); opened in a tab`. `loops/end-session.sh`: a live headless record (named, or the caller's own) is ended by `headless.mjs stop <name>`, never TERM.

**Acceptance criteria:**

- Unit test (`loops/headless-open.test.mjs`, new): `chooseCommand` on a live headless record → `attach`; on a dead one → `resume` with `--resume <sessionId>`, the resume prompt and no `--model`, `--settings` or `--remote-control`; on a dead rotating one, and on a dead one whose `configDir` is another folder (an account swap), → `fresh` with `--headless`; with `--carry-on`, the carry-on prompt; a tab record → as before. With the stub claude: `open-session.sh plan-T --print` on a live headless record prints the attach line; on a dead one it runs `claude --bg --resume <uuid> "<prompt>"` and the record takes the new pid; with a stub whose `--bg` fails it opens the tab command and prints the failure line; `end-session.sh plan-T` runs `claude stop <bgId>` and records `ended`, sending no signal.

**Blocks:** nothing.

## Slice 4: A headless session rotates into a headless one

Stack: no · Reads: plans/self-recovery-4-prd.md · Tests: unit · Blocked by: 1 · Check: loops/rotate-headless.test.mjs

**User stories:** US 7.

**Build:** PRD _Implementation decisions_, _Rotation_. `loops/rotate-into.sh`, for a `prd-<topic>` or `plan-<topic>` record marked `headless`: step 2 runs `headless.mjs stop <name>` and waits (up to `RISA_ROTATE_WAIT`) for the old pid to go; step 3 runs `session.sh <name> --headless` with the resume prompt and the carried `--auto`/`--managed`, instead of exec'ing it, then exits with its code (the transient tab closes). A failed headless start falls back to today's exec in the tab, with one line saying why. Its header says so.

**Acceptance criteria:**

- Unit test (`loops/rotate-headless.test.mjs`, new; fixtures from `loops/rotate-fixture.mjs`): a live headless `prd-T` record rotates: the stub logs `stop <bgId>` and then a `--bg` launch with the resume prompt and no `--continue`; the new record is headless with the new pid, `rotating` cleared, `managed` and `auto` kept. A stub whose `--bg` fails: the fresh session execs in the tab as today. A tab record rotates as before (`rotate-into.test.mjs` untouched and passing).

**Blocks:** nothing.

## Slice 5: The dispatcher starts and ends listed kinds headless

Stack: no · Reads: plans/self-recovery-4-prd.md · Tests: unit · Blocked by: 1 · Check: loops/dispatch-headless.test.mjs

**User stories:** US 2, 9.

**Build:** PRD _Implementation decisions_, _The dispatcher's start_. `loops/machine.mjs`: the optional top-level key `headless`, a list of `plan` and `prd` (any other value an error naming the key), and an exported `headlessKinds(config)`; its header documents it. `loops/dispatch.mjs`: `sessionLine` takes `headless` and adds `--headless` after `--managed`; the `start`/`plan` case, for a kind in `headlessKinds`, runs the line with `bash -c` from the main checkout (no tab) and, on a non-zero exit, opens the tab line as today, its output line saying `headless launch failed (<its line>); opened in a tab`. The usage kill, the account swap and the end before a resume, for a record marked `headless`, run `headless.mjs stop <name>` instead of signalling its pid (a tab record as today). The header's list of what a tick does names both.

**Acceptance criteria:**

- Unit test (`loops/dispatch-headless.test.mjs`, new): `machine.mjs` accepts `headless: ["plan"]` and `["plan","prd"]`, refuses `["backlog"]` and a string; `headlessKinds` of no key is empty. `sessionLine({ kind: "plan", headless: true, … })` has `--headless`; without it, the line is as before. A tick with stand-ins (as `loops/dispatch-watcher.test.mjs`): a `plan` row on a machine listing `plan` runs the headless line and opens no tab; a failing headless line opens the tab line with the failure in the output; a `prd` row on that machine opens a tab; the usage kill and the account swap on a headless record run the stub's `stop <bgId>` and signal no pid, and on a tab record signal it as before.

**Blocks:** 6.

## Slice 6: The dispatcher pushes a headless session's questions

Stack: no · Reads: plans/self-recovery-4-prd.md · Tests: unit · Blocked by: 5 · Check: loops/headless-push.test.mjs

**User stories:** US 8.

**Build:** PRD _Implementation decisions_, _The push_. `loops/ask.mjs`: a question filed by a session whose record is `headless` (the record of `RISA_SESSION_NAME`, else the `--session` given) is written with `push: "dispatcher"`, and the PushNotification line is replaced by `Headless session: the dispatcher pushes this question; nothing to send.`; reports and decided asks are unchanged. `loops/asks.mjs`: the two fields in its header and an exported `toPush(asks)` (open asks with `push: "dispatcher"` and no `pushedAt`, oldest first) and `markPushed(id, at)` under the queue's lock. `loops/dispatch.mjs`: each tick, not while limited, the oldest of `toPush` goes through `helperLine` with the line `risa ask` would have printed (its label, topic and text), and is marked pushed once the helper started; a helper that fails is retried next tick.

**Acceptance criteria:**

- Unit test (`loops/headless-push.test.mjs`, new): `risa ask --topic T --question …` from a headless record's session files the ask with `push: "dispatcher"` and prints the headless line, not the PushNotification one; from a tab record, as before; a `--report` from a headless one has no `push`. `toPush` returns the open unpushed ones oldest first and skips answered, dismissed and pushed ones. A tick with stand-ins sends one helper per tick with the question's line, marks it `pushedAt`, sends none while limited, and retries after a helper that failed.

**Blocks:** nothing.
