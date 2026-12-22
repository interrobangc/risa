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

What queueing must never know about a landing (`loops/queueing/PAGE.md`, RISA-4798). Not here yet; each arrives as queueing lets go of it:

- The landing line's command, and which project it is for.
- Whether the line is live, and how its store is called.
- Who may ask for a hot place.
- The words of the note when an entry overstays or drops out, and who gets it: a writer landing hands in, which runs in the line's own hub transaction.

## Receiving from backlog

Landing reports: their home in the private store (`backlog/PAGE.md`, RISA-4799). Not here yet.
