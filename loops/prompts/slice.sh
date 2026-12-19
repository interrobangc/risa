# shellcheck shell=bash
# prompts/slice.sh: prompt.sh slice <topic> <n> [--continue], the prompt an
# orchestrator gives a slice agent; its fields come from slice-fields.ts.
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
fields_cli=$(dirname "$0")/prompts/slice-fields.ts
# One node start reads the fields (RISA-3505): stdout and stderr serve the refusals,
# fields, warnings, stack and model below.
fields_err=$(mktemp "${TMPDIR:-/tmp}/slice-fields.XXXXXX")
fields_status=0
fields_out=$(node "$fields_cli" "$n" <<<"$plan_text" 2>"$fields_err") || fields_status=$?
fields_notes=$(<"$fields_err")
rm -f "$fields_err"
# A fixes plan's landed slices move to its history (status-trim, RISA-2546), and a
# landed slice is never restarted: one a plan that was read no longer has is refused
# (an unread plan keeps the warning and the defaults).
if [[ $topic == fixes-* && -n $plan_text ]] && grep -q 'no "Slice' <<<"$fields_notes"; then
  echo "slice $n is not in $plans_dir/$topic-plan.md: a landed slice is in $plans_dir/$topic-history.md (status-trim), and is never restarted" >&2
  exit 1
fi
if ((fields_status != 0)); then
  grep '^error' <<<"$fields_notes" >&2 || true
  exit 1
fi
fields=$(sed 's/^/  - /' <<<"$fields_out")
warnings=$(sed 's/^warning: slice [0-9]*: //' <<<"$fields_notes" | paste -sd ';' - | sed 's/;/; /g')
stack=$(sed -n 's/^Stack: //p' <<<"$fields_out")
# Where the slice works: this repo's worktree and branches; for a slice whose Repo
# names another configured project (a side, landing/cross.ts), the side's slice worktree
# and branches, run with this worktree's own command (plain risa there runs the
# subproject's pinned release), and the side's check, formatter and stack port.
# A lookup that refuses prints its line and exits 1. No Repo: today's names.
wt=$loops/$topic-$n slice_branch=$slice_prefix$topic/$n prd_branch=$prd_prefix$topic
side_config="" scope=$topic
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
  prd_cmd=$here/bin/risa
  side_get() { RISA_CONFIG=$side_config node "$(dirname "$0")/config/config.ts" get "$1" 2>/dev/null || true; }
  side_check=$(side_get commands.check)
  check_cmd=${side_check:-$check_cmd}
  format_cmd=$(side_get commands.format)
  fill prd "$prd_cmd"
  fill report_cmd "$prd_cmd"
  fill check "$check_cmd"
  [[ -z $format_cmd ]] || fill format "$format_cmd"
  fill repo "$repo"
  fill here "$here"
fi
# A re-spawned agent (--continue) takes a slice slot as commands/new.sh's starts do (RISA-2912): it
# claims one on the slice's worktree (a side slice's in the side, counted against the side's
# main) and waits, saying so on stderr, while the machine's slices fill the budget, at most
# RISA_SLICE_WAIT seconds; a slot taken is handed on (--keep) to hold until the agent is live.
# The queue folder is commands/new.sh's. A missing budget module or a reading that fails stops it.
# A start through commands/new.sh waited there already (RISA_SLICE_SLOT_HELD, RISA-3527): it
# waits once, and new.sh's exit hands its claim on. A rotation's successor finds the claim
# sessions/rotate-into.sh took while its predecessor held the slot (RISA-3646): held, no wait.
if [[ -n $continuing && -z ${RISA_SLICE_SLOT_HELD:-} ]]; then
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
# One node start writes both the brief and the commit subject's end (RISA-3619).
# The brief is the slice's section and what it needs from the plan and PRD (prd_file,
# topic.sh's); empty when the plan has no such slice, and then the agent reads the files.
# The ids are read with the config this prompt reads (config_at), the project's whose
# plan it is, never the tool's own (RISA-3202).
# How a commit subject ends: the slice's backlog ids from its heading, Item line or Build
# label, else the topic's open item whose notes name the slice, else its one open item (the
# main checkout's backlog, a side's slice included), else, with none open, its one finished
# item (RISA-3397, RISA-3447), else, of several, the one whose title
# its heading or Build shares most words with; never an id the slice's text only mentions (slice-brief.ts --commit,
# RISA-2002, RISA-2644, RISA-3256, RISA-2090).
# Either step failing still writes the brief, without items, but says why on
# stderr (RISA-2776) and in the brief (RISA-3256).
topic_items_err=$(mktemp "${TMPDIR:-/tmp}/slice-items.XXXXXX")
topic_arg=(--topic-items)
# A start through commands/new.sh has read them already (RISA_SLICE_ITEMS, backlog/start-read.ts;
# RISA-4554); with none, or a read that failed there, they are read here.
if [[ -n ${RISA_SLICE_ITEMS:-} && -f $RISA_SLICE_ITEMS ]]; then
  topic_items=$(<"$RISA_SLICE_ITEMS")
