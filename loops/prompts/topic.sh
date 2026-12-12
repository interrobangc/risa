# shellcheck shell=bash
# prompts/topic.sh: what the orchestrator, plan and slice prompts share about
# their topic, sourced by prompt.sh before the kind's file: here (this
# worktree's top), prd_read and no_prd (a topic may have no PRD), fix_line
# (a fixes topic's extra rule), store_plan_line (a store topic's, below) and
# store_topic (set for one). The words are shared.md's rules of those names; the
# variables hold them for the prompts still worded in bash.
#
# A topic may have no PRD (the fixes-ui, fixes-tooling, fixes-perf, fixes-bug and fixes-nit topics): then its plan is the whole spec.
here=$(git rev-parse --show-toplevel 2>/dev/null || echo "$main")
prd_read="" no_prd=""
if [[ $kind == orchestrator || $kind == slice ]]; then
  if [[ -f $here/$plans_dir/$topic-prd.md ]]; then
    prd_read=$(fragment prd-read)
  else
    no_prd=$(fragment no-prd)
  fi
fi
fix_line=""
[[ $kind != orchestrator || $topic != fixes-* ]] || fix_line=$(fragment fixes-topic)
# A store topic's rule, for the orchestrator and the planner (inbox.planning on, and
# this worktree's pulled copy reading saved or unsaved: the plan's home): its plan
# files here are the store's, saved instead of committed. Best effort: a status that
# fails leaves it empty, as does a repo topic or the setting off. With its newline,
# so the orchestrator prints it as a line of its own, or nothing.
store_plan_line="" store_topic=""
if [[ ($kind == orchestrator || $kind == plan) && $(config_get inbox.planning 2>/dev/null || true) == true ]]; then
  store_status=$(cd "$here" && backlog_run plans status "$topic" --dir "$here" 2>/dev/null) || true
  if [[ $store_status == saved || $store_status == "unsaved: "* ]]; then
    store_topic=1
    # The planner's checkout is detached at the trunk (commands/new.sh): a branch only for area docs.
    if [[ $kind == plan ]]; then
      switch store-planner
    else
      store_plan_line=$(fragment store-topic)$'\n'
    fi
  fi
fi
