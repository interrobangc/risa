# shellcheck shell=bash
# prompts/topic.sh: what the orchestrator, plan and slice prompts share about
# their topic, sourced by prompt.sh before the kind's file: here (this
# worktree's top), prd_read and no_prd (a topic may have no PRD), fix_line
# (a fixes topic's extra rule), store_plan_line (a store topic's, below) and
# store_topic (set for one).
#
# A topic may have no PRD (the fixes-ui, fixes-tooling, fixes-perf, fixes-bug and fixes-nit topics): then its plan is the whole spec.
here=$(git rev-parse --show-toplevel 2>/dev/null || echo "$main")
if [[ -f $here/$plans_dir/$topic-prd.md ]]; then
  prd_read="$plans_dir/$topic-prd.md and "
else
  prd_read=""
  no_prd=" (there's no $plans_dir/$topic-prd.md: the plan is the whole spec)"
fi
fix_line=""
if [[ $topic == fixes-* ]]; then
  bt='`'
  fix_line=" **This is a fixes topic:** before each wave, append one slice per waiting item (${bt}$backlog_cmd list${bt}, status triaged, prd=$topic) to $plans_dir/$topic-plan.md (numbered on from ${bt}$prd_cmd status-trim $topic --next${bt}, which counts its history too), each with ${bt}Reads: $plans_dir/fixes-rules.md${bt}. Its _Status_ slice table keeps its header and separator with no slice in flight (an idle hand-over says so beside it, never in its place). Leave for a later wave any fix that would touch a running topic's hot files (${bt}$backlog_cmd prd list${bt}). An item you leave unsliced for any other reason never stays triaged, which counts as waiting and restarts the topic (RISA-2759): set it blocked with a note naming what unblocks it (${bt}$backlog_cmd set <id> status=blocked --note \"<what unblocks it>\"${bt}), or, when that is an event ${bt}$prd_cmd job watch${bt} can see, name it in a declared wait (${bt}--note <id>${bt}); drop a declined one with its reason (${bt}status=dropped --note \"<why>\"${bt}). Once the wave's slices are written, set your row's hot files to the path prefixes they will touch: ${bt}$backlog_cmd prd set $topic hot=<path prefixes>${bt}."
fi
# A store topic's rule, for the orchestrator and the planner (inbox.planning on, and
# this worktree's pulled copy reading saved or unsaved: the plan's home): its plan
# files here are the store's, saved instead of committed. Best effort: a status that
# fails leaves it empty, as does a repo topic or the setting off. With its newline,
# so a prompt prints it as a line of its own, or nothing.
store_plan_line="" store_topic=""
if [[ ($kind == orchestrator || $kind == plan) && $(config_get inbox.planning 2>/dev/null || true) == true ]]; then
  store_status=$(cd "$here" && backlog_run plans status "$topic" --dir "$here" 2>/dev/null) || true
  if [[ $store_status == saved || $store_status == "unsaved: "* ]]; then
    bt='`'
    store_topic=1
    # The planner's checkout is detached at the trunk (new.sh): a branch only for area docs.
    store_land="${bt}land${bt} of a plan branch with nothing committed lands nothing."
    [[ $kind != plan ]] ||
      store_land="this checkout is detached at $trunk, with no branch: make one (${bt}git switch -c $plan_prefix$topic${bt}) only to change area docs, and ${bt}land $plan_prefix$topic${bt} (below) finishes the plan."
    store_plan_line="- **This is a store topic:** $plans_dir/$topic-prd.md, $plans_dir/$topic-plan.md and $plans_dir/$topic-history.md in this worktree are the inbox store's copies, excluded from git. Wherever this prompt says to commit them (_Status_, ${bt}status-trim${bt}'s files, appended slices, \"both files\"), run ${bt}$backlog_cmd plans save $topic -m \"<subject>\"${bt} instead; $store_land"$'\n'
  fi
fi
