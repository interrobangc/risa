# shellcheck shell=bash
# prompts/backlog.sh: prompt.sh backlog [--brief <file> | --no-brief | --guide [<task>]],
# the backlog/inbox planning session in the main checkout, and its --guide: the
# standing rules and the catch-up's reads, with an index of each task's rules, which
# --guide <task> prints (RISA-1321). Sourced by prompt.sh after shared.sh; it exits.
guide=0 directives=0 guide_task=""
guide_tasks="prd run issue handoff session directive memory"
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
  if grep -Eq '^#{2,3} From the user[[:space:]]*$' <<<"$brief_text"; then
    switch quoted-from
    directives=1
  fi
  if grep -Eq '^#{2,3} Directives[[:space:]]*$' <<<"$brief_text"; then
    ((!directives)) || switch quoted-both
    switch quoted-directives
    directives=1
  fi
  section brief
  fill brief_text "$brief_text"
elif [[ ${2:-} == --no-brief ]]; then
  section no-brief
elif (($# > 1)); then
  die "prompt: backlog takes only --brief <file>, --no-brief or --guide [<task>]"
fi
# The tender (queue-tender): one owner for each lane move. Live or not is read at run time
# (tend's first line), so the prompt is the same either way.
# The lines (the user, 2026-12-02, preferences: "The backlog session passes the
# coordinator's work to the coordinator"): read at run time, so the prompt is the same
# either way. A hand-off is an addressed message (direct-messaging).
dispatcher=0
if dpid=$(dispatch_pid); then
  dispatcher=1
  fill dispatch_pid "$dpid"
fi
if ((guide)); then
  section guide
  case $guide_task in
    "")
      switch guide-index
      ((!dispatcher)) || section dispatcher
      fix_topics_section
      ;;
    prd)
      section guide-prd
      ((!dispatcher)) || section dispatcher
      ;;
    run)
      section guide-run
      ((!dispatcher)) || section dispatcher
      ;;
    issue) section guide-issue ;;
    handoff) section guide-handoff ;;
    session) section guide-session ;;
    directive) section guide-directive ;;
    memory) section guide-memory ;;
  esac
  print_prompt backlog-guide
  exit 0
fi
((!directives)) || section from-the-user
prefs_start_section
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
  # Each peer's values and sections stay in its own subshell.
  row=$(
    fill peer_name "$peer_name"
    if [[ -n $peer_home ]]; then
      fill peer_home "$peer_home"
      switch peer-home
    elif [[ -n $peer_store ]]; then
      switch peer-no-home
    else
      switch peer-here
    fi
    [[ -z $peer_main ]] || {
      fill peer_main "$peer_main"
      switch peer-checkout
    }
    fragment peer
  )
  peer_list+="${peer_list:+; }$row"
  [[ -z $peer_main ]] || {
    row=$(
      fill peer_name "$peer_name"
      fill peer_backlog "$peer_backlog"
      fill peer_main "$peer_main"
      fragment peer-fall
    )
    peer_falls+="${peer_falls:+; }$row"
  }
done < <(node "$(dirname "$0")/fleet/peers.mjs" --main "$main" 2>/dev/null || true)
if [[ -n $peer_list ]]; then
  section peers
  fill peer_list "$peer_list"
  [[ -z $peer_falls ]] || {
    fill peer_falls "$peer_falls"
    switch peer-falls
  }
fi
# The receiver's rule (self-healing): every other session reports through prd report
# (report.mjs), in one form; this session files each. In Risa's own repo (tool.self) a
# Risa fault is filed here like any other; elsewhere it goes up with --risa, unfiled.
# A signal's [signal <key>] tag (signal.mjs) is how backlog similar finds the item again,
# so the filing keeps it word for word. In Risa's repo a report from another project adds
# that project to the item's notify (backlog set notify+=), so the ship's notice tells it.
[[ $(config_get tool.self 2>/dev/null || true) != true ]] || section self
# The go-between (asks-relay): every other session's question reaches the user through the
# main backlog session, which relays it here (asks/ask.ts: --relay, --watch, --relayed).
# With inbox.planning on the store may hold them (backlog/prefs-home.mjs): name the
# command that prints them wherever they live, and how a stated rule is written there.
[[ -z $prefs_doc ]] || switch prefs-doc
[[ $(config_get inbox.planning 2>/dev/null || true) != true ]] || section prefs-store
# The fleet block (RISA-794): the fleet rule and this project's ranks, from the inbox
# store's last fetched copy (fleet.mjs prompt-lines); empty with no store or no digest,
# and then it adds no line.
fleet_line=$(node "$(dirname "$0")/fleet/fleet.mjs" prompt-lines --main "$main" 2>/dev/null || true)
[[ -z $fleet_line ]] || {
  section fleet
  fill fleet_line "$fleet_line"
}
# The memory notice (RISA-1957): entries of the project's Claude auto memory still to
# move, or late ones, from the store's last fetched copy; run in the main checkout by the
# install's backlog CLI. No line or an error adds nothing. The CLI is told the project's
# config: from another checkout it would read its own (config.mjs's configPath).
memory_config=${RISA_CONFIG:-$(node "$loops_lib_dir/config/config.mjs" where "$main" 2>/dev/null || true)}
# With no inbox.repo there is no store, so no line and no node start (RISA-3624);
# asked only where this shell's config_get reads the file the CLI would.
memory_line=""
if [[ -z ${RISA_CONFIG:-} && $memory_config != "$config_at" ]] || config_get inbox.repo >/dev/null 2>&1; then
  memory_line=$(cd "$main" && RISA_CONFIG=$memory_config node "${RISA_TOOL_DIR:-${loops_lib_dir%/*}}/backlog/backlog.mjs" memory notice 2>/dev/null || true)
fi
[[ -z $memory_line ]] || {
  section memory-notice
  fill memory_line "$memory_line"
}
fill bye_checks "$(role_doc backlog)"
section bye
print_prompt backlog
exit 0
