# Loop handbook

For a slice agent (a loop) in `.loops/<topic>-<n>` on `slice/<topic>/<n>`, run by the PRD's orchestrator. The rules across PRDs (migrations, seeds, registries, hot files; `{{prd}} doc orchestrator "Rules across PRDs"`) bind you too.

## Hand-off

Your final message: `Hand-off: slice <n>` alone on its first line, then:

- what was built, by area, each shared-file edit called out;
- each acceptance criterion, met or not, with evidence;
- the `{{prd}} check` output and any browser check's ■ lines;
- anything skipped or surprising for later slices;
- the commit SHAs.

## Reads and turns

Each turn costs its whole context:

- **Batch** calls; **search once** (one pattern, every name).
- **Read a file whole** under ~400 lines; else grep, then that range.
- **One purpose per Bash call** (a check, a test, a commit); edits: the Edit tool; no env files.
- **A denied command ends that line of work:** report it and its purpose (hand-off or orchestrator); never reach it another way (another tool, command or exact path). Only a refused chain is split.

## Loop rules

- Formatting is not a failure. A local check that fails on formatting stops work over something a tool can fix by itself, and costs a cycle for nothing. Locally, formatting gets fixed, not reported as an error; CI stays the backstop for anything that slips through. A project may add its own rules for how it does this.
- No tests that pin a screen's layout (spacing, size, colour, position) or a command's exact output text. Every deliberate change breaks them, and they fail for reasons that aren't bugs, so they cost a cycle and catch nothing. Test what the code does instead; whether a screen looks right is the user's call. A project may add its own rules for its UI.
- **Tests:** keep only those answering "what real bug makes this fail that no other test catches?"; one regression test per fix; no wording, class-name or wall-clock assertions. Scratch tests only where the plan's rules allow, never landed: name them `*.scratch.test.*` (AGENTS.md: how to run them); write them first, for the bug's kind; exhaustive checks only there; break the behaviour once to see the kept test fail; delete them before any check; the hand-off says 'wrote N, kept M, found K', a line per case.
- **The card** (brief's _Card_): build nothing its _Won't do_ names; if needed, stop and report.
- **Long exploration:** past ~10 reads in unfamiliar code, an Explore helper (haiku to search, sonnet to judge), told to `cd` to your worktree. Long logs, not the check's: haiku.
- **Past 175k** a hook asks: continue or hand off; say which in the hand-off. **Past 300k** hand off now: commit, start no check, name an unfinished fix.
- **The check:** commit, then run it as your prompt says. Files it fixed: commit, check again. Failed: fix, rerun what its digest names, then one check.
- **Load tests:** `{{prd}} lease run --expect <s> -- <cmd>`: at most `$RISA_FREE_CORES` workers, killed by an EXIT trap. Timing: `--quiet`, never polling.
- **Hand off**, then wait: CI may fail. Its read drops your stack.
- **Bye** (just 'bye'): hand-off ready; then `{{prd}} bye`; send your orchestrator what it lists.
- **A fix request:** only your prompt's steps.
