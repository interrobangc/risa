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
#   fragment NAME      prints one shared rule of shared.md, for a row of a list; a fault in
#                      it ends the same way, inside a `$(…)` too: nothing on stdout, exit 1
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
# zero byte after each value, so one with any character passes whole). A fault makes
# prompt.sh print nothing and exit 1 wherever the call is: bash drops the exit code of a
# `$(…)` in a heredoc, in an argument or in a loop that goes on, so the failing call writes a
# byte to descriptor 5, which every subshell shares. prompt.sh opens it on a pipe, which takes
# the byte on a full disk too, holds what the parts print until its exit path, and checks
# there whether anything was written, or could not have been. Not
# a signal to the script's shell: one sent from a `$(…)` can leave bash 5.0 waiting on that
# substitution after it is gone, for as long as the shell has any other child.
prompt_text() {
  printf '%s\0' ${prompt_values[@]+"${prompt_values[@]}"} |
    node "$loops_lib_dir/prompts/prompt-text.ts" "$1" "$2" ${prompt_on[@]+"${prompt_on[@]}"} ||
    { { printf x >&5; } 2>/dev/null || true; return 1; }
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
    {
      fill role "$1"
      fragment role-file-fallback
    }
}
# fix_topics_rule → the fix topics a triage line names after "A small fix is
# `prd=fixes-<cat>` (never `quick-fixes`): " (the backlog guide's and the orchestrator
# brief's). A project whose backlog additions have a "## Fix topics" section (read as
# doc.mjs reads them) has its own, which replace the generic list, so the line points
# there instead of naming the generic ones (RISA-1324).
fix_topics_rule() {
  fix_topics_section
  fragment fix-topics
}
# fix_topics_section → the section alone, for a prompt whose markdown prints the rule.
fix_topics_section() {
  if RISA_CONFIG=${config_at:-${RISA_CONFIG:-}} node "$loops_lib_dir/prompts/doc.mjs" --additions-section backlog "Fix topics" >/dev/null 2>&1; then
    section fix-topics-own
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

# prefs_read → how a prompt names the preferences (the user's standing orders): the
# doc, or with inbox.planning on the command that prints them (the store may hold
# them, backlog/prefs-home.mjs). The tender, the coordinator, the hotfix and the
# orchestrator use it; the planner and the backlog word theirs their own way.
prefs_store=""
[[ $(config_get inbox.planning 2>/dev/null || true) != true ]] || prefs_store=1
prefs_source=prefs-doc
[[ -z $prefs_store ]] || prefs_source=prefs-store
# prefs_read_section → the section prefs-read prints: the one place that picks the command,
# else the doc, else neither. A prompt whose markdown has {{> prefs-read}} calls it.
prefs_read_section() {
  if [[ -n $prefs_store ]]; then switch prefs-store; elif [[ -n $prefs_doc ]]; then switch prefs-doc; fi
}
# prefs_section → the section for prefs_line, where a prompt prints it: prefs-doc, or
# prefs-store when it names `prefs show`; none with no line.
prefs_section() {
  [[ -z $prefs_line ]] || section "$prefs_source"
}
# What silence means for an unattended session's question (run-through orchestrators, --auto planners).
# The skeptic every unattended question goes past first.
# Its topic is the prompt's own second argument, else <topic> (the coordinator and the
# tender replace it with their name).
fill topic "${2:-<topic>}"
# A headless session's EnterWorktree call can hang with no output (a 0-byte job log
# for over an hour), and so can a bare cd (RISA-1830); the plan, slice and orchestrator
# prompts, which name a worktree, forbid both.
# A SendMessage to a project session can fail upstream (HTTP 409 "session is not
# active" for one ListAgents shows live, RISA-1457): the text goes again through
# prd message (message.mjs), whose mailbox keeps it until that session reads it.
# The orchestrator's, the coordinator's, the backlog's and the tender's prompts carry it.
# The mail an addressed session gets (direct-messaging): the orchestrator's, the
# hotfix's, the task's, the recovery's and the cleanup's briefs carry it. The backlog,
# the coordinator and a headless slice (sessions/slice-session.ts) word their own.
# The other rules several prompts share, printed by each script through fragment:
#   bye-clean      what 'bye' does once clean (the researcher's, the task's, bye_line's)
#   bye-report     the tender's and the coordinator's whole 'bye' line
#   in-context     the agents doc is loaded already (backlog, hotfix, orchestrator, plan,
#                  researcher, task)
#   cd-there       work only in your worktree (hotfix, slice)
#   inbox-project  one project's row in the inbox's list, filled per row (inbox)
#   job-wait-line  the wait a declared watch prints (backlog, orchestrator)
#   ask-live       asking while attended and a go-between is live (orchestrator, plan); it
#                  needs skeptic_rule and topic filled
#   to-slice       how a fix request reaches a slice's agent: a subagent has no mailbox, a
#                  headless slice has (orchestrator)
#   continue-wait  a --continue prompt takes a slice slot first and waits for one while the
#                  machine's are full (RISA-2912; orchestrator)
#   start-resumed  how an orchestrator that took over starts, run-through or attended
#   signal-keep, report-how, upstream-filed, report-other   filing a report (backlog, coordinator, tender)
# Temp files (RISA-2522): session.sh points TMPDIR and Claude Code's scratchpad at the
# session's own folder under ~/.risa/tmp, the one the Claude settings allow (README,
# _Session temp files_); a write to /tmp waits on a prompt no one sees, all night.
# report_rule prints it as its second line, and the backlog's prompt carries it too, so
# every session's prompt does.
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
# The ask format (session-roles, RISA-2095): how a session the user talks to puts a
# question to them. Only the interactive roles' prompts carry it (backlog, task,
# researcher, coordinator, an ask-first hotfix); the roles that file asks for a
# relayer (planner, orchestrator, slice, tender, a run-through hotfix) don't. Its
# text lives only in shared.md, so a change reaches every interactive role at once. The
# explanation is its own message (RISA-2222): the dialog covers the text above it,
# so the ask that ends the reply stands alone.
# The rules above that bash holds under a name, all from one node call, since a node start
# for each made every prompt slow; slice 11 deletes this call with those names. rule_vars[n]
# gets the fragment rule_names[n], its last newlines dropped, as `$(fragment …)` would give
# it. They are read from a process substitution, since bash keeps no zero byte in a `$(…)`,
# which also keeps prefs-read's sections from reaching the prompt's own. A fault ends
# prompt.sh as fragment's does: the read finds no rule and stops the script.
# prefs_line is the bullet pointing the hotfix and the orchestrator at the preferences
# (RISA-1679), with a newline before it; none with no preferences doc configured.
rule_vars=(prefs_read default_rule skeptic_rule no_enter_worktree sendmessage_fallback mail_line tmp_rule override_rule ask_format_rule)
rule_names=prefs-read,default,skeptic,worktree,message-fallback,mail,temp-files,override,ask-format
prefs_line=""
if [[ -n $prefs_doc ]]; then
  rule_vars+=(prefs_line)
  rule_names+=,prefs-line
fi
for rule_var in "${rule_vars[@]}"; do IFS= read -r -d '' "$rule_var"; done < <(
  prefs_read_section
  prompt_text fragments "$rule_names"
)
[[ -z $prefs_doc ]] || prefs_line=$'\n'"$prefs_line"
# role_brief ROLE FILE → the researcher's and the task's brief (prompts/researcher.sh,
# task.sh), which their prompts print first through role-brief: FILE's text under a heading, read as the backlog's --brief is (a
# `## From the user` heading quotes the user); it dies on an unreadable or empty one.
role_brief() {
  local text
  text=$(cat "$2" 2>/dev/null) || die "prompt: can't read the brief $2"
  [[ -n ${text//[[:space:]]/} ]] || die "prompt: the brief $2 is empty"
  section brief
  ! grep -Eq '^#{2,3} From the user[[:space:]]*$' <<<"$text" || switch brief-quotes-user
  fill brief_role "$1"
  fill brief_text "$text"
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
  fragment waits-head
  while IFS=$'\t' read -r id cond note; do
    [[ -n $id ]] || continue
    # A subshell, so one row's note section doesn't reach the next.
    (
      fill wait_id "$id"
      fill wait_cond "$cond"
      [[ -z $note ]] || {
        fill wait_note "$note"
        switch wait-note
      }
      fragment wait-row
    )
  done <<<"$waits"
}
