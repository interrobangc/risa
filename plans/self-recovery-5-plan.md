# Plan: self-recovery-5

> Source PRD: [`plans/self-recovery-5-prd.md`](self-recovery-5-prd.md). User-story numbers (US) refer to it. Item RISA-912, built on `self-recovery-4`'s headless launcher. RISA-913 went to the follow-on topic `self-recovery-6`. Topic `self-recovery-5`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through): start every ready slice, land each green wave, ask only real questions.

**Models:** slices on opus (all carry real logic).

| Slice | Wave | State   | Merge into `prd/self-recovery-5` |
| ----- | ---- | ------- | -------------------------------- |
| 1     | 1    | merged  | 42e34da2                         |
| 2     | 2    | merged  | 6403e04a                         |
| 3     | 2    | merged  | f5c5d32f                         |
| 4     | 3    | merged  | df9d9a6f                         |
| 5     | 3    | merged  | 099e27e3                         |
| 6     | 4    | working | —                                |

**Wave 1:** landed in main as 742bf89c via PR #132 (tier unit, run 46295914158; Codex out of credits, `--no-review`); report a222 filed; slice 1 worktree removed.

**Wave 2:** slices 2 and 3 merged; CI unit green (run 46297385412 on 9fd0a0eb); sync skipped (no shared file); landed in main as d4a10321 via PR #134 (Codex out of credits, `--no-review`; unsynced tip, no shared file); report filed; slice 2 and 3 worktrees removed. Docs fold: none this wave (the plan gives `loop.md` and `orchestrator.md` to slice 6). RISA-1195 (prd.sh flag filter for `risa slice --restart`/`--continue`, fixes-tooling, after asks-relay) must land before the user lists `slice`; prd.sh stays untouched here.

**Wave 3:** slices 4 and 5 merged (df9d9a6f, 099e27e3); CI unit green (run 46298887993 on 24e5df7e); landed in main as 7ab3ca8b via PR #135 (Codex out of credits, `--no-review`; unsynced tip, no shared file); report filed; slice 4 and 5 worktrees removed. Docs fold: none this wave (`loop.md` and `orchestrator.md` go to slice 6). Slice 4 also edited `loops/status-extra.mjs` (records passed so `risa status` doesn't read a headless slice as unknown) and dropped the duplicate `handoffPath` in `slice-session.mjs`.

**Wave 4 (this session):** sync skipped (no shared file); slice 6 worktree made, its agent spawned on opus (subagent, not headless); handed off (a10833c7, 0b3c3328; quick check green), merged as 466d1532; CI unit green (run 46301331254 on fb6e4804); sync skipped (no shared file); slice 6 worktree removed; PR #137 opened; Codex out of credits, landing `--no-review`. Docs fold: slice 6 wrote the headless-slice rules into `loop.md` and `orchestrator.md` (trimmed to budget). RISA-912 marked done. Notes given it: mind `rotate.sh`'s header and `--help` range (`2,73p`); the orchestrator.md rule names `risa watch <topic> --handoff <n>`. After slice 6 lands: `risa backlog done RISA-912`, then `risa rm self-recovery-5`.

**Backlog:** RISA-912 claimed (as slice 1 started) as slice 1 starts; `done` after 6.

## Architectural decisions

