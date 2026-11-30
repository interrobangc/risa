# Plan: ci-churn-3

> Source PRD: [`plans/ci-churn-3-prd.md`](ci-churn-3-prd.md). User-story numbers (US) refer to it. Item RISA-1118. Topic `ci-churn-3`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through; land each green wave, ask only real questions).

**Now (2026-11-29):** wave 4 green (unit run 46313301051 on 9286b15d; sync needed no merge; slice worktrees removed), PR and review next (slice 5 bdb8b9a5; slice 6 3aa3a5fa, its fix a03a23af after being sent back to drop the risa.json key: installed v0.4.0 refuses `land: unknown key`, so turning batching on waits for a release that knows it; the backlog session agreed: the key is RISA-1203 (fixes-tooling), blocked on that tag; name RISA-1203 in the landing report): slices 5 and 6 started at once (worktrees ci-churn-3-5, ci-churn-3-6 off prd/ci-churn-3 at 7f51190d; agents on opus, slice 6 isn't marked sonnet). Wave-4 boundary: backlog ingest/list brought nothing new for ci-churn-3; `risa sync` needed no merge. Wave 3 landed in main as 2429207 (PR #149, --no-review: Codex out of credits). Wave 2: 96e1cc9f (PR #146); wave 1: 05d8b4e8 (PR #143). Watch: `loops/land.sh` hot for staging-ship (held); slice 5 edits only `resume_landing`. Slice 4's notes for 5: a batched record's first step is `batch` (field `batch=<stamp>`), and `decide` still reads it as pre-merge; `land_log_end` keeps the record when killed while waiting; tier `none` never batches; `land-batch.mjs eligible` and `outcome <stamp> <branch>` (with `note=`) are CLI verbs. Last wave: after it lands, docs fold (slice 6 does them), RISA-1118 `done`, then `risa rm ci-churn-3`.

| Slice | Wave | State  | Merge into `prd/ci-churn-3` |
| ----- | ---- | ------ | --------------------------- |
| 1     | 1    | landed | eb69a3f5                    |
| 2     | 1    | landed | 67538e90                    |
| 3     | 2    | landed | 5328e331                    |
| 4     | 3    | landed | 778162c8                    |
| 5     | 4    | merged | bdb8b9a5                    |
| 6     | 4    | fixing |                             |

## Architectural decisions

- **Tooling only:** `loops/` modules and Risa's own `risa.json`. No new dependency, no dispatcher change. Additive: one optional config key (`land.batchWindow`), new state in `.loops/.batch/` (`RISA_BATCH_DIR`), a `batch` field and step in the landing journal.
- **Off means today:** no `land.batchWindow`, or an ineligible landing, runs `land` exactly as it does now; every fallback rejoins today's path at the CI gate.
- **Pure rules, thin wiring:** the queue's rules and the candidate's outcome are pure functions; the shell entry and `land.sh` only call them.
- **Hermetic tests:** throwaway git repos in the OS temp dir, the land fixture's bare origin and stubbed `gh`, a stubbed CI gate; nothing reads a real `.loops`, `~/.claude` or GitHub. Windows and polls take short values through environment seams.

## How to run this plan

- **Waves:** wave 1 runs slices 1 (the queue) and 2 (the candidate) at once: no shared file, two Check files; the member shape they share is the PRD's (_The queue_). Wave 2 is slice 3 (the leader, after both). Wave 3 is slice 4 (`land` joins, after 3). Wave 4 runs slices 5 (resume) and 6 (docs and Risa on) at once, both after 4.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing. Tier: `risa tier` proposes it (Risa has one tier, `unit`).
- **Other topics:** `loops/land.sh` is hot for `staging-ship`, held now; if it starts, slices 4 and 5 edit only their own regions (4: the PR path's fork before `run_gate`; 5: `resume_landing`). `loops/lib.sh` (hot for `ci-churn-2`) is sourced, never edited. `loops/dispatch.mjs`, `loops/prd.sh` and `loops/docs/orchestrator.md` belong to running topics: no slice touches them. Read `risa backlog prd list` at each wave boundary.
- **Docs at landing:** the PRD's _Notes_ (done in slice 6).
- **Backlog:** RISA-1118 `done` at the last landing.

## Slice 1: The batch key and the landing queue

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: loops/land-batch.test.mjs

**User stories:** US 1, 2, 6.

**Build:** PRD _Implementation decisions_, _The queue_. In `loops/config.mjs`: a `land` group with an optional `batchWindow` (an integer from 1 to 120; else the problem `land.batchWindow: must be whole minutes from 1 to 120`), named in the header comment's key list, and an exported `batchWindow(config?)` giving the minutes or `null`. New `loops/land-batch.mjs`: pure `eligible({ branch, tip, path, force, fixes, unsynced, throwaway }, queue)` (true only for a `prd/` branch on the PR path with none of the others and a tip that hasn't fallen back: the queue keeps each fallen-back `branch@tip`), `join(queue, member, now, windowMs)` (opens `{ stamp, opensAt, closesAt }` when no window is open; a join at or after `closesAt` goes to a new window queued after it), `windowState(queue, now)` (`open` or `closed`), `closeTakes(queue, { alive, tipOf })` (the closed window's members in join order, dropping a dead pid or a tip that moved, each dropped one with why; nothing while an earlier window has no outcome), `leaderOf(members, alive)` (the oldest live one), `leave(queue, branch)`, and `outcomeFor(outcome, branch)`; and the file layer: `readQueue`/`writeQueue` under the backlog lock module's lock (atomic rename) and `writeOutcome`/`readOutcome` (`<dir>/<stamp>.json`), the dir `RISA_BATCH_DIR` or the main checkout's `.loops/.batch`. A CLI (`node loops/land-batch.mjs join|wait|leave|outcome …`, key=value lines out, as the landing journal's CLI does): `wait <branch>` polls every `RISA_BATCH_POLL_MS` (default 15000) and prints `lead` when the window has closed and this member is the leader or the leader is gone, else the outcome once written (`land <stamp>` or `fallback <why>`). The header comment says what the queue holds.

**Acceptance criteria:**

- Unit test (`loops/land-batch.test.mjs`): `eligible` is true for `prd/x` on the PR path and false for `plan/`, `hotfix/`, `--local`, `--force`, `--fixes`, an unsynced tip, a throwaway and a tip the queue records as fallen back (a new tip of that branch is eligible again); `closeTakes` takes nothing from a closed window while the one before it has no outcome, and its members once it has; the first `join` opens a window of `windowMs`, a second inside it joins the same stamp, one after `closesAt` opens the next; `closeTakes` drops a dead pid and a moved tip with why; `leaderOf` gives the oldest live member and the next one when it dies; `leave` removes only that branch.
- Unit test (same file): `writeQueue` then `readQueue` round-trips in a temp `RISA_BATCH_DIR`; `wait` prints `lead` to the leader after the close and the outcome to another member once `writeOutcome` writes it (short poll).
- Unit test (same file): the config loads with `land.batchWindow: 15` (`batchWindow` gives 15), without it (`null`), and refuses `0`, `121`, `1.5` and `"15"` naming the key.

**Blocked by:** nothing. **Blocks:** 3.

## Slice 2: The batch candidate on the trunk

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: loops/land-candidate.test.mjs

**User stories:** US 3, 6, 8.

**Build:** PRD _Implementation decisions_, _The candidate_. New `loops/land-candidate.mjs`: `buildCandidate({ repo, base, members, stamp })` (members in join order, each `{ branch, tip, msg }`): for each, `git merge-tree --write-tree <so far> <tip>`; a clean tree becomes `git commit-tree <tree> -p <so far> -p <tip>` with the message `<msg>` and the body line `Batch <stamp>: <n> landings (<branches>)`; a conflict sets the member aside (`setAside: [{ branch, why }]`) and the next merges onto the commit so far. It points `refs/heads/batch/<stamp>` at the last commit and returns `{ sha, ref, merged, setAside }` (no ref when nothing merged). Pure `candidateTier(tiers)` (the highest, by `loops/check-plan.mjs`'s `tierRank`) and `batchOutcome({ gateCode, merged })` (`land` only for gate code 0 with at least two merged; else `fallback` with why: `a batch of one`, `the candidate's CI read <kind>`). The header comment says the candidate never touches a worktree.

**Acceptance criteria:**

- Unit test (`loops/land-candidate.test.mjs`, throwaway repo): two `prd/` branches off one trunk tip, each changing its own file, give a candidate two commits above the trunk, each with two parents and its member's subject, whose tree holds both changes; the trunk ref and the worktree are unchanged.
- Unit test (same file): a third member conflicting with the first is set aside with why, and the candidate still holds the first two; a lone member merges with no `land` outcome (`a batch of one`).
- Unit test (same file): `candidateTier(["unit", "full", "components"])` is `full`; `batchOutcome` gives `land` for code 0 and two merged, `fallback` for code 2 naming the kind.

**Blocked by:** nothing. **Blocks:** 3.

## Slice 3: The leader runs the batch

Stack: no · Reads: none · Tests: unit · Blocked by: 1, 2 · Check: loops/land-batch-lead.test.mjs

**User stories:** US 3, 4, 5, 6.

**Build:** PRD _Implementation decisions_, _The leader_. New `loops/land-batch.sh lead <stamp>` (sources the shared shell library, as land does): takes the closed window's members (`land-batch.mjs`'s `closeTakes`, through a new CLI verb `take <stamp>` in `loops/land-batch.mjs`, which writes `fallback` outcomes for the dropped ones), runs `land_push_trunk` (a refusal writes `fallback` for all: `the trunk moved`), builds the candidate on the local trunk tip (slice 2's module, through a CLI verb `build` it adds, key=value lines), and with two or more merged runs `risa ci gate batch/<stamp> --tier <candidateTier> --base <trunk tip> --out <file>`. On exit 0, in this order: record the candidate's sha in the batch's file (`pushing <sha>`), `git push origin batch/<stamp>:refs/heads/<trunk>` (fast-forward only; when it is refused, fetch, and if origin's new commits change only the backlog and CI-list files, the rule `land_push_trunk` applies, replay them onto the candidate as `_dev_sync` replays, record the new sha and push once more; anything else, or a second refusal, is `fallback`), the outcome `land` for each merged member with the batch's sha, tier, run and members (set-aside members get `fallback`, `conflicts with <branch>`), the main checkout's `dev_sync` (a failure is said in the outcome; the members' own dev-sync step retries it), `risa ci file batch/<stamp> --base <trunk tip> --run <run>` when the gate read flakes (after the sync, so its quarantine commit lands on the new trunk), then for each merged member a bounded wait (`RISA_BATCH_MERGED_WAIT`, default 60 s) for its PR to read `merged` before `git push origin --delete <branch>` (still open at the timeout: the branch is left and the outcome says so). Any other exit writes `fallback` for every member with the verdict's kind. It deletes `refs/heads/batch/<stamp>` at the end. **Crash safety:** its EXIT trap, and `wait`'s takeover (a new `land-batch.mjs` verb `landed <stamp>` the takeover calls first), read `origin/<trunk>` after a fetch: the recorded sha, or a member's tip, on it means `land` for those members, never a rebuild or `fallback`; only otherwise the trap writes `fallback` and a takeover starts the batch over.

**Acceptance criteria:**

- Unit test (`loops/land-batch-lead.test.mjs`, the land fixture's repo with the CI command stubbed to exit 0): two queued members give `land` outcomes naming the batch, origin's trunk is the candidate's sha, both remote branches are deleted, and no `batch/` ref is left.
- Unit test (same file): the stubbed gate exiting 2 leaves origin's trunk where it was and gives both `fallback` naming the kind; a lone member gives `fallback` (`a batch of one`) without calling the gate; a conflicting member gets `fallback` naming the one it conflicts with while the other two land.
- Unit test (same file): a member whose tip moved after joining gets `fallback` and isn't in the candidate.
- Unit test (same file): a backlog-only commit pushed to origin during the stubbed gate is replayed onto the candidate and both members land; a commit changing another file there gives both `fallback`.
- Unit test (same file): a leader killed (`RISA_BATCH_KILL_AT=after-push`, a test seam) after its push leaves the batch file at `pushing`; the takeover writes `land` for both members without a second gate call or push; the flakes are filed after the stubbed `dev_sync` (the stub log's order); a PR still open at the bounded wait keeps its remote branch.

**Blocked by:** 1, 2. **Blocks:** 4.

## Slice 4: `land` joins the batch

Stack: no · Reads: none · Tests: unit · Blocked by: 3 · Check: loops/land-batch-land.test.mjs

**User stories:** US 2, 4, 6, 8.

**Build:** PRD _Implementation decisions_, _The member's landing_. In `loops/land.sh`, the PR path only, just before `run_gate`: when `land-batch.mjs`'s config read gives a window and `eligible` passes (with `unsynced` set from land's own `$unsynced`, so an unsynced tip keeps its unsynced judgement, brake refusal and merge-body line by landing alone), run `journal_start batch` with `batch=<stamp>` (the stamp `join` prints), join (`branch`, `tip`, `msg`, `tier`, `number`, `$$`), after `skeptic_report` (so its lines and the tip check run as today), then wait in the foreground: on `lead`, run `loops/land-batch.sh lead <stamp>` and wait again; on `land`, set `landed=true`, set `checkline` from the outcome (`CI <kind> at <tier> on <sha> (run <id>), in batch <stamp>`) before the to-test body is placed, print `Landed <branch> in <trunk> in batch <stamp> with <others> at <tier> (run <id>): <msg>` (and `tierline`), and `finish_from mark`; on `fallback`, drop the journal record, print `the batch fell back (<why>): nothing landed; run land again, and it lands alone`, and exit 75 (the queue has recorded the tip as fallen back, so the rerun goes through today's sync refusal or unsynced judgement, `run_gate` and its own merge). In `loops/land-journal.mjs`: a `batch` step in `PR_STEPS` after `push` (so `finish_from` and the steps list read it; `decide` learns it in slice 5). The header comment of `land.sh` documents the batch in one short paragraph beside the gate's.

**Acceptance criteria:**

- Unit test (`loops/land-batch-land.test.mjs`, the land fixture with `land.batchWindow` set, a short window and poll, `ci/ci.mjs` stubbed): two `prd/` branches landed at once both report `Landed … in batch`, origin's trunk holds both merges, and each has its to-test file and notice.
- Unit test (same file): with the stubbed gate failing the candidate, both print the fallback line, exit 75 and merge nothing; landing each again runs today's path, the first landing and the second then refused as unsynced against it (or judged unsynced), never merged unchecked; the to-test file of a batched landing holds its check line and the skeptic lines; with no `land.batchWindow`, a `prd/` landing never writes a queue; a `--force`, `hotfix/` or unsynced landing doesn't join.
- The existing land tests pass unchanged.

**Blocked by:** 3. **Blocks:** 5, 6.

## Slice 5: `land --resume` for a batched landing

Stack: no · Reads: none · Tests: unit · Blocked by: 4 · Check: loops/land-journal.test.mjs

**User stories:** US 7.

**Build:** PRD _Implementation decisions_, _The member's landing_ (the journal). In `loops/land-journal.mjs` `decide`: a record at step `batch` takes the facts `--origin-has` (the tip on `origin/<trunk>`) and a new `--batch running|land|fallback|none` (the outcome, or `running` while the window is open or a live leader holds it): on origin, or `land`, finish from `mark`; `running`, ask (`the batch <stamp> is still running: wait, then resume`); `fallback` or `none`, undo. In `loops/land.sh` `resume_landing`: for a record with `batch`, pass the outcome from `land-batch.mjs outcome <stamp> <branch>`, and on undo also run `land-batch.mjs leave <branch>`.

**Acceptance criteria:**

- Unit test (`loops/land-journal.test.mjs`): a `batch` record with the tip on origin finishes from `mark`, also when the PR reads `closed` (GitHub hadn't read the push yet); with `--batch land` but origin unread, finishes; with `--batch running`, asks naming the stamp; with `fallback` or `none` and the tip not on origin, undoes; the existing `decide` cases pass unchanged.

**Blocked by:** 4. **Blocks:** nothing.

## Slice 6: Risa batches its own landings, and the docs say so

Stack: no · Reads: none · Tests: none · Blocked by: 4 · Check: pnpm docs:budget

**User stories:** US 1, 5.

**Build:** PRD _Notes_ (the docs at landing). In `risa.json`: `"land": { "batchWindow": 15 }`. In `loops/docs/project-config.md`: one sentence, `**Batched landings:** land.batchWindow (minutes) queues prd/ landings for a window; one CI run on their merged candidate lands them all, and a failing batch lands each alone.` In `loops/docs/machinery.md`: one sentence under _Worktrees and leases_ naming `.loops/.batch/` and the oldest live member leading. Trim each doc to its budget in `loops/docs-budget.mjs` (no budget raised).

**Acceptance criteria:**

- `pnpm docs:budget`, `pnpm docs:headings` and `pnpm format:check` pass; `risa doc project-config` prints the sentence; Risa's config loads with the key (`node -e` through `loops/config.mjs` `batchWindow` prints 15).

**Blocked by:** 4. **Blocks:** nothing.
