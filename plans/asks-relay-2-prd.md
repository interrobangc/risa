# PRD: asks-relay-2

> Item RISA-429 (asks queue hygiene): its expiry and archive, moved here from `asks-relay` (whose slice 4 built its third need, an ask whose session has died still reaching the user). Topic `asks-relay-2`, after `asks-relay` and `fleet-placement`.

## Decisions

| Decision                                                                                                                                                                                                                                                          | Why                                                                                                                                    | Source                             | Cost to change later                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------ |
| Expiry and the archive reach the asks already filed (the 188 open reports and 45 answered or dismissed asks of 2026-11-29), not only those filed after the release                                                                                                | nothing is deleted, every ask stays found by id, and the stale pile is the problem RISA-429 names                                      | asked (a237, skeptic s80): pending | high: the asks folder is machine state, and moved files don't move back by a release |
| A report not dismissed expires 3 days after filing (`RISA_ASK_REPORT_DAYS`): the tool dismisses it (`doneAt`) and marks it `expired: true`; nothing is deleted                                                                                                    | RISA-429 ("reports that go stale … expire"); the asks-relay planner's sketch ("after a few days")                                      | assumed                            | low: one constant                                                                    |
| An ask no longer listed (answered, or dismissed, an expired report included) moves to an `archive` folder inside the asks folder 1 day after its answer or dismissal (`RISA_ASK_ARCHIVE_DAYS`); a question decided for you stays listed until dismissed, as today | RISA-429 ("answered asks are archived"); the sketch ("after a day")                                                                    | assumed                            | low: one constant                                                                    |
| An archived ask is still found by id (`getAsk` reads the archive after the folder) and is read-only: answering, dismissing, relaying or pushing it is refused, naming the archive. Ids are counted across both folders, so none is reused                         | the dispatcher and `ask --wait` read answers by id; the sketch ("ids never reused and still found by id")                              | assumed                            | medium: the archive's place and its read-only rule                                   |
| The tidy (expire, then archive) runs on every dispatcher tick, beside the due defaults, and on a new `risa asks --tidy`, which prints what it did; reading (`asks`, `--relay`, `--short`) never tidies                                                            | the tick already writes the asks (`settleDue`); the command serves a machine with no dispatcher; reads stay read-only, as for defaults | assumed                            | low                                                                                  |
| "Re-checked": a report over a day old shows its age as stale in `asks --relay`; the go-between checks a stale report against `risa status` and the registry before it passes it on, and dismisses one the state has moved past                                    | RISA-429 ("re-checked or expire"); its example: report a3 still said the fixes topics were on hold                                     | assumed                            | low: a mark and a prompt clause                                                      |
| Decided-for-you questions do not expire                                                                                                                                                                                                                           | RISA-429 names reports and answered asks only; they're few (2 on 2026-11-29)                                                           | assumed                            | low                                                                                  |
| The row runs after `fleet-placement` as well as `asks-relay`                                                                                                                                                                                                      | the tidy changes `loops/dispatch.mjs` and the help in `loops/prd.sh`, both `fleet-placement`'s hot files while it runs                 | assumed                            | low: a registry row                                                                  |

**Open question.** Row 1 waits on the user (a237, `--waits`: it changes existing data). The plan lands only after the answer.

**The skeptic (s81, go).** Applied its two nits: the plan's release line no longer contradicts itself, and slice 2's tidy test names its clock (`RISA_CLOCK_FILE`). Nothing declined.

**Plan-check flags left on purpose.** Slices 2 and 3 name `loops/prd.sh` and `loops/dispatch.mjs`, `fleet-placement`'s hot files. The row's `after=asks-relay,fleet-placement` keeps the dispatcher from starting this topic until that one is done, so no slice runs beside it.

## Problem

The asks queue only grows. A report stays listed until someone dismisses it by hand, so the go-between's digest and `risa asks` carry days of reports (188 open on 2026-11-29), some no longer true: report a3 still said the fixes topics were on hold when the registry said otherwise. Answered and dismissed asks stay in the folder for good, so every read walks them all.

## Solution

Reports expire a few days after filing, and the go-between checks an older one against the live state before passing it on. Asks that are done (answered, or dismissed) move to an archive a day later, where they are still found by id, so nothing that reads an answer breaks. The dispatcher tidies on every tick; `risa asks --tidy` does it by hand.

## User stories

