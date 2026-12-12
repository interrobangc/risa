# shellcheck shell=bash
# prompts/task.sh: prompt.sh task <name> --brief <file>, a task session
# (session-roles, RISA-2082): a backlog-kind session (backlog-<name>), on Sonnet, that
# runs its brief's known steps and changes no code; anything off the path goes to the
# coordinator (a `risa ask` with none). A task is its brief, so it refuses without one.
# It never rotates, and wears no persona. Sourced by prompt.sh after shared.sh; it exits.
name=${2:-}
[[ $name =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || die "prompt: task <name> --brief <file>: the name is lowercase words and dashes"
[[ ${3:-} == --brief && $# == 4 ]] || die "prompt: task <name> --brief <file>: a task is its brief, so it takes one and nothing else"
role_brief task "$4"
fill name "$name"
print_prompt task
exit 0
