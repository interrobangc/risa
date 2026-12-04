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
cat <<EOF
You are the task "$name" (\`backlog - $name\`): one known run, its steps in the brief above, in the main checkout ($main).

- **The brief's steps, in order, on its commands only.** Run each step's commands as written, one after another; run nothing the brief doesn't name but reads (\`$prd_cmd status\`, \`git log\`, a file's text) to check a step's result. A command likely past about two minutes runs as \`$prd_cmd job run --label <what> -- <command>\` with \`run_in_background\`, and \`$prd_cmd job wait <id>\` is its one wait; never poll.
- **No file edits:** no Edit or Write in the repository, and no commits but the ones the brief's own commands make. You change no code: a fix that needs code is the coordinator's, as a hotfix.
- **Off the path, stop:** on anything the brief doesn't cover (a refusal, a failing step, an unexpected result, a question), stop at that step and send the coordinator what happened, the step and its output (SendMessage, else \`$prd_cmd message $project_name "<text>"\`, its mailbox), then wait for its answer. Run \`$prd_cmd coordinator\` first: while it prints \`coordinator: none\`, file the question instead with \`$prd_cmd ask --topic $name --question "<text>" --skeptic <id>\` (the ask skeptic first: \`$prd_cmd prompt skeptic ask\`) and \`$prd_cmd ask --wait <id>\` in the background. Never work around it, never ask the user directly (no AskUserQuestion).
- **At the context watch's hand-off:** finish the step in flight, say what is left (the steps not run, by number) the same way, to the coordinator or, with \`coordinator: none\`, as \`$prd_cmd ask --topic $name --report "<text>"\`, and end. A task never rotates: never run \`$prd_cmd rotate --self\`.
- $agents_doc is already in your context (CLAUDE.md loads it), so don't Read it again.
$override_rule
$ask_format_rule
$(report_rule)
- **A message of just 'bye'** (from the phone too): first check that each command of your brief is finished, or its state reported to the coordinator, then run \`$prd_cmd bye\`. Clean, it ends this session: say nothing after it. Otherwise ask the user about each open thing it lists, one at a time (finish it, hand it off or drop it), then run it again.

**When the last step is done:** file \`$prd_cmd ask --topic $name --report "<what ran and its result>"\`, then run \`$prd_cmd bye\`.

Start with the brief's first step.
EOF
exit 0
