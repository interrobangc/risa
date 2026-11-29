# Plan: fixes-bug-later

> Risa's standing fix topic for real fixes that can wait: rare, with a workaround, or only in an unusual setup (docs/backlog.md). No PRD: this plan is the whole spec. One slice per backlog item (a big one split), appended at each wave boundary; every slice reads [`plans/fixes-rules.md`](fixes-rules.md).

## Status

### From the user

(none yet)

**Landing mode:** run everything through (started run-through; land each green wave without asking, ask only real questions).

| Slice | Wave | Item      | Model | State  | Merge into `prd/fixes-bug-later` |
| ----- | ---- | --------- | ----- | ------ | -------------------------------- |
| 1     | 1    | RISA-1043 | opus  | merged | 5d45fc9                          |

**Wave 1** (slice 1: RISA-1043), 2026-11-29: first session; plan written. Wave boundary: ingest empty; the only waiting item is RISA-1043 (backlog/backlog.mjs; no running topic holds backlog/: risa-next-3, on hold, names backlog/backlog.mjs but isn't running). Item claimed, hot files set (backlog/backlog). Slice 1 started (worktree `.loops/fixes-bug-later-1`, opus). Handed off (15f7c82: set --note, same commit; usage comment; tests). Merged (5d45fc9); RISA-1043 done. Gate: `risa ci run unit --wait` (tier unit, as `risa tier` proposes). **Green** on 513db46 (run 46254553511). Sync skipped (up to date with main). Slice worktree removed. No serve hook. PR #107; Codex out of credits (review exit 4): landing with `--no-review`. No decisions to fold into the docs (the usage comment says it).

## Slice 1: `backlog set` takes `--note TEXT`

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: backlog/backlog.test.mjs

**Build (RISA-1043):** `risa backlog set RISA-n prd=… status=triaged --note "…"` fails today unless the note goes through a separate `backlog note` (one more command, one more commit). Give `set` the `--note TEXT` option `add` already takes (`backlog/backlog.mjs`, `case "set"` near line 1467): with `--note`, each listed item gets the note (`fmt.addNote(…, { text, ...ctx() })`, as `note` does) in the same write and the same commit as the fields; the commit text says a note was added too. `set` with `--note` and no `key=value` pairs is still a usage error (a note alone is `backlog note`). `--note` with empty text is a usage error. The standalone `note` command stays as it is (the user's pick, 2026-11-28). Update the usage comment at the top of the file (~line 75) to show `[--note TEXT]` on `set`, and the help text if `set`'s usage is printed elsewhere. Touch no prompt or golden file: the triage line already reads right.

**Acceptance criteria:**

- Unit test (`backlog/backlog.test.mjs`): `set <id> status=triaged prd=fixes-x --note "why"` sets both fields and adds the note, in one commit.
- Unit test: two ids with `--note` each get the note; `--archived` with `--note` notes the archived item in place.
- Unit test: `set <id> --note "x"` with no pairs exits with the usage error and writes nothing.

## How to run this plan

- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; the wave's CI run on the merged tip at landing (plans/fixes-rules.md).
- **Hot files:** a fix touching a running topic's hot files (`risa backlog prd list`) waits for a later wave.
- **Commit the plan before `risa slice`:** a slice branch takes the committed plan.
