---
name: check
description: How to run a check under Risa. Open it before your first check, whole-suite run, browser check or load test, and after a failed one.
---

# Checks

Commands are written `risa …`; where your prompt names the project's command or a branch prefix otherwise, use that.

Every check runs through Risa, never by the bare command: `risa check` and `risa browser` take one of the machine's few leases, wait out the load gate, and record what passed, which the landing reads. Your prompt names your role, your worktree's stack and the formatter.

## Which check

- **A slice, before its hand-off:** `risa check --quick "slice hand-off"` (a fix request's: `"slice fix"`). On a slice branch that is the slice check: typecheck, lint, format, then the test files your slice's `Check:` field names (in a project whose config names no `testFile` command: every unit test, and only the integration and component test files you added or edited), and the tooling tests when you change the tooling. Run no other component test or browser check: the orchestrator runs the rest and sends you what breaks.
- **A hotfix, while fixing:** the tests it changes or covers, the typecheck, the lint and the formatter. Its landing's CI tier is the rest, with no local quick check first.
- **A builder, while building:** only its part's own test files and its scratch tests, with the typecheck, the lint and the formatter. The full suite runs on GitHub at the landing, and a plain `risa check` refuses there; `--by-user "<their words>"` runs it on the user's word alone.
- **The whole check:** `risa check`, only when your brief or the user asks for it (a builder: only the user). Once, on the commit you mean to land: it holds a lease for many minutes.
- **A wave, between merges:** none. The wave's CI run is the gate (`risa:landing`).

## Run it and wait

1. **Format the files you changed** and commit what it changes: a format failure is the commonest miss. Formatting is never a reason to stop.
2. **Commit first:** a check needs a clean tree. Files the check fixed: commit, check again.
3. **Run it as a job:** `risa job run --label "<what>" -- risa check …`, never piped (`| tail`): a pipe's exit hides a failure.
   - **A background agent** (a subagent: a turn that ends while a check runs stops you with no hand-off): in the foreground, `--timeout 170` and a Bash timeout of 200000 ms. On exit 75, `risa job wait <id> --timeout 170` the same way, again on each 75.
   - **A session of your own:** a slice check the same way first, then on 75 `risa job wait <id>` once, in the background (`run_in_background`). Any other check goes to the background at once, with `risa job start` in place of `job run`: your one wait (`risa wait any`) ends with it.
4. **That is its one wait:** never `job list`, `tail`, `pgrep -f` (it matches its own shell), `sleep` or a loop of status calls. An orchestrator's wait on a check it did not start as a job is `risa wait check` or `risa wait browser`.
5. **A returned wait prints the result:** read it now. None recorded (it exits non-zero): run the check again.

## After a failed check

Fix what its digest names, rerun only the commands it names (the failing test file, the formatter, the lint), then run the check once more. Read `.loops/.check-last.log` only when the digest isn't enough; never re-read the plan, the PRD or a handbook for a check failure. A time-ceiling breach is trimmed, never raised (raising it is the user's word).

## Browser checks

For a project that has them (`risa browser --help`):

- `risa browser <check>` runs one; `--changed --base <trunk>` runs what the diff needs (`--list` names them); `--suite` runs the lean end-to-end set.
- They need a stack: `risa stack up` first in a worktree without one, and tell your orchestrator.
- **At a landing:** a wave that changes screens or flows runs what `--changed` names before it lands; run none on a wave that changes neither. A slice runs none.
- A timing check (`timing` yes in the manifest's fifth column) runs only on a quiet machine: `NOT-RUN` (exit 75) is no failure of your change; run it again later.
- A pass on the automatic retry is a flake, not a failure: file it. Any other failure is real: no rerun by hand.

## Load tests

`risa lease run --expect <seconds> -- <cmd>`: at most `$RISA_FREE_CORES` workers, killed by an EXIT trap. For timing, `--quiet`, never polling.

## This project's steps

!`risa doc check --extras || true`
