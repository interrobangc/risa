# Plan: private-planning-3

> Source PRD: [`plans/private-planning-3-prd.md`](private-planning-3-prd.md). User-story numbers (US) refer to it. Items RISA-1207. Topic `private-planning-3`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through): start every ready slice, land each green wave, ask only real questions.

**Wave 1:** landed in main as 2a1b9d0b through PR #180 (CI unit green, run 46350251009; Codex out of credits, `--no-review`); report a295; docs folded (inbox doc, changelog); slice worktrees removed.

**Wave 2 (session 2, 2026-11-29):** ingest/list showed nothing new for this PRD; `risa sync` needed no merge. Slices 2 and 3 cut, agents on opus; watch running. Slice 2 merged (f20980af), slice 3 merged (a764427a); CI unit green (run 46351988949, 79e136b2); docs folded (inbox doc, changelog); slice worktrees removed; PR #181 open; Codex out of credits (review exit 4), landing with `--no-review`; its finding (an unreachable store reads as empty) filed as RISA-1218, triaged for this PRD for the user to review. Slice 1's notes for them: `pull --new` creates no `plans/` folder; plain `pull` of a recorded base with an empty store prints `nothing to pull` (only `save`/`status` read the base). At wave 2's landing fold the handbooks naming `plans save` (PRD _Notes_); after the last landing, `risa backlog done RISA-1207` and `risa rm private-planning-3`.

**Models:** all slices on opus (real logic); wave 1 done.

| Slice | Wave | State  | Merge into `prd/private-planning-3` |
| ----- | ---- | ------ | ----------------------------------- |
| 1     | 1    | merged | 4383f4fd                            |
| 4     | 1    | merged | 11a94025                            |
| 5     | 1    | merged | f5b339f9                            |
| 6     | 1    | merged | 0ff55a77                            |
| 2     | 2    | merged | f20980af                            |
| 3     | 2    | merged | a764427a                            |

## Architectural decisions

- **Off means today, and so does a repo topic:** without `inbox.planning`, or with it on for a topic already in the repo, every command and prompt does what it does now; the existing tests and the sample project's golden prompt pass unchanged.
- **Readers first:** wave 1 teaches `land`, `rm`, the landed checks and the fleet's offer to read a store topic, and adds `plans pull --new` (inert until a worktree runs it); wave 2 turns the writers on (`new`'s pulls, the prompts).
- **The plan's home (`backlog/plan-home.mjs`) stays the only code that knows where a topic's planning lives;** shell readers ask it through `risa backlog plans show|status`, only with the setting on, as `loops/new.sh` already does.
- **Hermetic tests:** temp bare stores, `RISA_INBOX_STORE` and `RISA_CONFIG` in temp folders, as `backlog/plan-copy.test.mjs` does. No test reads the real `~/.risa`.

## How to run this plan

- **Waves:** 1 runs slices 1 (`pull --new`), 4 (`land`), 5 (`rm` and the landed checks) and 6 (the fleet's offer) at once: no shared file, four Check files; 2 runs slices 2 (`new`'s pulls) and 3 (the prompts) at once.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing. Tier: `risa tier` proposes it (`unit`).
- **Other topics:** `loops/dispatch.mjs` is hot for the running fixes-tooling and asks-relay-2: slice 6 edits only the body of `publishedPlan`. No slice edits `loops/prd.sh`, `loops/prompts/backlog.sh`, `loops/prompt.test.mjs` or `loops/sample-project/prompt-golden.txt`. `loops/prompts/plan.sh` is hot for the running planner-context: slice 3 adds one line of its own there, nothing else.
- **Docs at landing:** the PRD's _Notes_, the changelog line for `plans pull --new` too.

## Slice 1: `plans pull --new`: a new topic's store copy

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: backlog/plan-copy.test.mjs

**User stories:** US 1.

