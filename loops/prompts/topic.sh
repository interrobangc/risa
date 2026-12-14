# shellcheck shell=bash
# prompts/topic.sh: what the orchestrator, plan and slice prompts share about
# their topic, sourced by prompt.sh before the kind's file: here (this worktree's
# top), prd_file (the topic's PRD, empty with none; the section has-prd) and
# store_topic (set for a store topic, below; the planner's section store-planner).
here=$(git rev-parse --show-toplevel 2>/dev/null || echo "$main")
# A topic may have no PRD (the fix topics): then its plan is the whole spec. The one place
# that looks: the orchestrator's and the slice's words both go by has-prd.
prd_file=$here/$plans_dir/$topic-prd.md
if [[ -f $prd_file ]]; then switch has-prd; else prd_file=""; fi
# A store topic, for the orchestrator and the planner (inbox.planning on, and
# this worktree's pulled copy reading saved, unsaved or a new store topic with no files
# yet, RISA-3821: the plan's home): its plan
# files here are the store's, saved instead of committed. Best effort: a status that
# fails leaves it unset, as does a repo topic or the setting off.
store_topic=""
if [[ ($kind == orchestrator || $kind == plan) && $(config_get inbox.planning 2>/dev/null || true) == true ]]; then
  store_status=$(cd "$here" && backlog_run plans status "$topic" --dir "$here" 2>/dev/null) || true
  if [[ $store_status == saved || $store_status == "unsaved: "* || $store_status == "new store topic"* ]]; then
    store_topic=1
    # The planner's checkout is detached at the trunk (commands/new.sh): a branch only for area docs.
    [[ $kind != plan ]] || section store-planner
  fi
fi
