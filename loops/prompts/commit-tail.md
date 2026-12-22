# The commit tail

Each part a fragment (prompt-text.ts documents the marks), read by slice-brief.ts and by no
prompt's script. What stands between two parts is never printed.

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
