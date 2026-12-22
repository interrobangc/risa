# Messaging

A stub (RISA-4782): what this area is and what it must never know, written before it receives code from jobs. Its own round writes its door and its modules. Code that arrives before then is a move, said to be one, and is read against this page.

**What it is:** messaging carries a message from one session to another, wherever each runs, and makes sure it is not lost.

## What it must never know

- What a message means, or what its sender is waiting for.
- What a job is: a wait's tell is the caller's follow-up running a message command.

## Receiving from jobs

Nothing but the address of a role (`backlog`, `orchestrator:<topic>`, `planner:<topic>`), which is messaging's to resolve. Arrived, in `loops/asks/` until messaging's own round: `wait-rules.ts` (the roles) and `wait-tell.ts` (the follow-up that tells one).

## Receiving from providers

Not here yet (RISA-4804). A Codex session's companion, which is sessions', asks messaging for the marks on a message that the driver makes today: claimed before it is handed over, released when it is refused, shown when it is taken. They stay in `loops/asks/messages.ts` until messaging's own round.
