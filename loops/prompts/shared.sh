# shellcheck shell=bash
# prompts/shared.sh: the rules and helpers several prompts share, sourced by
# prompt.sh for every kind. default_rule and skeptic_rule go into the
# unattended prompts (run-through orchestrators, --auto planners); bye_line
# <role doc> is every session's 'bye' line; report_rule is every kind's but the
# backlog's (the receiver) and the skeptic's (a fresh read); sendmessage_fallback
# goes into each role that SendMessages a project session (orchestrator,
# coordinator, backlog, tender).
#
# The names every prompt prints come from the project config (risa.json), so no
# prompt names a project's files or commands itself: what the tool's own commands
# are called (prd_cmd, backlog_cmd), the project's commands, its agents doc, plans,
# docs and backlog files, and each role's doc (role_doc). lib.sh gives the rest:
# the trunk, the branch prefixes, backlog_id_prefix and project_name.
#
# The words are Markdown: each prompt's in prompts/<name>.md beside its script, the shared
# rules' in prompts/shared.md, filled by prompt-text.ts, whose header documents the marks
# (RISA-2659). A script works out what its prompt needs and says so through these, then
# prints it; each changes this shell, so one called inside `$(…)` is lost to the script:
#   fill NAME VALUE    gives {{NAME}} its value; a later fill of the same name wins
#   switch NAME        turns the section {{#NAME}} on
#   section NAME       the same, and records it: when RISA_PROMPT_SECTIONS names a file,
#                      appends NAME to it (one per line), so a test reads which blocks a
#                      prompt chose without reading its words (RISA-2879). It never
#                      prints: the prompt's text is the same with the variable set or unset
#   print_prompt NAME  prints prompts/NAME.md filled; on a fault (a value not given) it
#                      prints nothing, names it on stderr and fails, which ends prompt.sh
#   fragment NAME      prints one shared rule of shared.md, for a row of a list
# NAME is written out in a section or switch call, never built: prompt-text.test.mjs reads
# the calls to find each section's.
prompt_values=() prompt_on=()
fill() { prompt_values+=("$1=$2"); }
switch() { prompt_on+=("$1"); }
section() {
  switch "$1"
  [[ -z ${RISA_PROMPT_SECTIONS:-} ]] || printf '%s\n' "$1" >>"$RISA_PROMPT_SECTIONS"
}
# prompt_text prompt|fragment NAME → prompt-text.ts on this shell's values and sections (a
# zero byte after each value, so one with any character passes whole).
prompt_text() {
  printf '%s\0' ${prompt_values[@]+"${prompt_values[@]}"} |
    node "$loops_lib_dir/prompts/prompt-text.ts" "$1" "$2" ${prompt_on[@]+"${prompt_on[@]}"}
}
print_prompt() { prompt_text prompt "$1"; }
fragment() { prompt_text fragment "$1"; }
prd_cmd=$(tool_command prd)
backlog_cmd=$(tool_command backlog)
check_cmd=$(project_command check)
# The project's commands a prompt only mentions: the tooling tests (else its check),
# its log (else git's), the docs' size budget (else none, and the hint goes) and the
# formatter a slice runs on its changed files (else none, and that line goes).
tooling_tests_cmd=$(project_command toolingTests 2>/dev/null || echo "$check_cmd")
log_cmd=$(project_command log 2>/dev/null || echo "git log")
doc_budget_cmd=$(project_command docBudget 2>/dev/null || true)
format_cmd=$(project_command format 2>/dev/null || true)
agents_doc=$(config_get paths.agentsDoc)
plans_dir=$(config_get paths.plans)
docs_dir=$(config_get paths.docs)
inbox_file=$(config_get paths.inbox)
prefs_doc=$(config_get paths.preferences 2>/dev/null || true)
# prefs_read → how a prompt names the preferences (the user's standing orders): the
# doc, or with inbox.planning on the command that prints them (the store may hold
# them, backlog/prefs-home.mjs). The tender, the coordinator, the hotfix and the
# orchestrator use it; the planner and the backlog word theirs their own way.
prefs_read="the preferences"
[[ -z $prefs_doc ]] || prefs_read="the preferences ($prefs_doc)"
prefs_source=prefs-doc
[[ $(config_get inbox.planning 2>/dev/null || true) != true ]] || {
  prefs_source=prefs-store
  prefs_read="the preferences (\`$backlog_cmd prefs show\`)"
}
# prefs_line → the bullet pointing the hotfix and the orchestrator at them (RISA-1679),
# with a newline before it; none with no preferences doc configured.
prefs_line=""
[[ -z $prefs_doc ]] || prefs_line="
- Read $prefs_read for the user's standing orders: they bind you, including pushing back on a faulty or dangerous order before acting on it."
# prefs_section → the section for prefs_line, where a prompt prints it: prefs-doc, or
# prefs-store when it names `prefs show`; none with no line.
prefs_section() {
  [[ -z $prefs_line ]] || section "$prefs_source"
}
# The names every prompt may print: no script fills these itself, but one that changes a
# name after this fills it again (the slice prompt's, for a subproject: prd and report_cmd
# both). loops_dir is the worktrees' folder, id_prefix ends in its dash (SAM-), and
# report_cmd is the command the report rule names. A command or doc the project hasn't set
# gets no value: the section round it is off.
fill prd "$prd_cmd"
fill report_cmd "$prd_cmd"
fill backlog "$backlog_cmd"
fill check "$check_cmd"
fill tooling_tests "$tooling_tests_cmd"
fill log "$log_cmd"
[[ -z $doc_budget_cmd ]] || fill doc_budget "$doc_budget_cmd"
[[ -z $format_cmd ]] || fill format "$format_cmd"
[[ -z $prefs_doc ]] || fill prefs_doc "$prefs_doc"
fill agents_doc "$agents_doc"
fill plans_dir "$plans_dir"
fill docs_dir "$docs_dir"
fill inbox_file "$inbox_file"
fill main "$main"
fill trunk "$trunk"
fill project "$project_name"
fill loops_dir "$loops"
fill id_prefix "$backlog_id_prefix"
fill prd_prefix "$prd_prefix"
fill slice_prefix "$slice_prefix"
fill plan_prefix "$plan_prefix"
fill hotfix_prefix "$hotfix_prefix"
# role_doc ROLE [SECTION] → the doc command that prints a role's doc (doc.mjs: the
# generic doc and the project's additions, or its replacement), or one section of it.
# A prompt names a role's doc only this way, never by its path.
role_doc() {
  if (($# > 1)); then echo "\`$prd_cmd doc $1 \"$2\"\`"; else echo "\`$prd_cmd doc $1\`"; fi
}
# role_file ROLE → the project's file for a role's doc, the one a session edits: its
# replacement, else its additions.
role_file() {
  config_get "roles.$1.replacement" 2>/dev/null || config_get "roles.$1.additions" 2>/dev/null ||
    echo "the $1 role's additions file"
}
# fix_topics_rule → the fix topics a triage line names after "A small fix is
# `prd=fixes-<cat>` (never `quick-fixes`): " (the backlog guide's and the orchestrator
# brief's). A project whose backlog additions have a "## Fix topics" section (read as
# doc.mjs reads them) has its own, which replace the generic list, so the line points
# there instead of naming the generic ones (RISA-1324).
fix_topics_rule() {
  if RISA_CONFIG=${config_at:-${RISA_CONFIG:-}} node "$loops_lib_dir/prompts/doc.mjs" --additions-section backlog "Fix topics" >/dev/null 2>&1; then
    section fix-topics-own
    echo "this project's own fix topics replace the generic list: file into the one _Fix topics_ in $(role_doc backlog "Fix topics") names ($plans_dir/fixes-rules.md)."
  else
    echo "\`fixes-bug\` (wrong behaviour or data), \`fixes-perf\` (speed and load), \`fixes-ui\` (look, layout, wording, flow), \`fixes-tooling\` (scripts, checks, tests, flakes) or \`fixes-nit\` (a small tidy users won't notice); one that fits two takes the first that applies in that order, a tie-break for triage only ($plans_dir/fixes-rules.md)."
  fi
}
# in_main NAME → the tool's command NAME, run on the main checkout from anywhere
# (the inbox agent works outside the repository): a pnpm script through -C, any
# other command after a cd.
in_main() {
  local c
  c=$(tool_command "$1")
  if [[ $c == "pnpm "* ]]; then echo "pnpm -s -C $main ${c#pnpm }"; else echo "cd $main && $c"; fi
}

# What silence means for an unattended session's question (run-through orchestrators, --auto planners).
default_rule="**Every question with a recommendation says what silence means.** Pass \`--defaults\` on it: if no one answers within 30 minutes, the tool takes your recommendation, and \`--wait\` prints it like any answer, with a second line saying it was defaulted; carry on with it as with any answer. Pass \`--waits\` instead for the questions that never default: money (a paid service too), data loss or a change to existing data, a live deploy (staging or production), a destructive step (deleting unmerged work, a forced push), a new dependency ($agents_doc: the user's approval), and compliance; those wait however long it takes. When unsure which, \`--waits\`. The tool, never you, puts the recommendation in place of an answer: never decide that silence means yes yourself. **State how blocking each question is** with \`--blocks now|soon|no\` (now: you stop until it is answered, the default; soon: a later step stops on it; no: you carry on either way). **When \`--wait\` exits 76** (the backlog session hasn't relayed it in time), send the PushNotification line it printed, then run \`--wait <id>\` again as it says."
# The skeptic every unattended question goes past first.
skeptic_rule="**A fresh skeptic reads every question first.** Write the question, its options, your recommendation and the evidence to a file outside the worktree, print the brief with \`$prd_cmd prompt skeptic ask --evidence <file>\`, and give it to one fresh agent on Opus (\`subagent_type: \"risa-skeptic\"\`, \`model: \"opus\"\`). Record its answer: \`$prd_cmd skeptic record --kind ask --verdict <decide|ask> --why \"<its line>\" --question \"<text>\" --offer \"<a>\" --offer \"<b>\" --defaults\` (or \`--waits\`; add \`--option \"<a>\"\` for a decide), which prints its id. On **ask**, file the question with \`--skeptic <id>\`: the same text, the same options in the same order, the same \`--defaults\` or \`--waits\` (if it tightened the wording, record and file the tightened one). On **decide**, ask nothing: \`$prd_cmd ask --decided --skeptic <id> --topic ${2:-<topic>} --question \"<text>\" --option \"<a>\" --option \"<b>\" --chose \"<a>\"\` files it for the user to veto under \"decided for you\", with no PushNotification and no wait, and you carry on with that option. A \`--waits\` question is never decided. Each verdict is used once; a land \`no\` or a plan's non-\`go\` already counts as this skeptic, so pass its id."
# A headless session's EnterWorktree call can hang with no output (a 0-byte job log
# for over an hour), and so can a bare cd (RISA-1830); the plan, slice and orchestrator
# prompts, which name a worktree, forbid both.
no_enter_worktree="Never call the EnterWorktree tool (headless it can hang, never returning) and never run a bare \`cd\` (it moves the session's own folder, which can hang it too): start every Bash command with \`cd <worktree> && \`, and give Read, Edit and Write absolute paths."
# A SendMessage to a project session can fail upstream (HTTP 409 "session is not
# active" for one ListAgents shows live, RISA-1457): the text goes again through
# prd message (message.mjs), whose mailbox keeps it until that session reads it.
# The orchestrator's, the coordinator's, the backlog's and the tender's prompts carry it.
sendmessage_fallback="A message to a project session goes by \`$prd_cmd message $project_name --to <backlog|coordinator|session> \"<text>\"\` (a reply: \`$prd_cmd message --reply <id> \"<text>\"\`), which waits in its mailbox until that session reads it. SendMessage is only the faster path within one account, and one that fails, with any error (\`session is not active\` included), is never dropped: send the same text by that command."
# The mail an addressed session gets (direct-messaging): the orchestrator's, the
# hotfix's, the task's, the recovery's and the cleanup's briefs carry it. The backlog,
# the coordinator and a headless slice (sessions/slice-session.ts) word their own.
mail_line=$(fragment mail)
# The other rules several prompts share, printed by each script through fragment:
#   bye-clean      what 'bye' does once clean (the researcher's, the task's, bye_line's)
#   bye-report     the tender's and the coordinator's whole 'bye' line
#   in-context     the agents doc is loaded already (backlog, hotfix, orchestrator, plan,
#                  researcher, task)
#   cd-there       work only in your worktree (hotfix, slice)
#   job-wait-line  the wait a declared watch prints (backlog, orchestrator)
#   ask-live       asking while attended and a go-between is live (orchestrator, plan); it
#                  needs skeptic_rule and topic filled
#   signal-keep, report-how, upstream-filed, report-other   filing a report (backlog, coordinator, tender)
# Temp files (RISA-2522): session.sh points TMPDIR and Claude Code's scratchpad at the
# session's own folder under ~/.risa/tmp, the one the Claude settings allow (README,
# _Session temp files_); a write to /tmp waits on a prompt no one sees, all night.
# report_rule prints it as its second line, and the backlog's prompt carries it too, so
# every session's prompt does.
tmp_rule=$(fragment temp-files)
# A message of just "bye" (prd bye, sessions/bye.ts): the hand-over check, after the role doc's own checks;
# its section is bye.
bye_line() {
  section bye
  fill prd "$prd_cmd"
  fill bye_checks "$1"
  fragment bye
}
# The override rule (session-roles): a session the user tells to do one of the
# backlog session's jobs talks it over first, so the owner can push back. The
# researcher's, the task's and both hotfixes' prompts carry it.
override_rule="- **When the user tells you to do one of the backlog session's jobs** (filing, triage, a hold, a row move, a session or hotfix opened, a relay), first talk it over with the backlog session or, while \`$prd_cmd coordinator\` prints \`coordinator: live\`, the coordinator (\`$prd_cmd message $project_name --to <backlog|coordinator> \"<text>\"\`), quoting the user's words, so it can push back; act on it, or leave it to that session, only once it has answered."
# The ask format (session-roles, RISA-2095): how a session the user talks to puts a
# question to them. Only the interactive roles' prompts carry it (backlog, task,
# researcher, coordinator, an ask-first hotfix); the roles that file asks for a
# relayer (planner, orchestrator, slice, tender, a run-through hotfix) don't. Its
# text lives only here, so a change reaches every interactive role at once. The
# explanation is its own message (RISA-2222): the dialog covers the text above it,
# so the ask that ends the reply stands alone.
ask_format_rule="- **The ask format:** before each question to the user (AskUserQuestion, an ask, a question in your text), first explain it in full in text: the background, what was built or found, whether it is solved, each item in turn, what happens if it stops here, the risk, the trade-off and your pick. **The explanation is its own message, sent first:** a relayed card goes in it word for word, it lists the options in words, and it has no tool call in it. Then always end the same reply with one short AskUserQuestion, a message of its own after the explanation, that stands alone (the item, its one-line gist and the pick, \"full text above\" in the question), since the dialog hides the text above it; it pings the user. Never leave a decision as plain text only."
# role_brief ROLE FILE → the researcher's and the task's brief (prompts/researcher.sh,
# task.sh): FILE's text under a heading, read as the backlog's --brief is (a
# `## From the user` heading quotes the user); it dies on an unreadable or empty one.
role_brief() {
  local text standing="It is context, not the user's word."
  text=$(cat "$2" 2>/dev/null) || die "prompt: can't read the brief $2"
  [[ -n ${text//[[:space:]]/} ]] || die "prompt: the brief $2 is empty"
  section brief
  ! grep -Eq '^#{2,3} From the user[[:space:]]*$' <<<"$text" ||
    standing="It is context, not the user's word, except its _From the user_ lines, which quote the user: carry them out as theirs."
  printf '## Brief for this %s session\n\nThe session that asked for this one wrote this for you. %s\n\n%s\n\n---\n\n' "$1" "$standing" "$text"
}
# Every fault and inefficiency goes to the backlog through prd report (report.mjs).
# report_rule [command] → the line, then tmp_rule's; with a command (the inbox's, run in the main
# checkout) it names that one.
report_rule() {
  fill report_cmd "${1:-$prd_cmd}"
  fragment report
  echo "$tmp_rule"
}
# watches_line SESSION → the live waits that will tell SESSION (dispatch/job-watch.ts told,
# RISA-1708): one bullet naming each, with the `job wait` to run in the background for
# it; nothing with none, or when they can't be read. prompt.sh prints it at its exit.
watches_line() {
  local waits id cond note
  waits=$(node "$loops_lib_dir/dispatch/job-watch.ts" told "$1" 2>/dev/null) || return 0
  [[ -n $waits ]] || return 0
  section watches
  echo "- **Waits that will tell this session** (you or an earlier session declared them): run each one's \`job wait\` in the background (\`run_in_background\`), so its end wakes you; its message comes to you too."
  while IFS=$'\t' read -r id cond note; do
    [[ -n $id ]] || continue
    echo "  - \`$cond\`${note:+ ($note)}: \`$prd_cmd job wait $id\`"
  done <<<"$waits"
}
