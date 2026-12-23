# Testing

A stub (RISA-4782): what this area is and what it must never know, written before it receives code from jobs. Its own round writes its door and its modules. Code that arrives before then is a move, said to be one, and is read against this page.

**What it is:** testing is tooling validation: deterministic checks, as quick as possible and thorough, their depth and time allowed rising with the risk of the moment.

## What it must never know

- Whether a result permits a merge: landing decides.
- Who asked or why, or what the change is for.

## Receiving from jobs

The `ci:` wait condition, as a check command: reading a CI run's result is evidence. Arrived: `ci/wait-check.ts`, its reader moved as it was.

## Receiving from queueing

What queueing must never know about a test or a check (`loops/queueing/PAGE.md`, RISA-4798). Each arrives as queueing lets go of it.

Arrived:

- What a run recorded for a worktree, and a hold's usual seconds, as commands queueing runs: reading the result logs is testing's (`loops/checks/lease-results.ts`, rebuilt from the shell's `lease_results` and `lease_usual_to`).
- The declaration of the kinds `check` and `browser` (`loops/checks/lease-kinds.json`), in part: their folders, slots and commands.
- The small-check rule and the durations table it reads (`loops/checks/test-table.ts`, moved), so that a caller of the load gate hands in "small" and "expected".
- A check's own gate: when it asks the load gate, and what it records of the wait (`loops/checks/check-gate.sh`, moved; `loops/checks/check-gate.ts` works out "small" and "expected").
- The test workers' share of the machine (`loops/checks/worker-share.ts`, moved).

Not here yet:

- The rest of that declaration: the kinds' waiting times and usual holds.

## Receiving from backlog

CI's filing: which findings of a CI run become items, and which tests are quarantined (`ci/backlog-filing.ts`, with `ci/filing.mjs`; moved, RISA-4799). It hands the backlog the change with the quarantine list, and the backlog writes both; `risa backlog ci-file` stays a word, which `loops/commands/backlog-front.ts` runs.
