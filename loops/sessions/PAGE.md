# Sessions

A stub (RISA-4782): what this area is and what it must never know, written before it receives code from jobs. Its own round writes its door and its modules. Code that arrives before then is a move, said to be one, and is read against this page.

**What it is:** sessions takes a request for a kind of agent with its parameters, starts it (asking agent roles what that kind of agent gets, then providers to launch it), hands back its id, and later ends, rotates and recovers it. It owns the record of every running session: a lasting seat by name, and an id per launch made before the process starts.

## What it must never know

- Which provider is behind a session: providers knows. _Mistake: liveness rules per CLI inside sessions._
- What a role's prompt, docs or model table say: agent roles knows. _Mistake: model tables copied into `job-agent.ts`._
- Which work runs next or why: scheduling and dispatch know.

## Receiving from jobs

Agent jobs. An agent run as a job is a session that sessions starts and hands to jobs as a command; jobs never learns it is an agent. `job-agent.ts` arrives as a move, not a rebuild; its model table and provider branches are marked for agent roles and providers, not grown. Sessions keeps the words `risa job agent`.
