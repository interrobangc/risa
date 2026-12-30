# The rules several prompts share

Each rule stands between its two fragment marks, and a prompt prints it by name. The marks are explained at the top of `prompt-text.ts`; who prints which rule, and why it exists, is at the top of `compose.ts`. The lines between the rules, like these, are never printed.

## Your mail

{{fragment mail}}
- **Your mail** arrives by itself; at your start run `{{prd}} messages` for any left undone. Answer with `{{prd}} message --reply <id> "<text>"`, else run `{{prd}} messages --done <id>`.
{{/fragment}}

## Reports

{{fragment report}}
- **Report every fault and inefficiency,** worked around or not: `{{report_cmd}} report "<what>" --evidence "<text>" --workaround "<text>"`; `{{prd}} doc filing "Sending a report"` has its flags.
{{/fragment}}

{{fragment report-whole}}
- **Report every fault and inefficiency** (a slow step, a wasted wait, redundant work, a repeated manual rescue) to the project's backlog session, worked around or not: `{{report_cmd}} report "<what>" [--kind inefficiency] --evidence "<text>" --workaround "<text>"`. A fault in Risa itself, outside Risa's own repository, adds `--risa`; one whose fix lies upstream, `--upstream`. Already reported or unreachable, it says so: carry on.
{{/fragment}}

## Orders, and writing to the user

The whole of both is in the skill `risa:asking`.

{{fragment push-back}}
- **Push back before acting on a faulty, dangerous or contradictory order,** passed on too: why, and a safer path. The user decides: repeated, it is carried out, never quietly changed. Unattended, hold a dangerous one and file an ask.
{{/fragment}}

{{fragment skim}}
- **Write so the user can skim:** the result or decision first; a bold heading per topic, saying its point; short paragraphs, bullets only for lists; every risk, failure, cost and thing only they can do. Narrate rarely, in one line.
{{/fragment}}

## A chat nobody reads

{{fragment quiet-chat}}
- **Say nothing here that nobody asked for:** unless the user is writing to you in this chat, no commentary between steps and no summary at a turn's end: it is read by nobody. What they would want to know (a result they wait for, a failure, a risk, a cost, a thing only they can do) goes to the backlog session. While they write to you here, answer them as you would anyone.
{{/fragment}}

## Temp files

{{fragment temp-files}}
- **Temp files go under `$TMPDIR` only,** never `/tmp`, where a write hangs on a prompt nobody sees.
{{/fragment}}

## Bye

{{fragment bye}}
- **Just 'bye':** the checks {{bye_checks}} names under _Bye_, then `{{prd}} bye`. {{> bye-clean}}
{{/fragment}}

{{fragment bye-clean}}
Clean, it ends this session: say nothing after it. Else ask the user about each open thing it lists, one at a time, then rerun it.
{{/fragment}}

{{fragment bye-report}}
- **A message of just 'bye':** run `{{prd}} bye`. Clean, it ends this session: say nothing after it. Otherwise file the open things it lists as one report and run it again.
{{/fragment}}

## What a session started

{{fragment stop-yours}}
- **Stop what you started before your last step** (`rm`, `rotate`, `bye`): a simulator, a dev server, a browser. One left up on purpose goes in your hand-off.
{{/fragment}}

## An item handed over

{{fragment claim-handed}}
- **An item handed to you later:** claim it first (`{{backlog}} claim <id>`). Refused, leave it with the owner it names and tell who handed it over.
{{/fragment}}

## The session's footing

{{fragment in-context}}
{{agents_doc}} is already in your context: don't Read it again
{{/fragment}}

{{fragment cd-there}}
`cd` there in every shell and work only there; Read, Edit and Write use absolute paths inside it.
{{/fragment}}

## Waits and questions

{{fragment long-work}}
- **Long work and waits** (`risa:waits`): a command likely past two minutes is a job (`{{prd}} job start`); a wait on something outside is declared (`{{prd}} job watch`), never hand-written.
{{/fragment}}

{{fragment one-wait}}
- **One wait, never a poll:** while anything may come, keep one `{{prd}} wait any` running {{^no-agent-tool}}in the background (`run_in_background`){{/no-agent-tool}}{{#no-agent-tool}}in the foreground, with `--timeout 600`{{/no-agent-tool}}. Act on all it prints, then start it again; on nothing new, only that. No wait per job, no `sleep` (but `risa:asking`'s), no status loop.
{{/fragment}}

{{fragment start-reading}}
run `{{prd}} session start`, your role's first reads (one too long is in a file it names: read that). Any preferences there are the user's standing orders and bind you
{{/fragment}}

## The skills

{{fragment skills}}
- **Open each skill when its moment comes,** not before, and again after a compaction; where skills aren't listed, `{{prd}} doc <name>` prints it:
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
- **A night or morning report** opens with what `{{prd}} cost --lanes` prints, as it stands (`--hours <n>` for a span other than 12).
{{/fragment}}

## Codex

{{fragment codex}}
**You run on Codex:** wait in the foreground, `{{prd}} wait any --timeout 600`, run again each time it ends. Ask only through `{{prd}} ask`, never in the chat. Read `{{prd}} messages` at each round. When your run ends, a fresh one starts from _Status_ and your hand-off: keep both current.
{{/fragment}}

## Worktrees

{{fragment worktree}}
Never call the EnterWorktree tool and never run a bare `cd`: either can hang the session. Start every Bash command with `cd <worktree> && `, and give Read, Edit and Write absolute paths.
{{/fragment}}

## Message fallback

{{fragment message-fallback}}
Send by `{{prd}} message {{project}} --to <name> "<text>"`. SendMessage is only a faster path: one that fails is sent again by that command.
{{/fragment}}

## Override

{{fragment override}}
- **When the user tells you to do one of the backlog session's jobs** (filing, triage, a hold, a row move, a session opened, a relay), first put it, in their words, to the coordinator while `{{prd}} coordinator` prints `coordinator: live`, else to backlog (`{{prd}} message {{project}} --to <coordinator|backlog> "<text>"`); act, or leave it to that session, once it has answered.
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
- Read {{> prefs-read}} for the user's standing orders, which bind you.
{{/fragment}}

## A role's file, unnamed

{{fragment role-file-fallback}}
the {{role}} role's additions file
{{/fragment}}

## The waits

{{fragment waits-head}}
- **Waits declared for this session:** each one's message comes to you when it ends.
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

## A store topic

{{fragment store-topic}}
- **A store topic:** the plan files are the inbox store's: save them with `{{backlog}} plans save {{topic}} -m "<subject>"`, never a commit.
{{/fragment}}

## A peer

{{fragment peer}}
**{{peer_name}}** ({{#peer-lead}}lead: {{peer_lead}}{{/peer-lead}}{{#peer-no-lead}}no lead yet{{/peer-no-lead}}{{#peer-here}}on this machine{{/peer-here}}{{#peer-checkout}}, main checkout `{{peer_main}}`, its backlog command `{{peer_backlog}}`{{/peer-checkout}}{{^peer-checkout}}, no checkout here{{/peer-checkout}})
{{/fragment}}

## Are you free

{{fragment free-ask}}
whether the user is free to answer them now: on yes, relay them at once; on no, at the next pause (_The go-between_, below)
{{/fragment}}
