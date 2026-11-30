# Plan: asks-relay-2

> Source PRD: [`plans/asks-relay-2-prd.md`](asks-relay-2-prd.md). User-story numbers (US) refer to it. Item RISA-429 (its expiry and archive). Topic `asks-relay-2`, after `asks-relay` and `fleet-placement`.

## Status

**From the user:** (none yet)

**Landing mode:** run everything through (started run-through; land each green wave unasked).

**Now:** wave 2 merged (slices 2, 3, 4 on opus; merges 7c6caee7, 78583459, 817e7474); CI unit run 46339100605 failed: two tests in `loops/dispatch-stuck-tick.test.mjs` (the tick's tidy, slice 3); fix merged as 86fc10b7 (answer and asks --done now stamp from `RISA_CLOCK_FILE`); CI unit rerun green (run 46341087350, f130508f); slice worktrees removed; no sync needed; PR + Codex review next. Docs fold: none needed (rules in `loops/asks.mjs` header and `risa help`). Wave 1 landed in main via PR #173 (`--no-review`: Codex out of credits; to-test/2026-11-29-2102-asks-relay-2.md; report filed). Docs at landing: fold the `--tidy` help/expiry into the docs with wave 2. Slice 1 note for 2 and 3: writers throw `AskError` on an archived id, so `ask --wait` and the dispatcher must read with `getAsk` first; `tidyAsks` takes `lockWaitMs`; an expired report archives one archive window after expiry.

| Slice | Wave | State  | Merge into `prd/asks-relay-2` |
| ----- | ---- | ------ | ----------------------------- |
| 1     | 1    | merged | 459e84fb                      |
| 2     | 2    | merged | 7c6caee7                      |
| 3     | 2    | merged | 78583459                      |
| 4     | 2    | merged | 817e7474                      |

**Backlog:** claim RISA-429 as slice 1 starts; `done` after the last slice lands.

## Architectural decisions

- **Tooling only:** `loops/`, their tests and the golden prompt file. No new dependency, no `risa.json` key; new environment knobs only (`RISA_ASK_REPORT_DAYS`, default 3; `RISA_ASK_ARCHIVE_DAYS`, default 1).
- **Nothing deleted:** expiry dismisses (`doneAt`, `expired: true`); the archive is a rename into `<asks dir>/archive/`. An ask reads the same wherever it lives.
- **One store, thin callers:** the tidy is `loops/asks.mjs` `tidyAsks` (expire, then archive); `loops/ask.mjs` and `loops/dispatch.mjs` only call it with the knobs and print what it returns.
- **Every write under the ask's lock** (`withAskLock`), re-reading the ask inside, as settling does; a busy ask is left for the next tidy.
- **Archived means read-only:** writes read the folder only; `getAsk` alone falls back to the archive. Ids count both folders, the folder first.
- **Reads never tidy:** only the tick and `asks --tidy` write.
- **Hermetic tests:** every test names its asks folder (`RISA_ASKS_DIR`); none reads the real `.loops`.

## How to run this plan

- **Waves:** wave 1 is slice 1 (the store). Wave 2 runs slices 2, 3 and 4 at once, each after slice 1: 2 owns `loops/ask.mjs` and `loops/prd.sh`, 3 owns `loops/dispatch.mjs`, 4 owns `loops/prompts/backlog.sh`; no file or `Check:` shared.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** the row's `after=asks-relay,fleet-placement` holds the start until `fleet-placement` is done (slices 2 and 3 touch its hot files `loops/prd.sh` and `loops/dispatch.mjs`). At each wave boundary read `risa backlog prd list`; no slice starts that would touch a running topic's hot files.
- **Releases:** any tip may be released: slice 1 alone only adds the stale mark to `asks --relay` (nothing calls the tidy until slice 2 or 3).
- **The prompt slice** regenerates `loops/sample-project/prompt-golden.txt` the way `loops/prompt-golden.test.mjs` says, and reads the diff before committing it.

## Slice 1: The tidy in the asks store

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: loops/asks.test.mjs

**User stories:** US 1, 3, 4.

**Build:** PRD _Implementation decisions_, _The tidy, in the asks store_. In `loops/asks.mjs`: new exported `REPORT_DAYS` (3) and `ARCHIVE_DAYS` (1); new pure `isExpired(ask, now, days)` and `isArchivable(ask, now, days)`; new `expireReports(dir, { now, days })`, `archiveAsks(dir, { now, days })` and `tidyAsks(dir, { now, reportDays, archiveDays })` (returns `{ expired, archived }`), each write under `withAskLock` with a short lock wait, re-reading the ask inside and skipping one that changed or is busy. `getAsk` falls back to `<dir>/archive/<id>.json`, returning it with `archived: true`; `idNumbers` reads the folder, then the archive; `listAsks({ all })` adds the archive. `mustGet` (the writers' read) reads the folder only and throws "`<id>` is archived (answered or dismissed): read-only" for an id found only in the archive; check that every writer (`answerAsk`, `settleAsk`, `dismissAsk`, `markRelayed`, `markPushed`, `markAskerPush`, `handToDispatcher`) goes through it, and route any that doesn't. `relayPlan`'s reports carry `stale: true` when over a day old; `formatRelay` adds `stale: re-check before passing on` to such a report's line. The header comment names expiry, the archive and the read-only rule.

**Acceptance criteria:**

- Unit test (`loops/asks.test.mjs`): a report filed 4 days ago expires (`doneAt`, `expired: true`) and one filed 2 days ago doesn't; a question never expires; an answered question 2 days after its answer moves to `archive/` and one answered an hour ago stays; a dismissed report moves a day after `doneAt`; a decided-for-you question stays; `getAsk` finds an archived ask with `archived: true`; `createAsk` after archiving the highest id takes the next number; `answerAsk`, `dismissAsk` and `markRelayed` on an archived id throw the read-only error; `listAsks` leaves the archive out and `listAsks({ all: true })` includes it; `tidyAsks` returns both lists and a second run does nothing; an ask whose lock is held is skipped; `formatRelay` marks a report 2 days old stale and not one an hour old.
- The existing `loops/ask.test.mjs` and `loops/asks-relay-tick.test.mjs` pass unchanged.

**Blocked by:** nothing. **Blocks:** 2, 3, 4.

## Slice 2: `risa asks --tidy`

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: loops/ask.test.mjs

**User stories:** US 5.

**Build:** PRD _Implementation decisions_, _Commands_. In `loops/ask.mjs` `asks`: a `--tidy [--json]` flag runs `tidyAsks` with `RISA_ASK_REPORT_DAYS` and `RISA_ASK_ARCHIVE_DAYS` (a value that isn't a number at least 0 is refused, naming the variable), prints `Tidied: <n> reports expired (<ids>), <m> asks archived (<ids>).` or `Nothing to tidy.`, and with `--json` prints `{ expired, archived }` as id lists; exit 0. The header comment's command list names it. In `loops/prd.sh`'s _Asks_ help: an `asks --tidy` line (reports expire after `RISA_ASK_REPORT_DAYS` (3) days, answered and dismissed asks archive after `RISA_ASK_ARCHIVE_DAYS` (1), still found by id; the dispatcher does it each tick).

**Acceptance criteria:**

- Script test (`loops/ask.test.mjs`): `asks --tidy` on a temp folder with an old report and an old answered question with `RISA_CLOCK_FILE` set past both thresholds, prints both ids, the report dismissed with `expired: true` and the question in `archive/`; a second run a minute later (archive threshold not yet passed for the just-expired report) leaves that report in the folder; `ask --wait <id>` on an archived answered question prints its answer; `asks --done <archived id>` exits 1 with the read-only error; `asks --tidy --json` prints the id lists; `RISA_ASK_REPORT_DAYS=x` is refused; an empty folder prints `Nothing to tidy.`.
- A test finds `asks --tidy` in `risa help`'s output (the existing help test in `loops/ask.test.mjs`, or the one that already reads the _Asks_ lines).

**Blocked by:** 1. **Blocks:** nothing.

## Slice 3: The dispatcher tidies each tick

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: loops/asks-tidy-tick.test.mjs

**User stories:** US 1, 3.

**Build:** PRD _Implementation decisions_, _The dispatcher_. In `loops/dispatch.mjs` `tick`, after the due defaults (`settleDue`) and before the fallback pushes: unless a dry run, `tidyAsks(p.asks, { now, reportDays, archiveDays })` with the two knobs read as slice 2 reads them (a bad value: the default, no refusal, as `RISA_ASK_RELAY_MIN` is read); one line `asks: <n> reports expired, <m> archived` when either is non-zero; refresh `facts.asks = listAsks(p.asks)` when it did; a thrown error prints `couldn't tidy the asks (<message>)` and the tick goes on. New test file `loops/asks-tidy-tick.test.mjs` (new) on `loops/dispatch-fixture.mjs`, as `loops/asks-relay-tick.test.mjs` is.

**Acceptance criteria:**

- Tick test (a new `loops/asks-tidy-tick.test.mjs`): a tick with a report filed 4 days before the fixture clock dismisses it with `expired: true` and prints the line; a tick with an answered ask 2 days old moves it to `archive/`; a dry-run tick changes no file; a tick with nothing to tidy prints no `asks:` line; an archived question that was the dispatcher's own ask (`state.asked`) is still read by id, so the tick doesn't ask again.

**Blocked by:** 1. **Blocks:** nothing.

## Slice 4: The go-between re-checks a stale report

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: loops/prompt.test.mjs

**User stories:** US 2.

**Build:** PRD _Implementation decisions_, _The go-between's prompt_. In `loops/prompts/backlog.sh` `relay_line`: after "The reports `--relay` lists are a digest for your next pause, never pushed", one sentence: a report it marks stale is checked against `$prd_cmd status` and the registry first; one the state has moved past is dismissed (`$prd_cmd asks --done <id>`) and not passed on. Keep it to one sentence. Regenerate `loops/sample-project/prompt-golden.txt`.

**Acceptance criteria:**

- Unit test (`loops/prompt.test.mjs`): the main backlog prompt names the stale re-check and `asks --done`; a `backlog - <name>` prompt (no go-between rule) doesn't.
- `loops/prompt-golden.test.mjs` passes on the regenerated golden file.

**Blocked by:** 1. **Blocks:** nothing.
