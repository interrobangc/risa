# Plan: central-backlog-3

> Source PRD: [`plans/central-backlog-3-prd.md`](central-backlog-3-prd.md). User-story numbers (US) refer to it. Item RISA-1160. Topic `central-backlog-3`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through, 2026-11-29): start every ready slice, land each green wave, ask only real questions.

**Models:** slices on opus.

| Slice | Wave | State                     | Merge into `prd/central-backlog-3` |
| ----- | ---- | ------------------------- | ---------------------------------- |
| 1     | 1    | merged (hand-off ce05dc8) | a65187b                            |
| 2     | 2    | merged (hand-off 8e78a92) | 0b7c4f9                            |
| 4     | 2    | merged (hand-off 12e9511) | 1467c2d                            |
| 3     | 3    | merged (hand-off 218796f) | c88f8dd                            |

**Wave 1:** landed in main as 756f960 through PR #118 (CI unit green, run 46276911219; Codex out of credits, so `--no-review`, said in report a190). Slice 1's worktree removed. Docs at landing: nothing folded yet; the hard kind's doc lines come with slice 3 (`loops/docs/inbox.md`).

**Wave 2:** landed in main through PR #120 (CI unit green, run 46278307920; Codex out of credits, so `--no-review`, said in the report). Slice 2 changed one row of `loops/fleet-records.test.mjs` (a `--source fable` rank with no record, now refused by design) to `opus`. Slice worktrees removed. Docs at landing: nothing folded; the inbox doc's fleet entry (a Fable rank carries `source: fable` and `(HARD <trigger>, <id>)` in its why) comes with slice 3. Slice 4 noted that the asks heading "DECIDED FOR YOU (by a skeptic, …)" doesn't name Fable: left as is, out of the plan.

**Wave 3:** sync skipped (main shares no file); slice 3 worktree `central-backlog-3-3` made, agent spawned on opus (2026-11-29); merged as c88f8dd. Slice 3 raised the `inbox.md` docs budget (`loops/docs-budget.mjs`, +156 B) to fit the fleet entry. Gate: `risa ci run unit`.

**Backlog:** RISA-1160 is `done` when slices 3 and 4 have landed.

## Architectural decisions

