# Build's short texts

Each part a fragment (prompt-text.ts documents the marks), read by commit-tail.ts, redo-brief.ts, slice-start.ts and the lander (lander-wake.ts, lander-exceptions.ts, lander-review.ts). What stands between two parts is never printed.

The end of the commit-subject line (commit-tail.ts's `commitTail`), one case: the plan
names the ids (`ids`); it names none and the backlog couldn't be read (`unreadable`), one of
several open items is picked (`picked`), or the agent asks (`ask`).

{{fragment commit-tail}}
{{#ids}}
, ending `{{mark}}`
{{/ids}}
{{#picked}}
, ending `{{mark}}`: the plan names no id for slice {{n}}, so commit under {{pick}}, the topic's item whose title its heading or Build shares the most words with; the topic's other items: {{others}}
{{/picked}}
{{^ids}}
{{^picked}}
, ending with the slice and its backlog id in parentheses. The plan names no backlog id for slice {{n}}{{#unreadable}} and the backlog couldn't be read ({{failed}}){{/unreadable}}: ask your orchestrator before you commit, never a placeholder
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

What a slice agent without a tab gets after its prompt (slice-start.ts's `headlessPrompt`).

{{fragment headless}}
- **You run headless,** a session of your own: no one sees your turns.
- **Your mail** arrives by itself; at your start run `risa messages` for any left undone. Answer with `risa message --reply <id> "<text>"`.
- Past your hard context limit, commit, write what is left to a file, then `risa rotate --self --brief <file>`: a fresh session goes on.
{{/fragment}}

What a slice that goes on is told in its prompt's place, where the plan in its worktree makes none (slice-start.ts's `launch`).

{{fragment plan-unread}}
You go on with slice {{n}} of {{topic}}, in {{worktree}}. Its prompt couldn't be made from the plan there: {{why}}

Change no code yet. Put that section of the plan right first (the saved one: `{{backlog}} plans show {{topic}} plan`), or ask your orchestrator to. Then run `{{again}}` and go on by what it prints.
{{/fragment}}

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
The wave's landing was refused (the cause and its line are in the state). Fix what it names and retry, or ask the user; a code-review refusal (Codex out of credits): run the review its line names as a skeptic's run, never an agent of your own (`risa skeptic run --kind code --topic <topic> --brief <brief file> --out <answer file>`, in the background, its `--out` file the answer), record its verdict, then retry; with no job run, the refusal comes from the plan, not from `land`: record the verdict, and the next wake starts the landing. {{> exception-end}}
{{/fragment}}

{{fragment exception-unrecognised}}
A step ended in a way the lander doesn't know (its evidence is in the state). Find what happened and put the wave back on its path. {{> exception-end}}
{{/fragment}}

The lander's diff review (lander-review.ts's `reviewPrompt`). `id` and `title` are on when the
item has one; `notes` when it has note lines, each given as a bullet; `criteria` when the plan
names acceptance criteria. `orders` is the user's standing orders, as the skeptics' briefs have them
(review's `ordersText`), or nothing.

{{fragment review}}
Review the diff of slice {{n}} of {{topic}} before the lander merges it (Codex has no credits).

The item: {{#id}}{{id}}{{/id}}{{^id}}(no id){{/id}}: {{#title}}{{title}}{{/title}}{{^title}}(no title){{/title}}
{{#notes}}
Its notes:
{{notes}}
{{/notes}}

{{#criteria}}
The slice's acceptance criteria:
{{criteria}}
{{/criteria}}
{{^criteria}}
The plan names no acceptance criteria for it.
{{/criteria}}

The diff: `{{diff}}`

{{orders}}

## Your answer

Answer three questions, reading only the diff and the files it touches:
1. Does the diff do what the item asks, and nothing else?
2. Is there an obvious bug?
3. Is the regression test there?

A broken order is a send-back only when it is a real fault of this slice; what an order says doesn't matter never is.

Change nothing. End by running exactly one:
`risa lander review {{topic}} {{n}} --head {{head}} --verdict pass|send-back --why "<at most {{why_max}} characters>"`
pass when all three hold; send-back otherwise, the why naming what fails.
{{/fragment}}
