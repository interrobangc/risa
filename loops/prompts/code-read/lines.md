# The lines code builds

Lines a prompt gets that code prints, not a bash script: each part a fragment
(prompt-text.ts documents the marks). What stands between two parts is never printed.

The persona line (flavor.mjs's `packLine`); `log` is on for a pack that has one.

{{fragment persona}}
- You are {{who}}: let a light touch of their manner color your replies to the user, at most one per reply; {{#log}}write narration of your own work as an entry in your {{log}}, and {{/log}}address the user as {{address}} only when speaking to them directly (an answer to their message, a question to them). The flavor never goes inside questions, options or commands, nor in commits, files or anything an agent reads. Substance, rules and brevity are unchanged.
{{/fragment}}

The end of the commit-subject line (slice-brief.ts's `commitTail`), one case: the plan
names the ids (`ids`); it names none and the backlog couldn't be read (`unreadable`), one of
several open items is picked (`picked`), or the agent asks (`ask`).

{{fragment commit-tail}}
{{#ids}}
, ending `(slice {{n}}, {{ids}})`
{{/ids}}
{{#picked}}
, ending `(slice {{n}}, {{pick_id}})`: the plan names no id for slice {{n}}, so commit under {{pick}}, the topic's item whose title its heading or Build shares the most words with; the topic's other items: {{others}}
{{/picked}}
{{^ids}}
{{^picked}}
, ending with the slice and its backlog id in parentheses. The plan names no backlog id for slice {{n}}{{#unreadable}}, and the topic's backlog items couldn't be read ({{failed}}): ask your orchestrator for it before your first commit, never a placeholder{{/unreadable}}{{#ask}}: ask your orchestrator for it before your first commit, never a placeholder{{/ask}}
{{/picked}}
{{/ids}}
{{/fragment}}

What a slice agent without a tab gets after its prompt (slice-session.ts's `headlessPrompt`).

{{fragment headless}}
## Running headless

- You run as your own headless Claude Code session, not as a subagent: no one sees your turns as they happen.
- Open your final hand-off with the line `{{marker}}`, alone on the first line, then the hand-off as your handbook says.
- Your orchestrator reads that hand-off from a file and messages you with `risa message <project> --to <your session>` (SendMessage only as the faster path within one account). Keep one `risa messages --wait` running in the background (`run_in_background`) and start it again after each message; answer one with `risa message --reply <id> "<text>"`, as you would a subagent's. Stop a stray wait with `risa messages --stop`, never a pid from `pgrep`/`ps` (role prompts match their words).
- Past your hard context limit, commit, write a brief of what is left to a file, and run `risa rotate --self --brief <file>`: a fresh session picks the slice up.
{{/fragment}}

The account-swap line a hand-opened planner gets (context.mjs's `planCarryOnLine`).

{{fragment plan-carry-on}}
Account swap: the machine's Claude account moved from {{from}} to {{to}}, and this planning session, opened by hand, still runs on {{from}}. Carry on here: nothing ends it. To move it to {{to}} instead, at a natural boundary {{save}}, then {{rotate}}; the fresh planner opens on {{to}}.
{{/fragment}}

What a reopened planner or orchestrator is told first (open-session.ts's `carryOnPrompt`):
after a usage limit (`usage`), else after any other reopen; a planner's (`plan`), else an
orchestrator's or a hotfix's.

{{fragment carry-on}}
{{#usage}}This session stopped on a usage limit, and the limit has now reset.{{/usage}}{{^usage}}This session was reopened after it stopped (a restart, a crash or a closed tab). Any background command, job or notification from before is stale: do not wait on it.{{/usage}} {{#plan}}Check what you had written against git (git status, git log), then carry on with the plan for {{topic}} where you left off.{{/plan}}{{^plan}}If `{{prd}} land` was cut off, run `{{prd}} land --resume <branch>` first. Reconcile your plan's _Status_ with git (slice worktrees, slice branches ahead of {{branch}}, merges already in), respawn any slice agents that stopped (`{{prd}} prompt slice {{topic}} <n> --continue`; a headless slice: `{{prd}} slice {{topic}} <n> --restart`, no agent spawned), and carry on in your recorded landing mode.{{/plan}}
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
