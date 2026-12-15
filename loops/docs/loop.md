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
- **A denied command ends that line of work:** report it and its purpose (hand-off or orchestrator); never reach it another way (another tool or command, an exact path after a denied wildcard). Only a refused chain is split.

## Loop rules

- **Tests:** keep only those answering "what real bug makes this fail that no other test catches?"; one regression test per fix; no wording, class-name or wall-clock assertions; scratch tests only where the plan's rules allow, never landed. Scratch steps: name the file `*.scratch.test.*` (your project's AGENTS.md says how to run it); write them first, aimed at the bug's kind; exhaustive and ugly checks (brute-force loops, random inputs, slow sweeps) belong there, never in a landed test; keep the one test that answers the question above and break the behaviour once to see it fail; delete every scratch file before any check; the hand-off says 'wrote N, kept M, found K' and lists what scratch covered, one line per case.
- **The card** (brief's _Card_): build nothing its _Won't do_ names; if you need it, stop and report.
- **Long exploration:** past ~10 reads in unfamiliar code, hand to an Explore helper (haiku to search, sonnet to judge), briefed to `cd` to your worktree first; keep its conclusion. Long logs, not the check's: haiku.
- **Past 175k** a hook asks: continue or hand off; say which in the hand-off. **Past 300k** hand off now: commit, start no check, name an unfinished fix.
- **The check:** format, commit, then in the foreground (Bash timeout 200000) `{{prd}} job run … --timeout 170`; on 75, one background `{{prd}} job wait <id>`. Failed: fix, rerun what its digest names, then one check (`.loops/.check-last.log` if short); no plan, PRD or handbook re-read. Other work past 2 min: background `job run`. Before the hand-off, end a turn only to await it.
- **Load tests:** `{{prd}} lease run --expect <s> -- <cmd>`: at most `$RISA_FREE_CORES` workers, killed by an EXIT trap.
- **Timing passes:** `{{prd}} lease run --quiet -- <cmd>` holds new checks off and waits for a quiet machine (ceiling 20 min; `$RISA_QUIET_LOAD`): never a load-polling loop of your own.
- **Hand off**, then wait: CI may fail. Its read drops your stack.
- **Bye** (just 'bye'): hand-off ready; then `{{prd}} bye`; send your orchestrator what it lists.
- **A fix request is only:** one `--no-ff` merge of `prd/<topic>`, a new commit, its check, a new hand-off.
- **Headless** (your prompt says so): past 300k, commit, then `{{prd}} rotate --self --brief <file>`, not an unfinished hand-off.
