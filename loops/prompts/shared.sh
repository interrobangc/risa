# shellcheck shell=bash
# prompts/shared.sh: the helpers and values several prompts share, sourced by
# prompt.sh for every kind. The rules they print are in prompts/shared.md.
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
# role_doc ROLE → the doc command that prints a role's doc (doc.ts: the generic doc and
# the project's additions, or its replacement), for a value. A prompt names a role's doc
# only by this command, never by its path; the markdown writes it out.
role_doc() {
  echo "\`$prd_cmd doc $1\`"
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
# fix_topics_section → the section fix-topics-own, for a prompt whose markdown prints the fix
# topics rule. A project whose backlog additions have a "## Fix topics" section (read as
# doc.ts reads them) has its own, which replace the generic list, so the rule points
# there instead of naming the generic ones (RISA-1324).
fix_topics_section() {
  if RISA_CONFIG=${config_at:-${RISA_CONFIG:-}} node "$loops_lib_dir/prompts/doc.ts" --additions-section backlog "Fix topics" >/dev/null 2>&1; then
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

# prefs-read, the shared rule: how a prompt names the preferences (the user's standing orders): the
# doc, or with inbox.planning on the command that prints them (the store may hold
# them, backlog/prefs-home.ts). The tender, the coordinator, the hotfix and the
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
# prefs_section → the sections of the bullet pointing the hotfix and the orchestrator at the
# preferences (RISA-1679): prefs-line, and prefs-doc, or prefs-store when it names
# `prefs show`; none with no preferences doc configured.
prefs_section() {
  [[ -n $prefs_doc ]] || return 0
  section "$prefs_source"
  switch prefs-line
}
# prefs_start_section → the sections of the backlog's and the coordinator's bullet that has
# them read the preferences before their first reply (RISA-1957): prefs-start, and the
# source's switch; none with no preferences doc configured.
prefs_start_section() {
  [[ -n $prefs_doc ]] || return 0
  section prefs-start
  switch "$prefs_source"
}
# The skeptic rules of the prompts (skeptic-run): on a machine whose skeptic role isn't
# Claude they run `skeptic run` in place of the subagent. A read that fails leaves Claude's.
skeptic_cli=$(node "$loops_lib_dir/sessions/agent-cli.ts" cli skeptic || true)
[[ -z $skeptic_cli || $skeptic_cli == claude ]] || section skeptic-run
# A session the launch runs on Codex (RISA_AGENT_CLI, set in the prompt env) reads the
# codex section: no Agent tool, foreground waits, skeptics through `skeptic run`.
[[ ${RISA_AGENT_CLI:-} != codex ]] || section codex
# Why the rules of shared.md exist, and who prints them. default and skeptic go into the
# unattended prompts (run-through orchestrators, --auto planners): what silence means for
# a question, and the skeptic it goes past first. The skeptic's topic is the prompt's own
# second argument, else <topic> (the coordinator and the tender replace it with their name).
fill topic "${2:-<topic>}"
# A headless session's EnterWorktree call can hang with no output (a 0-byte job log
# for over an hour), and so can a bare cd (RISA-1830); the plan, slice and orchestrator
# prompts, which name a worktree, forbid both (worktree).
# A SendMessage to a project session can fail upstream (HTTP 409 "session is not
# active" for one ListAgents shows live, RISA-1457): the text goes again through
# prd message (message.ts), whose mailbox keeps it until that session reads it
# (message-fallback: the orchestrator's, the coordinator's, the backlog's, the tender's and the
# hotfix's prompts).
# mail, the mail an addressed session gets (direct-messaging): the orchestrator's, the
# hotfix's, the task's, the recovery's and the cleanup's briefs. The backlog, the
# coordinator and a headless slice (sessions/slice-session.ts) word their own.
# The other rules several prompts share:
#   bye            a message of just "bye" (prd bye, sessions/bye.ts): the hand-over check, after
#                  the role doc's own checks, which the script names in bye_checks and switches
#                  with section bye (orchestrator, plan, hotfix, backlog, recover)
#   bye-clean      what 'bye' does once clean (the researcher's, the task's, bye's)
#   bye-report     the tender's and the coordinator's whole 'bye' line
#   in-context     the agents doc is loaded already (backlog, hotfix, orchestrator, plan,
#                  researcher, task)
#   cd-there       work only in your worktree (hotfix, slice)
#   inbox-project  one project's row in the inbox's list, filled per row (inbox)
#   job-wait-line  the wait a declared watch prints (backlog, orchestrator)
#   ask-live       asking while attended and a go-between is live (orchestrator, plan); it
#                  needs topic filled
#   skills         Risa's skills and when to open each (loops/plugin, RISA-4683): the steps of a
#                  check, a landing and a hand-off live there, not here (hotfix, orchestrator, slice)
#   to-slice       how a fix request reaches a slice's agent: a subagent has no mailbox, a
#                  headless slice has (orchestrator)
#   continue-wait  a --continue prompt takes a slice slot first and waits for one while the
#                  machine's are full (RISA-2912; orchestrator)
#   start-resumed  how an orchestrator that took over starts, run-through or attended
#   signal-keep, report-how, upstream-filed, report-other   filing a report (backlog, coordinator, tender)
# report and temp-files: every kind's prompt but the backlog's (the receiver) and the
# skeptic's (a fresh read) says how to report a fault or inefficiency to the backlog (risa
# report, report.ts; RISA-1289), then the temp files line; the backlog's carries the latter
# too. Temp files (RISA-2522): session.sh points TMPDIR and Claude Code's scratchpad at the
# session's own folder under ~/.risa/tmp, the one the Claude settings allow (README,
# _Session temp files_); a write to /tmp waits on a prompt no one sees, all night.
# override (session-roles): a session the user tells to do one of the backlog session's jobs
# talks it over first, so the owner can push back (the researcher's, the task's and both
# hotfixes' prompts).
# ask-format (session-roles, RISA-2095): how a session the user talks to puts a question to
# them. Only the interactive roles' prompts carry it (backlog, task, researcher,
# coordinator, an ask-first hotfix); the roles that file asks for a relayer (planner,
# orchestrator, slice, tender, a run-through hotfix) don't. Its text lives only in
# shared.md, so a change reaches every interactive role at once. The explanation is its
# own message (RISA-2222): the dialog covers the text above it, so the ask that ends the
# reply stands alone.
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
