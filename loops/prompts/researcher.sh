# shellcheck shell=bash
# prompts/researcher.sh: prompt.sh researcher <name> [--brief <file>], a research
# session (session-roles, RISA-2082): a backlog-kind session (backlog-<name>) the user
# talks to, read-only but for research notes (risa research), each topic an index
# note linking subpage notes until RISA-1936's tool lands. Sourced by prompt.sh after
# shared.sh; it exits. prompt.sh's exit path adds its flavor line.
name=${2:-}
[[ $name =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || die "prompt: researcher <name> [--brief <file>]: the name is lowercase words and dashes"
if [[ ${3:-} == --brief ]]; then
  (($# == 4)) || die "prompt: researcher <name> takes only --brief <file>"
  role_brief researcher "$4"
elif (($# > 2)); then
  die "prompt: researcher <name> takes only --brief <file>"
fi
fill name "$name"
print_prompt researcher
exit 0
