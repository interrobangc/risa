# shellcheck shell=bash
# prompts/slice.sh: prompt.sh slice <topic> <n> [--continue], the prompt an
# orchestrator gives a slice agent; its fields come from slice-fields.mjs.
# Sourced by prompt.sh after shared.sh and topic.sh, with $topic set. The
# slice's section, its wave's intro and what it cites from the PRD are embedded
# at the end (slice-brief.ts), so the agent never reads the whole plan or PRD.
n=${3:?slice number}
continuing=""
for flag in "${@:4}"; do
  case $flag in
    --continue) continuing=1 ;;
    *) echo "slice takes --continue, not $flag" >&2; exit 1 ;;
  esac
done
# The slice's fields (Stack, Reads, Tests, Model) from its plan: this worktree's
# copy, else the plan's home's (`plans show`: a store topic's from the store, a repo
# topic's at prd/<topic>; inbox.planning only), else prd/<topic>'s. Missing fields get
# the defaults and a warning; an unknown Model refuses the prompt.
plan_text=$(cat "$here/$plans_dir/$topic-plan.md" 2>/dev/null ||
  { [[ $(config_get inbox.planning 2>/dev/null || true) == true ]] &&
    (cd "$main" && backlog_run plans show "$topic" plan --ref "$prd_prefix$topic" 2>/dev/null); } ||
  git -C "$main" show "$prd_prefix$topic:$plans_dir/$topic-plan.md" 2>/dev/null || true)
fields_cli=$(dirname "$0")/prompts/slice-fields.mjs
# A fixes plan's landed slices move to its history (status-trim, RISA-2546), and a
# landed slice is never restarted: one a plan that was read no longer has is refused
# (an unread plan keeps the warning and the defaults).
if [[ $topic == fixes-* && -n $plan_text ]] && node "$fields_cli" "$n" <<<"$plan_text" 2>&1 >/dev/null | grep -q 'no "Slice'; then
  echo "slice $n is not in $plans_dir/$topic-plan.md: a landed slice is in $plans_dir/$topic-history.md (status-trim), and is never restarted" >&2
  exit 1
fi
node "$fields_cli" "$n" --get model <<<"$plan_text" >/dev/null 2>&1 || {
  node "$fields_cli" "$n" <<<"$plan_text" 2>&1 >/dev/null | grep '^error' >&2 || true
  exit 1
}
fields=$(node "$fields_cli" "$n" <<<"$plan_text" 2>/dev/null | sed 's/^/  - /')
warnings=$(node "$fields_cli" "$n" <<<"$plan_text" 2>&1 >/dev/null | sed 's/^warning: slice [0-9]*: //' | paste -sd ';' - | sed 's/;/; /g')
stack=$(node "$fields_cli" "$n" --get stack <<<"$plan_text" 2>/dev/null || echo no)
# Where the slice works: this repo's worktree and branches; for a slice whose Repo
# names another configured project (a side, landing/cross.ts), the side's slice worktree
# and branches, run with this worktree's own command (plain risa there runs the
# subproject's pinned release), and the side's check, formatter and stack port.
# A lookup that refuses prints its line and exits 1. No Repo: today's names.
wt=$loops/$topic-$n slice_branch=$slice_prefix$topic/$n prd_branch=$prd_prefix$topic
side_line="" side_config="" scope=$topic
note_cmd="$backlog_cmd note ${backlog_id_prefix}<n> \"...\""
cross_cli=$(dirname "$0")/landing/cross.ts
repo=$(node "$cross_cli" repo "$n" <<<"$plan_text") || exit 1
if [[ -n $repo && $repo != "$project_name" ]]; then
  side_project=$(node "$cross_cli" project "$repo") || exit 1
  side_main=$(sed -n 's/^main=//p' <<<"$side_project")
  side_config=$(sed -n 's/^config=//p' <<<"$side_project")
  side_names=$(node "$cross_cli" names "$project_name" "$topic" --main "$side_main" --slice "$n") || exit 1
  wt=$(sed -n 's/^sliceWorktree=//p' <<<"$side_names")
  slice_branch=$(sed -n 's/^slice=//p' <<<"$side_names")
  prd_branch=$(sed -n 's/^prd=//p' <<<"$side_names")
  # The side's commit-msg hook wants the side's topic as scope; the slice's
  # items live in the home's backlog, which a command run in the side's
  # worktree wouldn't find, so the note runs from the home's worktree.
  scope=$(sed -n 's/^topic=//p' <<<"$side_names")
  note_cmd="(cd $here && $note_cmd)"
  prd_cmd=$here/bin/risa
  side_get() { RISA_CONFIG=$side_config node "$(dirname "$0")/config/config.mjs" get "$1" 2>/dev/null || true; }
  side_check=$(side_get commands.check)
  check_cmd=${side_check:-$check_cmd}
  format_cmd=$(side_get commands.format)
  side_line=$'\n'"- **This slice is in $repo, a subproject:** run every Risa command there as \`$prd_cmd\`, this topic's own Risa (plain \`risa\` runs the subproject's pinned release)."