**Build:** PRD _Implementation decisions_, _New store topics and the pulled worktrees_ (its first two points). `backlog/plan-copy.mjs` `pull`: a `fresh` option; with it, a topic `planHome` puts in the repo whose trunk (`origin/<trunk>`, else `<trunk>`, in the main checkout: the worktree's common dir's parent) and the worktree's own HEAD have neither the topic's PRD nor its plan gets an all-"-" base, the excludes, and `new store topic: <topic>`; without the setting, today's pull. `save` and `status`: a worktree with a recorded base for the topic is a store copy whatever `planHome` says (the first save creates the store's files through `writePlans`). `backlog/backlog.mjs` `plans`: `--new` passes `fresh` (and its usage comment line).

**Acceptance criteria:**

- CLI test (`backlog/plan-copy.test.mjs`, temp bare store): `plans pull t --new` in a worktree of a project whose trunk has no plan for t prints `new store topic: t` and writes no file; `status t` reads `saved`; after the test creates `plans/t-prd.md` and `plans/t-plan.md` there, `status t` reads `unsaved: prd, plan` (exit 1) and `save t` makes one store commit holding both, after which `plans show t plan` prints the store's text.
- Same file: `pull t --new` for a topic whose trunk holds `plans/t-plan.md` (new in the fixture) prints `nothing to pull` and records no base; a resumed plan branch whose HEAD commits `plans/t-plan.md` (new in the fixture) (nothing on the trunk) stays a repo topic (`nothing to pull`); with the setting off it does today's pull; plain `pull` (no `--new`) of a topic in neither place still prints `nothing to pull`.

**Blocked by:** nothing. **Blocks:** 2, 3.

## Slice 2: PRD and plan worktrees pulled at start

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: loops/new.test.mjs

**User stories:** US 1, 2.

**Build:** PRD _New store topics and the pulled worktrees_ (its last point). `loops/new.sh`: after the worktree is made, for kind `prd` and `plan` with `inbox.planning` true (`config_get`, as the slice read does), `backlog_run plans pull "$topic" --dir "$dir"`, with `--new` for `plan`; a failed pull warns (`Warning: plans pull $topic failed: …`) and the cut goes on, as the slice's does. A slice's pull is unchanged. The header comment names the pulls.

**Acceptance criteria:**

- Test (`loops/new.test.mjs`, a temp bare store and `RISA_CONFIG`): with the setting on and the store holding t's plan, `new.sh prd t` leaves the store's `plans/t-plan.md` (new in the fixture) in the new worktree, excluded from git (`git status --porcelain` empty); `new.sh plan u` for a topic in neither place records a store copy (`plans status u` there reads `saved`).
- Same file: with the setting off, `new.sh prd t` and `new.sh plan u` run no pull (the existing cases pass unchanged); a pull that fails (store unreachable) warns and the worktree is still made.

**Blocked by:** 1. **Blocks:** nothing.

## Slice 3: The writers' prompts save a store copy

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: loops/prompt-store.test.mjs

**User stories:** US 3.

