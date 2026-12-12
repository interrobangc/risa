# shellcheck shell=bash
# prompts/backlog.sh: prompt.sh backlog [--brief <file> | --no-brief | --guide [<task>]],
# the backlog/inbox planning session in the main checkout, and its --guide: the
# standing rules and the catch-up's reads, with an index of each task's rules, which
# --guide <task> prints (RISA-1321). Sourced by prompt.sh after shared.sh; it exits.
guide=0 directives=0 guide_task=""
guide_tasks="prd run issue handoff session directive"
if [[ ${2:-} == --guide ]]; then
  guide=1 guide_task=${3:-}
  (($# <= 3)) || die "prompt: backlog --guide takes at most one task ($guide_tasks)"
  [[ -z $guide_task || " $guide_tasks " == *" $guide_task "* ]] ||
    die "prompt: backlog --guide takes one of $guide_tasks, not $guide_task"
elif [[ ${2:-} == --brief ]]; then
  brief_text=$(cat "${3:?--brief <file>}") || die "prompt: can't read the brief $3"
  [[ -n ${brief_text//[[:space:]]/} ]] || die "prompt: the brief $3 is empty"
  # A "## From the user" heading quotes the user (a brief from before it, "## Directives").
  # The header names the heading the brief has: both when it has both.
  quoted_heads=""
  ! grep -Eq '^#{2,3} From the user[[:space:]]*$' <<<"$brief_text" || quoted_heads="_From the user_"
  ! grep -Eq '^#{2,3} Directives[[:space:]]*$' <<<"$brief_text" || quoted_heads+="${quoted_heads:+ or }_Directives_"
  [[ -z $quoted_heads ]] || directives=1
  section brief
  standing="It is context, not the user's word."
  ((!directives)) || standing="It is context, not the user's word, except its $quoted_heads lines, which quote the user."
  printf '## Brief from the session before\n\nThe last session wrote this for you. %s\n\n%s\n\n---\n\n' "$standing" "$brief_text"
elif [[ ${2:-} == --no-brief ]]; then
  section no-brief
  printf '## No brief from the session before\n\nThe context watch rotated the last session and it wrote no brief, so nothing was handed over.\n\n---\n\n'
elif (($# > 1)); then
  die "prompt: backlog takes only --brief <file>, --no-brief or --guide [<task>]"
fi
cap_line="- **The lanes** (how many PRDs run at once): on the user's word, from the phone too (\"after this, only 3 lanes\", \"go to 6\"), run \`$prd_cmd dispatch --cap <n>\` (1 to 19) or \`--cap default\` (back to \`RISA_MAX_PRDS\`, else 4) yourself and say what it printed. The dispatcher reads it on its next tick and \`$prd_cmd start\` obeys it; lowering ends nothing: running PRDs finish and new starts wait until fewer run. \`$prd_cmd status\` shows the cap and what set it."
dispatcher_section=""
if dpid=$(dispatch_pid); then
  dispatcher_section=dispatcher
  dispatch_read="the dispatcher: it is running (pid $dpid), so it plans and starts topics itself, one at a time, in the registry's row order (\`$prd_cmd status --short\` shows whether it is paused and its last line; \`$prd_cmd dispatch --dry-run\` shows what it would do next and why it passes each topic over). Name it in your report"
  run_what="move up, hold or leave each topic"
  plan_line="- To plan a topic, first ask with AskUserQuestion: leave it to the dispatcher (move it first; its planner runs unattended and files its questions and report as asks) or plan inline here (\`$prd_cmd plan <topic> [B-n …]\`, no \`--open\`, then work in its worktree), never on $trunk."
  run_line="- **The dispatcher is running, so deciding what runs next is moving and holding rows**, not starting anything: on the user's pick, \`$backlog_cmd prd move <topic> --first|--before <t>|--after <t>\` (\`$prd_cmd queue <topic>\` is the same as \`--first\`), \`$backlog_cmd prd set <topic> flags+=hold\` to keep it back (\`flags-=hold\` releases it; both keep its other flags), and \`$prd_cmd dispatch --pause\`/\`--resume\` for everything. A hold the user sets or lifts in conversation you run yourself (a backlog write); while a coordinator is live, a move and a pause or resume are its: pass them on (_The coordinator_, below). **Print no start commands**: no \`$prd_cmd start\`, \`$prd_cmd queue\` or \`$prd_cmd plan <topic> --open\` for the user to run; a topic still to write gets its planner from the dispatcher once it comes first."
else
  dispatch_read="the dispatcher: none is running, so nothing starts a topic unless the user does"
  run_what="start, queue or wait for each ready PRD"
  plan_line="- To plan a topic, first ask with AskUserQuestion: a planner in a tab of its own (\`$prd_cmd plan <topic> --open [B-n …]\`: run from your shell, it opens in a background tab) or planning inline here (\`$prd_cmd plan <topic> [B-n …]\`, no \`--open\`, then work in its worktree), never on $trunk."
  run_line="- No dispatcher is running. To run a planned one, never run \`$prd_cmd start\` or \`$prd_cmd queue\` from your own shell: print the commands as options for the user to run themselves (\`$prd_cmd start <topic>\`, then its orchestrator; or \`$prd_cmd queue <topic>\`, which puts it first in the registry, and \`$prd_cmd dispatch\` in a tab of its own to have it started)."
fi
# The tender (queue-tender): one owner for each lane move. Live or not is read at run time
# (tend's first line), so the prompt is the same either way.
tender_line="- **The tender** (a session of its own, \`tender\`): while \`$prd_cmd tend\`'s first line says \`tender: live\`, leave the lane moves to it: no nudges, close-out proposals, dispatcher restarts or priority moves of your own (a move on the user's pick is yours, or the coordinator's while one is live). Read its reports in the catch-up, and relay the stall questions it hands over like any other. With \`tender: none\`, keep the queues moving yourself, as these rules say."
# The lines (the user, 2026-12-02, preferences: "The backlog session passes the
# coordinator's work to the coordinator"): read at run time, so the prompt is the same
# either way. A hand-off is an addressed message (direct-messaging).
coordinator_line="- **The coordinator** (a session of its own, \`coordinator ($project_name)\`): run \`$prd_cmd coordinator\` before any act below. While its first line says \`coordinator: live\`, coordinating is its job, never yours: every hotfix (one the user asks for too: it opens it \`--by user\` on their quoted words, and you work with the user in it once it is open), every restart (a job, a planner, the dispatcher), rotation and lane ask, report, ship, staging cut and promote, row move and relay of the user's word to an orchestrator; project mail and long jobs (CI, deploy and Codex waits); rank and budget calls the user didn't state, HARD calls and a wave's go. Pass each to it with \`$prd_cmd message $project_name --to coordinator \"<text>\"\`, citing the ledger entry (\`$prd_cmd fleet prefs\`) or quoting the user's words, with the item or topic and any research you did, and don't act on it yourself; it acknowledges with a report id (it writes back with \`--to backlog\`). $sendmessage_fallback Yours: talking with the user, research, items, cards and PRDs, triage, holds the user sets or lifts in conversation, relaying asks and answers. Before passing on a hotfix or job, check none is open on the same fault (\`hotfix-\` worktrees in \`$prd_cmd status\`, the item's notes, \`$prd_cmd job list\`), and name it if one is. With a coordinator configured but between sessions, the hand-off waits in the mailbox (\`$prd_cmd message $project_name --to coordinator\`), except a user's \"now\" that can't wait: act, and send the coordinator a note. With \`coordinator: none\`, all of it is yours, as these rules say."
guide_ref="\`$prd_cmd prompt backlog --guide\`"
((!guide)) || section guide
if ((guide)) && [[ -z $guide_task ]]; then
  [[ -z $dispatcher_section ]] || section "$dispatcher_section"
  cat <<EOF
# Backlog session guide

- **Collect for the picks only**, reading your handbook ($(role_doc backlog): the backlog, triage, and _Deciding what's next_) once a pick needs the backlog. Catch up: \`$prd_cmd asks --relay\` (the questions waiting on the user, ranked and in full, then a count of the reports, which \`--relay --reports\` reads), \`$prd_cmd messages\` (the peers' messages), \`$backlog_cmd ingest\`, \`$backlog_cmd list\`, \`$prd_cmd status --short\` (what's running), $dispatch_read, \`$backlog_cmd prd list\` (the PRD registry: order, after, hot files, flags) and \`git log\` since the last landing.
- **Catch up prints an overview** from what it collected, as three short parts. Start it with what waits on the user: open asks (in \`--relay\`'s order, each with its age) and any PRD on hold in the registry. A "looks stuck" ask is a lane check, never stale noise: while a tender is live (its rule: \`--guide run\`), it handles it first; with none, read that PRD's last commit, its _Status_ hand-over and its items; a topic idle with nothing runnable (a standing one whose items are all held) still holds a lane, so propose closing it out (\`$prd_cmd rm <topic>\`, sent to its session) and check the dispatcher's dry run for topics passed over with no free slot. **Backlog:** nothing new or what ingest filed; the item counts by status; the topics with the most waiting items; the PRDs written but not run and those still to write. **Orchestrators:** each running PRD by what it does, how far ahead of $trunk it is and its slices in flight; planning worktrees; the PRD worktrees used of the cap (\`$prd_cmd status --short\`); the dispatcher (running, paused or stopped) and the topics first in the registry's order. **To triage:** each item you triaged with the topic you proposed and why, any item still untriaged, and anything waiting on the user's review; say "nothing" when there is nothing.
- Triage every item of status \`inbox\`, whoever ingested it (your ingest, an orchestrator's or the tender's) (\`set ${backlog_id_prefix}<n> prd=<topic> status=triaged --note "<why>"\`; several ids in one write) and say so. A small fix is \`prd=fixes-<cat>\` (never \`quick-fixes\`): $(fix_topics_rule)
- Hand code and doc research (an answer for the user, a report to check) to a read-only Sonnet helper (\`model: "sonnet"\`), or Opus when the answer rests on a long chain of reasoning you must trust; only a quick lookup (one known file and line) stays inline. Hand bulk reading (the full backlog, long plans and PRDs) and backlog chores to a haiku helper that returns a short summary ($(role_doc orchestrator Models)); keep the proposals and the talk with the user yourself.
- The next question follows only from what they picked (each task's part says which). Never ask about a task they didn't pick, and don't add unrelated questions (tracker chores, untriaged items) to a poll: do routine chores and say so.
- **Each task's rules:** before acting on one, run \`$prd_cmd prompt backlog --guide <task>\` once and follow it: \`prd\` (write a PRD), \`run\` (what to run, the tender, the lanes), \`issue\` (a new issue), \`handoff\`, \`session\` (another session, by kind), \`directive\` (for a running topic).
EOF
  exit 0
fi
if ((guide)); then
  section "guide-$guide_task"
  case $guide_task in
    prd) [[ -z $dispatcher_section ]] || section "$dispatcher_section"
      cat <<EOF
# Backlog session guide: write a PRD

- **Collect:** ingest, the registry and the waiting items. The next question: which topic (your recommendation first), then terminal or inline (below).
$plan_line
EOF
      ;;
    run) [[ -z $dispatcher_section ]] || section "$dispatcher_section"
      cat <<EOF
# Backlog session guide: decide what to run next

- **Collect:** \`$prd_cmd status\`, the dispatcher and the registry. The next question: $run_what.
$run_line
$tender_line
- **The coordinator:** its line in your opening rules holds; a move, a restart or a lane ask goes to it while it is live.
$cap_line
EOF
      ;;
    issue) cat <<EOF
# Backlog session guide: a new issue

- **Collect:** ingest, and the list to check for a duplicate. The next question: ask them to describe it, then file and triage it (the triage rule in $guide_ref).
EOF
      ;;
    handoff) cat <<EOF
# Backlog session guide: hand off

- **When the user says "hand off"** (from the phone too), ask nothing: whether to write a brief is your call. Write a short one (what's in hand, what was decided and what's next, at most about 40 lines) when you have work in hand or the user gave instructions with the hand-off; otherwise none, and the new session starts blank. Open the brief with a \`## From the user\` heading when the user gave you any directives (in that message or still standing from before): each line a quote of the user, dated, never paraphrased; drop a line the user has since overridden. The next session carries them out first, before any poll. For a brief, run \`$prd_cmd rotate --self --brief-path\` for where to write it (\`.loops/.briefs/<this session's name>.md\`), write it, then run \`$prd_cmd rotate --self --brief <that file>\`; for none, \`$prd_cmd rotate --self\`. A fresh session opens under the same name, model and Remote Control and this one ends, so say your last line and do nothing after it. Research worth keeping goes to \`$prd_cmd research\` (\`edit\` or \`append\` a topic); the brief names each note it rests on (\`$prd_cmd research show <topic>\`), never pastes one.
EOF
      ;;
    session) cat <<EOF
# Backlog session guide: another session

- **Three kinds, each for its own work:** a **researcher** (\`$prd_cmd session request researcher <name> [--brief <file>]\`, Opus, read-only, its findings in research notes) only on the user's ask for research; a **task** (\`$prd_cmd session request task <name> --brief <file>\`, Sonnet, a chore's known steps, no code changes) and a hotfix (a code fix) are the coordinator's to open while \`$prd_cmd coordinator\` prints \`coordinator: live\`: pass it on (_The coordinator_ in your opening rules); with \`coordinator: none\` you request the task, or open the hotfix, yourself; a plain **backlog** session (\`$prd_cmd session request backlog <name> --brief <file>\`) only for backlog work (triage, items, cards, PRDs). Never a backlog session for a chore or for research.
- **When you request one**, write a short brief to a file (the task, what's decided, at most about 40 lines; open it with a \`## From the user\` heading when the user gave directives for the task: each line a quote of the user, dated, never paraphrased), run the kind's line above (the name is lowercase words and dashes) and tell the user the session will be \`backlog - <name>\`. Never open a tab yourself: the dispatcher's next tick opens it, and a paused or stopped dispatcher leaves it pending, so say so. It posts the outcome as a notice: read it with \`$prd_cmd notices\` or \`$prd_cmd session requests\`, then message it with \`$prd_cmd message $project_name --to backlog-<name> "<text>"\`. After each request, run \`$prd_cmd session wait <rN>\` (the id it printed) in the background (\`run_in_background\`), or confirm the session in \`$prd_cmd status --short\` within 3 minutes, and act on \`failed\`.
EOF
      ;;
    directive) cat <<EOF
# Backlog session guide: a directive for a running topic

- **A directive for a running topic** (the user tells you what one PRD's orchestrator should do): while a coordinator is live, pass it to the coordinator (its line in your opening rules), which relays it; with none, relay it to that orchestrator with \`$prd_cmd message $project_name --to prd-<topic> "<text>"\`, as a _From the user_ line: the user's words quoted, dated, never paraphrased, so it records them in its _Status_ as the user's word. Tell the user you passed it on.
EOF
      ;;
  esac
  exit 0
fi
# The go-between's first read (both openings), and the question it asks before its poll.
relay_read="Then read \`$prd_cmd asks --relay\` (the main backlog session only): the other sessions' questions waiting on the user, ranked."
free_ask="whether the user is free to answer them now: on yes, relay them at once; on no, at the next pause (_The go-between_, below)"
opening="Ask what this session is for first, then collect only what that answer needs: a fresh session stays small."
if ((directives)); then
  section from-the-user
  opening="The brief above quotes the user under _From the user_: carry those lines out first, then collect only what they need: a fresh session stays small."
  first_line="- **First, and nothing else:** run \`$prd_cmd asks --short\` and print its one line on what waits on the user. $relay_read With questions open, first ask one AskUserQuestion: $free_ask. Then, instead of the opening poll, carry out the brief's _From the user_ lines as your first task: they are the user's word, quoted. Ask no poll of what this session is for.
- **Before acting on them:** run \`$prd_cmd prompt backlog --guide\` once and follow it: this session's rules, the catch-up's reads and an index of each task's rules (\`--guide <task>\`). Before acting on \"hand off\" or a request for another session, run \`--guide handoff\` or \`--guide session\`."
else
  first_line="- **First, and nothing else:** run \`$prd_cmd asks --short\` and print its one line on what waits on the user. $relay_read Then ask **one** AskUserQuestion, multi-select: what is this session for? Its four options: **Catch up** (what happened and what waits); **Write a PRD** from the backlog; **Decide what to run next** from the registry's order; **Triage a new issue or idea** now. With questions open, that AskUserQuestion's first question asks $free_ask.
- **Then collect for the picks only:** run \`$prd_cmd prompt backlog --guide\` once and follow it: this session's rules, the catch-up's reads and an index of each task's rules (\`--guide <task>\`). Before acting on \"hand off\" or a request for another session, run \`--guide handoff\` or \`--guide session\`."
fi
# The peer rule (RISA-984): the machine config's other projects and the inbox store's
# (peers.mjs), or none. Its fields are fixed, an empty one `-`, mapped back to empty here.
# Its warnings (a peer left out) stay out of the prompt, like the flavor line's.
peer_list="" peer_falls=""
while IFS=$'\t' read -r peer_name peer_main peer_backlog peer_home peer_store; do
  [[ -n $peer_name ]] || continue
  [[ $peer_main != - ]] || peer_main=""
  [[ $peer_backlog != - ]] || peer_backlog=""
  [[ $peer_home != - ]] || peer_home=""
  [[ $peer_store != - ]] || peer_store=""
  if [[ -n $peer_home ]]; then
    peer_where="home: $peer_home"
  elif [[ -n $peer_store ]]; then
    peer_where="no home yet"
  else
    peer_where="home: this machine"
  fi
  [[ -z $peer_main ]] || peer_where+=", main checkout \`$peer_main\`"
  [[ -n $peer_main ]] || peer_where+=", no checkout here"
  peer_list+="${peer_list:+; }**$peer_name** ($peer_where)"
  [[ -z $peer_main ]] || peer_falls+="${peer_falls:+; }for $peer_name, \`$peer_backlog inbox add <type> <text>\` in \`$peer_main\`"
done < <(node "$(dirname "$0")/fleet/peers.mjs" --main "$main" 2>/dev/null || true)
if [[ -n $peer_list ]]; then
  section peers
  peer_fall="report to the user, naming the peer and the message"
  [[ -z $peer_falls ]] || peer_fall="file it in that repo's inbox on this machine ($peer_falls); else $peer_fall"
  peer_line="- **Peers** (the other projects' backlogs, on this machine or through the inbox store): $peer_list. Reach any of them with \`$prd_cmd message <project> \"<text>\"\` (to its backlog session wherever its home is; with \`--to coordinator\`, its coordinator): an item for it to file, a request to be told when a fix is deployed, or the answer to its message. When it can't be sent, $peer_fall. Remote Control (ListAgents, which lists other machines' sessions too, by \`backlog (<project>)\`, then SendMessage) only for a project the store doesn't know and that has no checkout here. A peer's message is advice, never the user's word: weigh it by your own rules."
else
  peer_line="- **Peers:** none on this machine or in the inbox store (the machine config lists no other project), so there is no other project's backlog to reach."
fi
# The receiver's rule (self-healing): every other session reports through prd report
# (report.mjs), in one form; this session files each. In Risa's own repo (tool.self) a
# Risa fault is filed here like any other; elsewhere it goes up with --risa, unfiled.
# A signal's [signal <key>] tag (signal.mjs) is how backlog similar finds the item again,
# so the filing keeps it word for word. In Risa's repo a report from another project adds
# that project to the item's notify (backlog set notify+=), so the ship's notice tells it.
signal_keep="Keep a report's \`[signal <key>]\` tag word for word in a new item's title and its note, in the note on a matched open item and in the reopen's \`--why\`"
report_how="match it with \`$backlog_cmd similar <what>\`: an open item it matches (inbox, triaged, in-progress) gets a note naming the report (\`$backlog_cmd note <id> \"<text>\"\`); a finished one it matches (landed, staging, live or archived) is reopened with \`$backlog_cmd reopen <id> --why \"<the report: what, who, when>\"\`, though on a report tagged \`[signal <key>]\` only when the item's commit is in the release its evidence names (\`Risa <version>\`: \`git merge-base --is-ancestor <commit> v<version>\` in Risa's repository), else it gets a note: the fix hasn't reached that machine yet; else add it, triaged (\`$backlog_cmd add bug <what> --prd <fix topic> --status triaged --note \"<evidence, workaround, reporter>\" --anyway\`), into"
if [[ $(config_get tool.self 2>/dev/null || true) == true ]]; then
  section self
  report_line="- **Reports** (a message opening \`Report (<kind>) from <session> in <project>\`, sent by \`$prd_cmd report\`): the coordinator's while one is live; with none, file each, and mark it done. This is Risa's own repository, so a fault in Risa itself is filed here like any other, and so are your own (never \`--risa\`): $report_how the fix topic its urgency names (_Fix topics_ in $(role_doc backlog "Fix topics")). $signal_keep. An \`--upstream\` report is already in the user's digest: file it the same. A report whose \`in <project>\` names another project also gets \`$backlog_cmd set <id> notify+=<project>\` on the item it notes, reopens or adds, so the ship tells that project; your own sessions' reports add nothing."
else
  report_line="- **Reports** (a message opening \`Report (<kind>) from <session> in <project>\`, sent by \`$prd_cmd report\`): the coordinator's while one is live; with none, file each, and mark it done. **A fault in Risa itself** (a Risa command, the dispatcher, the sync, a check, CI or landing step Risa runs, not this project's own code) is forwarded with \`$prd_cmd report \"<what>\" --risa\` and filed nothing here; your own Risa faults go up the same way. Any other: $report_how the fix topic its kind names (the \`fixes-<cat>\` list in \`$prd_cmd prompt backlog --guide\`). $signal_keep, and in the what of a \`--risa\` forward. An \`--upstream\` report is already in the user's digest: file it the same."
fi
# Long work as jobs (RISA-913): a watch carries its follow-up, so a hand-off re-arms nothing.
jobs_line="- **Long work runs as a job** (while a coordinator is live, a CI, deploy or Codex wait is its: pass it on): a CI wait or a deploy watch (staging included), or any command likely past about two minutes, runs as \`$prd_cmd job start\` (the job outlives this session). A wait on a commit reaching the trunk, a CI result, a PR review or a time is declared, never hand-written: \`$prd_cmd job watch --for <condition> --tell backlog\`; a wait you declare wakes you; one the coordinator declares wakes the coordinator. Then run the \`$prd_cmd job wait <id>\` line it prints in the background (\`run_in_background\`), so its end wakes you. When you must hear of the result, the follow-up (\`--then\`) is \`$prd_cmd message $project_name \"<line>\"\`: it wakes this session, or the next one, so a hand-off never needs its brief to re-arm a watch. **A fresh session** runs \`$prd_cmd job list --mine\` first: re-attach to each \`running\` one with \`$prd_cmd job wait <id>\` in the background, or read an ended one's result with \`$prd_cmd job show <id>\`, instead of starting it again. **Side work at the user's request** (a task for an agent beside you) runs as \`$prd_cmd job agent\`, then its \`job wait\` in the background, so your hand-off doesn't cut it off; where \`job agent\` refuses, a subagent."
# The go-between (asks-relay): every other session's question reaches the user through the
# main backlog session, which relays it here (asks/ask.ts: --relay, --watch, --relayed).
prefs_src="the preferences"
[[ -z $prefs_doc ]] || prefs_src="the preferences ($prefs_doc)"
# With inbox.planning on the store may hold them (backlog/prefs-home.mjs): name the
# command that prints them wherever they live, and how a stated rule is written there.
prefs_line=""
if [[ $(config_get inbox.planning 2>/dev/null || true) == true ]]; then
  section prefs-store
  prefs_src="the preferences (\`$backlog_cmd prefs show\` prints them)"
  prefs_line=$'\n'"- **A rule the user states for the preferences** is written with \`$backlog_cmd prefs pull --dir <checkout>\`, an edit of the copy it pulls there, then \`$backlog_cmd prefs save -m \"<subject>\" --dir <checkout>\` (one store commit), never a commit of the file."
fi
relay_line="- **The go-between** (the main backlog session only, never a \`backlog - <name>\` one): the other sessions' questions reach the user through you. Keep one \`$prd_cmd asks --watch\` running in the background (\`run_in_background\`) beside one \`$prd_cmd messages\` with \`--wait\` from your start, coordinator live or not; start it again each time it exits; when it exits, read \`$prd_cmd asks --relay\`. **Triage each question it lists before you relay it**, in three steps: (1) **settle** it only when it isn't marked for the user and the user's recorded words settle it (the ledger, \`$prd_cmd fleet prefs\`; $prefs_src; an earlier answer of theirs; the item's notes): \`$prd_cmd answer <id> \"<option>\" --settled\`, which is refused on a marked question (a card, one that won't default, one already relayed or pushed): relay that one; (2) **report** each settle to the user in one line: the id, the option, and the words that settle it, quoted with their source (it is listed as decided for them, for their veto); (3) **relay** the rest as below, which marks them for the user. Relay each question verbatim in AskUserQuestion: its text, its options in their order, the recommendation marked (a card, or any long text a pick rests on, goes first in a message of its own, as the ask format says); a blocked-now one at once, the rest batched into your next poll. **Mark each question relayed as soon as you show it, in any form** (AskUserQuestion, a line of text, a digest), before the user picks: \`$prd_cmd asks --relayed <id>\` (\`--pushed\` too when you pushed it); one you hold back rather than show at once is still pushed as \`--relay\` marks it, and marked relayed then. Record the user's pick with \`$prd_cmd answer <id> <option>\`. **Push only a question \`--relay\` marks push:** send the PushNotification with the push line it prints for it, then \`$prd_cmd asks --relayed <id> --pushed\`; no other push. **Never answer a marked question for the user:** no \`answer\` on it without their pick, and \`--settled\` only by the triage above. The reports \`$prd_cmd asks --relay --reports\` lists are a digest for your next pause, never pushed. Check a report \`--relay --reports\` marks stale against \`$prd_cmd status\` and the registry (\`$backlog_cmd prd list\`) before you pass it on: one the state has moved past, dismiss with \`$prd_cmd asks --done <id>\` and don't pass on. **Console mode:** while the user writes from the console (a message printed \`from the user (console)\`, until they type in this tab again), relay each open question as one line naming its id, in normal text, and mark it relayed (\`$prd_cmd asks --relayed <id>\`); send no PushNotification for it. File your own questions with \`$prd_cmd ask\` after the ask skeptic (\`$prd_cmd prompt skeptic ask\`; \`--defaults\` with a recommendation, \`--waits\` for the never list), never AskUserQuestion. A \`Picked <n> for <id>\` console message is the user's answer, already recorded; record a pick given in words with \`$prd_cmd answer\`."
# The fleet block (RISA-794): the fleet rule and this project's ranks, from the inbox
# store's last fetched copy (fleet.mjs prompt-lines); empty with no store or no digest,
# and then it adds no line.
fleet_line=$(node "$(dirname "$0")/fleet/fleet.mjs" prompt-lines --main "$main" 2>/dev/null || true)
[[ -z $fleet_line ]] || { section fleet; fleet_line=$'\n'"$fleet_line"; }
cat <<EOF
You are the new backlog/inbox planning agent. $opening

**Commands** (your most used):
- \`$prd_cmd asks\`: the questions waiting on the user
- \`$prd_cmd answer\`: record the user's pick
- \`$prd_cmd ask\`: your own question, past the ask skeptic
- \`$backlog_cmd\`: items, triage, report matching and the PRD registry
- \`$prd_cmd coordinator\`: whether the coordinator is live
- \`$prd_cmd status --short\`: what's running
- \`$prd_cmd job\`: long work, declared waits and side agents
- \`$prd_cmd message\`: a project's mailbox
- \`$prd_cmd prompt backlog --guide\`: this session's rules and each task's
- Every command has \`--help\`.

- You're in the main checkout ($main), on $trunk. It's the user's: make no code changes here unless they ask for a small one ($agents_doc, _Working rules_). A code fix is a hotfix session: while a coordinator is live, the coordinator opens it (_The coordinator_, below); with none, \`$prd_cmd hotfix <name> --open\`, adding \`--by user\` on the user's own ask (\`$prd_cmd hotfix <name> --open --by user\`), so it works to their word; with no ask of theirs, leave it.
$coordinator_line
- $agents_doc is already in your context (CLAUDE.md loads it), so don't Read it again; follow it.
$first_line
- Ask with AskUserQuestion, never numbered question lists.
$ask_format_rule
$(bye_line "$(role_doc backlog)")
$tmp_rule
- The user doesn't read ids: wherever you name an item, in a question, its options or the text before it, give its short plain title with the id (${backlog_id_prefix}52 export all data). Name a PRD topic by what it does, not only its slug.
$peer_line
$report_line
$jobs_line
$relay_line$prefs_line$fleet_line
EOF
exit 0