- **The records' files don't change.** `fleet-ranks.json` and `fleet-budget.json` keep their format and version; a Fable rank or budget has `source: fable` and the hard id in its why. `loops/fleet-records.mjs`, `loops/fleet-budget.mjs`, `loops/fleet-overlay.mjs` and the pick have no diff.
- **The hard kind is the ask kind plus a trigger.** It reuses the ask's question hash, offers and class checks in `loops/skeptics.mjs` as they are; `user` plays the ask's `ask`. Every Fable call is filed through `risa ask` (`--decided` or a question); slice 4 only makes the listing name it.
- **No code refuses a write on a trigger.** The triggers are the session's judgment, named on the record (PRD _Decisions_). The only new refusal is `--source fable` without a filed Fable decision.
- **Topics:** a session records the hard record and files its ask under the same `--topic` (the ask's own binding); the fleet write checks no topic.
- **Hermetic tests:** temp bare stores, a temp `RISA_SKEPTIC_DIR`, fictional projects, accounts and machines (`RISA_MACHINE_NAME`); a test that commits under a temp HOME sets fictional `GIT_AUTHOR_*`/`GIT_COMMITTER_*`.

## How to run this plan

- **Waves:** wave 1 is slice 1 (the hard record); wave 2 runs slices 2 (the fleet writes that check it) and 4 (the asks listing names Fable) at once: they share no file; wave 3 is slice 3 (the prompt and docs). Slices 2 and 3 both edit `loops/fleet.mjs` (slice 2 the `rank` and `budget` verbs and the usage text, slice 3 only `promptLines`); slices 1 and 2 both edit `loops/prd.sh` (slice 1 the help lines, slice 2 the `fleet)` case).
- **Each wave lands something usable:** after wave 1 a session can brief Fable, record its answer and file it (decided or a question); after wave 2 a Fable rank or budget is written only against a filed decision and is listed for veto, and every Fable call reads as Fable's in the asks; after wave 3 every backlog session's prompt sends HARD calls to Fable.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `risa ci run unit` on the merged tip for each wave (the fleet tests have failed on Linux only before).
- **Other topics:** `fixes-bug` (running) holds `loops/open-session`, `loops/session.sh`, `loops/sessions.mjs`: no slice touches them. Held topics share files: `self-recovery-4` lists `loops/ask.mjs` and `loops/asks.mjs` (slice 4); `staging-ship` and `asks-relay` list `loops/prd.sh` (slices 1 and 2 edit only the lines named), and `asks-relay` lists `loops/docs` and `loops/prompts` (slice 3 edits `loops/docs/inbox.md` only; no slice edits `loops/prompts/`). Neither is running; if one starts first, sync from `main` before each slice.

## Slice 1: The hard record and Fable's brief

Stack: no · Reads: loops/ask.mjs, loops/docs/planner.md · Tests: unit · Blocked by: none · Check: loops/skeptics.test.mjs

**User stories:** US 2, 3, 5.

**Build:** PRD _Implementation decisions_, _The hard record_.

- `loops/skeptics.mjs`:
  - `VERDICTS.hard = ["decide", "user"]`. `validate`: the ask branch's checks apply to `hard` too (`kind === "ask" || kind === "hard"`: the question, distinct offers, the class), and the fallback branch's refusal skips it; the `decide` checks (not with `waits`, the option one of the offers) apply as they are. Its error texts name the kind (`a hard verdict needs …`), not always "an ask verdict". A new `trigger` input: required on `hard`, one of `charters`, `running`, `sent-back`, refused on every other kind. `recordVerdict` stores `trigger` (null elsewhere) and computes `questionHash` for `hard` as for `ask`.
  - `checkAsk`: a `hard` record checks as an ask's does, with `user` in place of `ask` (the hash, the class); a `hard` `decide` is refused naming `ask --decided --skeptic <id>`.
  - `checkDecided`: accepts `record.kind === "hard"` as it accepts `ask`.
  - `checkFable(record, { now, maxMin })` (new, exported, pure): kind `hard`, verdict `decide`, under the age limit, `usedAt` set; else a one-line reason (`s7 isn't filed yet: ask --decided --skeptic s7 first`; `s7 is Fable's user: the call is the user's`; `s7 is an ask record, not Fable's`; `s7 is over 60 minutes old`). Spends nothing.
  - `JOB.hard` and `ANSWER.hard` (`decide <option> | user`): the job written for Fable as the PRD gives it, the never list from `rules`, a charter edit always `user`.
  - `formatRecords`: a hard record's line names its trigger.
- `loops/skeptic.mjs` `record`: the `trigger` option; the header comment and usage. The help lines that list `ask|land|plan|stall` name `hard` too, and `skeptic record`'s names `--trigger`: in `loops/prd.sh` (the _Skeptic_ help block and the `prompt` usage) and `loops/prompt.sh` (its usage and the skeptic branch's).

**Acceptance criteria:**

- `loops/skeptics.test.mjs`, new cases:
  - Record: a `hard` `decide` with trigger, question, offers, option and `--defaults` records and lists with its trigger; refused with no trigger, an unknown trigger, a trigger on a `plan` record, `decide` with `waits`, and `decide` naming no offer.
  - `checkAsk`: a `hard` `user` passes for its question and refuses another; its `waits` form refuses a `defaults` question; a `hard` `decide` is refused naming `ask --decided`.
  - `checkDecided`: a `hard` `decide` passes for its question and option.
  - `checkFable`: an unfiled record, a filed `user`, an `ask` kind record and a stale one are refused; a filed, fresh `hard` `decide` passes, twice.
  - `skepticBrief("hard", …)` holds the never list and the answer line `decide <option> | user`.
- The existing cases pass unchanged.

**Blocked by:** none. **Blocks:** 2, 3, 4.

## Slice 2: Fable's ranks and budgets name a filed decision

Stack: no · Reads: loops/fleet-records.test.mjs, loops/fleet-budget.test.mjs, loops/skeptics.mjs · Tests: integration · Blocked by: 1 · Check: loops/fleet-hard.test.mjs

**User stories:** US 1, 2, 4.

**Build:** PRD _Implementation decisions_, _The fleet writes_.

- `loops/prd.sh`, the `fleet)` case: export `RISA_SKEPTIC_DIR` (`${RISA_SKEPTIC_DIR:-$loops/.skeptic}`) as the `skeptic)` case does.
- `loops/fleet.mjs`:
  - `fableWhy(env, source, hard, why)` (new, beside `rank`): `--hard` with a source other than `fable` refused; `fable` without `--hard` refused (`not recorded: --source fable needs --hard <id>, a Fable decision filed with ask --decided`); else `checkFable(getRecord(env.RISA_SKEPTIC_DIR, hard))`, refused with its reason, or the why with ` (HARD <trigger>, <id>)` appended. A missing `RISA_SKEPTIC_DIR` is refused naming the tool's command.
  - `rank` and `budget` (the set paths): a `--hard` value option; the why passed to the write is `fableWhy`'s, checked before the store write. Drops unchanged. The usage text names `--hard <id>`.

