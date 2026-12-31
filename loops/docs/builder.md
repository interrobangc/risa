# Builder handbook

For a builder: the one session that builds a whole topic, in `.loops/<topic>` on `prd/<topic>`. The row flag `builder` says so, set by the topic's start; everything else about its session is any topic's. Your prompt holds the rules; this is what they leave out.

## The Status table

```
| Part | Title | Wave | State | Merge |
| ---- | ----- | ---- | ----- | ----- |
| 1 | The export file | 1 | landed | 3f2a91c |
| 2 | The export button | 2 | done | 8be04d7 |
| 3 | The export log | 2 | to do | |
```

`Part` is the bare number of its `## Part <n>` section. `State` is `to do`, `in progress`, `done` (committed, its tests passing) or `landed` (its wave is in the trunk); `Merge` is the part's last commit. The tools read it: the code review gets the parts that read `done`, the last landing's CI tier is the whole topic's only once no part is left, and the topic closes by itself only once every part is `done` or `landed`.

Under the table keep _From the user_ first, then what is in hand, what surprised you and what is still running.

## Checks while building

Run light checks on the code you changed: its own test files, named one by one, and the lint on the files changed. Anything heavier (a folder of tests, a whole lint or formatting, the typecheck, a build) goes through the machine's check queue: `{{prd}} job start --label "<what>" -- <command>` takes a check lease for it by itself. Straight in a shell one is refused, with the line that queues it: it slows every project on the machine. The full suite is the landing's.

Once the last part is committed and reads `done`, start the code review while your own last checks run (`risa:landing`, _A builder's landing_, step 1): its go then stands when you make the landing call.

## Your branch is pushed

The dispatcher pushes `prd/<topic>` to GitHub within minutes of each commit. So never amend or rebase a commit, and keep out of commits what the user hasn't cleared to be public. Where the plan says nothing is pushed before the user's yes, the row needs `hold-pushes` before your first commit: check with `{{backlog}} prd show <topic>`, set it with `{{backlog}} prd set <topic> flags+=hold-pushes`. The flag stops the dispatcher alone: make no landing call, PR or CI run before the yes, then take it off (`flags-=hold-pushes`).

## Waves

Most plans have one, and land once. A plan over about 100 changed files, or with work that must land in pieces, has several. Build and land one wave at a time, by `{{prd}} check-and-land` (`risa:landing`, _A builder's landing_); mark its parts `landed`, fold its docs, then hand off.

## A fix topic

A fix topic whose row has the flag `builder` (its fresh run sets it) is yours one batch at a time: no card, no PRD, and a standing one never finishes.

- **The batch** is what fits one landing, about 100 changed files, of its waiting items, urgent first. Each taken item is one part. On `fixes-urgent`, items that arrive before the landing call join the batch: read the waiting ones again as each part is done and right before that call.
- **The table** is the one above. It replaces the empty slice table, and its parts are numbered on in the topic's one sequence with its old slices (`{{prd}} status-trim <topic> --next`); one new wave number per batch. Where the plan says slice, read part.
- **A stuck fix** goes back to the queue with a note of what was tried, its commits reverted, its row and section gone; the rest lands. One hard fix never holds up a batch.
- **The code review** judges each part against its item's whole backlog text, so every `## Part` heading names its item, and the item says what the fix must do. It judges edits outside the named files as `risa doc slice-rules "Code checks"` says.
- **The end** is always the same: the parts marked `landed`, `{{prd}} status-trim <topic>` (it moves them to the history and gives the table its slice header back), the plan saved, then a plain `{{prd}} rotate <topic>`. That closes the topic, its row still standing, or opens a fresh builder when enough fixes wait. A numbered one (`fixes-ui-8`), its row not standing, closes for good once none waits.

## An idle lane

The dispatcher frees a lane that sits idle. Idle 15 minutes with nothing you wait on: one message to carry on. Still idle 15 minutes later, idle 15 minutes on a question that holds the topic, or idle an hour whatever you wait on: you are told, and 5 idle minutes later the session is ended. A declared wait holds off all but the hour, for its first 24 hours. Nothing is removed: the worktree, the branch and uncommitted work stay as they are, and the lane is free. A fresh session goes on in the same worktree once the question is answered, the wait ends, a session or the user sends the topic a message, or it gets work it didn't have. Told, don't sign off with `risa bye`: a session that does isn't brought back. Work under way, a helper agent, a turn that failed or a plan with unsaved edits, stops the end.

**Ending yourself:** when nothing is left to build, or something named holds all that is, end with `risa end`, never `risa bye`. First commit, save the plan and mark your messages done. The topic is at rest, its lane free, when it waits on a question of yours, a wait declared with both its names or a topic its row is after, or when nothing is in hand. It comes back on the answer, the wait's end, that topic's landing, a message, a go or a new item. Work in hand with nothing named, an undone message or a slice in flight isn't rest: the command says why, and a fresh session is opened. A standing fix topic's lane is freed too, but its worktree stays and keeps its hot files: close it with a plain `risa rotate <topic>` instead.

## Recovery

A builder that dies is reopened with its resume steps on the same worktree and branch. What it carries on from is the commits and _Status_, so neither may be far behind the work.

## Bye

On a bare "bye": the work committed, _Status_ saved, no CI run or review out. Then `{{prd}} bye`.
