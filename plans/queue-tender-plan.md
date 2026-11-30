# Plan: queue-tender

> Source PRD: [`plans/queue-tender-prd.md`](queue-tender-prd.md). User-story numbers (US) refer to it. Item RISA-1036. Topic `queue-tender`, after `asks-relay` and `fleet-placement`.

## Status

**From the user:** (none yet)

**Landing mode:** run everything through (started run-through): start every ready slice, land each green wave, ask only real questions.

**Wave 1** (slices 1, 4) merged 2026-11-29 (slice agents on opus); wave gate CI unit run 46326686874 red: loops/sessions.test.mjs (2 tests, session.sh kinds) fixed by slice 4 (35687b64), merged cf4f0893; gate green (unit run 46328057450 on b1da3daa). Worktrees removed; sync: no merge needed. Both handed off (checks passed) and merged; gate green (unit run 46329780982 on bf06342c); worktrees removed; sync: no merge needed. PR #170: Codex out of credits; landing with --no-review (Codex didn't review it). Docs at landing: nothing to fold (rules in the tender prompt and module headers; machinery.md line is slice 6's). PR #168: Codex out of credits, landed in main as 7797abcf with --no-review (Codex didn't review it), report filed. Docs at landing: nothing to fold (tend/tender rules live in module headers; machinery.md line is slice 6's).

| Slice | Wave | State  | Merge into `prd/queue-tender` |
| ----- | ---- | ------ | ----------------------------- |
| 1     | 1    | merged | 0315cd24                      |
| 2     | 2    | merged | 42f169f6                      |
| 3     | 2    | merged | d6db06ae                      |
| 4     | 1    | merged | c067f322                      |
| 5     | 3    | merged | 51d94bcf                      |
| 6     | 3    | merged | 1af21073                      |

**Wave 2** (slices 2, 3) merged 2026-11-29 (opus agents) as 42f169f6, d6db06ae; gate green (unit run 46329780982 on bf06342c); worktrees removed. PR #170: Codex out of credits, landed in main as 83b384f with --no-review (Codex didn't review it), on an unsynced tip (main's 4 commits shared no file); report filed. Docs at landing: nothing to fold (rules in the tender prompt and module headers; machinery.md line is slice 6's).

**Wave 3** (slices 5, 6, opus agents): started 2026-11-29 by a fresh session, worktrees made, agents spawned; both merged (51d94bcf, 1af21073); gate unit run 46331962549 red: dispatch-requests.test.mjs (2) and home.test.mjs (1), blamed on the branch, sent to slice 5 for a fix; fix e4880cdb merged ec1b0405; sync: no merge needed (main shares no file). Next run 46334128511 failed only backlog-lock.test.mjs (a flake, RISA-1210); gate green (unit run 46335978431 on 0c2d38cd). Worktrees removed; sync: no merge needed. Landing next (PR, review).

