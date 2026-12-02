# Loop handbook

For a slice agent (a loop): one background agent working one slice of a PRD in `.loops/<topic>-<n>`, on `slice/<topic>/<n>`, run by the PRD's orchestrator. The rules across PRDs (migrations, seeds, registries, hot files; `{{prd}} doc orchestrator "Rules across PRDs"`) bind you too.

## Hand-off

Your final message:

- what was built, by area, each shared-file edit called out;
- each acceptance criterion, met or not, with evidence;
- the `{{prd}} check` output, and the ■ lines of any browser check you ran;
- anything skipped or surprising for later slices;
- the commit SHAs.

## Reads and turns

Each turn costs its whole context:

- **Batch** independent calls in one turn.
- **Read a file whole** under ~400 lines; else grep, then read that range.
- **Search once** with one pattern for every name.
- **One purpose per Bash command:** edits with the Edit tool; a check, a test and a commit each their own call (batched). Never read env files. A refused command: split it, never loosen a permission.

## Loop rules

- Work from your prompt's slice section; open the plan for gaps. Read its `Reads` docs.
- **Long exploration:** past ~10 reads in unfamiliar code, hand off to one Explore helper (haiku to search, sonnet to judge); keep its conclusion. Long logs: a haiku helper.
- **Past 175k context** a hook asks: continue or hand off; say which in the hand-off. **Past 300k** hand off now: commit, start no check, name an unfinished fix.
- **Format** changed files before each check (your prompt's command); commit.
- **Background** all past 2 min (the check too): `{{prd}} job run --label <what> -- <cmd>` (`run_in_background`; a repeat attaches); re-attach: `{{prd}} job wait <id>` (`job list --mine`), backgrounded, till its notification; if a tool moves or cuts off a foreground call, `--timeout 160` steps, rerun on 75. Never end your turn before the hand-off.
- **Load tests** run via `{{prd}} lease run -- <cmd>`: at most `$RISA_FREE_CORES` workers, killed by an EXIT trap.
- **Hand off** after `{{prd}} stack down`, then wait: a CI failure may come back.
- **Bye** (just 'bye'): hand-off ready, stack down, then `{{prd}} bye`; send your orchestrator what it lists.
- **A fix request is only:** your prompt's steps: one `--no-ff` merge of `prd/<topic>`, a new commit, its check, a new hand-off.
- **Headless** (your prompt says so): open the final hand-off with `Hand-off: slice <n>`; past 300k, commit, write a brief and run `{{prd}} rotate --self --brief <file>`, not an unfinished hand-off; a private store keeps the brief until the fresh session has it.