fi
# A re-spawned agent (--continue) takes a slice slot as commands/new.sh's starts do (RISA-2912): it
# claims one on the slice's worktree (a side slice's in the side, counted against the side's
# main) and waits, saying so on stderr, while the machine's slices fill the budget, at most
# RISA_SLICE_WAIT seconds; a slot taken is handed on (--keep) to hold until the agent is live.
# The queue folder is commands/new.sh's. A missing budget module or a reading that fails stops it.
if [[ -n $continuing ]]; then
  budget_cli=$(dirname "$0")/dispatch/slice-budget.ts
  if [[ ! -f $budget_cli ]]; then
    echo "slice $topic-$n: --continue can't take a slice slot: $budget_cli is missing (reinstall Risa)" >&2
    exit 1
  fi
  sb_queue=${RISA_SLICE_QUEUE-}
  [[ -n $sb_queue ]] || sb_queue="$(dirname "${machine_file:-$loops/machine.json}")/.slice-queue"
  sb_max=${RISA_SLICE_WAIT:-1800}
  [[ $sb_max =~ ^[0-9]+$ ]] || sb_max=1800
  sb_t0=$(date +%s) sb_said="" sb_state=""
  while :; do
    sb_rc=0
    sb_line=$(node "$budget_cli" --main "${side_main:-$main}" --claim "$wt" --state "$sb_queue") || sb_rc=$?
    if ((sb_rc != 0)); then
      echo "slice $topic-$n: --continue couldn't read the slice budget or claim a slot (dispatch/slice-budget.ts exited $sb_rc)" >&2
      exit 1
    fi
    read -r sb_state sb_count sb_budget _ sb_live <<<"$sb_line"
    [[ $sb_state == full ]] || break
    sb_waited=$(($(date +%s) - sb_t0))
    if [[ -z $sb_said ]]; then
      echo "slice $topic-$n: waiting up to ${sb_max}s for a slice slot ($sb_count of $sb_budget live, held by ${sb_live//,/, }; RISA_SLICE_WAIT) before the --continue prompt…" >&2
      sb_said=1
    fi
    if ((sb_waited >= sb_max)); then
      echo "slice $topic-$n: gave up waiting for a slice slot after ${sb_waited}s (still $sb_count of $sb_budget): the prompt follows anyway" >&2
      break
    fi
    sleep "${RISA_LOAD_POLL:-15}"
  done
  [[ -z $sb_said || $sb_state == full ]] ||
    echo "slice $topic-$n: a slice slot came free after $(($(date +%s) - sb_t0))s ($sb_count of $sb_budget)" >&2
  [[ $sb_state == full ]] || node "$budget_cli" --keep "$wt" --state "$sb_queue" ||
    echo "slice $topic-$n: couldn't hand on the slot claim in $sb_queue/.claims: it holds a slot until it expires" >&2
