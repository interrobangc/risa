# The rules several prompts share

Each rule stands between its two fragment marks, and a prompt prints it by name. The marks are explained at the top of `prompt-text.ts`; who prints which rule, and why it exists, is in `shared.sh`. The lines between the rules, like these, are never printed.

## Your mail

{{fragment mail}}
- **Your mail:** a message arrives in this session by itself, idle or busy; at your start, run `{{prd}} messages` once for any left undone. Answer one with `{{prd}} message --reply <id> "<text>"` (it marks it done), else run `{{prd}} messages --done <id>`.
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
On `live` (the backlog session relays every question to the user), use no AskUserQuestion: {{> skeptic}} Each question the skeptic leaves to the user is its own `{{prd}} ask --topic {{topic}} --question "<text>" --option "<a>" --option "<b>" --skeptic <id> --recommend <a> --defaults` (or `--waits`, below), which prints its id; send the PushNotification only for the push line it prints, if it printed one.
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

## Unattended defaults

{{fragment default}}
**Every question with a recommendation says what silence means.** Pass `--defaults` on it: if no one answers within 30 minutes, the tool takes your recommendation, and `--wait` prints it like any answer, with a second line saying it was defaulted; carry on with it as with any answer. Pass `--waits` instead for the questions that never default: money (a paid service too), data loss or a change to existing data, a live deploy (staging or production), a destructive step (deleting unmerged work, a forced push), a new dependency ({{agents_doc}}: the user's approval), and compliance; those wait however long it takes. When unsure which, `--waits`. The tool, never you, puts the recommendation in place of an answer: never decide that silence means yes yourself. **State how blocking each question is** with `--blocks now|soon|no` (now: you stop until it is answered, the default; soon: a later step stops on it; no: you carry on either way). **When `--wait` exits 76** (the backlog session hasn't relayed it in time), send the PushNotification line it printed, then run `--wait <id>` again as it says.
{{/fragment}}

## The ask skeptic

