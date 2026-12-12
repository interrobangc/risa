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
- Your orchestrator reads that hand-off from a file and messages you with `risa message <project> --to <your session>` (SendMessage only as the faster path within one account). Keep one `risa messages --wait` running in the background (`run_in_background`) and start it again after each message; answer one with `risa message --reply <id> "<text>"`, as you would a subagent's.
- Past your hard context limit, commit, write a brief of what is left to a file, and run `risa rotate --self --brief <file>`: a fresh session picks the slice up.
{{/fragment}}