fi
# The slice's section and what it needs from the plan and PRD; empty when the
# plan has no such slice, and then the agent reads the files.
prd_file=""
[[ -n $prd_read ]] && prd_file=$here/$plans_dir/$topic-prd.md
# Both slice-brief.ts calls read the ids with the config this prompt reads (config_at),
# the project's whose plan it is, never the tool's own (RISA-3202).
config_where || true
brief_config=${config_at:-${RISA_CONFIG:-}}
brief=$(RISA_CONFIG=$brief_config node "$(dirname "$0")/prompts/slice-brief.ts" "$n" "$topic" ${prd_file:+--prd "$prd_file"} <<<"$plan_text" 2>/dev/null || true)
if [[ -n $brief ]]; then
  if [[ -n $prd_read ]]; then
    from="$plans_dir/$topic-plan.md and $plans_dir/$topic-prd.md" whole="the whole plan or PRD"
  else
    from="$plans_dir/$topic-plan.md" whole="the whole plan"
  fi
  read_line="Your slice's section and what it needs from $from${no_prd:-} are at the end of this prompt: work from them, and open $whole only for a question they leave. Then read the docs its Reads field names."
else
  read_line="Then read ${prd_read}slice $n in $plans_dir/$topic-plan.md${no_prd:-}, then the docs its Reads field names."
fi
# How a commit subject ends: the slice's backlog ids from its Build label, else the
# topic's open item whose notes name the slice, else its one open item (the main
# checkout's backlog, a side's slice included), else, of several, the one whose title
# its heading or Build shares most words with; never an id the slice's text only mentions (slice-brief.ts --commit,
# RISA-2002, RISA-2644, RISA-3256, RISA-2090).
# Either step failing still writes the brief, without items, but says why on
# stderr (RISA-2776) and in the brief (RISA-3256).
topic_items_err=$(mktemp "${TMPDIR:-/tmp}/slice-items.XXXXXX")
topic_arg=(--topic-items)
if ! topic_items=$(cd "$main" && backlog_run list --prd "$topic" --json --notes 2>"$topic_items_err"); then
  # Node's error line, not its stack; else the whole stderr on one line; else the exit.
  cause=$(grep -m1 -E '^[A-Za-z]*Error:' "$topic_items_err" || true)
  [[ -n $cause ]] || cause=$(tr '\n' ' ' <"$topic_items_err" | sed 's/  */ /g; s/^ //; s/ $//')
  echo "slice: couldn't read $topic's backlog items: ${cause:-backlog list failed}" >&2
  topic_items=${cause:-backlog list failed}
  topic_arg=(--topic-items-error)
fi
rm -f "$topic_items_err"
commit_tail=$(RISA_CONFIG=$brief_config node "$(dirname "$0")/prompts/slice-brief.ts" "$n" "$topic" --commit "${topic_arg[@]}" "$topic_items" <<<"$plan_text" || true)
# Once the worktree exists, what it really has wins (commands/new.sh decides).
if [[ -f $wt/.env.loop ]]; then
  if grep -q '^SLOT=[0-9]' "$wt/.env.loop"; then stack=yes; else stack=no; fi
fi
if [[ $stack == yes ]]; then
  # Where the stack puts the dev server's port, when the config says.
  if [[ -n $side_config ]]; then port_env=$(side_get stack.portEnv); else port_env=$(config_get stack.portEnv 2>/dev/null || true); fi
  stack_line="- Your stack's slot and ports are in \`.env.loop\`${port_env:+ and \`$port_env\` (\`WEB_PORT\`)}. \`$prd_cmd serve\` runs your dev server in the background."
else
  stack_line="- Your worktree has no Docker stack. \`$prd_cmd check\` still runs everything it needs: integration tests use your own database on the shared test Postgres (created on first use). The dev server and browser checks need a stack: \`$prd_cmd stack up\` adds one (tell your orchestrator) and your hand-off's read takes it down."
