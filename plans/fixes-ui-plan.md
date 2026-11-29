# Plan: fixes-ui

> Risa's standing fix topic for look, layout, wording and flow. No PRD: this plan is the whole spec. One slice per backlog item (a big one split), appended at each wave boundary; every slice reads [`plans/fixes-rules.md`](fixes-rules.md).

## Status

### From the user

(none yet)

**Landing mode:** run everything through (started run-through; land each green wave without asking, ask only real questions).

| Slice | Wave | Item      | Model | State  | Merge into `prd/fixes-ui` |
| ----- | ---- | --------- | ----- | ------ | ------------------------- |
| 1     | 1    | RISA-1131 | opus  | merged | 1846c58                   |

**Wave 1** (slice 1: RISA-1131), 2026-11-29: first session; no plan existed, so this one was written from the item. Ingest empty. RISA-1131 is one line from the inbox ("The hand-off doesn't tell me which session took over"); read as rotate's hand-off, whose lines say "a fresh $name opens" by its internal name, never the Remote Control name the user sees on the phone (the main backlog's is a new captain). Hot files: loops/prompts/orchestrator.sh and loops/sample-project/prompt-golden.txt are central-backlog-2's (running), so the slice leaves the prompts and the golden alone. Item claimed, hot files set (loops/rotate, loops/session-names). Slice 1 started (worktree `.loops/fixes-ui-1`, opus). Handed off (3e23afc: rotate.sh names the fresh session `as "<display>" on Remote Control`, falling back to the old wording; tests rotate-self, rotate, rotate-standing). Merged (1846c58); RISA-1131 done. Gate: `risa ci run unit --wait` (tier unit, as `risa tier` proposes): **green** on c3593ee (run 46268438838). Slice worktree removed. Sync skipped (main up to date). PR #111; Codex out of credits (review exit 4): landed with `--no-review`. No serve hook. No decisions to fold into the docs (wording only). **Landed** 2026-11-29 in main through PR #111 (tier unit, `--no-review`); to-test `to-test/2026-11-29-0847-fixes-ui.md`. Report filed.

## How to run this plan

- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; the wave's CI run on the merged tip at landing (plans/fixes-rules.md).
- **Hot files:** a fix touching a running topic's hot files (`risa backlog prd list`) waits for a later wave.
- **Commit the plan before `risa slice`:** a slice branch takes the committed plan.

## Slice 1: The hand-off names the session that takes over

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/rotate-self.test.mjs

**Build (RISA-1131):** the user (inbox, 2026-11-28): "The hand-off doesn't tell me which session took over". When a session rotates (`loops/rotate.sh`: `--self` for a backlog, inbox or orchestrator session, and plain `rotate <topic>`), its lines ("Rotating $self_name: pid …", "The hand-off started (…): this session (pid …) is about to be ended; a fresh $name opens in that tab.", "Rotating $name: pid $pid (from …)") name the session by its internal record name (`backlog`, `prd-<topic>`). The user follows sessions on the phone by their Remote Control name, which `loops/session.sh` qualifies through `loops/session-names.mjs` (`startName`: `<persona label> · <base> (<project>)`), and the main backlog's fresh session is a new captain (`captain.mjs next`, passed as `--captain`). Make those lines name the fresh session as the user will see it:

- Compute the display name before the hand-off with `session-names.mjs display <name> <kind> <remote> <project>`, from what `loops/rotate-into.sh` will start: the main backlog's remote is the captain drawn (`$title`), a project backlog's and the inbox's the record's `remote` (else the name), an orchestrator's its name. Read the project name as `session.sh` does.
- The "hand-off started" line becomes, say, "…; a fresh session opens in that tab as \"<display>\" on Remote Control." and the printed-command path (no tab) and plain `rotate`'s "Rotating …" line name it too. If the name can't be worked out, fall back to today's wording; never fail the rotation over it.
- If `startName` would step a persona off its hash because of a live session (the old one still running), say so in a comment and name the hash's one; don't change the draw.

Don't touch `loops/prompts/*` nor `loops/sample-project/prompt-golden.txt` (hot for central-backlog-2): the sessions already end on rotate's line. Update tests that pin a changed line (`loops/rotate-self.test.mjs`, `loops/rotate.test.mjs`, `loops/rotate-fixture.mjs`). Touch no file outside `loops/rotate*`, `loops/session-names*` and their tests.

**Acceptance criteria:**

- Unit test (`loops/rotate-self.test.mjs`): the main backlog's `rotate --self` prints the new captain's qualified Remote Control name (`… (<project>)`) on its hand-off line; an orchestrator's prints its qualified name.
- Unit test: when the display name can't be read, the rotation still goes ahead with the old wording.
