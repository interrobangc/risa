# Rules for every fix slice

For Risa's fix topics (`fixes-urgent`, `fixes-bug`, `fixes-bug-later`, `fixes-test`, `fixes-perf`, `fixes-nit`; docs/backlog.md says which takes what).

## Shape

- **One slice and one backlog item per fix.** The orchestrator appends a slice per waiting item it takes at a wave boundary, urgent first, as many as fit one landing, about 100 changed files (its number: `risa status-trim <topic> --next`), and claims the item before it runs.
- **A wave needs the wave minimum** (`risa dispatch --wave-min`, 3 by default): below it, a fixes topic other than `fixes-urgent` closes and frees its lane. A go (`risa dispatch --wave-go <topic> --by user|coordinator --why <text>`) lets one wave through below it.
- **A lone urgent item goes to a hotfix:** with one `fixes-urgent` item waiting, the dispatcher opens a hotfix for it, and a running urgent orchestrator closes at its hand-over (RISA-1659).
- **A topic flagged `lander` hands each wave to code** after its slices start (`risa lander start`; `risa doc orchestrator "A lander topic"`).
- **A claim's warning comes first.** When `risa backlog claim` says main has a commit naming the item, its slice reads those commits first; if the fault is gone, it closes the item (`risa backlog done <id> --commit <sha>`) with a note, adding only a cheap test.
- **Split a big item:** a fix likely to touch over 12 files becomes slices, each its own item.
- **Hot files.** A fix that would touch a running topic's hot files (`risa backlog prd show <topic>`) waits for a later wave. Once a wave's slices are written, the orchestrator sets its row's hot files to the path prefixes they will touch (`risa backlog prd set <topic> hot=…`); removing the topic's worktree clears them.
- **Fields line** under each slice heading: `Stack: no · Model: <m> · Reads: <docs> · Tests: unit`. `Reads` names this file and the role docs the fix touches.

## Tests

- A fix gets a test beside the module it changes, on a fixture project or a throwaway git repo, never this checkout's own config or files.
- **A cache or shortcut guards what the read it replaces guarded:** a cached verdict never gates an act the fresh read gated; a shortcut on local refs checks them against the PR head (wave 87).
- **A process a whole test file rests on is `standIn()`** (`loops/test-support/stand-in.ts`), never a `sleep` (wave 71).
- **A test's child bash gets `SHLVL: "1"`,** else it can source `~/.bashrc`; `runGroup`, `runShort` and `spawnGroup` set it (wave 73).
- **A stub file a running process polls is swapped in by rename:** a write in place empties it first (wave 73).
- **A clean-up the next case rests on goes in `afterEach`,** not the case's `finally`: the hook runs after a timeout too (wave 72).
- **A child moved in-process loses its fresh start:** pass its folder's config, and check what its modules keep from load (wave 89).
- **Run your own test files, never a whole folder** (CI runs the rest), plus those of a command whose child processes you change: they hold its process caps (waves 90, 93).
- **A fix that reverses a rule** changes the tests asserting it: grep its id when cutting the slice (wave 94).
- **A new `die` in `land.sh`** sets `refuse_cause=` first: run `loops/land-causes.test.mjs` (wave 96).
- **Never `bash -x` a script that loads `lib.sh`:** the trace prints the hub's URL and password; time its parts with stamped lines (wave 95).
- **A shell lock takes its folder with `_mkdir_excl` (`loops/lib.sh`), never `mkdir`:** CI's (uutils) isn't exclusive (RISA-1430, RISA-1593).

## Checks

- **Two slices that move one `context-pairs.json` count** merge cleanly to a wrong sum: the orchestrator adds them up and runs `pnpm contexts` (wave 95).
- **Before hand-off:** `risa check --quick "slice hand-off"`; the browser harness only when the fix touches the browser gate (`pnpm test:browser-harness`).
- **A lander wave:** code runs the hand-off check (`risa check --quick "lander: slice <n>"`) when a slice has no passing record for its head.
- **A fix changing which files a check step runs** hands off on its targeted tests; the wave's unit CI run proves it (wave 88).
- **A fix changing a check's estimate or limit** also runs `loops/check-hook*.test.mjs`: their fixtures hold its arithmetic (wave 91).
- **At landing:** `pnpm check` once on the merged tip. No checks between merges; never rerun a check that passed.
- **Role-doc headings:** a fix that adds, renames, removes or moves a `##` heading in `loops/docs/*.md`, or changes a doc's last section, adds a line naming the doc and heading under `## Unreleased` in `CHANGELOG.md` (`pnpm docs:headings`).
