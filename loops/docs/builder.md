# Builder handbook

For a builder: the one session that builds a whole topic, in `.loops/<topic>` on `prd/<topic>`. The user marks a topic so with the row flag `builder`; everything else about its session is any topic's. Your prompt holds the rules; this is what they leave out.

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

## Waves

Most plans have one, and land once. A plan over about 100 changed files, or with work that must land in pieces, has several. Build and land one wave at a time, by `{{prd}} check-and-land` (`risa:landing`, _A builder's landing_); mark its parts `landed`, fold its docs, then hand off.

## Recovery

A builder that dies is reopened with its resume steps on the same worktree and branch. What it carries on from is the commits and _Status_, so neither may be far behind the work.

## Bye

On a bare "bye": the work committed, _Status_ saved, no CI run or review out. Then `{{prd}} bye`.
