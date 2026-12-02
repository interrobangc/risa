# Loop handbook

For a slice agent (a loop): a background agent on one PRD slice in `.loops/<topic>-<n>`, on `slice/<topic>/<n>`, run by the PRD's orchestrator. The rules across PRDs (migrations, seeds, registries, hot files; `{{prd}} doc orchestrator "Rules across PRDs"`) bind you too.

## Hand-off

Your final message:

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
- **A denied command ends that line of work:** report it and its purpose (hand-off or orchestrator); never reach it another way (another tool or command, an exact path after a denied wildcard). Only a refused chain is split.

## Loop rules

- Work from your prompt's slice section (the plan for gaps) and its `Reads` docs.
- **Long exploration:** past ~10 reads in unfamiliar code, hand to one Explore helper (haiku to search, sonnet to judge); keep its conclusion. Long logs: a haiku helper.
- **Past 175k context** a hook asks: continue or hand off; say which in the hand-off. **Past 300k** hand off now: commit, start no check, name an unfinished fix.
- **Format** changed files before each check (your prompt's command); commit.
- **Background** all past 2 min (the check too): `{{prd}} job run --label <what> -- <cmd>` (`run_in_background`; a repeat attaches); re-attach: `{{prd}} job wait <id>` (`job list --mine`) backgrounded till notified; a cut-off foreground wait steps by `--timeout 160` (only `wait` takes it), rerun on 75. Never end your turn before the hand-off.
- **Load tests** run via `{{prd}} lease run -- <cmd>`: at most `$RISA_FREE_CORES` workers, killed by an EXIT trap.
- **Hand off** after `{{prd}} stack down`, then wait: a CI failure may come back.
- **Bye** (just 'bye'): hand-off ready, stack down, then `{{prd}} bye`; send your orchestrator what it lists.
- **A fix request is only:** one `--no-ff` merge of `prd/<topic>`, a new commit, its check, a new hand-off.
- **Headless** (your prompt says so): open the final hand-off with `Hand-off: slice <n>`; past 300k, commit, write a brief and run `{{prd}} rotate --self --brief <file>`, not an unfinished hand-off; a private store holds it for the fresh session.
