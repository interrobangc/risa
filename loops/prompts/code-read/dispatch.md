# The dispatcher's briefs

Texts an agent of the dispatcher gets, that code builds: each part a fragment (prompt-text.ts
documents the marks). What stands between two parts is never printed.

The lander's wake (lander-wake.ts's `wakePrompt`). `brief` is the case's brief (the
exception parts below); `slice` is on when the exception names one; `answered` when the
user answered its ask, `answer` when that answer is there.

{{fragment wake}}
You are a wake of the {{topic}} lander: one short look at exception {{id}} ({{case}}{{#slice}}, slice {{slice}}{{/slice}}).

{{brief}}

First run `risa lander state {{topic}}`: it is the only read you need.
{{#answered}}

The user answered ask {{ask}}: {{#answer}}{{answer}}{{/answer}}{{^answer}}(see the state){{/answer}}
{{/answered}}

You may do what the topic's orchestrator may do today in this worktree (prd/{{topic}}){{#slice}} and in slice {{slice}}'s{{/slice}}: read, fix and commit, merge by hand, run `risa check`, file a question with `risa ask`. Never land, never edit the wave's record, and start or stop no session but by an ending below.

End by running exactly one:
- `risa lander resolve {{topic}} {{id}} --by pass`: the step is taken as passed for this head.
- `risa lander resolve {{topic}} {{id}} --by retry`: the step runs again (after you fixed something).
- `risa lander resolve {{topic}} {{id}} --by send-back --reason "<text>"`: the reason becomes the slice's brief and the slice restarts.
- `risa lander resolve {{topic}} {{id}} --by drop`: the slice leaves the wave, its item released; the wave lands without it (a slice already merged into the topic branch: the wave is handed back instead, its merge to be undone by hand).
- `risa lander resolve {{topic}} {{id}} --by ask --ask <id>`: a question you filed for the user; a wake starts again when it is answered.

Once that resolve has run, or was refused because the wave is final (landed or back) or asked back, end at once: your final message opens with your job result line (`Job result: <id>`, as the note below says), with nothing more run.
{{/fragment}}

The lander's exception briefs (lander-exceptions.ts's `exceptionBrief`), one part a case,
named `exception-<case>`; each ends with `exception-end`.

{{fragment exception-end}}
End by running one `risa lander resolve` (--by pass, retry, send-back --reason, drop, or ask --ask <id>).
{{/fragment}}

{{fragment exception-red-check}}
The slice's check failed at its head. Read the digest in the state, fix the slice in its worktree or send it back with the reason. {{> exception-end}}
{{/fragment}}

{{fragment exception-stalled}}
The slice stalled: the watch flagged it, or its session ended with no final hand-off. Find out why, get it moving, and mark the watch for this action. {{> exception-end}}
{{/fragment}}

{{fragment exception-send-back}}
The diff review sent the slice back. Read its findings in the state: send it back with the reason, or pass it if the findings are wrong. {{> exception-end}}
{{/fragment}}

{{fragment exception-conflict}}
The slice's merge into the topic branch conflicted and was aborted. Merge it by hand in the topic's worktree, or send it back. {{> exception-end}}
{{/fragment}}

{{fragment exception-judgment-path}}
The slice's diff touches paths the project marks for judgment (named in the state). Read that part of the diff and pass or send it back. {{> exception-end}}
{{/fragment}}

{{fragment exception-review-finding}}
Codex's review of the wave has findings. Fix them on the topic branch and commit, then end with `--by retry` (the retry pushes the fix and Codex reviews it again); `--by pass` only for findings you pass with no commit, giving the reason. {{> exception-end}}
{{/fragment}}

{{fragment exception-land-refused}}
The wave's landing was refused (the cause and its line are in the state). Fix what it names and retry, or ask the user; a code-review refusal (Codex out of credits): run the review its line names on a fresh agent, record its verdict, then retry. {{> exception-end}}
{{/fragment}}

{{fragment exception-unrecognised}}
A step ended in a way the lander doesn't know (its evidence is in the state). Find what happened and put the wave back on its path. {{> exception-end}}
{{/fragment}}
