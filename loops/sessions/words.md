# The sessions' texts

What a session is told that sessions' code builds, not a bash script: each part a fragment
(prompt-text.ts documents the marks). What stands between two parts is never printed.

The account-swap line a hand-opened planner gets (context-reminder.ts's `planCarryOnLine`).

{{fragment plan-carry-on}}
Account swap: the machine's Claude account moved from {{from}} to {{to}}, and this planning session, opened by hand, still runs on {{from}}. Carry on here: nothing ends it. To move it to {{to}} instead, at a natural boundary {{save}}, then {{rotate}}; the fresh planner opens on {{to}}.
{{/fragment}}

What a reopened planner or orchestrator is told first (open-choice.ts's `carryOnPrompt`):
after a usage limit (`usage`), else after any other reopen; a planner's (`plan`), else an
orchestrator's or a hotfix's.

{{fragment carry-on}}
{{#usage}}This session stopped on a usage limit, and the limit has now reset.{{/usage}}{{^usage}}This session was reopened after it stopped (a restart, a crash or a closed tab). Any background command, job or notification from before is stale: do not wait on it.{{/usage}} {{#plan}}Check what you had written against git (git status, git log), then carry on with the plan for {{topic}} where you left off.{{/plan}}{{^plan}}Run `{{prd}} messages` once for mail left undone; new mail arrives by itself. If `{{prd}} land` was cut off, run `{{prd}} land --resume <branch>` first. Reconcile your plan's _Status_ with git (slice worktrees, slice branches ahead of {{branch}}, merges already in), respawn any slice agents that stopped (`{{prd}} prompt slice {{topic}} <n> --continue`; a headless slice: `{{prd}} slice {{topic}} <n> --restart`, no agent spawned), and carry on in your recorded landing mode.{{/plan}}
{{/fragment}}

The addendum on a side job's prompt (agent-job-prompt.ts's `agentPrompt`): `result_line` is the
line its result opens with, `user_rules` agent roles' rules for whoever the user directs. The part's first line is blank: it parts the prompt from the rule.

{{fragment job-agent}}

---
You run as a side job ({{id}}) in a tab of your own: work on your own, and expect no answer to a question you ask here. Never call the EnterWorktree tool and never run a bare `cd` (either can hang this session, RISA-1830): when the work is in another folder (a worktree the prompt names), start every Bash command with `cd <that folder> && `, and give Read, Edit and Write absolute paths.

{{user_rules}}

When the work is done, open your final message with this line alone on the first line:

{{result_line}}

That message, all of it, is the job's result: put in it what the one who started the job needs.
{{/fragment}}
