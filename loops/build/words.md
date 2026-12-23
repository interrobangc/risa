# Build's short texts

Each part a fragment (prompt-text.ts documents the marks), read by slice-brief.ts and redo-brief.ts. What stands between two parts is never printed.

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

The brief of a slice that reruns on opus after a code review blocked its Sonnet attempt
(redo-brief.ts's `codeBlockerBrief`); `why` is on when the review gave one.

{{fragment code-blocker}}
## The code review's blockers ({{id}})

This slice reruns on opus because code review {{id}} found blockers in the Sonnet attempt, still on this branch. Fix each.{{#why}} The review's why: {{why}}{{/why}}

{{findings}}

Your hand-off says, for each blocker of {{id}}, how this attempt fixes it.
{{/fragment}}

One finding of that brief (redo-brief.ts's `codeBlockerBrief`), one line each.

{{fragment code-blocker-finding}}
- {{level}} `{{where}}`: {{what}}
{{/fragment}}
