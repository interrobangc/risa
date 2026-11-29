# Plan: asks-relay

> Source PRD: [`plans/asks-relay-prd.md`](asks-relay-prd.md). User-story numbers (US) refer to it. Item RISA-467 (and RISA-429's dead-asker part; RISA-429 itself is `asks-relay-2`'s). Topic `asks-relay`, after `self-recovery-4`.

## Status

**From the user:** (none yet)

**Landing mode:** run everything through (run-through start, 2026-11-29): start every ready slice, land each green wave, ask only real questions.

**Now:** wave 3 merged (slices 4 and 5, opus agents; RISA-429 noted); CI unit run 46297962125 failed: loops/fleet-prompt.test.mjs (backlog prompt fleet block, green on main); slice 5 fix (5fa4582) merged as c85cff4; CI unit green (run 46299675528); slice worktrees removed; sync needed no merge; PR #136 open; Codex out of credits (exit 4): landing with `--no-review`. Docs at landing: nothing to fold (the go-between rule is in docs/preferences.md; each module's header documents its commands). Next: wave 4 = slice 6 (opus), then wave 5 slice 7. Wave 3 started 2026-11-29 ( sync at the boundary needed no merge). Before: wave 2 (slice 3) landed in main as 94fdd4b via PR #133 (CI unit green, run 46296350668; Codex out of credits, `--no-review`; report a223); slice 3 worktree removed. Next: wave 3 = slices 4 and 5 (both ready: 3 merged), opus each; then wave 4 slice 6, wave 5 slice 7. Notes for wave 3: with a go-between live the dispatcher's own asks get `push: go-between` and the relay line, but dispatch.mjs (~l.1230) still falls back to `topic: text` and starts a helper (slice 4 fixes: no push line, no helper). A headless asker still gets `push: dispatcher` (slice 4 moves it). `--relay --json` items carry boolean `push` and `pushLine`, not the stored `push` (slice 5). Task sessions are named `backlog-<name>`. `markRelayed` takes two locks in sequence (relayedAt, then `markPushed`). `askerHeadless` reads sessions via `factsPaths`. No release (`risa ship`) until slices 4 and 5 are in. For slice 6/7 (from slice 5's hand-off): the `--auto` planner's line (plan.sh) and run-through orchestrator's (orchestrator.sh) still say to push whatever `risa ask` printed; with a go-between live it prints the relay line instead, so they should say "the push line, if it printed one".

| Slice | Wave | State  | Merge into `prd/asks-relay` |
| ----- | ---- | ------ | --------------------------- |
| 1     | 1    | merged | c380c9a                     |
| 2     | 1    | merged | 2110054                     |
| 3     | 2    | landed | c51aa17 (main 94fdd4b)      |
| 4     | 3    | merged | 6b153c4                     |
| 5     | 3    | merged | 23ff293                     |
| 6     | 4    | —      | —                           |
| 7     | 5    | —      | —                           |

**Slice 4 notes:** an asker with no session record counts as ended in `fallbackPushes` (handed to the dispatcher, never pushed twice: both writes lock); no hand-over on a dry run; under a usage limit the push waits for it to lift.

**Backlog:** claim RISA-467 as slice 1 starts; `done` after 7. When slice 4 merges, note on RISA-429 that its dead-asker need landed here (it stays in `asks-relay-2`).

## Architectural decisions

