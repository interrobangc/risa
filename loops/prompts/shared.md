# The rules several prompts share

Each rule stands between its two fragment marks, and a prompt prints it by name. The marks are explained at the top of `prompt-text.ts`; who prints which rule, and why it exists, is in `shared.sh`. The lines between the rules, like these, are never printed.

## Your mail

{{fragment mail}}
- **Your mail:** from your start, keep one `{{prd}} messages --wait` running in the background (`run_in_background`), restarted after each message; answer one with `{{prd}} message --reply <id> "<text>"` (it marks it done), else run `{{prd}} messages --done <id>`.
{{/fragment}}

## Reports

{{fragment report}}
- **Report every fault and inefficiency** to the project's backlog session: a fault in the sync, a check, CI, a landing, a lease, the dispatcher or any Risa command, even one you worked around, and an inefficiency (a slow step, a wasted wait, redundant work, a repeated manual rescue): `{{report_cmd}} report "<what>" [--kind inefficiency] --evidence "<text>" --workaround "<text>"`. A fault in Risa itself, outside Risa's own repository, adds `--risa`; one whose fix lies upstream adds `--upstream` (the user hears of it). A helper agent you brief doesn't report: you report what it found. Already reported or unreachable, it says so: carry on.
{{/fragment}}

## Temp files

{{fragment temp-files}}
- **Temp files go under `$TMPDIR` only** (this session's own folder, which the Claude settings let you write; your scratchpad is there too): never write to `/tmp` or `/private/tmp` straight, where a write stops on a permission prompt nobody sees.
{{/fragment}}

## Bye

{{fragment bye}}
- **A message of just 'bye'** (from the phone too): first the checks {{bye_checks}} names under _Bye_, then run `{{prd}} bye`. {{> bye-clean}}
{{/fragment}}

{{fragment bye-clean}}
Clean, it ends this session: say nothing after it. Otherwise ask the user about each open thing it lists, one at a time (finish it, hand it off or drop it), then run it again.
{{/fragment}}

{{fragment bye-report}}
- **A message of just 'bye':** run `{{prd}} bye`. Clean, it ends this session: say nothing after it. Otherwise file the open things it lists as one report and run it again.
{{/fragment}}

## The session's footing

{{fragment in-context}}
{{agents_doc}} is already in your context (CLAUDE.md loads it), so don't Read it again
{{/fragment}}

{{fragment cd-there}}
`cd` there in every shell and work only there; Read, Edit and Write use absolute paths inside it.
{{/fragment}}

## Waits and questions

{{fragment job-wait-line}}
Then run the `{{prd}} job wait <id>` line it prints in the background (`run_in_background`), so its end wakes you.
{{/fragment}}

{{fragment ask-live}}
On `live` (the backlog session relays every question to the user), use no AskUserQuestion: {{skeptic_rule}} Each question the skeptic leaves to the user is its own `{{prd}} ask --topic {{topic}} --question "<text>" --option "<a>" --option "<b>" --skeptic <id> --recommend <a> --defaults` (or `--waits`, below), which prints its id; send the PushNotification only for the push line it prints, if it printed one.
{{/fragment}}

## Matching a report

{{fragment signal-keep}}
Keep a report's `[signal <key>]` tag word for word in a new item's title and its note, in the note on a matched open item and in the reopen's `--why`
{{/fragment}}

{{fragment report-how}}
match it with `{{backlog}} similar <what>`: an open item it matches (inbox, triaged, in-progress) gets a note naming the report (`{{backlog}} note <id> "<text>"`); a finished one it matches (landed, staging, live or archived) is reopened with `{{backlog}} reopen <id> --why "<the report: what, who, when>"`, though on a report tagged `[signal <key>]` only when the item's commit is in the release its evidence names (`Risa <version>`: `git merge-base --is-ancestor <commit> v<version>` in Risa's repository), else it gets a note: the fix hasn't reached that machine yet; else add it, triaged (`{{backlog}} add bug <what> --prd <fix topic> --status triaged --note "<evidence, workaround, reporter>" --anyway`), into
{{/fragment}}

{{fragment upstream-filed}}
An `--upstream` report is already in the user's digest: file it the same.
{{/fragment}}

{{fragment report-other}}
Any other: {{> report-how}} the fix topic its kind names (the `fixes-<cat>` list in `{{prd}} prompt backlog --guide`). {{> signal-keep}}, and in the what of a `--risa` forward. {{> upstream-filed}}
{{/fragment}}
