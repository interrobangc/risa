# Plan: private-planning-4

> Source PRD: [`plans/private-planning-4-prd.md`](private-planning-4-prd.md). User-story numbers (US) refer to it. Item RISA-1214. Topic `private-planning-4`, after `private-planning-3`.

## Status

**From the user:** none yet.

| Slice | Wave | State  | Merge into `prd/private-planning-4` |
| ----- | ---- | ------ | ----------------------------------- |
| 1     | 1    | landed | ce3e3917                            |
| 2     | 2    | merged | 5e40881a                            |

**Landing mode:** run everything through (started run-through): start every ready slice, land each green wave, ask only real questions.

**Wave 2 (2026-11-30):** backlog ingest found nothing new; sync needed no merge; slice 2 (opus) handed off 45f98fcc, check green, merged 5e40881a. Docs folded in (inbox doc, changelog) 0ffc176a; CI unit green on 0ffc176a (run 46357740484; a first run failed only on this file's format); sync needed no merge; slice 2 worktree removed; PR #187 open, Codex review out. **Next:** triage the review, land with `--tier unit`, file the report, `status-trim`, then `risa rm private-planning-4`.

**Wave 1 landed** in main as 1044df7e via PR #185 (no Codex review: out of credits); report filed.

**Wave 1:** CI unit green on 10112d59 (run 46355693362); sync needed no merge; PR #185 open; Codex out of credits (review exit 4), so landing with `--no-review`. Docs at landing: wave 1 adds only the module, which no command calls yet; the inbox doc and changelog line (PRD _Notes_) go in at wave 2's landing. Slice 1 worktree removed.

**Notes:** the plan's fixture paths were written as `<plans>/…` placeholders so `risa anchors` passes (2026-11-29). Backlog: RISA-1214 is this PRD's only item; nothing new to propose. Slice models: opus (both slices have real logic).

## Architectural decisions

- **The backlog move is the model:** the plans move refuses before writing, writes the store in one commit, builds one trunk commit on origin's tip from a temporary index, pushes without force and retries `TRIES` times; it touches no working tree, index or HEAD.
- **Nothing written over:** a store copy is written only where the store holds none; an equal one is left; a different one skips the topic.
- **Busy is live work, not a branch:** a worktree on the topic's PRD or plan branch, a running fleet claim, or a `replan` flag; landed topics' leftover branches don't count.
- **The plan's home is unchanged:** after the move every reader finds the topic in the store by presence (part 2), so no reader changes.
- **Hermetic tests:** temp bare repos, a stub `gh`, `RISA_INBOX_STORE` and `RISA_CONFIG` in temp folders. No test reads the real `~/.risa`.

## How to run this plan

- **Waves:** 1 runs slice 1 (the module); 2 runs slice 2 (the command).
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing. Tier: `risa tier` proposes it (`unit`).
- **Other topics:** `fixes-bug` (running) holds `backlog/plan-home.mjs`, `backlog/plan-copy.mjs` and `backlog/inbox-store.mjs`: no slice edits them (slice 1 calls their exports only). No other running topic's hot file is touched.
- **Docs at landing:** the PRD's _Notes_.

## Slice 1: The plans move

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: backlog/plans-move.test.mjs

**User stories:** US 1, 2, 3, 6.

**Build:** PRD _Implementation decisions_, _The plans move_. New `backlog/plans-move.mjs`: `busyTopics` (pure), `checkPlans` and `movePlans(o)`, on `backlog/backlog-move.mjs` `moveBacklog`'s model (its `git`, `fetch` and temporary-index trunk commit, `TRIES`, and the store's `writeFiles` with a `wrote` record so a retry writes over only its own). `backlog/backlog-move.mjs`: export `checkPrivate` (nothing else changes). `busyTopics` reads no git: the caller passes the worktrees' branches, the branch prefixes, the claims (`loops/fleet-claims.mjs`'s shape), the project's name and the PRD rows.

**Acceptance criteria:**

- Unit test (new `backlog/plans-move.test.mjs`): `busyTopics` names c (a worktree on `prd/c`), d (a worktree on `plan/d`), e (another machine's `running` claim for this project) and f (a row flagged `replan`); a `landed` claim, another project's claim, a branch with no worktree and an idle standing fixes row name none.
- Same file, calling `movePlans` on the fixture shape of `backlog/backlog-move.test.mjs` with a stub `gh` on `PATH`, set and restored: origin's trunk holds `<plans>/a-prd.md`, `<plans>/a-plan.md`, `<plans>/a-history.md`, `<plans>/b-plan.md`, `<plans>/c-plan.md`, `<plans>/fixes-bug-later-plan.md` and `<plans>/fixes-rules.md` (`<plans>` the fixture's `paths.plans`), origin and the main checkout keep a leftover `prd/a` branch, and c is busy: one store commit holds a's three, b's and the fixes topic's plans; one origin trunk commit removes them; the lines name c with its reason as skipped and `fixes-rules.md` as left; c's file stays on the trunk.
- Same file: a rerun with c no longer busy moves only c (b's store file untouched); a rerun with nothing left prints the nothing-to-move line and makes no commit; a store already holding a's plan equal to the trunk's removes a from the trunk without a store change for it; a store holding a different `<plans>/b-plan.md` skips b, named with the copy read (the store's: it holds the plan) and how to finish, both copies kept; a store differing only in `<plans>/a-history.md`, with no plan or PRD of a, names the trunk's copy as the one read.
- Same file: refusals write nothing (no store or trunk commit): a public store; an uncommitted change to `<plans>/a-plan.md` in the main checkout; a local trunk commit not on origin touching it; `checkPlans` alone refuses the same three.

**Blocked by:** nothing. **Blocks:** 2.

## Slice 2: `to-store` moves the plans

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: backlog/backlog-move.test.mjs

**User stories:** US 4, 5.

**Build:** PRD _Implementation decisions_, _`to-store`_. `backlog/backlog.mjs` `toStore`: the busy topics from `git worktree list --porcelain` in the main checkout, `loops/fleet-claims.mjs`'s `claimsNow` after one fetch of the store (a failed fetch reads the last fetched copy) and the PRD rows, through `busyTopics`; with `inbox.planning` on, `movePlans` (lazy import, as `backlogMover` is) instead of `moveBacklog`'s refusal; off, `checkPlans`, then `moveBacklog`, then `movePlans` with `movedTo(store).folder`, then `pickup` once; a `movePlans` failure after the backlog moved prints it and that a rerun of `to-store` moves the plans, exit 1. The header's usage line for `to-store` names the plans. Pass the branch prefixes and `paths.plans` from the loaded config.

**Acceptance criteria:**

- Test (`backlog/backlog-move.test.mjs`): with the setting off and the trunk holding the backlog, `<plans>/a-plan.md` and `<plans>/b-plan.md`, a worktree of the main checkout on `prd/b` and a leftover `prd/a` branch with none, one `to-store` run moves the backlog (today's lines) and a's plan, names b as skipped, and leaves origin's trunk with two new commits; the rerun case that refused (`already sets inbox.planning`) now moves b once its worktree is gone, and prints the nothing-to-move line when nothing is left.
- Same file: with the setting off and an uncommitted change to `<plans>/a-plan.md`, `to-store` refuses before the backlog moves (origin's trunk unchanged, the store empty); the existing refusal cases pass unchanged.

**Blocked by:** 1. **Blocks:** nothing.