**Build:** PRD _The writers' prompts_. `loops/prompts/topic.sh` (which the orchestrator, plan and slice prompts already share): a `store_plan_line` set only for the orchestrator and plan kinds, when `inbox.planning` is true and `plans status "$topic" --dir "$here"` prints `saved` or `unsaved: …` (best effort: a failing status leaves it empty): the PRD, plan and history in `$plans_dir` are the store's copies, excluded from git; wherever this prompt says to commit them (_Status_, `status-trim`'s files, appended slices, "both files"), run `$backlog_cmd plans save $topic -m "<subject>"` instead; `land` of a plan branch with nothing committed lands nothing. `loops/prompts/orchestrator.sh` and `loops/prompts/plan.sh`: print it (one added line each, nothing when empty; in `plan.sh` a line of its own, after the line that writes the PRD and plan, so planner-context's edits there don't meet it).

**Acceptance criteria:**

- Test (new `loops/prompt-store.test.mjs`, rendering as `loops/prompt-golden.test.mjs` does, with a temp bare store and `RISA_CONFIG`): with the setting on and a pulled store copy in the topic's worktree, the orchestrator and plan prompts each contain the save line naming `plans save <topic>`; with the setting on and a repo topic, and with it off, neither contains it.
- `loops/prompt-golden.test.mjs` passes with `loops/sample-project/prompt-golden.txt` unchanged.

**Blocked by:** 1. **Blocks:** nothing.

## Slice 4: `land` reads and lands a store topic

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: loops/land-store.test.mjs

**User stories:** US 4, 5.

**Build:** PRD _The readers_ (`land`). `loops/land.sh`: a `plan_text <kind> <ref>` helper (with `inbox.planning` true, `backlog_run plans show "$topic" <kind> --ref <ref>`; else today's `git show <ref>:plans/<topic>-<kind>.md`), used for the title (PRD, else plan, at `$branch`) and in `mark_topic_done` (plan at `${tip:-$branch}`). Before the "nothing to land" refusal, a `$plan_prefix` or `$prd_prefix` branch with the setting on: `plans status "$topic" --dir <its worktree>` reading `unsaved: …` dies naming `plans save $topic` (so `mark_topic_done` never judges a stale store plan); a plan branch reading `saved` with no commits past the drift ref prints `nothing on $branch to land: $topic's plan is in the store` and exits 0.

**Acceptance criteria:**

- Test (new `loops/land-store.test.mjs`, on `loops/land-fixture.mjs`, a temp bare store and `RISA_CONFIG`): a PRD branch of a store topic whose store plan has no slice left lands and marks the row done, the report's title read from the store's PRD; a plan branch with a saved store copy and no commits exits 0 with the `nothing on … to land` line; with an unsaved copy it refuses naming `plans save`, and so does a PRD branch whose pulled copy has unsaved _Status_.
- Same file: with the setting off, a plan branch with no commits still refuses `nothing to land` (today).

**Blocked by:** nothing. **Blocks:** nothing.

## Slice 5: `rm` and the landed checks read a store topic

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: loops/rm-store.test.mjs

**User stories:** US 6.

**Build:** PRD _The readers_ (`rm`, `landed.mjs`). `loops/rm.sh` `plan_of`: for a gone worktree with `inbox.planning` true, `backlog_run plans show "$1" plan --ref "$branch"`; before anything is removed, a worktree whose `plans status "$topic" --dir "$dir"` reads `unsaved: …` is refused (`rm: $name has unsaved plan edits: $(tool_command backlog) plans save $topic first`), `--force` too: no flag drops unsaved store edits. `loops/landed.mjs` `landedTopics`: with the setting on, the plan text from `backlog plans show <topic> plan --ref <branch>` (a child process, so `landed.mjs` imports nothing from `backlog/`), else today's `git show`.

**Acceptance criteria:**

- Test (new `loops/rm-store.test.mjs`, on `loops/rm-done.test.mjs`'s fixture shape, a temp bare store and `RISA_CONFIG`): `rm` of a merged PRD worktree of a store topic whose store plan has no slice left marks it done; with unsaved edits in its pulled copy `rm` refuses and leaves the worktree, with `--force` too.
- Same file: `landedTopics` gives a store topic whose store plan has no slice left (and whose branch has none) as landed; with the setting off it reads the branch's plan (today).

**Blocked by:** nothing. **Blocks:** nothing.

## Slice 6: The fleet offers a store topic

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: loops/dispatch-published.test.mjs

**User stories:** US 7.

**Build:** PRD _The readers_ (`dispatch.mjs`). `loops/dispatch.mjs` `publishedPlan`, its body only: with `config.inbox?.planning === true`, run the project's backlog command `plans show <topic> plan --ref origin/<trunk>` in MAIN (`execFileSync`, the same 10 s timeout, stdout on exit 0, else null); otherwise the git read it does today. Nothing else in the file changes.

**Acceptance criteria:**

- Test (new `loops/dispatch-published.test.mjs`, a temp project repo, a temp bare store and `RISA_CONFIG`): `publishedPlan` returns the store's plan for a store topic with nothing on origin's trunk; with the setting off it returns origin's trunk copy, and null when there is none.

**Blocked by:** nothing. **Blocks:** nothing.