fi
# The formatter's line, after the check's, when the config names one.
format_line=""
[[ -z $format_cmd ]] ||
  format_line=$'\n'"- **Before each check, format the files you changed and commit what it changes:** \`$format_cmd \$(git diff --name-only --diff-filter=d $prd_branch)\` (a format failure is the slice check's commonest miss)."
# The slice check's tests: the Check: field's files when the config the check runs
# under runs one file (commands.testFile), else the unit tests and what was touched.
if [[ -n $side_config ]]; then test_file=$(side_get commands.testFile); else test_file=$(config_get commands.testFile 2>/dev/null || true); fi
if [[ -n $test_file ]]; then
  slice_tests="the test files your slice's \`Check:\` field names (\`commands.testFile\`)"
else
  slice_tests="every unit test and only the integration and component test files you added or edited"
fi
# Whether the slice's rerun on Opus is recorded (sessions/slice-redo.ts), in the checkout
# whose log and branches are the slice's (a side's for a side slice); a failed read says so
# on stderr and the prompt treats the slice as not rerun.
rerun_main=${side_main:-$main}
rr_rc=0
rerun=$(node "$(dirname "$0")/sessions/slice-redo.ts" model "$rerun_main" "$scope" "$n") || rr_rc=$?
if ((rr_rc != 0)); then
  echo "slice $topic-$n: couldn't read whether its rerun is recorded (sessions/slice-redo.ts model exited $rr_rc): the prompt treats it as not rerun; check $topic's rerun log before starting" >&2
  rerun=""
fi
planned_model=$(node "$fields_cli" "$n" --get model <<<"$plan_text" 2>/dev/null)
# The Sonnet attempt's tag and base: the first parent of the oldest first-parent merge on the
# topic branch that brought the attempt in (its second parent on the tag's own first-parent
# line, so never an earlier slice's merge or a sync), else where the two branches meet.
# No tag (the slice had no branch to keep): no attempt to review.
attempt_tag="" attempt_base=""
if [[ -n $rerun ]] && git -C "$rerun_main" rev-parse --verify --quiet "refs/tags/sonnet-attempt/$scope/$n" >/dev/null; then
  attempt_tag=sonnet-attempt/$scope/$n
  attempt_base=$(awk 'NR == FNR { own[$1] = 1; next } $3 in own { base = $2 } END { print base }' \
    <(git -C "$rerun_main" rev-list --first-parent "$attempt_tag") \
    <(git -C "$rerun_main" log --first-parent --merges --format='%H %P' "$prd_branch"))
  [[ -n $attempt_base ]] || attempt_base=$(git -C "$rerun_main" merge-base "$prd_branch" "$attempt_tag" || true)
fi
# A code-blocker rerun's brief (sessions/slice-redo.ts redoBriefPath, RISA-3100): the
# first thing the agent reads, while one is recorded for the slice; a headless fresh
# start that leads with its text (RISA_REDO_BRIEF_LED) doesn't name it again.
redo_brief_line=""
if [[ -z ${RISA_REDO_BRIEF_LED:-} ]]; then
  # Empty output means no brief; a failed read says so on stderr, never passing as none.
  rb_rc=0
  redo_brief=$(node "$(dirname "$0")/sessions/slice-redo.ts" brief "$rerun_main" "$scope" "$n") || rb_rc=$?
  ((rb_rc == 0)) ||
    echo "slice $topic-$n: couldn't read whether a code-blocker redo brief is recorded (sessions/slice-redo.ts brief exited $rb_rc): the prompt names none; check $topic's rerun log before starting" >&2
  [[ -z $redo_brief ]] ||
    redo_brief_line=$'\n'"- **Read $redo_brief first, before anything else:** this slice reruns on opus, and that file says why (a code review's blockers, or the reason it stepped up). Build the slice so each is answered."
fi
[[ -z $side_line ]] || section side
[[ -z $redo_brief_line ]] || section redo-brief
[[ -z $test_file ]] || section test-file
cat <<EOF
You are the agent for slice $n of the "$topic" PRD.