{{fragment skeptic}}
**A fresh skeptic reads every question first.** Write the question, its options, your recommendation and the evidence to a file outside the worktree, {{^skeptic-run}}print the brief with `{{prd}} prompt skeptic ask --evidence <file>`, and give it to one fresh agent on Opus (`subagent_type: "risa-skeptic"`, `model: "opus"`){{/skeptic-run}}{{#skeptic-run}}{{> skeptic-paste}}, print the brief with `{{prd}} prompt skeptic ask --evidence <file> > <brief file>`, and {{> skeptic-run}}{{/skeptic-run}}. Record its answer: `{{prd}} skeptic record --kind ask --verdict <decide|ask> --why "<its line>" --question "<text>" --offer "<a>" --offer "<b>" --defaults` (or `--waits`; add `--option "<a>"` for a decide), which prints its id. On **ask**, file the question with `--skeptic <id>`: the same text, the same options in the same order, the same `--defaults` or `--waits` (if it tightened the wording, record and file the tightened one). On **decide**, ask nothing: `{{prd}} ask --decided --skeptic <id> --topic {{topic}} --question "<text>" --option "<a>" --option "<b>" --chose "<a>"` files it for the user to veto under "decided for you", with no PushNotification and no wait, and you carry on with that option. A `--waits` question is never decided. Each verdict is used once; a land `no` or a plan's non-`go` already counts as this skeptic, so pass its id.
{{/fragment}}

{{fragment skeptic-paste}}
first paste into the evidence file what the skeptic would read from the hub (`{{backlog}} show` of the items, `{{prd}} research show`, `{{backlog}} prd list --fetch`)
{{/fragment}}

{{fragment skeptic-run}}
run `{{prd}} skeptic run --brief <brief file> --out <answer file>` with `run_in_background` (it blocks until the skeptic ends) and read the `--out` file when it ends; its answer is the skeptic's
{{/fragment}}

## Codex's findings

{{fragment codex-triage}}
Triage each finding: verify it, then push a real one off to the backlog (`{{backlog}} add bug … --prd <topic> --status triaged --note …`, or a `note` on the item that already covers it; when `add` stops on a look-alike (exit 3), `note` the item it names if that covers the finding, or rerun with `--anyway` if it doesn't); only a critical, breaking one goes to a fix agent on {{prd_prefix}}{{topic}} now. Before declining a finding ("not a bug", "won't fix"), run a land skeptic on it {{^skeptic-run}}(`{{prd}} prompt skeptic land --evidence <file>`, on Opus, `subagent_type: "risa-skeptic"`, `model: "opus"`{{/skeptic-run}}{{#skeptic-run}}({{> skeptic-paste}}, print the brief with `{{prd}} prompt skeptic land --evidence <file> > <brief file>`, {{> skeptic-run}}{{/skeptic-run}}; record it with `--action "decline <thread>"`): quote a `go` in the reply; a `no` makes it a backlog item. Reply on every thread before resolving it: the backlog id with its title ("Tracked as {{id_prefix}}<n>: …"), the fixing commit, or why you decline. Then resolve each answered thread that is declined or current (`review --resolve <threadId>`; Codex doesn't resolve its own); an outdated one stops blocking once Codex's state on the head is clean. Push, then `review --again` until clean. After about three rounds, ask the user.
{{/fragment}}

## Codex

{{fragment codex}}
**You run on Codex.** There is no Agent tool: the plan, ask and code skeptics run through `{{prd}} skeptic run` (see its `--help`), never a subagent. There are no background tasks and no Monitor: a wait runs in the foreground in rounds of `--timeout 600`, repeated until it prints. Questions go only through `{{prd}} ask`, never a chat question. Read your mailbox (`{{prd}} messages`) at each round, since nudges wait there and nothing wakes you. When your run ends, the dispatcher starts a fresh one from the plan's _Status_ and your hand-off, so keep both current.
{{/fragment}}

## Worktrees

{{fragment worktree}}
Never call the EnterWorktree tool (headless it can hang, never returning) and never run a bare `cd` (it moves the session's own folder, which can hang it too): start every Bash command with `cd <worktree> && `, and give Read, Edit and Write absolute paths.
{{/fragment}}

## Message fallback

{{fragment message-fallback}}
A message to a project session goes by `{{prd}} message {{project}} --to <backlog|coordinator|session> "<text>"` (a reply: `{{prd}} message --reply <id> "<text>"`), which waits in its mailbox until that session reads it. SendMessage is only the faster path within one account, and one that fails, with any error (`session is not active` included), is never dropped: send the same text by that command. A SendMessage or ListAgents name for a project session is its Remote Control name, `<role> ({{project}})` (`coordinator ({{project}})`, `backlog ({{project}})`), never the bare role, which matches that role in every project on the account; a name that matches nothing goes by that command too.
{{/fragment}}

## Override

{{fragment override}}
- **When the user tells you to do one of the backlog session's jobs** (filing, triage, a hold, a row move, a session or hotfix opened, a relay), first talk it over with the backlog session or, while `{{prd}} coordinator` prints `coordinator: live`, the coordinator (`{{prd}} message {{project}} --to <backlog|coordinator> "<text>"`), quoting the user's words, so it can push back; act on it, or leave it to that session, only once it has answered.
{{/fragment}}

## The ask format

{{fragment ask-format}}
- **The ask format:** before each question to the user (AskUserQuestion, an ask, a question in your text), first explain it in full in text: the background, what was built or found, whether it is solved, each item in turn, what happens if it stops here, the risk, the trade-off and your pick. **The explanation is its own message, sent first:** a relayed card goes in it word for word, it lists the options in words, and it has no tool call in it. **The dialog hides the text above it:** when the explanation runs past about five lines, end the reply there and ask in words, the options numbered in the text; the user answers in words. Otherwise end the same reply with one short AskUserQuestion, a message of its own after the explanation, that stands alone (the item, its one-line gist and the pick), since it pings the user. Never leave a decision unasked.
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

{{fragment prefs-start}}
- **Read the preferences before your first reply to the user:** their standing orders and how they want to be spoken to{{#prefs-store}} (`{{backlog}} prefs show` prints them){{/prefs-store}}{{^prefs-store}}{{#prefs-doc}} ({{prefs_doc}}){{/prefs-doc}}{{/prefs-store}}; they bind you.
{{/fragment}}

{{fragment prefs-line}}
- Read {{> prefs-read}} for the user's standing orders: they bind you, including pushing back on a faulty or dangerous order before acting on it.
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

## An inbox project

{{fragment inbox-project}}
- `{{inbox_project}}`{{#other-name}} (the {{other_name}} project){{/other-name}}{{#checkout}}, its checkout on this machine at {{checkout_path}}{{/checkout}}{{^checkout}}, no checkout on this machine{{/checkout}}
{{/fragment}}

## The topic's PRD

{{fragment prd-read}}
{{plans_dir}}/{{topic}}-prd.md and 
{{/fragment}}

{{fragment no-prd}}
 (there's no {{plans_dir}}/{{topic}}-prd.md: the plan is the whole spec)
{{/fragment}}

## The slice's plan and PRD

{{fragment plan-and-prd}}
{{plans_dir}}/{{topic}}-plan.md{{#has-prd}} and {{plans_dir}}/{{topic}}-prd.md{{/has-prd}}
{{/fragment}}

## A fixes topic

{{fragment fixes-topic}}
 **This is a fixes topic:** before each wave, append one slice per waiting item (`{{backlog}} list`, status triaged, prd={{topic}}) to {{plans_dir}}/{{topic}}-plan.md (numbered on from `{{prd}} status-trim {{topic}} --next`, counting history), each with `Reads: {{plans_dir}}/fixes-rules.md`. Its _Status_ slice table keeps its header and separator with no slice in flight (note an idle hand-over beside them). Leave for a later wave any fix that would touch a running topic's hot files (`{{backlog}} prd list --fetch`). Any other item left unsliced never stays triaged (it restarts the topic, RISA-2759): set it `waits=<id> --note "<what unblocks it>"`, the id being the item it waits on, the `{{prd}} ask` filed for the user's call (`a<n>`), or the `{{prd}} message` that sent the request to its project (`m<n>`); one that waits only on a recurrence is dropped with a refile-if-it-recurs note; or name it in a declared wait if `{{prd}} job watch` sees its release; drop a declined one: `status=dropped --note "<why>"`. Then set the slices' path prefixes as your row's hot files: `{{backlog}} prd set {{topic}} hot=<path prefixes>`.
{{/fragment}}

## A store topic

{{fragment store-topic}}
- **This is a store topic:** {{plans_dir}}/{{topic}}-prd.md, {{plans_dir}}/{{topic}}-plan.md and {{plans_dir}}/{{topic}}-history.md in this worktree are the inbox store's copies, excluded from git. Wherever this prompt says to commit them (_Status_, `status-trim`'s files, appended slices, "both files"), run `{{backlog}} plans save {{topic}} -m "<subject>"` instead; {{#store-planner}}this checkout is detached at {{trunk}}, with no branch: make one (`git switch -c {{plan_prefix}}{{topic}}`) only to change area docs, and `land {{plan_prefix}}{{topic}}` (below) finishes the plan.{{/store-planner}}{{^store-planner}}`land` of a plan branch with nothing committed lands nothing.{{/store-planner}}
{{/fragment}}

## A slice's agent

{{fragment to-slice}}
SendMessage to a subagent; a headless slice: `{{prd}} message {{project}} --to slice-{{topic}}-<n> "<text>"`, and when its session has ended, as a headless one does after its hand-off, then `{{prd}} slice {{topic}} <n> --restart`, which reads its mailbox first
{{/fragment}}

{{fragment continue-wait}}
When `{{prd}} prompt slice {{topic}} <n> --continue` says it waits for a slice slot, run it again with `run_in_background` and spawn from its output once its notification comes.
{{/fragment}}

## Taking over

{{fragment start-resumed}}
Start by reconciling _Status_ with git (above), then summarise it and the backlog items for "{{topic}}", and carry on: respawn the in-flight slices, merge what's handed off, then start the next ready wave.
{{/fragment}}

## A peer

{{fragment peer}}
**{{peer_name}}** ({{#peer-home}}home: {{peer_home}}{{/peer-home}}{{#peer-no-home}}no home yet{{/peer-no-home}}{{#peer-here}}home: this machine{{/peer-here}}{{#peer-checkout}}, main checkout `{{peer_main}}`{{/peer-checkout}}{{^peer-checkout}}, no checkout here{{/peer-checkout}})
{{/fragment}}

{{fragment peer-fall}}
for {{peer_name}}, `{{peer_backlog}} inbox add <type> <text>` in `{{peer_main}}`
{{/fragment}}

## Are you free

{{fragment free-ask}}
whether the user is free to answer them now: on yes, relay them at once; on no, at the next pause (_The go-between_, below)
{{/fragment}}