- **After self-recovery-4:** this topic starts only once `self-recovery-4` is done (its row's `after`), and builds on what it landed: the ask's `push` field (`dispatcher` for a headless asker) and `pushedAt`, `loops/asks.mjs` `toPush` and `markPushed`, the record's `headless` mark, and `loops/dispatch.mjs`'s push step (one helper a tick, through `helperLine`). Each slice first reads how those landed and uses the landed names. No second push field or push helper.
- **Tooling only:** `loops/`, their tests, the golden prompt file, two role docs and this repo's `docs/planner.md`. No new dependency, no `risa.json` key; new environment knobs only (`RISA_ASK_RELAY_MIN`, `RISA_ASK_IDLE_MIN`, both default 10).
- **Additive asks:** every new field is optional; an older ask reads as `blocks: now`, never relayed, `push` as it was. With no live go-between every command prints and pushes exactly as today, so a project without a backlog session sees no change.
- **The go-between** is the main backlog session: the record named `backlog`, kind `backlog`, live by sessions.mjs `isLive` (as `loops/context.mjs` `waitingMessages` picks the mailbox's session). A `backlog - <name>` session never is.
- **Pure decisions, thin CLIs:** `rankAsks`, `relayPlan`, `relayOverdue` and `fallbackPushes` in `loops/asks.mjs` take gathered facts (`{ sessions: [{ name, kind, topic, live, headless }], rows: [{ topic, after }], promptAt, now }`); `loops/ask.mjs` and `loops/dispatch.mjs` gather them (sessions.mjs `readRecords`, `processTable`, `isLive`; `backlog/registry.mjs` `parseRegistry` on the config's backlog path, as `loops/cost.mjs` reads it; heartbeat.mjs for `promptAt`).
- **Where the facts come from in a real run:** `loops/prd.sh` passes `ask.mjs` only `RISA_ASKS_DIR` (the main checkout's `.loops/.asks`, from any worktree). New `factsPaths(asksDir, env)` in `loops/asks.mjs` (slice 1) derives the rest: the sessions folder `RISA_SESSIONS_DIR`, else the asks folder's sibling `.sessions`; the heartbeat folder from that (heartbeat.mjs `heartbeatDirOf`); the main checkout as the asks folder's grandparent, whose config names the backlog file. Each command's tests include a run with `RISA_SESSIONS_DIR` unset.
- **Every write under the ask's lock** (`withAskLock`), as answering and settling do: marking relayed or pushed, setting `push`.
- **Attended sessions file asks only while a go-between is live** (the user's answer, a49): with none, they ask in their tab as today.
- **No role doc grows:** the go-between's rules live in the backlog prompt; each module's header comment documents its commands. The backlog role doc has no room.
- **Hermetic tests:** every test names its asks, sessions and heartbeat folders (`RISA_ASKS_DIR`, `RISA_SESSIONS_DIR`) and a stub process table; none reads the real `.loops`.

## How to run this plan

- **Waves:** wave 1 runs slices 1 and 2 (no shared file). Wave 2 is slice 3 (after 1 and 2: it changes `loops/asks.mjs` and `loops/ask.mjs` again and reads `lastPrompt`). Wave 3 runs slices 4 and 5 (both after 3; 4 owns `loops/asks.mjs`, `loops/dispatch.mjs` and `loops/prd.sh`, 5 owns `loops/prompts/backlog.sh` and `loops/prompts/shared.sh`). Wave 4 is slice 6 and wave 5 is slice 7 (each after the one before: 5, 6 and 7 all change `loops/prompt.test.mjs` and regenerate the golden file).
- **No tag mid-topic:** from slice 3's merge until slices 4 and 5 are in, `risa ask` prints the relay line while nothing relays yet; cut no release (`risa ship`) from a tip in that window.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** the row's `after=self-recovery-4` holds the start until that topic is done; its hot files (`loops/ask.mjs`, `loops/asks.mjs`, `loops/heartbeat.mjs`, `loops/context.mjs`, `loops/dispatch.mjs`) are this topic's slices 1 to 4. `asks-relay-2` (the hygiene) changes `loops/asks.mjs` and `loops/dispatch.mjs` too; the dispatcher keeps the two apart by their hot files. At each wave boundary read `risa backlog prd list`; no slice starts that would touch a running topic's hot files.
- **Prompt slices** regenerate `loops/sample-project/prompt-golden.txt` the way `loops/prompt-golden.test.mjs` says, and read the diff before committing it.

## Slice 1: The asker states how blocking; `risa asks` ranks

Stack: no · Reads: plans/self-recovery-4-prd.md · Tests: unit · Blocked by: none · Check: loops/asks.test.mjs

**User stories:** US 2, 3.

**Build:** PRD _Implementation decisions_, _The ask's fields_ and _Ranking_. In `loops/asks.mjs`: `createAsk` and `validateAsk` take `blocks` (`now`, `soon`, `no`; a question only, default `now`; a report has none) and store it with `relayedAt: null`; a pure `blocksOf(ask)` reads `now` for an old ask with no field. New `factsPaths(asksDir, env)` (the architectural decision). New pure `rankAsks(asks, facts)`: each listed ask with `{ urgency, reasons }` (raised to `now` when the asker's session is a live `prd` one, reason `holds a slot`; or a row's `after` names its topic, reason `<topic> waits on it`; a non-dispatcher asker whose record isn't live gets `its session has ended`), ordered as the PRD says. `formatAsks` takes the ranked list and shows each question's urgency and reasons on its first line; `formatAsksShort` is unchanged. In `loops/ask.mjs`: `--blocks <now|soon|no>` on `ask` (refused on a report or with another value); `asks` and `asks --json` gather the facts through `factsPaths` (sessions, heartbeats and registry, each optional: a missing folder or backlog file gives none) and list ranked; a question whose asker's session has an `ask --wait <its id>` process under its pid in the process table (sessions.mjs `processTable`, as `loops/dispatch-stuck.mjs` finds a session's commands) is raised to `now` with reason `its session waits on it`; the header comment names `--blocks` and the ranking.

**Acceptance criteria:**

- Unit test (`loops/asks.test.mjs`): `createAsk` stores `blocks` (default `now`), refuses it on a report and refuses `later`; an ask file without the field reads `now`; `rankAsks` orders a `no`, a `soon` and a `now` question; a `soon` question from a live `prd-x` session ranks `now` with `holds a slot`; a `no` question on topic `t` with a row `t2` `after: [t]` ranks `now` with `t2 waits on it`; a `soon` question whose asker's pid has a child `node ask.mjs ask --wait a1` in a stub process table ranks `now` with `its session waits on it`; a question whose asker's record is dead reads `its session has ended`; `factsPaths` on `<tmp>/.loops/.asks` with `RISA_SESSIONS_DIR` unset gives `<tmp>/.loops/.sessions`, `<tmp>/.loops/.heartbeat` and `<tmp>`; ties go oldest first; reports after questions, decided ones last; `formatAsks` prints urgency and reasons.
- The existing `loops/ask.test.mjs` passes unchanged (one question, or several of one urgency, still lists oldest first).

**Blocked by:** nothing. **Blocks:** 3.

## Slice 2: The heartbeat records the user's prompts

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: loops/heartbeat.test.mjs

**User stories:** US 4.

**Build:** PRD _Implementation decisions_, _The go-between_. `loops/context-settings.json` gains a new `UserPromptSubmit` hook running the same `context.mjs hook` line. `loops/heartbeat.mjs`: `heartbeatEvent` maps `UserPromptSubmit` to a prompt event; `applyHeartbeat` stores `promptAt` (its time) on the session's own record only (a subagent never gets one), copied forward by every later event (the record is rebuilt from a fixed field list, so `promptAt` joins it) and never taken as a stop (its own branch, not the stop `else`), changing nothing else; a PostToolUse of AskUserQuestion on the session's own record also sets it (the user answering a relayed poll is active); and only for a prompt a person typed: the slice first checks what Claude Code's `UserPromptSubmit` input carries for a task notification, a background command's wake-up and a SendMessage from another session, and ignores each (no `promptAt`), by its prompt text if nothing else tells them apart (one that opens with a `<task-notification>`, `<agent-message` or other system tag); `loops/host.mjs` `claudeInput` passes the prompt text through if it doesn't already; new exported `lastPrompt(heartbeatDir, sessions)` returns the newest `promptAt` among the named sessions' records whose pid is live (else null). `loops/context.mjs` `runHook` already returns nothing for an event other than PostToolUse once the heartbeat is written; check it, and change it only if not. The header comment names the new event and field.

**Acceptance criteria:**

- Unit test (`loops/heartbeat.test.mjs`): a `UserPromptSubmit` input sets `promptAt` on the session record and leaves `running`, `lastStart` and `stoppedAt` as they were; a subagent's input sets none; a prompt that is a task notification, and one that is another session's message, set none; a PreToolUse after a prompt keeps `promptAt` and `stoppedAt`; an AskUserQuestion PostToolUse sets it; `lastPrompt` over two sessions returns the newer live one's and skips a record whose pid is stale; no records gives null.
- A test finds the new `UserPromptSubmit` hook in `loops/context-settings.json` with the context hook's command.

**Blocked by:** nothing. **Blocks:** 3.

## Slice 3: The relay commands, and the asker's fallback

Stack: no · Reads: plans/self-recovery-4-prd.md · Tests: unit · Blocked by: 1, 2 · Check: loops/ask.test.mjs

**User stories:** US 1, 5, 6, 7, 10.

**Build:** PRD _Implementation decisions_, _The go-between_ and _Commands_. `loops/asks.mjs`: new pure `goBetweenLive(facts)` (a live record named `backlog` of kind `backlog`), `relayOverdue(ask, now, relayMin)` (an awaiting question with `push: go-between`, no `relayedAt`, no `pushedAt`, `relayMin` minutes past `askedAt`), and `relayPlan(asks, facts, now, { idleMin })` (rankAsks' awaiting questions with no `relayedAt`, each with `push` as the PRD says: true only for `push: go-between` with no `pushedAt`; then the reports as a digest; each pushable question carries the `Now send a PushNotification: …` line `risa ask` would have printed, its label included); `markRelayed(dir, id, { pushed, now })` under the ask's lock (setting `pushedAt` through self-recovery-4's `markPushed` when pushed). `loops/ask.mjs`: `ask --question` reads the sessions and, with a go-between live, records `push: go-between` and prints the relay line, else prints as today (a headless asker keeps self-recovery-4's `push: dispatcher` until slice 4); `--wait` exits 76 on `relayOverdue` (`RISA_ASK_RELAY_MIN`, default 10) when the asker's record isn't headless, printing `Now send a PushNotification: …` and `Then run --wait <id> again.`, after setting `push: asker` and `pushedAt` under the lock; `asks --relay [--json]` (`RISA_ASK_IDLE_MIN`, default 10, against heartbeat.mjs `lastPrompt` of the go-between); `asks --relayed <id> [--pushed]`; `asks --go-between` (prints `live` or `none`); `asks --watch` (polls every `RISA_ASK_POLL` seconds; exits 0 printing the ids of awaiting questions with no `relayedAt` that it hadn't seen at start, or that turned overdue). The header comment documents each.

**Acceptance criteria:**

- Script test (`loops/ask.test.mjs`): with no live `backlog` record, a question prints the push line as today; with one (a temp sessions folder whose `backlog` record's pid is the test's own), it prints the relay line and no push line, and the stored ask has `push: go-between`; a live `backlog - triage` record alone counts as none; both with `RISA_SESSIONS_DIR` unset; a headless asker's question with a go-between live stays `push: dispatcher` (slice 4 moves it); `--wait` on a tab asker's question with `RISA_ASK_RELAY_MIN=0` exits 76 with the push line, and a second `--wait` keeps waiting (75 under `--timeout 1`); a headless asker's `--wait` never exits 76; `asks --relayed a1 --pushed` sets `relayedAt` and `pushedAt`, and a later `--wait` doesn't exit 76; `asks --relay --json` marks a `now` question `push: true` with its `Now send a PushNotification:` line, with no prompt, `push: false` with a fresh `promptAt`, a `soon` one never, and one with no `push` field (its asker pushed) never; `asks --go-between` prints `live` and `none`; `asks --watch` exits printing `a2` once a second question is filed.
- The existing push-line tests pass with no backlog record.

**Blocked by:** 1, 2. **Blocks:** 4, 5.

## Slice 4: The dispatcher pushes for headless and ended askers

Stack: no · Reads: plans/self-recovery-4-prd.md · Tests: unit · Blocked by: 3 · Check: loops/asks-relay-tick.test.mjs

**User stories:** US 8.

**Build:** PRD _Implementation decisions_, _The dispatcher's fallback_. `loops/asks.mjs`: new pure `fallbackPushes(asks, facts, now, { relayMin })` (the PRD's rule: `push: go-between`, no `relayedAt`, no `pushedAt`, overdue or no go-between live, asker headless, ended or `dispatcher`) and `handToDispatcher(dir, id)` (sets `push: dispatcher` under the lock). `loops/ask.mjs`: with a go-between live, a headless asker's question is filed `push: go-between` too (slice 3 left it `dispatcher`), so the relay takes it first and the fallback hands it back. `loops/dispatch.mjs`: beside `settleDue` in the tick, from the gathered sessions, run `fallbackPushes`, handing each to self-recovery-4's push step with `handToDispatcher`; where the tick files its own asks and reads `risa ask`'s `Now send a PushNotification:` line to start the helper (the reopen, stuck and keep-alive asks), a filing that printed no such line starts no helper (today it falls back to the topic and text). The header comment names the step. `loops/prd.sh`'s help (the _Asks_ lines): `--blocks`, the relay line, `--wait`'s exit 76, `asks --relay`, `--relayed`, `--go-between` and `--watch`.

**Acceptance criteria:**

- Tick test, `loops/asks-relay-tick.test.mjs` (new; stand-ins as self-recovery-4's `loops/headless-push.test.mjs` uses): a `push: go-between` question from a dead `plan-x` session, unrelayed, with no live `backlog` record, gets `push: dispatcher` and one helper whose line holds its text, then `pushedAt`; the next tick starts none for it; with a live `backlog` record and the question 5 minutes old, nothing; at 11 minutes, the hand-over; a live tab asker's overdue question is never handed over; the dispatcher's own reopen ask, filed while a `backlog` record is live, starts no helper at filing; a `fallbackPushes` unit case picks a dead asker's question only with no go-between live or once overdue, and never one with `relayedAt` or `pushedAt` set.
- The existing own-ask push tests in `loops/dispatch.test.mjs` pass with no backlog record.
- `risa help` names `--blocks`, `asks --relay`, `--relayed`, `--go-between`, `--watch` and exit 76 (the existing help test in `loops/ask.test.mjs` still passes).

**Blocked by:** 3. **Blocks:** nothing.

## Slice 5: The backlog session relays every question

Stack: no · Reads: none · Tests: unit · Blocked by: 3 · Check: loops/prompt.test.mjs

**User stories:** US 1, 3, 4, 5, 6, 9.

**Build:** PRD _Implementation decisions_, _Prompts_ (the backlog session). `loops/prompts/backlog.sh`: the main prompt (both openings) gains the go-between line after the `asks --short` one: read `risa asks --relay`; with questions open, the opening poll (or, after a brief, one AskUserQuestion) first asks whether the user is free to answer them now, and relays them at once on yes or at the next pause on no; a new `relay_line` beside `messages_line` (the main backlog session only): keep one `risa asks --watch` running in the background and start it again each time it exits; relay each question verbatim (text, options in order, the recommendation marked) in AskUserQuestion, blocked-now first, the rest batched into the next poll; `risa answer <id> <option>` then `risa asks --relayed <id>`; a PushNotification only for a question `--relay` marks push, with its push line, then `--relayed <id> --pushed`; a question preferences or an earlier answer settles is a one-tap confirm naming that source; never answer for the user; reports as a digest, never pushed. The `--guide`'s catch-up reads `--relay` instead of the full `asks`. `loops/prompts/shared.sh` `default_rule`: an asker states `--blocks`, and on `--wait`'s exit 76 sends the line it prints and runs `--wait` again. Regenerate the golden file.

**Acceptance criteria:**

- Unit test (`loops/prompt.test.mjs`): both backlog openings contain `asks --relay`, the free-to-answer question, `asks --watch` in the background, `asks --relayed`, the push-only-when-marked rule and "never answer for the user"; the `--guide` names `asks --relay`; an `--auto` planner's and a run-through orchestrator's prompt name `--blocks` and the exit-76 rule.
- `loops/prompt-golden.test.mjs` passes on the regenerated golden file.

**Blocked by:** 3. **Blocks:** 6.

## Slice 6: An attended planner files its questions while a backlog session is live

Stack: no · Reads: docs/planner.md · Tests: unit · Blocked by: 5 · Check: loops/prompt.test.mjs

**User stories:** US 10.

**Build:** PRD _Implementation decisions_, _Prompts_ (every other role). `loops/prompts/plan.sh`: the attended `ask_line` first runs `risa asks --go-between` (slice 3); on `live` it files its one round as `risa ask` questions past the skeptic (`$skeptic_rule`, `$default_rule`) and waits in the background, with no AskUserQuestion; on `none` it asks its one AskUserQuestion round in its tab as today. The attended `second_send_back` does the same: on `live` it holds the row and files a `--waits` question as the `--auto` one does, else AskUserQuestion. `loops/docs/planner.md` _The skeptic pass_ ("Attended: AskUserQuestion") and `docs/planner.md` _What to ask_ ("Ask in **one** AskUserQuestion round") say the same in no more bytes than today (the docs budget). Regenerate the golden file.

**Acceptance criteria:**

- Unit test (`loops/prompt.test.mjs`): the plain planner's prompt names `asks --go-between`, files with `risa ask --topic` and `--skeptic` on live, and keeps the AskUserQuestion round on none; its second send-back names both forms; the existing plain-planner and second-send-back assertions are rewritten to match.
- `loops/prompt-golden.test.mjs` and the docs budget (`pnpm docs:budget`) pass.

**Blocked by:** 5. **Blocks:** 7.

## Slice 7: Attended orchestrators and hotfixes file theirs too

Stack: no · Reads: none · Tests: unit · Blocked by: 6 · Check: loops/prompt.test.mjs

**User stories:** US 10.

**Build:** PRD _Implementation decisions_, _Prompts_ (every other role). `loops/prompts/orchestrator.sh`: the attended landing-mode question, `stall_ask` and the attended asking lines run `risa asks --go-between` first and, on `live`, file and wait as slice 6's planner does; on `none`, AskUserQuestion as today. The hotfix prompt already sends a judgement call to its handbook: `loops/docs/hotfix.md` (_Talk it through first_) gains the same rule in no more bytes. Afterwards no prompt but the backlog and inbox ones uses AskUserQuestion while a go-between is live. Regenerate the golden file.

**Acceptance criteria:**

- Unit test (`loops/prompt.test.mjs`): the attended orchestrator (both landing-mode paths) names `asks --go-between`, the filed form with `--skeptic`, and the AskUserQuestion fallback on none; the existing landing-mode and stall assertions are rewritten to match; a test reads `loops/docs/hotfix.md` and finds `asks --go-between`.
- `loops/prompt-golden.test.mjs` and the docs budget pass.

**Blocked by:** 6. **Blocks:** nothing.