**Acceptance criteria:**

- `loops/fleet-hard.test.mjs` (new), through the command as `loops/fleet-records.test.mjs` runs it (a temp bare store, fictional digests for bakery and orchard, a temp `RISA_SKEPTIC_DIR` written with `recordVerdict` and spent with `useRecord`):
  - `fleet rank orchard/flavor-3 --hold --why … --source fable` without `--hard` is refused and nothing is written.
  - With an unfiled `hard` `decide`: refused (`isn't filed yet`). With it filed: the rank is set, its why ends `(HARD charters, <id>)`, and `risa fleet` lists it under Decided for you; a second rank with the same id within the hour is set too.
  - `--hard <id>` with `--source opus` is refused; with a `hard` `user` record, refused.
  - `fleet budget work 2 --why … --source fable --hard <id>` with a filed record is set with the why's suffix; without `--hard`, refused.
- `loops/fleet-records.test.mjs` and `loops/fleet-budget.test.mjs` pass unchanged.

**Blocked by:** 1. **Blocks:** 3.

## Slice 4: Fable's calls name themselves in the asks

Stack: no · Reads: loops/skeptics.mjs · Tests: unit · Blocked by: 1 · Check: loops/asks.test.mjs

**User stories:** US 2.

**Build:** PRD _Implementation decisions_, _The asks listing_.

- `loops/ask.mjs` `spendVerdict`: the ask's `skeptic` field keeps the record's `kind` and `trigger` (when it has one) beside `id`, `verdict` and `why`.
- `loops/asks.mjs`, the decided line: a `skeptic.kind === "hard"` prints `→ Fable chose "<answer>" at <clock>, <age> ago (HARD <trigger>, <id>): <why>`; any other keeps `a skeptic chose`.

**Acceptance criteria:**

- `loops/asks.test.mjs`, new cases beside the skeptic decided line's: an ask decided with a `hard` record lists `Fable chose` with its trigger and id; an ask decided with an `ask` record lists as before; an ask filed before this change (no `kind`) lists as before.
- `loops/ask.test.mjs` passes unchanged.

**Blocked by:** 1. **Blocks:** none.

## Slice 3: The fleet rule sends HARD calls to Fable

Stack: no · Reads: loops/skeptics.mjs, loops/docs/backlog.md · Tests: unit · Blocked by: 2 · Check: loops/fleet-prompt.test.mjs

**User stories:** US 6, 3.

**Build:** PRD _Implementation decisions_, _The prompt_.

- `loops/fleet.mjs` `promptLines`: the `**The user's:**` line keeps charters (propose an edit, never write one) and the never list, each a question for the user; a new `**HARD calls go to Fable:**` line after it names the three triggers (two charters conflict and the ledger doesn't settle it; a call would stop a running lane; a skeptic sent a call back twice), then the steps: the question, its options and evidence in a file; `` `<cmd> prompt skeptic hard --evidence <file>` `` to one fresh agent on Fable (`model: "fable"`); `` `<cmd> skeptic record --kind hard --verdict decide|user --trigger charters|running|sent-back --question … --offer … --defaults|--waits` ``; on `decide`, `` `<cmd> ask --decided --skeptic <id>` ``, then act, with `--source fable --hard <id>` on a rank or budget; on `user`, `` `<cmd> ask … --skeptic <id>` `` as any question; the never list and a charter edit take `--waits` and are always the user's.
- `loops/docs/inbox.md`: the fleet's files entry says a Fable rank or budget carries `source: fable` and its hard record in the why, and that `risa skeptic list` shows each escalation's trigger.

**Acceptance criteria:**

- `loops/fleet-prompt.test.mjs` `expectRule`: the three triggers, `prompt skeptic hard --evidence <file>`, `model: "fable"`, `ask --decided --skeptic <id>`, `--source fable --hard <id>` and `--skeptic <id>` are in every render; the HARD triggers are no longer on the `**The user's:**` line. The peers and messages lines unchanged (`expectPeersKept`).
- `pnpm docs:budget` and `pnpm docs:headings` pass.

**Blocked by:** 2. **Blocks:** none.