elif ! topic_items=$(cd "$main" && backlog_run list --prd "$topic" --json --notes 2>"$topic_items_err"); then
  # Node's error line, not its stack; else the whole stderr on one line; else the exit.
  cause=$(grep -m1 -E '^[A-Za-z]*Error:' "$topic_items_err" || true)
  [[ -n $cause ]] || cause=$(tr '\n' ' ' <"$topic_items_err" | sed 's/  */ /g; s/^ //; s/ $//')
  echo "slice: couldn't read $topic's backlog items: ${cause:-backlog list failed}" >&2
  topic_items=${cause:-backlog list failed}
  topic_arg=(--topic-items-error)
fi
rm -f "$topic_items_err"
config_where || true
brief_config=${config_at:-${RISA_CONFIG:-}}
brief_file=$(mktemp "${TMPDIR:-/tmp}/slice-brief.XXXXXX")
commit_tail=$(RISA_CONFIG=$brief_config node "$(dirname "$0")/prompts/slice-brief.ts" "$n" "$topic" --commit --brief-out "$brief_file" ${prd_file:+--prd "$prd_file"} "${topic_arg[@]}" "$topic_items" <<<"$plan_text" || true)
brief=$(<"$brief_file")
rm -f "$brief_file"
# Once the worktree exists, what it really has wins (commands/new.sh decides).
if [[ -f $wt/.env.loop ]]; then
  if grep -q '^SLOT=[0-9]' "$wt/.env.loop"; then stack=yes; else stack=no; fi
fi
# The stack's line names where it puts the dev server's port, when the config says.
if [[ $stack == yes ]]; then
  if [[ -n $side_config ]]; then port_env=$(side_get stack.portEnv); else port_env=$(config_get stack.portEnv 2>/dev/null || true); fi
  [[ -z $port_env ]] || {
    switch port-env
    fill port_env "$port_env"
  }
fi
# The slice check's tests: the Check: field's files when the config the check runs
# under runs one file (commands.testFile), else the unit tests and what was touched.
if [[ -n $side_config ]]; then test_file=$(side_get commands.testFile); else test_file=$(config_get commands.testFile 2>/dev/null || true); fi
# Whether the slice's rerun on Opus is recorded (sessions/slice-redo.ts), in the checkout
# whose log and branches are the slice's (a side's for a side slice); a failed read says so
# on stderr and the prompt treats the slice as not rerun.
rerun_main=${side_main:-$main}
# The same node start reads a code-blocker rerun's brief (below): RISA-3619.
rr_rc=0
redo_state=$(node "$(dirname "$0")/sessions/slice-redo.ts" state "$rerun_main" "$scope" "$n") || rr_rc=$?
rerun=$(sed -n 's/^model=//p' <<<"$redo_state")
if ((rr_rc != 0)); then
  echo "slice $topic-$n: couldn't read whether its rerun is recorded (sessions/slice-redo.ts model exited $rr_rc): the prompt treats it as not rerun; check $topic's rerun log before starting" >&2
  rerun=""
fi
planned_model=$(sed -n 's/^Model: //p' <<<"$fields_out")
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
redo_brief=""
if [[ -z ${RISA_REDO_BRIEF_LED:-} ]]; then
  # No brief= path means no brief; a read that printed no line says so on stderr, never
  # passing as none.
  redo_brief=$(sed -n 's/^brief=//p' <<<"$redo_state")
  grep -q '^brief=' <<<"$redo_state" ||
    echo "slice $topic-$n: couldn't read whether a code-blocker redo brief is recorded (sessions/slice-redo.ts brief exited $rr_rc): the prompt names none; check $topic's rerun log before starting" >&2
fi
fill n "$n"
fill topic "$topic"
fill worktree "$wt"
fill slice_branch "$slice_branch"
fill prd_branch "$prd_branch"
fill fields "$fields"
fill scope "$scope"
fill commit_tail "$commit_tail"
[[ -z $side_config ]] || section side
[[ -z $redo_brief ]] || {
  section redo-brief
  fill redo_brief "$redo_brief"
}
[[ -z $test_file ]] || section test-file
# A slice slice-session.ts starts headless (RISA_SLICE_HEADLESS) waits on a long check in the
# background, woken by its notification; a subagent slice ends with its turn, so it re-waits in
# the foreground on each 75 (RISA-3695).
[[ -z ${RISA_SLICE_HEADLESS:-} ]] || section headless
if [[ -n $warnings ]]; then
  section fields-warning
  fill warnings "$warnings"
fi
[[ $stack != yes ]] || section stack
[[ -z $format_cmd ]] || section format
if [[ -n $attempt_tag ]]; then
  section rerun
  fill attempt_tag "$attempt_tag"
  fill attempt_base "$attempt_base"
elif [[ $planned_model == sonnet && -z $rerun ]]; then
  section step-up
fi
# On a rerun, the rerun section stands in for the continue lines that trust the committed work.
[[ -z $continuing ]] || section continue
if [[ -n $brief ]]; then
  section brief
  fill brief "$brief"
fi
print_prompt slice
