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
- **A message of just 'bye'** (from the phone too): first the checks {{bye_checks}} names under _Bye_, then run `{{prd}} bye`. Clean, it ends this session: say nothing after it. Otherwise ask the user about each open thing it lists, one at a time (finish it, hand it off or drop it), then run it again.
{{/fragment}}