- **Tooling only:** `loops/` and its tests, one role doc (`loops/docs/orchestrator.md`) and the loop handbook (`loops/docs/loop.md`). No new dependency, no `risa.json` key; one more allowed value (`slice`) of the machine config's `headless` key. With it absent nothing changes on any machine.
- **Claude Code's background commands stay in `loops/headless.mjs`:** only slice 1 edits it; every other slice calls its CLI or `session.sh --headless`.
- **Names every slice uses:** the record `slice-<topic>-<n>` (kind `slice`, topic `<topic>`, `headless` true); the hand-off file `<main checkout>/.loops/.handoffs/<topic>/<n>.json` (`at`, `head`, `sessionId`, `text`, `final`); the final hand-off's first line `Hand-off: slice <n>`; the launcher `loops/slice-session.mjs` (`start`, `restart`, `live`); the slice's context hook `loops/slice-context.mjs`.
- **No hot file of a running topic:** no slice edits `loops/prompts/`, `loops/sample-project/prompt-golden.txt`, `loops/context.mjs`, `loops/context-settings.json`, `loops/host.mjs`, `loops/heartbeat.mjs`, `loops/ask*`, `loops/dispatch.mjs`, `loops/dispatch-pick*`, `loops/land-idle*` or `loops/prd.sh` (`asks-relay`, `fixes-tooling`). New commands go through `new.sh` (`risa slice`), `watch.mjs` (`risa watch`) and `rotate.sh` (`risa rotate`), which `prd.sh` already routes.
- **Hermetic tests:** the stub claude of `loops/headless.test.mjs` (`RISA_CLAUDE_BIN`), temp `RISA_SESSIONS_DIR`, `RISA_MACHINE_CONFIG`, `RISA_WATCH_DIR` and git repos; no real Claude Code session; no case added to `loops/dispatch.test.mjs`.

## How to run this plan

