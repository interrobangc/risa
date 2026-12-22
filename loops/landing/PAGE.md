# Landing

A stub (RISA-4782): what this area is and what it must never know, written before it receives code from jobs. Its own round writes its door and its modules. Code that arrives before then is a move, said to be one, and is read against this page.

**What it is:** landing takes finished work to a target (dev, staging, main, a release), asking queueing for its turn and testing and review for what that target's risk requires, and answers go or fail to whoever handed it the work. It owns every "may this merge" decision.

## What it must never know

- How a test runs or how a review is done: testing and review supply evidence and verdicts.
- How turns are ordered: queueing knows.
- How a wait is kept alive: it hands jobs a check command.

## Receiving from jobs

The `commit:` and `review:` wait conditions, as check commands landing owns. Arrived: `wait-check.ts`, their readers moved as they were.
