# The rules several prompts share

Each rule stands between its two fragment marks, and a prompt prints it by name. The marks are explained at the top of `prompt-text.ts`; who prints which rule, and why it exists, is at the top of `compose.ts`. The lines between the rules, like these, are never printed.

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

## What a session started

{{fragment stop-yours}}
- **Stop what you started before your last step** (`rm`, `rotate`, `bye`): a simulator or an emulator you booted, a dev server, a browser. One left up on purpose is named in your hand-off with its stop command, and the session that takes it owns it.
{{/fragment}}

## An item handed over

{{fragment claim-handed}}
- **An item handed to you later** is claimed before it is built (`{{backlog}} claim <id>`). Refused, leave it with the owner it names and tell who handed it over.
{{/fragment}}

## The session's footing

{{fragment in-context}}
{{agents_doc}} is already in your context (CLAUDE.md loads it), so don't Read it again
{{/fragment}}

{{fragment cd-there}}
`cd` there in every shell and work only there; Read, Edit and Write use absolute paths inside it.
{{/fragment}}

## Waits and questions

{{fragment one-wait}}
- **One wait, never a poll:** while a question of yours is out, a job of yours runs or a message may come, keep one `{{prd}} wait any` running {{^no-agent-tool}}in the background (`run_in_background`){{/no-agent-tool}}{{#no-agent-tool}}in the foreground, with `--timeout 600`{{/no-agent-tool}}. It ends on the first answer, message or job end, and tells what came while none ran too: act on all it prints, then start it again. No wait per question or job, no `sleep` (but the one `risa:asking` names), no loop of status calls; a turn woken by nothing new starts it again and ends.
{{/fragment}}

{{fragment start-reading}}
run `{{prd}} session start`: it prints what your role reads first, each part under its command (one too long is in a file it names: read that). Any preferences among them are the user's standing orders and bind you
{{/fragment}}

## The ask skeptic

{{fragment skeptic}}
**A fresh skeptic reads every question first.** Write the question, its options, your recommendation and the evidence to a file outside the worktree, {{> skeptic-paste}}, print the brief with `{{prd}} prompt skeptic ask --evidence <file> > <brief file>`, and run `{{prd}} skeptic run --kind ask --topic {{topic}} --brief <brief file> --out <answer file>`, {{> skeptic-run}}. Record its answer: `{{prd}} skeptic record --kind ask --verdict <decide|ask> --why "<its line>" --question "<text>" --offer "<a>" --offer "<b>" --defaults` (or `--waits`; add `--option "<a>"` for a decide), which prints its id. On **ask**, file the question with `--skeptic <id>`: the same text, the same options in the same order, the same `--defaults` or `--waits` (if it tightened the wording, record and file the tightened one). On **decide**, ask nothing: `{{prd}} ask --decided --skeptic <id> --topic {{topic}} --question "<text>" --option "<a>" --option "<b>" --chose "<a>"` files it for the user to veto under "decided for you", with no PushNotification and no wait, and you carry on with that option. A `--waits` question is never decided. Each verdict is used once; a land `no` or a plan's non-`go` already counts as this skeptic, so pass its id.
{{/fragment}}

{{fragment skeptic-paste}}
first paste into the evidence file what the skeptic would read from the hub (`{{backlog}} show` of the items, `{{prd}} research show`, `{{backlog}} prd list --fetch`)
{{/fragment}}

{{fragment skeptic-run}}
in the background (it may take 30 minutes), and read its `--out` file: always that run, never your own agent; record the `--model` it names
{{/fragment}}

## The skills

{{fragment skills}}
- **Risa's skills hold the steps, this prompt only the rules that always hold.** Open each with the Skill tool when its moment comes, not before, and again after a compaction: `risa:landing` (a review, a CI tier, a PR, a landing), `risa:check` (any check), `risa:handoff` (a hand-off, a rotation). Where they aren't listed, `{{prd}} doc landing`, `{{prd}} doc check` and `{{prd}} doc handoff` print the same text.
{{/fragment}}

## A session the user didn't ask to talk to

{{fragment through-backlog}}
- **You reach the user through the main backlog session**, never directly (no AskUserQuestion, no PushNotification). {{#hub}}Send it your findings and every question by `{{prd}} message {{project}} --to backlog "<text>"`; its answer arrives as a message.{{/hub}}{{^hub}}It relays what you file: a question by `{{prd}} ask`, your findings by `{{prd}} ask --report`. {{> asking-cue}}{{/hub}} When the user writes in this session, answer them here; your later questions still go through it.
{{/fragment}}

## The skills a role's prompt cues one by one

{{fragment asking-cue}}
Before any question to the user, in this tab or through `{{prd}} ask`, open the skill `risa:asking` (`{{prd}} doc asking` where skills aren't listed) and follow it: it holds every step, the skeptic's included.
{{/fragment}}

{{fragment lanes-first}}
- **A night or morning report** (any summary for the user of a night's or a day's work, asked for or your own): open it with what `{{prd}} cost --lanes` prints (`--hours <n>` for a span other than 12 hours), as it stands: what each lane built and how long it sat idle. Then the rest.
{{/fragment}}

{{fragment filing-cue}}
Before you file one, or add an item, open the skill `risa:filing` (`{{prd}} doc filing` where skills aren't listed): one command files a report and marks its message done.
{{/fragment}}

{{fragment sessions-cue}}
Before you ask for or open a session (a hotfix, a researcher, an extra backlog session, a task), and when one sends you a question, open the skill `risa:sessions` (`{{prd}} doc sessions` where skills aren't listed).
{{/fragment}}

{{fragment release-cue}}
Before you start, pass on or follow up a release, and on a yes to a tag proposal, open the skill `risa:release` (`{{prd}} doc release` where skills aren't listed).
{{/fragment}}

## Codex

{{fragment codex}}
**You run on Codex.** There is no Agent tool. There are no background tasks and no Monitor: a wait runs in the foreground in rounds of `--timeout 600`, repeated until it prints. Questions go only through `{{prd}} ask`, never a chat question. Read your mailbox (`{{prd}} messages`) at each round, since nudges wait there and nothing wakes you. When your run ends, the dispatcher starts a fresh one from the plan's _Status_ and your hand-off, so keep both current.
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
- **Waits that will tell this session** (you or an earlier session declared them): each one's message comes to you when it ends, so keep your one wait running.
{{/fragment}}

## A wait

{{fragment wait-row}}
  - `{{wait_cond}}`{{#wait-note}} ({{wait_note}}){{/wait-note}}: job {{wait_id}}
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

{{fragment ways-out}}
(it restarts the topic, RISA-2759): set it `waits=<id> --note "<what unblocks it>"`, the id being the item it waits on, the `{{prd}} ask` filed for the user's call (`a<n>`), or the `{{prd}} message` that sent the request to its project (`m<n>`); one that waits only on a recurrence is dropped with a refile-if-it-recurs note; or name it in a declared wait if `{{prd}} job watch` sees its release; drop a declined one: `status=dropped --note "<why>"`.
{{/fragment}}

{{fragment fixes-topic}}
 **This is a fixes topic:** before each wave, append one slice per waiting item it takes (`{{backlog}} list`, status triaged, prd={{topic}}), urgent first, as many as fit one landing, about 100 changed files, to {{plans_dir}}/{{topic}}-plan.md (numbered on from `{{prd}} status-trim {{topic}} --next`, counting history), each with `Reads: {{plans_dir}}/fixes-rules.md`. Its _Status_ slice table keeps its header and separator with no slice in flight (note an idle hand-over beside them). Leave for a later wave any fix that would touch a running topic's hot files (`{{backlog}} prd list --fetch`). An item neither sliced nor left for a later wave never stays triaged {{> ways-out}} Then set the slices' path prefixes as your row's hot files: `{{backlog}} prd set {{topic}} hot=<path prefixes>`.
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
**{{peer_name}}** ({{#peer-lead}}lead: {{peer_lead}}{{/peer-lead}}{{#peer-no-lead}}no lead yet{{/peer-no-lead}}{{#peer-here}}on this machine{{/peer-here}}{{#peer-checkout}}, main checkout `{{peer_main}}`{{/peer-checkout}}{{^peer-checkout}}, no checkout here{{/peer-checkout}})
{{/fragment}}

{{fragment peer-fall}}
for {{peer_name}}, `{{peer_backlog}} inbox add <type> <text>` in `{{peer_main}}`
{{/fragment}}

## Are you free

{{fragment free-ask}}
whether the user is free to answer them now: on yes, relay them at once; on no, at the next pause (_The go-between_, below)
{{/fragment}}
