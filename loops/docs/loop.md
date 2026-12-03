# Loop handbook

For a slice agent (a loop): a background agent on one PRD slice in `.loops/<topic>-<n>` on `slice/<topic>/<n>`, run by the PRD's orchestrator. The rules across PRDs (migrations, seeds, registries, hot files; `{{prd}} doc orchestrator "Rules across PRDs"`) bind you too.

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

- **Tests:** keep only those answering "what real bug makes this fail that no other test catches?"; one regression test per fix; no wording, class-name or wall-clock assertions; scratch tests only where the plan's rules allow, never landed.
- **Long exploration:** past ~10 reads in unfamiliar code, hand to one Explore helper (haiku to search, sonnet to judge); keep its conclusion. Long logs, not the check's: haiku.
- **Past 175k context** a hook asks: continue or hand off; say which in the hand-off. **Past 300k** hand off now: commit, start no check, name an unfinished fix.
- **The check:** format, commit, then in the foreground (Bash timeout 200000) `{{prd}} job run … --timeout 170`; on 75, `{{prd}} job wait <id> --timeout 170`; no other wait. Failed: fix, rerun only what its digest names, then one check; `.loops/.check-last.log` if it falls short; no plan, PRD or handbook re-read. Other work past 2 min: a backgrounded `job run`. Never end your turn before the hand-off.
- **Load tests** run via `{{prd}} lease run -- <cmd>`: at most `$RISA_FREE_CORES` workers, killed by an EXIT trap.
- **Hand off** after `{{prd}} stack down`, then wait: a CI failure may come back.
- **Bye** (just 'bye'): hand-off ready, then `{{prd}} bye` (it checks the stack); send your orchestrator what it lists.
- **A fix request is only:** one `--no-ff` merge of `prd/<topic>`, a new commit, its check, a new hand-off.
- **Headless** (your prompt says so): open the final hand-off with `Hand-off: slice <n>`; past 300k, commit, write a brief and run `{{prd}} rotate --self --brief <file>`, not an unfinished hand-off.
