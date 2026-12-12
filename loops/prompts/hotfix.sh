# shellcheck shell=bash
# prompts/hotfix.sh: prompt.sh hotfix <name> ["<the fix>"], a hotfix session in
# .loops/hotfix-<name> (prd hotfix prints it). Sourced by prompt.sh after
# shared.sh, with $topic set to the name; it exits.
fix=${3:-}
# Who started it (RISA-1562): its record's by (prd.sh hotfix --by). The user, or no
# record, renders the ask-first session; anyone else's runs through to the landing
# and sends its questions to the coordinator (or the orchestrator that started it).
by=$(node "$(dirname "$0")/sessions/sessions.mjs" get "hotfix-$topic" by 2>/dev/null) || by=""
if [[ -z $by || $by == user ]]; then
  section ask-first
else
  section run-through
  [[ $by != orchestrator ]] || section to-orchestrator
  fill by "$by"
  # Its item (its record's, prd.sh hotfix: --item or filed for it, RISA-2156): the
  # coordinator's urgent ship finds the fix by the id in a subject.
  item=$(node "$(dirname "$0")/sessions/sessions.mjs" get "hotfix-$topic" item 2>/dev/null) || item=""
  [[ -z $item ]] || {
    section item
    fill item "$item"
  }
  # It ends itself (RISA-2167): the user ends theirs; no one else does. Its own rm
  # takes its record and mailbox (RISA-2841), so no go could reach it after one.
  section close
fi
# A project whose hotfix doc is a replacement (roles.hotfix.replacement) may not carry
# the generic path's landing rule (RISA-1728): the prompt carries it then.
if config_get roles.hotfix.replacement >/dev/null 2>&1; then
  section replaced
fi
prefs_section
[[ -z $prefs_line ]] || switch prefs-line
[[ -z $fix ]] || {
  section fix
  fill fix "$fix"
}
fill bye_checks "$(role_doc hotfix)"
section bye
fill role_file "$(role_file hotfix)"
print_prompt hotfix
exit 0
