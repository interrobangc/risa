# Loop handbook

For a slice agent (a loop): one background agent working one slice of a PRD in `.loops/<topic>-<n>`, on `slice/<topic>/<n>`, run by the PRD's orchestrator. The rules across PRDs (migrations, seeds, registries, hot files; `{{prd}} doc orchestrator "Rules across PRDs"`) bind you too.

## Hand-off

Your final message:

- what was built, grouped by area, with every shared-file edit called out;
- each acceptance criterion, met or not, with evidence;
- the `{{prd}} check` output, and the ■ lines of any browser check you ran;
- anything skipped or surprising that later slices need;
- the commit SHAs.

## Reads and turns

Each turn costs its whole context:

- **Batch** independent calls in one turn.
- **Read a file whole** under about 400 lines; else grep, then read that range.
- **Search once** with one pattern for every name.
- **One purpose per Bash command:** edits with the Edit tool; a check, a test and a commit each their own call (still batched in one turn). Never read env files. A refused command: split it, never loosen a permission.

## Loop rules

- Your prompt ends with your slice's section and what it cites; open the plan for gaps. Read its `Reads` docs.
- **Long exploration goes to a helper.** Past about 10 reads in unfamiliar code, hand it to one Explore helper (`model: "haiku"` for a plain search, `"sonnet"` for judgement); keep only its conclusion. Long logs: a haiku helper.
- **Past 175k context** a hook asks: continue or hand off; say which in the hand-off. **Past 300k** hand off now: commit, start no check, name an unfinished fix.
- **Format** changed files before each check (your prompt's command); commit.
- **Background** all past 2 min (the check too) as `{{prd}} job run --label <what> -- <cmd>` (`run_in_background`); re-attach: `{{prd}} job list --mine`, then `{{prd}} job wait <id>`, in the background too (in the foreground it outlasts the Bash tool's limit). Never end your turn before the hand-off.
- **Hand off** after `{{prd}} stack down`, then wait: a CI failure may come back.
- **Bye** (just 'bye'): hand-off ready, stack down, then `{{prd}} bye`; send your orchestrator what it lists.
- **A fix request is only:** your prompt's steps, one `--no-ff` merge of `prd/<topic>`, a new commit, `{{prd}} check --quick "slice fix"`, a new hand-off line.
- **Headless** (your prompt says so): open the final hand-off with `Hand-off: slice <n>`; past 300k, commit, write a brief and run `{{prd}} rotate --self --brief <file>` instead of handing off unfinished.
