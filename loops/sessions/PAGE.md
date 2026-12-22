# Sessions

A stub (RISA-4782): what this area is and what it must never know, written before it receives code from jobs. Its own round writes its door and its modules. Code that arrives before then is a move, said to be one, and is read against this page.

**What it is:** sessions takes a request for a kind of agent with its parameters, starts it (asking agent roles what that kind of agent gets, then providers to launch it), hands back its id, and later ends, rotates and recovers it. It owns the record of every running session: a lasting seat by name, and an id per launch made before the process starts.

## What it must never know

- Which provider is behind a session: providers knows. _Mistake: liveness rules per CLI inside sessions._
- What a role's prompt, docs or model table say: agent roles knows. _Mistake: model tables copied into `job-agent.ts`._
- Which work runs next or why: scheduling and dispatch know.

## Receiving from jobs

Agent jobs. An agent run as a job is a session that sessions starts and hands to jobs as a command; jobs never learns it is an agent. They arrived as a move, not a rebuild (RISA-4773): the model table and the provider branches are agent roles' and providers' to take, not to grow here. Sessions keeps the words `risa job agent`.

- `agent-job.ts`: starts the job, and is its command (`run`) and its clean-up (`lost`).
- `agent-job-result.ts`: the result's words and file, and what writes it from inside the session (the Stop hook, `codex-run`). `agent-job-prompt.ts`: the prompt with its addendum.
- `side-session.ts`: whether a job's side session runs, and its stop.

## Receiving from agent roles

Arrived (RISA-4803):

- The names live sessions already wear, read off its records and handed to agent roles for a persona: `captain.ts`, and `persona-line.ts`, the process `loops/prompt.sh` runs for the line.
- The words of a hand-off when a session moves to another account, chosen by what agent roles says of how the kind hands off: `handoff-line.ts`.

Not here yet:

- The facts for the standing roles' prompts (backlog, inbox, recovery, tidy, tender, coordinator, researcher, task, hotfix): sessions gathers them, then asks agent roles for the text. `risa prompt` stays a word: a front runs it.

## Receiving from providers

Arrived (RISA-4804): the Codex companion, `codex-companion.ts`, the command a Codex session's driver starts and talks with (`loops/providers/PAGE.md`). It reads the session's mail and its record, and passes on what the driver tells: a reading, a size, a draft, a denial. `companion-gone.ts` reports one that kept dying, from the session's hook.

Not here yet:

- Whether a record is live. Providers says whether the program runs, and gives the fields it knows; sessions writes them in the record and judges it.
- A session's context size: providers reads it, sessions keeps it.
