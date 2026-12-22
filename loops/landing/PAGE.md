# Landing

A stub (RISA-4782): what this area is and what it must never know, written before it receives code from jobs. Its own round writes its door and its modules. Code that arrives before then is a move, said to be one, and is read against this page.

**What it is:** landing takes finished work to a target (dev, staging, main, a release), asking queueing for its turn and testing and review for what that target's risk requires, and answers go or fail to whoever handed it the work. It owns every "may this merge" decision.

## What it must never know

- How a test runs or how a review is done: testing and review supply evidence and verdicts.
- How turns are ordered: queueing knows.
- How a wait is kept alive: it hands jobs a check command.

## Receiving from jobs

The `commit:` and `review:` wait conditions, as check commands landing owns. Arrived: `wait-check.ts`, their readers moved as they were.

## Receiving from queueing

What queueing must never know about a landing (`loops/queueing/PAGE.md`, RISA-4798). Arrived:

- The landing line's command, and which project it is for: `land-queue-cli.ts`.
- Whether the line is live, how its store is called, and the wait for a hub that is down: `land-line.ts`.
- Who may ask for a hot place, and the words of the note when an entry overstays or drops out: `land-note.ts`. Who gets it: the writer `loops/store/hub-ops.ts` hands in, which runs in the line's own hub transaction.

## Receiving from backlog

Landing reports: their home in the private store, `landing-home.ts` (`backlog/PAGE.md`, RISA-4799), moved as it was.
