# Plan: fixes-ui

> Risa's standing fix topic for look, layout, wording and flow. No PRD: this plan is the whole spec. One slice per backlog item (a big one split), appended at each wave boundary; every slice reads [`plans/fixes-rules.md`](fixes-rules.md).

## Status

### From the user

(none yet)

**Landing mode:** run everything through (started run-through; land each green wave without asking, ask only real questions).

| Slice | Wave | Item      | Model | State  | Merge into `prd/fixes-ui` |
| ----- | ---- | --------- | ----- | ------ | ------------------------- |
| 1     | 1    | RISA-1131 | opus  | merged | 1846c58                   |
| 2     | 2    | RISA-1226 | opus  | merged | d90a822                   |
| 3     | 3    | RISA-1269 | opus  | ready  |                           |

**Wave 1** (slice 1: RISA-1131), 2026-11-29: first session; no plan existed, so this one was written from the item. Ingest empty. RISA-1131 is one line from the inbox ("The hand-off doesn't tell me which session took over"); read as rotate's hand-off, whose lines say "a fresh $name opens" by its internal name, never the Remote Control name the user sees on the phone (the main backlog's is a new captain). Hot files: loops/prompts/orchestrator.sh and loops/sample-project/prompt-golden.txt are central-backlog-2's (running), so the slice leaves the prompts and the golden alone. Item claimed, hot files set (loops/rotate, loops/session-names). Slice 1 started (worktree `.loops/fixes-ui-1`, opus). Handed off (3e23afc: rotate.sh names the fresh session `as "<display>" on Remote Control`, falling back to the old wording; tests rotate-self, rotate, rotate-standing). Merged (1846c58); RISA-1131 done. Gate: `risa ci run unit --wait` (tier unit, as `risa tier` proposes): **green** on c3593ee (run 46268438838). Slice worktree removed. Sync skipped (main up to date). PR #111; Codex out of credits (review exit 4): landed with `--no-review`. No serve hook. No decisions to fold into the docs (wording only). **Landed** 2026-11-29 in main through PR #111 (tier unit, `--no-review`); to-test `to-test/2026-11-29-0847-fixes-ui.md`. Report filed.

**Wave 2** (slice 2: RISA-1226), 2026-11-30: ingest empty; one waiting item. Synced main in (`risa sync --force`, 066a2c4: the slice needs main's CHANGELOG). Slice 2 started (worktree `.loops/fixes-ui-2`, opus agent spawned); item claimed, hot files set. Handed off (bc1f0ed: CHANGELOG v0.5.0 act-on list, intro rule; ship.md "First:" step). Merged (d90a822); RISA-1226 done. `pnpm test` green on c7d2760 (4099 tests), docs checks pass; slice worktree removed; sync: up to date. Docs only: PR, no review. **Landed** 2026-11-30 in main through PR #197 (tier none, docs only, no Codex review needed). Docs at landing: the rule is already in CHANGELOG.md's intro and ship.md (the slice). No to-test for a docs landing. Report filed. Next: rotate; the fresh session ingests and appends wave 3 if items wait (none triaged for fixes-ui now). Docs only (CHANGELOG.md, loops/docs/ship.md): opus, since the lines are read from v0.5.0's code. Gate: no tier; `pnpm test`, then PR without review (docs only).

**Wave 3** (slice 3: RISA-1269), 2026-11-30: fresh session after rotate; ingest empty; one waiting item. Landing mode unchanged (run everything through). Hot-file check: `loops/prompts/` and the golden are hot only for done topics; fixes-tooling's `loops/*.test.mjs` is avoided (the slice edits no test file unless one pins the line).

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

## Slice 2: v0.5.0's CHANGELOG names the changes a project must act on

Stack: no · Reads: plans/fixes-rules.md, loops/docs/ship.md · Tests: unit · Blocked by: none · Check: loops/docs-headings.test.mjs

**Build (RISA-1226):** from caretook (inbox, 2026-11-30): "v0.5.0's CHANGELOG leaves out behaviour changes a project may need to act on: the tender session the dispatcher now opens by default, report expiry and archiving (on caretook's first tick it dismissed 130 reports and archived 185 asks), risa job, headless slices and the question go-between. Add them to 0.5.0's entry under a heading for changes a project may need to act on, and have each later release list such changes there."

- In `CHANGELOG.md`, under `## v0.5.0`, add a `### Changes a project may need to act on` subsection (first in the entry) with one line each for: the tender session the dispatcher opens by default (and how a project turns it off), report expiry and ask archiving (what is dismissed or archived, after how long, and that the first tick sweeps the backlog of old ones), `risa job`, headless slices, and the question go-between (the asks relay). Each line says what changed and what a project does about it (a config key, a command, nothing), read from the code at `v0.5.0` (`git show v0.5.0:<file>`, `git log v0.4.0..v0.5.0`), never guessed. Keep the existing lines below it.
- Make the rule last: the file's intro says each release lists behaviour changes a project may need to act on under that heading, and the ship doc (`loops/docs/ship.md`, the `risa ship` steps) tells the shipper to fill it from `git log <prev>..HEAD` before tagging. No new `##` heading in a role doc (the docs-headings rule); if `docs:headings` or `docs:budget` objects, trim or reword rather than grow.

Touch only `CHANGELOG.md` and `loops/docs/ship.md`. Markdown only: run `pnpm format:check`, `pnpm docs:budget`, `pnpm docs:headings`.

**Acceptance criteria:**

- `CHANGELOG.md`'s `## v0.5.0` opens with `### Changes a project may need to act on`, naming the tender, report expiry and archiving, `risa job`, headless slices and the question go-between, each with what a project does.
- `pnpm docs:headings` and `pnpm docs:budget` pass.

## Slice 3: The triage lines say how to add a note

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/prompt.test.mjs

**Build (RISA-1269):** from the inbox (caretook m58 and Risa's backlog session, 2026-11-30): the backlog session's triage line (`loops/prompts/backlog.sh`, the `--guide` part: "\`set <id> prd=<topic> status=triaged\` with a \`note\`") reads as a `note=` pair, which `risa backlog set` refuses; the working forms are `set … --note "<text>"` (backlog/backlog.mjs: `set` takes a `--note` flag) or `risa backlog note <id> <text>`. Confirm both against `backlog/backlog.mjs` first.

- Reword that line so the command shown is the one that works, e.g. \`set <id> prd=<topic> status=triaged --note "<why>"\` (several ids in one write, as now). Keep it one line, no longer than it is by more than a few words.
- The orchestrator prompt's wave-boundary line (`loops/prompts/orchestrator.sh`: "\`… set <id> … prd=$topic status=triaged\` plus a \`note\`") has the same ambiguity: reword it the same way.
- Regenerate `loops/sample-project/prompt-golden.txt` the way `loops/prompt.test.mjs` says (never by hand-editing beyond what the generator writes).

Touch only `loops/prompts/backlog.sh`, `loops/prompts/orchestrator.sh` and `loops/sample-project/prompt-golden.txt`; change no test file (`loops/*.test.mjs` is hot for fixes-tooling) unless one pins the old words, and then say so in the hand-off.

**Acceptance criteria:**

- `risa prompt backlog --guide` and the orchestrator prompt show the triage command with `--note "<…>"`, and running that command shape on a fixture backlog succeeds (checked by hand or an existing test).
- `loops/prompt.test.mjs` passes against the regenerated golden.