- Your worktree is $wt, on branch $slice_branch (from $prd_branch). \`cd\` there in every shell and work only there; Read, Edit and Write use absolute paths inside it. $no_enter_worktree$side_line$redo_brief_line
- $agents_doc (the core) is already in your context (CLAUDE.md loads it); Read it only if it isn't. $read_line A Reads entry that names a role's doc (loop, planner, machinery, …), even by its file, means \`$prd_cmd doc <role>\`. $agents_doc's _Area index_ finds any other rule you need.
- This slice's fields, from the plan:
$fields
EOF
if [[ -n $warnings ]]; then
  section fields-warning
  cat <<EOF
- The plan's fields for slice $n are incomplete ($warnings), so the defaults apply: no stack and nothing extra to read. If that looks wrong, ask your orchestrator.
EOF
fi
[[ $stack != yes ]] || section stack
[[ -z $format_line ]] || section format
cat <<EOF

**Commands** (your most used):
- \`$prd_cmd check\`: the slice check
- \`$prd_cmd job\`: long work and its waits
- \`$prd_cmd stack\`: your stack
- \`$prd_cmd doc\`: your handbook
- \`$prd_cmd bye\`: the end checks
- Every command has \`--help\`.

- Build only slice $n. Leave other slices' regions and files alone.
- Read your handbook ($(role_doc loop) prints it) and follow it exactly: its _Loop rules_, the rules across PRDs it points to, and the _Hand-off_ format for your final message.
- **Batch your turns:** independent reads, greps, commands and edits go in one turn, and a file under about 400 lines is read whole, not in \`sed -n\` chunks (your handbook's _Reads and turns_).
$stack_line Delete any scratch scripts before you commit.
- Check with \`$prd_cmd check --quick "slice hand-off"\` (it needs a clean tree, so commit first), never a bare \`$check_cmd\`. On your slice branch it is the slice check: typecheck, lint, format, then $slice_tests (and the tooling tests when you change the tooling). Run no other component test or browser check: the orchestrator runs the rest and sends you what breaks. Run it as a job in the foreground, with a Bash timeout of 200000 ms: \`$prd_cmd job run --label "slice check" --timeout 170 -- $prd_cmd check --quick "slice hand-off"\`. It prints \`job <id>\`; on 75 run \`$prd_cmd job wait <id> --timeout 170\` the same way, again on each 75. That is its one wait: never \`job list\`, \`tail\`, \`$prd_cmd wait check\` or \`pgrep -f\`. Any other command likely past about 2 minutes runs in the background, \`$prd_cmd job run --label <what> -- <command>\` with \`run_in_background\`, and its notification ends the wait. A wait on something outside your slice (an outage clearing, a commit reaching the trunk) is declared, never a hand-written loop: \`$prd_cmd job watch --tell orchestrator:$topic\`, then the \`$prd_cmd job wait <id>\` line it prints in the background; the watch reads it as a known wait.$format_line
- **Wait, never poll.** The slice check waits only in its foreground steps (\`$prd_cmd job run --timeout 170\`, then \`$prd_cmd job wait <id> --timeout 170\` on 75), a background job only for its notification, never by polling it with \`sleep\`, a loop of status calls or a repeated \`$prd_cmd status\`/\`gh run view\` turn. After your hand-off, a turn woken by nothing new ends at once.
- **After a failed check:** fix what its digest names, rerun only the commands it names (the failing test file, the formatter, the lint), then run the slice check once more. Read \`.loops/.check-last.log\` only when the digest isn't enough; never re-read the plan, PRD or handbook for a check failure.
- **Never end your turn before your hand-off is written:** a turn that ends while a check runs stops you with no hand-off.
- **Past about 10 reads into unfamiliar code, hand the exploration to one Explore helper** and take back only its conclusion (your handbook's _Loop rules_).
- Commit subjects are Conventional Commits with the topic as scope: \`feat($scope): …\`, \`fix($scope): …\`, \`test($scope): …\`$commit_tail. The commit-msg hook refuses anything else.
- You may update your backlog items' notes (\`$note_cmd\`). Don't claim, land or reassign items; your orchestrator does that.
- **Your hand-off releases your stack:** your orchestrator's read of it takes your stack down, so leave it up; then wait: the orchestrator may send back a failure from the wave's CI run.
$(report_rule)
- **A message of just 'bye'**: first the checks $(role_doc loop) names under _Bye_, then run \`$prd_cmd bye\` (a slice only reports; it ends no session). Clean: send your hand-off. Otherwise send your orchestrator the open things it lists and wait for its word on each.
- **A fix request is these steps and nothing else:** \`$prd_cmd stack up\` if your slice uses a stack; \`git merge --no-ff -m "chore($topic): merge $prd_branch for a fix" $prd_branch\` (the one merge you make); a new commit with the fix; \`$prd_cmd job run --label "slice check" --timeout 170 -- $prd_cmd check --quick "slice fix"\` on your own tests, in the foreground as above; a new hand-off line. Your orchestrator merges it again.
EOF
if [[ -n $attempt_tag ]]; then
  section rerun
  cat <<EOF

**This is an Opus rerun of a Sonnet attempt.** The attempt's commits are \`git log --oneline $attempt_base..$attempt_tag\` (diff: \`git diff $attempt_base $attempt_tag\`), on this branch and, after a code review, merged into \`$prd_branch\`. Review each against the acceptance criteria and keep, fix or undo it; the brief, if any, says why it was rerun. Don't hand off on the attempt's work as it stands without that review.
EOF
elif [[ $planned_model == sonnet && -z $rerun ]]; then
  section step-up
  cat <<EOF

**Stepping up:** if an edit the plan doesn't spell out, a no-go area ($(role_doc slice-rules "No-go areas")) the slice turns out to touch, or a check failure you can't explain stops you, commit what you have, run \`$prd_cmd step-up "<why>"\` and end with the two lines it prints as your hand-off.
EOF
fi
if [[ -n $continuing ]]; then
  # On a rerun, the rerun section stands in for the lines that trust the committed work.
  if [[ -n $attempt_tag ]]; then
    did_line="- Read what isn't committed: \`git status\` and \`git diff\`. Uncommitted changes are its work too: keep them unless they're broken."
    trust_lines=""
  else
    did_line="- Read what it did: \`$log_cmd --oneline $prd_branch..HEAD\`, \`git status\`, \`git diff $prd_branch...HEAD\` (what's committed) and \`git diff\` (what isn't). Uncommitted changes are its work too: keep them unless they're broken."
    trust_lines=$'\n'"- Check that against the slice's acceptance criteria and finish what's missing from there. Don't start over, and don't redo committed work."
    trust_lines+=$'\n'"- If everything is committed and \`$prd_cmd check\` (or \`--quick\`) passes, don't rebuild: run whatever the slice's checks still need, and write the hand-off from the branch (its commits are the record)."
  fi
  section continue
  cat <<EOF

**You're continuing slice $n, not starting it.** An earlier agent worked in this worktree and was interrupted (a restart, a crash or a usage limit), and its hand-off was lost, or it ended after its hand-off and was restarted for a message. Before writing any code:
- **Mailbox first:** run \`$prd_cmd messages\` (your undone messages). An undone fix request there (a CI failure, a review blocker sent after the hand-off) is the work: run the fix request steps above before anything else, then mark it done (\`$prd_cmd messages --done <id>\`). The bullets below are for a slice with no such message.
- **Jobs first:** run \`$prd_cmd job list --mine\` before running any check again. Re-attach to a \`running\` one (a check the earlier agent started) with \`$prd_cmd job wait <id> --timeout 170\` in the foreground (a Bash timeout of 200000 ms; again on each 75); read an ended one's result with \`$prd_cmd job show <id>\`.
$did_line$trust_lines
EOF
fi
if [[ -n $brief ]]; then
  section brief
  printf '\nSlice %s, from %s:\n\n%s\n' "$n" "$from" "$brief"
fi
