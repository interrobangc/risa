# PRD: planner-context

Item RISA-1201. Topic `planner-context`, after `private-planning` (the user's order) and `self-recovery-6` (it runs with the prompt golden as a hot file).

## Decisions

| Decision                                                                                                                                                                             | Why                                                                                                                                                                                                                           | Source                                            | Cost to change later                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------- |
| Leave out part (3), handing a planner's landing to a fresh small session past its soft limit                                                                                         | the item marks it optional; with a quiet landing the end of a plan is cheap, and the context watch already lets a planner land past soft (and past hard when only `land` is left); it would touch fleet-placement's hot files | asked: the skeptic decided (a249), as recommended | medium: a follow-on item, a new session kind                  |
| The quiet landing is a redirect the prompt spells out (output to a log outside the worktree, one line shown, the whole log on a refusal), not a new `risa land --quiet` flag         | no command or output a project reads changes; `loops/land.sh` is a hot file of the running ci-churn-3                                                                                                                         | assumed                                           | low: a flag can replace the redirect in one slice             |
| Exploration helpers are read-only agents on Sonnet (the host's Explore type where it has one), at most two per question round, one narrow question each                              | the item's "one or two read-only helper agents"; small models stay behind the scenes                                                                                                                                          | assumed                                           | low: prompt text                                              |
| A helper returns a survey of at most about 40 lines, citing `path` and function names, and saves it with `risa research append plan-<topic>`; with no inbox store it only returns it | the item's "saved as a research note"; the note outlives a hand-over or replan                                                                                                                                                | assumed                                           | low: prompt text; the notes are new, no existing data changes |
| The helper's brief is written in the planner's prompt and handbook, with no `risa prompt explore` command                                                                            | nothing to embed but the topic and the question                                                                                                                                                                               | assumed                                           | low: a command later                                          |
| Decisions, asks, the skeptic pass and the PRD and plan stay the planner's; the whole planner never runs as a subagent                                                                | the item's words: it holds the slot, waits on asks and rotates                                                                                                                                                                | preference (the item)                             | low                                                           |
| The planner handbook's budget grows by what slice 2 adds (about 600 B)                                                                                                               | the doc is 13 B under its budget today                                                                                                                                                                                        | assumed                                           | low                                                           |

**After the skeptic (go):** added the note on push, report and rm under _Notes_; the handbook paragraph names step 1; the row's `after` is set at triage, as the check-plan line below needs. Declined nothing.

**check-plan:** slice 1 names `loops/sample-project/prompt-golden.txt`, a hot file of the running self-recovery-6. Any change to the planner's prompt changes the golden; the row waits for self-recovery-6 (`after=private-planning,self-recovery-6`), so the flag is moot by the time the slice runs.

## Problem

Planners run out of context before they land. They read code themselves while exploring and then carry skeptic rounds, asks and the landing's output (queue-tender at 166k, asks-relay-2 at 126k, central-backlog handed over at 165k against a 160k soft limit). Every hand-over costs a fresh planner's cold start and a re-read.

## Solution

A planner explores through one or two read-only helper agents, each given one narrow question; each returns a short survey citing the files and functions that answer it, saved as a research note, and the planner reads only what the survey cites. At the end, the planner's landing sends the command's output to a log and shows one line, the whole log only on a refusal. Decisions and writing stay in the planner.

## User stories

1. As the user, I want a planner to explore through read-only helpers with narrow questions, so that its context holds conclusions, not file dumps, and it lands before its soft limit.
2. As a planner, I want each helper's survey saved as a research note, so that a planner taking over, or a replan, reads it instead of exploring again.
3. As a planner, I want to read only the files a survey cites, so that what I read is what the plan needs.
4. As a planner, I want my landing to print one line on success and everything on a refusal, so that the end of a plan costs little context and a refusal is still explained.
5. As the user, I want decisions, asks, the skeptic pass and the PRD writing kept in the planner, and the whole planner never run as a subagent, so that the slot, the asks and the rotation keep working.

## Implementation decisions

- **The planner's prompt** (both variants, attended and `--auto`) gains one line on exploring through helpers: brief at most two read-only helper agents on Sonnet, one narrow question each (where a thing lives, what calls it, what a test already covers), each answering in a survey of at most about 40 lines that cites `path` and function names, and saving it with `risa research append plan-<topic>` (skipped when the store is missing). The planner reads only the files the surveys cite. Decisions, asks, the skeptic pass and the writing stay the planner's; it never runs as a subagent itself.
- **The landing line** in both variants runs `risa land plan/<topic> -m "…"` with its output in a log outside the worktree (`${TMPDIR:-/tmp}/land-plan-<topic>.log`), then shows `land`'s `Landed …` line on success, or the whole log on a refusal. The log sits outside the worktree so `risa rm` finds no uncommitted change.
- **The planner handbook** (`loops/docs/planner.md`) says the same in a short subsection under _From idea to plan_ and in _Landing a plan branch_; its budget grows to fit.
- No command, flag, config key or file format changes.

## Testing decisions

- The prompt's unit tests (the prompt test file, prior art: its plan-prompt cases) assert both variants carry the helper line (Sonnet, at most two, the research note's name, read only what is cited, never the whole planner as a subagent) and the quiet landing (the log path outside the worktree, the `Landed` line, the whole log on a refusal). The prompt golden is regenerated.
- The handbook is Markdown: `pnpm docs:budget` and `pnpm docs:headings`.

## Out of scope

- Part (3) of RISA-1201: a fresh small session that lands for a planner past its soft limit (decided out by the skeptic, a249; file a new item if planners still run out).
- A `--quiet` flag on `risa land`, and quiet modes for other commands.
- Helpers for orchestrators, backlog or inbox sessions.

## Notes

- The context watch's planner reminders (`loops/context.mjs`) already say to head for landing past soft; they are unchanged.
- The item names landing, push, report and rm: only `land` is quieted. A plan branch lands locally with no push, and `risa ask --report` and `risa rm` print a line or two (`rm` ends the session).
- Research notes live in the private inbox store (`risa research`), never in a project's repo.
