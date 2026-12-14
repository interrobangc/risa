# Rules for every fix slice

For Risa's fix topics (`fixes-urgent`, `fixes-bug`, `fixes-bug-later`, `fixes-test`, `fixes-perf`, `fixes-nit`; docs/backlog.md says which takes what). Each fix slice's `Reads` field names this file.

## Shape

- **One slice and one backlog item per fix.** The orchestrator appends a slice per waiting item at a wave boundary (the next number: `risa status-trim <topic> --next`, which counts the plan and its history), and claims the item before it runs.
- **A wave needs the wave minimum** (`risa dispatch --wave-min`, 3 by default): a fixes topic other than `fixes-urgent` cuts a wave only with that many items waiting, and otherwise closes and frees its lane. A go (`risa dispatch --wave-go <topic> --by user|coordinator --why <text>`, the user's or the coordinator's) lets one wave through below it (RISA-1658).
- **A lone urgent item goes to a hotfix:** with exactly one `fixes-urgent` item waiting, the dispatcher opens an agent-started hotfix for it, and a running urgent orchestrator closes at its hand-over; `risa dispatch --wave-go fixes-urgent` forces a wave instead (RISA-1659).
- **A topic flagged `lander` hands each wave to code** after its slices start (`risa lander start`; `risa doc orchestrator "A lander topic"`).
- **A claim's warning comes first.** When `risa backlog claim` says main already has a commit naming the item, its slice starts by reading those commits and the code; if the fault is gone, it closes the item (`risa backlog done <id> --commit <sha>`) with a one-line note and builds nothing, only a regression test where it is cheap (RISA-1734).
- **Split a big item.** A fix likely to touch more than 12 files becomes two or more slices, each its own item.
- **Hot files.** A fix that would touch a running topic's hot files (`risa backlog prd list`; a long list whole in `risa backlog prd show <topic>`) waits for a later wave. Once a wave's slices are written, the orchestrator sets its row's hot files to the path prefixes they will touch (`risa backlog prd set fixes-tooling hot=<prefixes>`); removing the topic's worktree clears them.
- **Fields line** under each slice heading: `Stack: no · Reads: <docs> · Tests: unit`. Risa has no stack; `Reads` names this file and the role docs the fix touches. No `Model:` field until the installed release reads it (v0.1.8 calls it unknown and drops Reads and Check); the plan's _Status_ table carries each slice's model.

## Tests

- A fix gets a test beside the module it changes (`*.test.mjs`), on the sample or fixture project or a throwaway git repo in the OS temp dir, never this checkout's own config or files.
- Acceptance criteria name the tests ("unit test: …").
- **A shell lock takes its folder with `_mkdir_excl` (`loops/lib.sh`), never the `mkdir` command:** CI's ubuntu-26.04 `mkdir` (uutils) isn't exclusive, so two racers both succeed; macOS can't reproduce it (RISA-1430, RISA-1593).

## Checks

- **Before hand-off:** `risa check --quick "slice hand-off"`. Never the browser harness unless the fix touches the browser gate (`pnpm test:browser-harness`).
- **A lander wave:** code runs the hand-off check (`risa check --quick "lander: slice <n>"`) when a slice has no passing record for its head.
- **At landing:** `pnpm check` once on the merged tip. No checks between merges; never rerun a check that passed.
- **Role-doc headings:** a fix that adds, renames, removes or moves a `##` heading in `loops/docs/*.md`, or changes a doc's last section, adds a line naming the doc and heading under `## Unreleased` in `CHANGELOG.md` (`pnpm docs:headings`): projects' additions target those headings.
