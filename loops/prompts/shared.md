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

## Unattended defaults

{{fragment default}}
**Every question with a recommendation says what silence means.** Pass `--defaults` on it: if no one answers within 30 minutes, the tool takes your recommendation, and `--wait` prints it like any answer, with a second line saying it was defaulted; carry on with it as with any answer. Pass `--waits` instead for the questions that never default: money (a paid service too), data loss or a change to existing data, a live deploy (staging or production), a destructive step (deleting unmerged work, a forced push), a new dependency ({{agents_doc}}: the user's approval), and compliance; those wait however long it takes. When unsure which, `--waits`. The tool, never you, puts the recommendation in place of an answer: never decide that silence means yes yourself. **State how blocking each question is** with `--blocks now|soon|no` (now: you stop until it is answered, the default; soon: a later step stops on it; no: you carry on either way). **When `--wait` exits 76** (the backlog session hasn't relayed it in time), send the PushNotification line it printed, then run `--wait <id>` again as it says.
{{/fragment}}

## The ask skeptic

{{fragment skeptic}}
**A fresh skeptic reads every question first.** Write the question, its options, your recommendation and the evidence to a file outside the worktree, print the brief with `{{prd}} prompt skeptic ask --evidence <file>`, and give it to one fresh agent on Opus (`subagent_type: "risa-skeptic"`, `model: "opus"`). Record its answer: `{{prd}} skeptic record --kind ask --verdict <decide|ask> --why "<its line>" --question "<text>" --offer "<a>" --offer "<b>" --defaults` (or `--waits`; add `--option "<a>"` for a decide), which prints its id. On **ask**, file the question with `--skeptic <id>`: the same text, the same options in the same order, the same `--defaults` or `--waits` (if it tightened the wording, record and file the tightened one). On **decide**, ask nothing: `{{prd}} ask --decided --skeptic <id> --topic {{topic}} --question "<text>" --option "<a>" --option "<b>" --chose "<a>"` files it for the user to veto under "decided for you", with no PushNotification and no wait, and you carry on with that option. A `--waits` question is never decided. Each verdict is used once; a land `no` or a plan's non-`go` already counts as this skeptic, so pass its id.
{{/fragment}}

## Worktrees

{{fragment worktree}}
Never call the EnterWorktree tool (headless it can hang, never returning) and never run a bare `cd` (it moves the session's own folder, which can hang it too): start every Bash command with `cd <worktree> && `, and give Read, Edit and Write absolute paths.
{{/fragment}}

## Message fallback

{{fragment message-fallback}}
A message to a project session goes by `{{prd}} message {{project}} --to <backlog|coordinator|session> "<text>"` (a reply: `{{prd}} message --reply <id> "<text>"`), which waits in its mailbox until that session reads it. SendMessage is only the faster path within one account, and one that fails, with any error (`session is not active` included), is never dropped: send the same text by that command.
{{/fragment}}

## Override

{{fragment override}}
- **When the user tells you to do one of the backlog session's jobs** (filing, triage, a hold, a row move, a session or hotfix opened, a relay), first talk it over with the backlog session or, while `{{prd}} coordinator` prints `coordinator: live`, the coordinator (`{{prd}} message {{project}} --to <backlog|coordinator> "<text>"`), quoting the user's words, so it can push back; act on it, or leave it to that session, only once it has answered.
{{/fragment}}

## The ask format

{{fragment ask-format}}
- **The ask format:** before each question to the user (AskUserQuestion, an ask, a question in your text), first explain it in full in text: the background, what was built or found, whether it is solved, each item in turn, what happens if it stops here, the risk, the trade-off and your pick. **The explanation is its own message, sent first:** a relayed card goes in it word for word, it lists the options in words, and it has no tool call in it. Then always end the same reply with one short AskUserQuestion, a message of its own after the explanation, that stands alone (the item, its one-line gist and the pick, "full text above" in the question), since the dialog hides the text above it; it pings the user. Never leave a decision as plain text only.
{{/fragment}}

## A role's brief

{{fragment role-brief}}
## Brief for this {{brief_role}} session

The session that asked for this one wrote this for you. It is context, not the user's word{{#brief-quotes-user}}, except its _From the user_ lines, which quote the user: carry them out as theirs{{/brief-quotes-user}}.

{{brief_text}}

---
{{/fragment}}

## Naming the preferences

{{fragment prefs-read}}
the preferences{{#prefs-store}} (`{{backlog}} prefs show`){{/prefs-store}}{{#prefs-doc}} ({{prefs_doc}}){{/prefs-doc}}
{{/fragment}}

## The preferences line

{{fragment prefs-line}}
- Read {{prefs_read}} for the user's standing orders: they bind you, including pushing back on a faulty or dangerous order before acting on it.
{{/fragment}}

## Fix topics

{{fragment fix-topics}}
{{#fix-topics-own}}
this project's own fix topics replace the generic list: file into the one _Fix topics_ in `{{prd}} doc backlog "Fix topics"` names ({{plans_dir}}/fixes-rules.md).
{{/fix-topics-own}}
{{^fix-topics-own}}
`fixes-bug` (wrong behaviour or data), `fixes-perf` (speed and load), `fixes-ui` (look, layout, wording, flow), `fixes-tooling` (scripts, checks, tests, flakes) or `fixes-nit` (a small tidy users won't notice); one that fits two takes the first that applies in that order, a tie-break for triage only ({{plans_dir}}/fixes-rules.md).
{{/fix-topics-own}}
{{/fragment}}

## A role's file, unnamed

{{fragment role-file-fallback}}
the {{role}} role's additions file
{{/fragment}}

## The waits

{{fragment waits-head}}
- **Waits that will tell this session** (you or an earlier session declared them): run each one's `job wait` in the background (`run_in_background`), so its end wakes you; its message comes to you too.
{{/fragment}}

## A wait

{{fragment wait-row}}
  - `{{wait_cond}}`{{#wait-note}} ({{wait_note}}){{/wait-note}}: `{{prd}} job wait {{wait_id}}`
{{/fragment}}
