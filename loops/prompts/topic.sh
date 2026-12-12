# shellcheck shell=bash
# prompts/topic.sh: what the orchestrator, plan and slice prompts share about
# their topic, sourced by prompt.sh before the kind's file: here (this
# worktree's top), has_prd (a topic may have no PRD), and store_topic
# (set for a store topic, below). The words are shared.md's rules; prd_read
# and no_prd hold two of them for the slice prompt, still worded in bash.
#
# A topic may have no PRD (the fixes-ui, fixes-tooling, fixes-perf, fixes-bug and fixes-nit topics): then its plan is the whole spec.
here=$(git rev-parse --show-toplevel 2>/dev/null || echo "$main")
has_prd=""
[[ ! -f $here/$plans_dir/$topic-prd.md ]] || has_prd=1
prd_read="" no_prd=""
if [[ $kind == slice ]]; then
  if [[ -n $has_prd ]]; then
    prd_read=$(fragment prd-read)
  else
    no_prd=$(fragment no-prd)
  fi
fi
# A store topic, for the orchestrator and the planner (inbox.planning on, and
# this worktree's pulled copy reading saved or unsaved: the plan's home): its plan
# files here are the store's, saved instead of committed. Best effort: a status that
# fails leaves it unset, as does a repo topic or the setting off.
store_topic=""
if [[ ($kind == orchestrator || $kind == plan) && $(config_get inbox.planning 2>/dev/null || true) == true ]]; then
  store_status=$(cd "$here" && backlog_run plans status "$topic" --dir "$here" 2>/dev/null) || true
  if [[ $store_status == saved || $store_status == "unsaved: "* ]]; then
    store_topic=1
    # The planner's checkout is detached at the trunk (commands/new.sh): a branch only for area docs.
    [[ $kind != plan ]] || switch store-planner
  fi
fi