**Open issues:** slice 5 must pass `tenderMin` (from `RISA_TENDER_MIN`) to `fallbackPushes` in `dispatch.mjs`, as it does `relayMin` (slice 2's note); the 'held for the tender' log line can use `TENDER_LINE` from asks.mjs. A `for: tender` ask whose tender dies early still counts `relayOverdue` from askedAt + TENDER_MIN (no death time recorded). slice 4: `context.mjs` has no `tender` kind, so the tender takes the `plan` limits (same soft/urgent as backlog, plus a 225k hard one); `context.mjs` was held for `fleet-placement`, now done: consider a follow-up.

**Backlog:** claim RISA-1036 as slice 1 starts; `done` after the last slice lands.

## Architectural decisions

- **Additive only:** a new session kind, a new command, a new optional ask field and new environment knobs (`RISA_TENDER`, `RISA_TENDER_MODEL`, `RISA_TENDER_MIN`, `RISA_TENDER_NUDGE_MIN`). No `risa.json` or machine-config key, and no dependency. An ask without `for` reads as today; with `RISA_TENDER=off` or no live tender, every command behaves as today.
- **Pure decisions, thin CLIs:** `tendPlan` in `loops/tend.mjs` (new) takes gathered facts; the CLI gathers them from the main checkout's `.loops` (the dispatcher's state file, the asks folder, the sessions folder, the dispatcher's lock), as `loops/asks.mjs` `factsPaths` derives its paths from the asks folder.
- **The tender never rotates:** past its context limit it runs `bye` and the keep-alive opens a fresh one (PRD _Decisions_).
- **The tender's live test** is one predicate, `tenderLive(facts)` in `loops/asks.mjs` (slice 2), beside `goBetweenLive`: a live record named `tender`, kind `tender` (sessions.mjs `isLive`). Slice 1 has its own copy of the same test until slice 2 lands; slice 2 makes `tend.mjs` import it.
- **Never `rotate it now`:** the tender nudges and hands over; it answers only `close it out` (PRD _Decisions_).
- **Writes under the ask's lock** (`withAskLock`), as answering and relaying do.
- **No role doc grows past its budget:** the tender's rules live in its prompt and each module's header comment; `loops/docs/machinery.md` gains at most one line (slice 6).
- **Hermetic tests:** every test names its `.loops` folders (`RISA_ASKS_DIR`, `RISA_SESSIONS_DIR`, the dispatcher's state) and a stub process table; none reads the real `.loops`.

## How to run this plan

- **Waves:** wave 1 runs slices 1 (`risa tend`) and 4 (the kind). Wave 2 runs slices 2 and 3 (2 owns `loops/asks.mjs`, `loops/ask.mjs`, `loops/tend.mjs`'s import and `loops/prd.sh`'s asks lines; 3 owns `loops/prompt.sh` and `loops/prompts/tender.sh`; 4 owns `loops/session.sh`, `loops/open-session.mjs` and `loops/open-session.sh`). Wave 3 runs slices 5 and 6 (5 owns `loops/keep-alive.mjs` and `loops/dispatch.mjs`; 6 owns `loops/prompts/backlog.sh`, the golden file and `loops/docs/machinery.md`).
- **No tag before slice 5 lands with 2 to 4:** the tender kind exists from slice 4 but nothing opens it until slice 5.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** the row's `after` holds the start until `asks-relay` and `fleet-placement` are done (`fleet-placement`'s hot files include `loops/dispatch.mjs`, `loops/prd.sh` and `loops/session.sh`). At each wave boundary read `risa backlog prd list`; no slice starts that would touch a running topic's hot files (`fixes-tooling`'s `loops/dispatch-pick` and `loops/land-idle` are never changed here).
- **Prompt slices** regenerate `loops/sample-project/prompt-golden.txt` the way `loops/prompt-golden.test.mjs` says, and read the diff before committing it.

## Slice 1: `risa tend` lists the lane problems and the step for each

Stack: no · Reads: plans/queue-tender-prd.md · Tests: unit · Blocked by: none · Check: loops/tend.test.mjs

**User stories:** US 1, 2, 3, 6, 8.

