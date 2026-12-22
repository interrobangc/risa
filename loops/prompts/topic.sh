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
# builder_topic → true when the topic is a builder's (sessions/builder-topic.ts, RISA-4686), else
# false, for the orchestrator's prompt and the planner's. It is told the project's config: an
# install would read its own. RISA_TOOL_DIR is a test's install (prompt-render.ts).
builder_topic() {
  RISA_CONFIG=$config_at node "${RISA_TOOL_DIR:-${loops_lib_dir%/*}}/loops/sessions/builder-topic.ts" "$topic" "$main"
}
# row_model <role> <row's JSON> → the model that role's one-shot run takes for the row's flags
# (roles/role.ts, from the install builder_topic's is); a row that didn't read has none.
row_model() {
  local flags="[]" told
  [[ ! $2 =~ \"flags\":(\[[^]]*\]) ]] || flags=${BASH_REMATCH[1]}
  told=$(node "${RISA_TOOL_DIR:-${loops_lib_dir%/*}}/loops/roles/role.ts" "$1" --when job --flags "$flags") || return 1
  fact model_claude "$told"
}