1. As the user, I want a report to drop out of my asks after a few days, so that the list shows what is current.
2. As the user, I want the backlog session to check an older report against the live state before it tells me about it, so that I'm not told something no longer true.
3. As the user, I want answered and dismissed asks moved out of the queue, so that it holds only what is live.
4. As the dispatcher or a waiting session, I want an archived ask still found by its id, and no id reused, so that I read the right answer.
5. As the user on a machine with no dispatcher running, I want one command that tidies the queue, so that I can tidy by hand.

## Implementation decisions

### The tidy, in the asks store

- **Expiry:** pure `isExpired(ask, now, days)`: a report, not dismissed, filed more than `days` (3) ago. `expireReports(dir, { now, days })` dismisses each under the ask's lock (`doneAt`, `expired: true`), re-reading it inside; a busy one is left for the next time, as `settleDue` does.
- **Archive:** pure `isArchivable(ask, now, days)`: not listed (`isListed` false) and its latest of `answeredAt` and `doneAt` more than `days` (1) ago. `archiveAsks(dir, { now, days })` moves each, under its lock, to `<dir>/archive/<id>.json` (one rename, so a reader sees it in one folder or the other).
- **`tidyAsks(dir, { now, reportDays, archiveDays })`:** expire, then archive; returns `{ expired, archived }` (the asks). An expired report is archived a day after it expired.
- **Reading the archive:** `getAsk` reads the folder, then the archive, marking an archived ask `archived: true` in what it returns (not on disk). `listAsks` is unchanged by default (the archive holds nothing listed); with `all` it adds the archive. The id count (`idNumbers`) reads the folder, then the archive, so a move during a create is seen in one of them and no id is reused.
- **Read-only:** every write (`answerAsk`, `settleAsk`, `dismissAsk`, `markRelayed`, `markPushed`, `markAskerPush`, `handToDispatcher`) reads the folder only; an id found only in the archive is refused: "`<id>` is archived (answered or dismissed): read-only".
- **The stale mark:** `formatRelay` shows a report over a day old with `stale: re-check before passing on`; `relayPlan`'s reports carry `stale: true` in `--json`.

### Commands

- `risa asks --tidy [--json]`: runs `tidyAsks` with the knobs `RISA_ASK_REPORT_DAYS` (3) and `RISA_ASK_ARCHIVE_DAYS` (1), and prints one line: how many reports expired and asks archived, their ids; `--json` the lists. Exit 0, also with nothing to do.
- `risa help`'s _Asks_ lines name `--tidy`, the expiry and the archive.

### The dispatcher

Each tick, after the due defaults and before the fallback pushes, runs `tidyAsks` with the same knobs (a dry run writes nothing), prints one line when it expired or archived something, and refreshes its asks facts when it did. A failure prints a line and the tick goes on, as for the defaults.

### The go-between's prompt

The backlog prompt's go-between rule gains: a report `--relay` marks stale is checked against `risa status` and the registry before it is passed on; one the state has moved past is dismissed (`asks --done`) and not passed on.

## Testing decisions

- **The asks store** (`isExpired`, `isArchivable`, `expireReports`, `archiveAsks`, `tidyAsks`, `getAsk` from the archive, the id count across both folders, the read-only refusals, the stale mark): unit tests on temp folders, the prior art being `loops/asks.test.mjs`.
- **`asks --tidy`**: script tests with a temp asks folder, as `loops/ask.test.mjs` does.
- **The tick**: tick tests in a new file on `loops/dispatch-fixture.mjs`, as `loops/asks-relay-tick.test.mjs` does for the fallback.
- **The prompt**: `loops/prompt.test.mjs` assertions and the golden file (`loops/sample-project/prompt-golden.txt`, regenerated).
- Hermetic: every test names its asks folder; none reads the real `.loops`.

## Out of scope

- A reopened session listing its topic's answered asks (RISA-429's sketch, not its words; asks-relay left it out too).
- Deleting archived asks: the archive only grows; a later item can prune it.
- Expiring decided-for-you questions (the _Decisions_ table).
- The queue-tender role (RISA-1036): the topic `queue-tender`.

## Notes

- Every reader of the asks goes through `getAsk` or `listAsks` (`loops/dispatch.mjs`, `loops/bye.mjs`, `loops/ask.mjs`; the fleet digest reads the dispatcher's facts), so an archive `getAsk` reads breaks none (checked by the asks-relay skeptic s60 and again here).
- The dead-asker need of RISA-429 landed with asks-relay slice 4 (`fallbackPushes`, `handToDispatcher`).
