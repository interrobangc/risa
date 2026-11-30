# Plan: planner-context

> Source PRD: [`plans/planner-context-prd.md`](planner-context-prd.md). User-story numbers (US) refer to it. Item RISA-1201. Topic `planner-context`, after `private-planning` and `self-recovery-6`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through; land each green wave unasked, ask only real questions).

**Wave 1** (2026-11-29): merged; CI unit green on 8baa6010; PR #178; Codex out of credits, landing with --no-review. Docs at landing: the handbook (slice 2) holds the decisions, nothing more to fold.

| Slice | Wave | State  | Merge into `prd/planner-context` |
| ----- | ---- | ------ | -------------------------------- |
| 1     | 1    | merged | 04d78aed                         |
| 2     | 1    | merged | b167173c                         |

## Architectural decisions

- **Prompt and docs only:** the planner's prompt part, its golden and tests, the planner handbook and its budget. No command, flag, `risa.json` key or file format changes; no dependency.
- **The same words in both:** the prompt line and the handbook say the same thing (PRD _Implementation decisions_); the handbook is the longer one.
- **The landing log sits outside the worktree:** `${TMPDIR:-/tmp}/land-plan-<topic>.log`, so `risa rm` finds no uncommitted change.

## How to run this plan

- **Waves:** one wave; slices 1 and 2 share no file and run at once.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing. No stack.
- **Models:** opus for slice 1 (test assertions to write), sonnet for slice 2 (each edit spelled out).
- **Other topics:** slice 1 changes `loops/sample-project/prompt-golden.txt`, a hot file of self-recovery-6; the row runs after it. `loops/prompt.test.mjs` is a hot file of the planned queue-tender and asks-relay-2: check `risa backlog prd list` before starting.
- **Docs at landing:** the handbook (slice 2) already holds the decisions; nothing more to fold.

## Slice 1: The planner's prompt explores through helpers and lands quietly

Stack: no · Reads: loops/docs/planner.md · Tests: unit · Blocked by: none · Check: loops/prompt.test.mjs

**User stories:** US 1, 2, 3, 4, 5.

**Build:** in `loops/prompts/plan.sh`, both variants (`--auto` and attended):

- A new bullet after the `$ask_line` bullet (one variable used by both): "**Explore through helpers, not by reading code yourself:** brief at most two read-only helper agents on Sonnet (\`model: \"sonnet\"\`; the Explore type where you have it), one narrow question each (where a thing lives, what calls it, what a test already covers). Each answers in a survey of at most about 40 lines citing \`path\` and function names, and saves it with \`$prd_cmd research append plan-$topic \"<survey>\"\` (skip that when it fails: no store). Read only the files the surveys cite. Decisions, asks, the skeptic pass and the writing stay yours; never run yourself as a subagent." (wording may tighten; keep each named part).
- The landing step in the final bullet: \`$prd_cmd land $plan_prefix$topic -m "…"\` becomes the same command followed by \` > "\${TMPDIR:-/tmp}/land-plan-$topic.log" 2>&1\`, with: "then show only its \`Landed …\` line (\`grep '^Landed ' <log>\`), or the whole log when it exits non-zero (a refusal)". Keep "(plain: a plan branch never needs a forced landing)".
- Regenerate `loops/sample-project/prompt-golden.txt` the way `loops/prompt-golden.test.mjs` says.

**Acceptance criteria:**

- Unit test in `loops/prompt.test.mjs`: for `plan T B-1` and `plan T --auto B-1`, the output contains `research append plan-T`, `model: "sonnet"`, "at most two", "Read only the files the surveys cite" and "never run yourself as a subagent".
- Unit test in `loops/prompt.test.mjs`: both variants contain `land-plan-T.log" 2>&1`, `grep '^Landed '` and "the whole log", and the log path is outside the worktree (no `.loops/plan-T/` in it).
- The prompt golden test passes on the regenerated golden; the other prompt tests pass unchanged.

**Blocked by:** nothing. **Blocks:** nothing.

## Slice 2: The planner handbook says the same

Stack: no · Reads: loops/docs/planner.md · Tests: none · Blocked by: none · Check: pnpm docs:budget && pnpm docs:headings · Model: sonnet

**User stories:** US 1, 2, 3, 4, 5.

**Build:**

- `loops/docs/planner.md`, _From idea to plan_: after the numbered list's step 6, before the **Don't load** line, add this paragraph: "**Exploring (step 1) through helpers.** Brief one or two read-only helper agents on Sonnet (the Explore type where the host has one), one narrow question each: where a thing lives, what calls it, what a test covers. Each answers in a survey of at most about 40 lines citing `path` and function names, saved with `{{prd}} research append plan-<topic>` (skipped with no store), so a planner taking over or a replan reads it again. Read only the files it cites. Decisions, asks, the skeptic pass and the writing stay yours; never run the whole planner as a subagent: it holds the slot, waits on asks and rotates."
- `loops/docs/planner.md`, _Landing a plan branch_: after the `risa land` sentence, add: "Send its output to `${TMPDIR:-/tmp}/land-plan-<topic>.log` (outside the worktree, so `rm` finds nothing uncommitted) and show only its `Landed …` line, or the whole log on a refusal."
- `loops/docs-budget.mjs` `BUDGETS`: raise `"planner.md"` to the doc's new size in bytes (`wc -c`) plus 100, written as `5 * KB + <n>`.
- No heading changes.

**Acceptance criteria:**

- `pnpm docs:budget` passes with the new budget; `pnpm docs:headings` passes; `pnpm format:check` passes.
- `risa doc planner` prints both new passages with `{{prd}}` rendered as the project's command.

**Blocked by:** nothing. **Blocks:** nothing.
