# The sessions' texts

What a session is told that sessions' code builds, not a bash script: each part a fragment
(prompt-text.ts documents the marks). What stands between two parts is never printed.

What a slice agent without a tab gets after its prompt (slice-session.ts's `headlessPrompt`).

{{fragment headless}}
## Running headless

- You run as your own headless Claude Code session, not as a subagent: no one sees your turns as they happen.
- Open your final hand-off with the line `{{marker}}`, alone on the first line, then the hand-off as your handbook says.
- Your orchestrator reads that hand-off from a file and messages you with `risa message <project> --to <your session>` (SendMessage only as the faster path within one account). Its messages arrive in this session by themselves, idle or busy; at your start, run `risa messages` once for any left undone. Answer one with `risa message --reply <id> "<text>"`, as you would a subagent's.
- Past your hard context limit, commit, write a brief of what is left to a file, and run `risa rotate --self --brief <file>`: a fresh session picks the slice up.
{{/fragment}}

The account-swap line a hand-opened planner gets (context-reminder.ts's `planCarryOnLine`).

{{fragment plan-carry-on}}
Account swap: the machine's Claude account moved from {{from}} to {{to}}, and this planning session, opened by hand, still runs on {{from}}. Carry on here: nothing ends it. To move it to {{to}} instead, at a natural boundary {{save}}, then {{rotate}}; the fresh planner opens on {{to}}.
{{/fragment}}

What a reopened planner or orchestrator is told first (open-session.ts's `carryOnPrompt`):
after a usage limit (`usage`), else after any other reopen; a planner's (`plan`), else an
orchestrator's or a hotfix's.

{{fragment carry-on}}
{{#usage}}This session stopped on a usage limit, and the limit has now reset.{{/usage}}{{^usage}}This session was reopened after it stopped (a restart, a crash or a closed tab). Any background command, job or notification from before is stale: do not wait on it.{{/usage}} {{#plan}}Check what you had written against git (git status, git log), then carry on with the plan for {{topic}} where you left off.{{/plan}}{{^plan}}Run `{{prd}} messages` once for mail left undone; new mail arrives by itself. If `{{prd}} land` was cut off, run `{{prd}} land --resume <branch>` first. Reconcile your plan's _Status_ with git (slice worktrees, slice branches ahead of {{branch}}, merges already in), respawn any slice agents that stopped (`{{prd}} prompt slice {{topic}} <n> --continue`; a headless slice: `{{prd}} slice {{topic}} <n> --restart`, no agent spawned), and carry on in your recorded landing mode.{{/plan}}
{{/fragment}}

The brief of a slice that reruns on opus after a code review blocked its Sonnet attempt
(slice-redo.ts's `codeBlockerBrief`); `why` is on when the review gave one.

{{fragment code-blocker}}
## The code review's blockers ({{id}})

This slice reruns on opus because code review {{id}} found blockers in the Sonnet attempt, still on this branch. Fix each.{{#why}} The review's why: {{why}}{{/why}}

{{findings}}

Your hand-off says, for each blocker of {{id}}, how this attempt fixes it.
{{/fragment}}

One finding of that brief (slice-redo.ts's `codeBlockerBrief`), one line each.

{{fragment code-blocker-finding}}
- {{level}} `{{where}}`: {{what}}
{{/fragment}}

The addendum on a side job's prompt (agent-job-prompt.ts's `agentPrompt`): `result_line` is the
line its result opens with. The part's first line is blank: it parts the prompt from the rule.

{{fragment job-agent}}

---
You run as a side job ({{id}}) in a tab of your own: work on your own, and expect no answer to a question you ask here. Never call the EnterWorktree tool and never run a bare `cd` (either can hang this session, RISA-1830): when the work is in another folder (a worktree the prompt names), start every Bash command with `cd <that folder> && `, and give Read, Edit and Write absolute paths. When the work is done, open your final message with this line alone on the first line:

{{result_line}}

That message, all of it, is the job's result: put in it what the one who started the job needs.
{{/fragment}}