- **Waves:** wave 1 is slice 1 (the headless kind). Wave 2 runs slices 2 (`loops/slice-session.mjs`, `loops/new.sh`) and 3 (`loops/slice-context.mjs`, `loops/slice-handoff.mjs`, both new) at once. Wave 3 runs slices 4 (`loops/workers.mjs`, `loops/watch.mjs`) and 5 (`loops/rotate.sh`, `loops/rotate.mjs`, `loops/prompt.sh`) at once. Wave 4 is slice 6 (`loops/rotate.sh`, `loops/rotate-into.sh`, `loops/docs/loop.md`, `loops/docs/orchestrator.md`, after 4 and 5). No two slices in a wave share a file or a `Check:`.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** at each wave boundary read `risa backlog prd list`; a slice whose files a running topic newly holds waits for a later wave.
- **Turning it on:** only after the landing, by the user: add `"slice"` to `headless` in `~/.risa/machine.json`.
- **After:** `self-recovery-6` (RISA-913, the prompt templates for headless slices, the dispatcher's handling of slice records).

## Slice 1: A slice can run headless

Stack: no · Reads: plans/self-recovery-5-prd.md, plans/self-recovery-4-prd.md · Tests: unit · Blocked by: none · Check: loops/headless-slice.test.mjs

**User stories:** US 1, 2.

**Build:** PRD _Implementation decisions_, _The headless kinds_. `loops/headless.mjs`: `HEADLESS_KINDS` gains `slice`; `settingsFor("slice", base, env)` takes the `prd` kind's base settings (the CLI's `launch` reads the host layer's `settingsFor("prd")` for a slice) and wires the two hooks slice 3 writes: a `Stop` hook running `node <loops>/slice-handoff.mjs` (`|| true`), kept beside the base's own Stop hooks, and `RISA_CONTEXT_HOOK` in the env block set to `<loops>/slice-context.mjs` (both commands are harmless until slice 3 lands: the base's hook line ends `|| true`, and `risa slice` starts no headless slice before slice 2). `loops/machine.mjs`: its message and header name `slice` (the check reads `HEADLESS_KINDS`). `loops/session.sh`: a `slice-<topic>-<n>` name defaults to kind `slice`, topic `<topic>`; `--kind slice` is accepted; `--headless` allows `slice`; the header names it. Read the dispatcher's code (read only; this topic never edits it): state in the hand-off whether a record of kind `slice` without `managed` is outside the dispatcher's starts, reopens, usage kill and account swap, naming each path that isn't (for `self-recovery-6`).

**Acceptance criteria:**

- Unit test (new `loops/headless-slice.test.mjs`): `settingsFor("slice", base, env)` keeps the `prd` base's hooks and status line, adds the Stop hook beside the base's, and sets `RISA_CONTEXT_HOOK` to `slice-context.mjs` (new in slice 3); `settingsFor("prd", …)` gets neither; `settingsFor("backlog", …)` still throws. `machine.mjs` accepts `headless: ["plan", "slice"]` and refuses `["hotfix"]`. With the stub claude, `session.sh slice-T-2 --headless -- --model opus "<prompt>"` exits 0 and writes a record with `kind: slice`, `topic: T`, `headless`, the row's pid and `sessionId`; the settings file it passed holds the `prd` kind's hooks.

**Blocks:** 2, 3.

## Slice 2: `risa slice` starts the slice headless

Stack: no · Reads: plans/self-recovery-5-prd.md · Tests: unit · Blocked by: 1 · Check: loops/slice-session.test.mjs

**User stories:** US 1, 2.

**Build:** PRD _Implementation decisions_, _The slice launcher_. New `loops/slice-session.mjs`: pure `headlessPrompt({ prompt, brief, n })` (the brief first when given, then the slice prompt, then the addendum: you run as a headless session; open your final hand-off with the line `Hand-off: slice <n>`; your orchestrator reads it from a file and messages you by name; past your hard context limit run `risa rotate --self --brief <file>`), `recordName(topic, n)`, `configDirFor(records, topic, env)` (the `prd-<topic>` record's `configDir`, else `CLAUDE_CONFIG_DIR`). CLI: `start <topic> <n> [--continue] [--brief <file>]` (gets the prompt from `prompt.sh slice <topic> <n>` (with `--continue`), the model from `slice-fields.mjs`, and runs `session.sh <name> --kind slice --topic <topic> --headless -- --model <m> "<prompt>"` in the worktree under that config folder; prints `started headless: <name> (<display name>); spawn no agent for this slice`, or `headless launch failed: <why>; spawn its agent as usual` and exits 1), a fresh `start` (no `--continue`) first removes the slice's old hand-off file; `restart <topic> <n>` (`headless.mjs stop <name>`, then `start --continue`), `live <topic> <n>` (exit 0 when the record is live and headless). `loops/new.sh` slice: when the machine config's `headlessKinds` lists `slice`, after the worktree and fields are ready, runs `start` and prints its line (a failure doesn't fail `new.sh`); `--restart` (on an existing worktree) runs `restart`; its header names both.

**Acceptance criteria:**

- Unit test (new `loops/slice-session.test.mjs`): `headlessPrompt` puts the brief first, the addendum last with the marker line for that `n`; `configDirFor` takes the orchestrator record's folder. With stub claude, `prompt.sh` and a temp repo with a committed plan: `new.sh slice T 2` on a machine listing `slice` makes the worktree, starts `slice-T-2` headless with the plan's model and prints the `started headless` line; on a machine not listing it, starts nothing and prints as before; a stub whose `--bg` fails prints `headless launch failed` and `new.sh` still exits 0. `restart T 2` runs the stub's `stop <bgId>` then a launch whose prompt came from `--continue`; `live` exits 0 for the live record and 1 once it has `ended`; a fresh `start` removes an old hand-off file and `--continue` keeps it.

**Blocks:** 4, 5.

## Slice 3: A headless slice's own hooks: its hand-off file and its context watch

Stack: no · Reads: plans/self-recovery-5-prd.md · Tests: unit · Blocked by: 1 · Check: loops/slice-hooks.test.mjs

**User stories:** US 3, 7.

**Build:** PRD _Implementation decisions_, _The slice context hook_ and _The hand-off writer_. New `loops/slice-context.mjs`: the CLI `hook` (stdin: the hook input) for a headless slice record of `RISA_SESSION_NAME` whose `sessionId` is the input's `session_id`: the heartbeat module's `recordHeartbeat` with the pid from its `sessionPidFor`; on a finished call, the size from the context watch's `readSize`, the record from `sizeRecord`, `hookDecision(current, { …, loop: true })`, written with `updateRecord`; a reminder from it is replaced by the slice's own, pure `sliceReminder(size)` (past 300k: commit, start no check, write a brief, `risa rotate --self --brief <file>` now; else: go on or rotate at the next boundary, say which in the hand-off), returned as PostToolUse `additionalContext`; a helper's call (an input with `agent_id`) records the heartbeat and is never sized here; any other subcommand runs the context watch's CLI with the same args; every error exits 0 with no output. It imports those two modules' exports and edits neither (both are `asks-relay`'s hot files). New `loops/slice-handoff.mjs`: pure `isFinal(text, n)` (first non-blank line `Hand-off: slice <n>`, case and trailing punctuation aside), `handoffPath(mainDir, topic, n)`; `readHandoff(mainDir, topic, n)` (the parsed file or null); the hook entry (stdin: the Stop hook's JSON) takes the record of `RISA_SESSION_NAME` from `RISA_SESSIONS_DIR`, acts only when it is a headless slice whose `sessionId` equals the input's `session_id`, and writes the file atomically (temp then rename) with `at`, `head` (`git -C <cwd> rev-parse HEAD`), `sessionId`, `text` and `final`; a non-final turn never overwrites a final hand-off newer than the slice's last commit. It exits 0 on every error.

**Acceptance criteria:**

- Unit test (new `loops/slice-hooks.test.mjs`): `sliceReminder` names `risa rotate --self --brief` and never `--mid-wave` or _Status_; `slice-context.mjs hook` with a headless slice record and a stub transcript at 180k returns the soft reminder once and not again until 25k more, at 310k the hard one, under 175k none, and writes the heartbeat and size record; another `session_id` gives nothing; a helper's call (`agent_id`) records the heartbeat and gives no reminder. `isFinal` takes `Hand-off: slice 2` for 2 and refuses it for 3 and mid-text; the hook with a headless slice record writes the file with the input's text, `final: true` and the repo's head; an input with another `session_id`, or a record of another kind, writes nothing; a later non-final turn leaves the final file; malformed input exits 0.

**Blocks:** 4.

## Slice 4: The watch reads hand-offs and handles headless slices

Stack: no · Reads: plans/self-recovery-5-prd.md · Tests: unit · Blocked by: 2, 3 · Check: loops/watch-headless.test.mjs

**User stories:** US 3, 4.

**Build:** PRD _Implementation decisions_, _Old hand-offs_ and _The watch_. `loops/workers.mjs` `factsOf`: a slice worktree whose `slice-<topic>-<n>` record is live and headless takes that session's own heartbeat (agent null) as its agent, so it is never `unknown`, and a session `Stop` (every turn's end) doesn't make it stopped: it is stopped only once the record has `ended`; the header says so. `loops/watch.mjs`: gather each slice's hand-off (slice 3's new `slice-handoff.mjs` `readHandoff`; none for a slice with no worktree) and its `slice-<topic>-<n>` record; a final hand-off whose `at` is newer than the one last raised for that slice (kept in the watch's state file) is action `handoff` (added to `ACTIONS`), shown before any other action for the slice, and `--wait` returns on it; `--handoff <n>` prints the hand-off's `at`, `head` and text (exit 1 with none). A live headless slice whose last turn ended without a final hand-off and that has made no call for the quiet limit is `quiet` (nudge, then restart, as for a subagent). For a live headless slice record: the restart line names `risa slice <topic> <n> --restart` and the nudge line its display name for SendMessage; a headless record with `ended` reads `stopped`. The header documents the action, the flag and the state field.

**Acceptance criteria:**

- Unit test (new `loops/watch-headless.test.mjs`): with temp sessions, watch and hand-off folders, a final hand-off makes `decide` give `handoff` once and not again after it was raised; a non-final one gives none; `--wait` returns 0 on a new final hand-off; `--handoff 2` prints its text and exits 1 when there is none; a quiet live headless slice's restart line names `risa slice T 2 --restart`; a headless record with `ended` reads `stopped`; with session-level heartbeat records (agent null, a `Stop` after a turn) a live headless slice reads neither `unknown` nor `stopped`, and one quiet past the limit with no final hand-off gets `nudge` naming its SendMessage name; a subagent slice (no record) reads as before.

**Blocks:** 6.

## Slice 5: A headless slice outlives its orchestrator's rotation

Stack: no · Reads: plans/self-recovery-5-prd.md · Tests: unit · Blocked by: 2 · Check: loops/rotate-slices.test.mjs

**User stories:** US 5, 6.

**Build:** PRD _Implementation decisions_, _Rotation_. `loops/rotate.sh`: when listing the topic's slice worktrees, leave out each whose `slice-session.mjs live <topic> <n>` exits 0 (it survives the rotation): a plain rotate goes ahead with only such slices, `--mid-wave` says which it leaves running, and the context hold gets only the others. `loops/rotate.mjs` `contextHold`: its `slices` facts may mark a slice `headless`, never held; the header says why. `loops/prompt.sh`: `slice <topic> <n>`, with or without `--continue`, refuses (exit 1) while `live` exits 0, printing `slice <n> runs headless as slice-<topic>-<n>: spawn no agent; its hand-off comes through risa watch`; the prompt text itself is unchanged.

**Acceptance criteria:**

- Unit test (new `loops/rotate-slices.test.mjs`; fixtures as `loops/rotate-headless.test.mjs`): a topic whose only slice worktree has a live headless record rotates without `--mid-wave`; one with a subagent slice worktree is still refused; `--mid-wave` names the headless slice as left running; `contextHold` holds a subagent slice at work and not a headless one; `prompt.sh slice T 2` and `prompt.sh slice T 2 --continue` refuse with the line while the record is live and print the prompt once it has `ended`.

**Blocks:** 6.

## Slice 6: A headless slice rotates itself

Stack: no · Reads: plans/self-recovery-5-prd.md · Tests: unit · Blocked by: 4, 5 · Check: loops/rotate-slice-self.test.mjs

**User stories:** US 7.

**Build:** PRD _Implementation decisions_, _Self-rotation_. `loops/rotate.sh` `--self`: on a slice branch, go ahead when the calling session's record (`RISA_SESSION_NAME`) is a live headless slice (`slice-session.mjs live`); otherwise refuse as today. `loops/rotate-into.sh`, for a slice record: mark it rotating, stop it (`headless.mjs stop`, waiting for its pid to go), then run `slice-session.mjs start <topic> <n> --continue --brief <file>`; on a failed start, leave the refusal file as for other kinds. `loops/docs/loop.md`: under _Loop rules_, a headless slice (its prompt says so) opens its final hand-off with `Hand-off: slice <n>`, and past its hard limit commits, writes a brief and runs `risa rotate --self --brief <file>` instead of handing off unfinished. `loops/docs/orchestrator.md`: one rule under _Starting and steering_: a slice `risa slice` started headless gets no agent; its hand-off arrives as the watch's `handoff` (`risa watch <topic> --handoff <n>`), and a restart is the line the watch prints. Keep both docs within `pnpm docs:budget`.

**Acceptance criteria:**

- Unit test (new `loops/rotate-slice-self.test.mjs`; fixtures as `loops/rotate-self.test.mjs`): `rotate --self --brief <f>` from a slice worktree whose record is a live headless slice runs the stub's `stop <bgId>`, then a launch whose prompt starts with the brief and came from `--continue`, and the new record has a new pid; from a slice shell with no such record it refuses as before; a launch that fails leaves the refusal for the caller.

**Blocks:** nothing.