**Build:** PRD _Implementation decisions_, _`risa tend`_. New `loops/tend.mjs`: pure `tendPlan(facts, state, now)` returning the items (`nudge`, `answer`, `to-user`, `restart`) with `key`, `session`, `askId`, `line` and `why`. A stall's key is its session and `since`; the facts are the dispatcher's `stuck.sessions` (dispatch-stuck's `StuckEntry`, read-only here: `askId`, `idle`, `since`), the open asks of session `STUCK_SESSION`, the lock's pid alive or not and the stop mark (status-extra's `lockPid`, read-only here; the dispatcher state's `stopped`), and the tender's state. An idle standing stall's step is `answer` with `STUCK_IDLE_OPTIONS[0]` (`close it out`) at once; any other stall with an open question gets `nudge`, then `to-user` once `RISA_TENDER_NUDGE_MIN` (10) has passed since the nudge with the question still open; never `rotate it now`. A dispatcher with a lock naming a gone pid and no stop mark is `restart`, or `to-user` (a question for the tender to file) after two restarts by the tender within 24 hours. A stall whose question is answered or gone, or that the state marks handed, gives nothing. The CLI: `tend [--json]` (its first line, and the JSON's `tender`, says `live` or `none`: a live record named `tender`, kind `tender`), `tend --mark <key> nudged|answered|restarted|handed` (writes `.loops/.tender.json` atomically: tmp then rename), and `tend --watch` (polls every `RISA_TEND_POLL` seconds, default 30; exits 0 printing the new keys, or a nudged stall now due). In `loops/prd.sh`: route `tend` to it and add its help lines. Header comment documents the command, the steps and the knobs.

**Acceptance criteria:**

- Unit test (`loops/tend.test.mjs`): a stall with an open question and no nudge gives `nudge` naming the session; the same stall marked nudged 5 minutes ago gives nothing, and 11 minutes ago gives `to-user` with `asks --to-user` and the ask's id; no input ever gives `rotate it now`; an idle stall gives `answer` with `close it out` at once; a stall whose ask is answered, or marked handed, gives nothing; a lock naming a gone pid with no stop mark gives `restart`, with a stop mark gives nothing, and after two marked restarts within a day gives `to-user`.
- Script test in the same file: `tend --json` on a temp `.loops` prints the items and `tender: none`, and `live` with a live `tender` record; `--mark` writes the state and a second `tend` reflects it; `--watch` with `RISA_TEND_POLL=1` exits 0 printing a key once a stall appears in the dispatcher's state file.

**Blocks:** 2, 3.

## Slice 2: Stall questions are held for a live tender

Stack: no · Reads: plans/queue-tender-prd.md, plans/asks-relay-prd.md · Tests: unit · Blocked by: 1 · Check: loops/ask-tender.test.mjs

**User stories:** US 5, 6, 7.

**Build:** PRD _Implementation decisions_, _The ask's `for` and the tender's answer_. In `loops/asks.mjs`: `validateAsk` and `createAsk` take an optional `for` (`tender` only); new `tenderLive(facts)` beside `goBetweenLive`; new pure `heldForTender(ask, facts, now)` (`for: tender`, the tender live, under `RISA_TENDER_MIN`, 30, minutes old); `relayPlan` and `fallbackPushes` leave a held question out. A `for: tender` question no longer held reaches the user as a `push: go-between` one filed at the end of its window: with a go-between live, `relayPlan` lists it and `relayOverdue` counts from then; with none, `fallbackPushes` hands it to the dispatcher at once. new `handToUser(dir, id)` drops `for` under the ask's lock. In `loops/ask.mjs`: a question filed with `--session dispatch-stuck` while `tenderLive` gets `for: tender`, is filed `push: go-between` whether or not a go-between is live, and prints no push line but "The tender takes it: send no PushNotification."; `asks --to-user <id>`; the header comment names them. In `loops/tend.mjs`: import `tenderLive` in place of slice 1's copy. In `loops/prd.sh`: the asks help lines name `--to-user`.

**Acceptance criteria:**

- Script and unit tests (`loops/ask-tender.test.mjs`, new): with a live `tender` record, a `--session dispatch-stuck` question stores `for: tender` and prints no push line, and without one it stores none and prints the push line as today; a question from any other session never gets it; `relayPlan` leaves out a `for: tender` question 25 minutes old and lists it 31 minutes old, and lists it at once when the tender's record is dead; `fallbackPushes` with no go-between leaves it out at 25 minutes and hands it over at 31; with a go-between live, `fallbackPushes` leaves it out until `RISA_ASK_RELAY_MIN` after the window's end; `asks --to-user <id>` drops `for` and the next `relayPlan` lists it.
- The existing `loops/ask.test.mjs`, `loops/asks.test.mjs` and `loops/tend.test.mjs` pass unchanged.

**Blocks:** 6.

## Slice 3: The tender's prompt

Stack: no · Reads: plans/queue-tender-prd.md, docs/preferences.md · Tests: unit · Blocked by: 1 · Check: loops/tender-prompt.test.mjs

**User stories:** US 1, 2, 3, 4, 5, 6.

**Build:** PRD _Implementation decisions_, _The tender session_ (its prompt). In `loops/prompt.sh`: kind `tender` sources new `loops/prompts/tender.sh` (no flavor: it never talks to the user). New `loops/prompts/tender.sh`: the rules the PRD lists (the watch, each step and its mark, the one-line report per act, priorities, the never list with "no `rm` of your own: the close-out answer is the one route" and "never `rotate it now`", questions through the skeptic and `risa ask`, no AskUserQuestion, and never `rotate --self`: past its limit or on a context nudge it runs `bye`), naming slice 2's `asks --to-user` (they land in the same wave).

**Acceptance criteria:**

- Unit tests (`loops/tender-prompt.test.mjs`, new): `prompt.sh tender` names `tend --watch`, `tend --mark`, `answer`, `asks --to-user`, `bye`, `dispatch --restart`, `backlog prd move`, `ask --report`, and says no AskUserQuestion, no `--force`, no `rm` of its own, never `rotate it now` and never `rotate --self`.
- The existing `loops/prompt.test.mjs` passes unchanged.

**Blocks:** 6.

## Slice 4: The tender session kind and its opening

Stack: no · Reads: plans/queue-tender-prd.md · Tests: unit · Blocked by: none · Check: loops/tender-session.test.mjs

**User stories:** US 8, 9.

**Build:** PRD _Implementation decisions_, _The tender session_ (its kind). In `loops/session.sh`: kind `tender` (from the name `tender`, and `--kind tender`), with the context hook and the backlog session's limits (`session.sh` passes the role `backlog` to the context hook for it; context's kind map is not edited, as `fleet-placement` holds that file). In `loops/open-session.mjs`: the `tender` case: the main checkout, Remote Control name `tender`, model `RISA_TENDER_MODEL` (default `sonnet`), the prompt `prompt.sh tender`. In `loops/open-session.sh`: accept `tender` where it lists the kept kinds.

**Acceptance criteria:**

- Unit tests (`loops/tender-session.test.mjs`, new): `session.sh tender` records kind `tender`; opening `tender` with a stub opener builds a line in the main checkout with `--remote-control tender` and `--model sonnet`, and `--model opus` under `RISA_TENDER_MODEL=opus`.
- The existing `loops/open-session.test.mjs` and `loops/session.test.mjs` pass unchanged.

**Blocks:** 5.

## Slice 5: The dispatcher keeps the tender alive

Stack: no · Reads: plans/queue-tender-prd.md · Tests: unit · Blocked by: 4 · Check: loops/dispatch-tender.test.mjs

**User stories:** US 1, 3, 9.

**Build:** PRD _Implementation decisions_, _The keep-alive_. In `loops/keep-alive.mjs`: new `keptKinds(env)` returning `KEPT_KINDS` plus `tender` unless `RISA_TENDER` is `off`; `keepAliveDecision`'s default kinds use it; the header comment names the knob. In `loops/dispatch.mjs`: the keep-alive step passes `keptKinds(env)` and opens a `tender` decision through `open-session.sh tender`, as it opens `backlog` (the work switch, quick deaths and the keep question apply unchanged); `--dry-run` prints `keep-alive tender: would open`; where it logs a filed question that printed no push line, a `for: tender` one reads "held for the tender" instead of "the backlog session relays it".

**Acceptance criteria:**

- Unit tests (`loops/dispatch-tender.test.mjs`, new): `keptKinds({})` includes `tender`, and `keptKinds({ RISA_TENDER: "off" })` doesn't; `keepAliveDecision` with no live `tender` record opens it, with a live one does nothing, and with the work switch off opens nothing; a dispatcher tick with a stub opener (as `loops/dispatch-keep-alive.test.mjs`) runs `open-session.sh tender` once, and none under `RISA_TENDER=off`; a stall question filed while a `tender` record is live logs "held for the tender" and starts no helper.
- The existing `loops/dispatch-keep-alive.test.mjs` passes unchanged.

**Blocks:** none.

## Slice 6: The backlog session leaves the lanes to a live tender

Stack: no · Reads: plans/queue-tender-prd.md, plans/asks-relay-prd.md · Tests: unit · Blocked by: 2, 3 · Check: loops/prompt.test.mjs

**User stories:** US 5, 7.

**Build:** PRD _Implementation decisions_, _The backlog session_. In `loops/prompts/backlog.sh`: one rule beside the run line: while `risa tend`'s first line says the tender is `live`, leave nudges, close-outs, dispatcher restarts and priority moves to it, read its reports in the catch-up, and relay the stall questions it hands over like any other; with none live, as today. The catch-up's "looks stuck" clause says a live tender handles it first. In `loops/docs/machinery.md`: one line on the tender (kept kind, `RISA_TENDER=off`, `risa tend`), within its budget. Regenerate `loops/sample-project/prompt-golden.txt`.

**Acceptance criteria:**

- Unit test (`loops/prompt.test.mjs`): the backlog prompt names the tender rule and still names the keep-queues-moving lane actions for when none is live; the golden file matches.
- `pnpm docs:budget` and `pnpm docs:headings` pass.

**Blocks:** none.
