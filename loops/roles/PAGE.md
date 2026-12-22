# Agent roles

A stub (RISA-4784): what this area is and what it must never know, written before it receives code from backlog. Its own round writes its door and its modules. Code that arrives before then is a move, said to be one, and is read against this page.

**What it is:** agent roles says what each kind of agent is: what it gets (model, limits, tools, settings to drop, agent definitions, whether a person attends it), its prompt text from facts handed in, its docs, and its persona. It is text and tables: it gathers nothing, starts nothing and acts on nothing.

## What it must never know

- Which CLI can run a model, or how a CLI is told anything: it names what a role wants per provider as data; providers refuses what it cannot run. _Mistake: an `opus` default reached Codex (RISA-4044)._
- Whether a session starts, or anything live: slots, leases, waits, records, pids. _Mistakes: `prompt slice --continue` claims and waits for a slice slot inside prompt composing; an empty prompt opened a session with no orders (RISA-3557)._
- Where a fact comes from: rows, plans, hotfix records, peers, ranks, live waits, side-repo names are handed in by the caller. No read of backlog, sessions, jobs, fleet or landing.
- Which names other live sessions wear: the caller hands in the held names. _Mistake: `flavor-line.ts` imports `sessions/captain.ts`._
- Jobs and sandboxes. _Mistake: a planner job's role rule lived in `job-agent.ts` (RISA-3754)._

## Receiving from backlog

The preferences doc's home in the private store, and its copy (`backlog/PAGE.md`, RISA-4799). Not here yet. `risa backlog prefs` stays a word: a front runs it.
