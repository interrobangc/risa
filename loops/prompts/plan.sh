# shellcheck shell=bash
# prompts/plan.sh: prompt.sh plan <topic> [--auto] [B-n …], the planning
# session in .loops/plan-<topic>. Sourced by prompt.sh after shared.sh and
# topic.sh, with $topic set.
auto="" items=""
for a in "${@:3}"; do
  case $a in
    --auto) auto=1 ;;
    "$backlog_id_prefix"[0-9]* | "${backlog_former_prefix:-$backlog_id_prefix}"[0-9]*) items+="${items:+ }$(backlog_id_normalize "$a")" ;;
    *) echo "plan takes --auto and ${backlog_id_prefix}<n> ids, not $a" >&2; exit 1 ;;
  esac
done
# The project's preferences, when it keeps them, are read before exploring.
# With inbox.planning on, the worktree's copy is pulled from the store (commands/new.sh): a rule
# written there is kept by saving it back, never by a commit.
if [[ -n $prefs_doc ]]; then
  switch preferences
  [[ $(config_get inbox.planning 2>/dev/null || true) != true ]] || switch preferences-saved
fi
# The plan's one review pass (skeptic-placement, PRD _The planner's flow_): on Fable for a
# row flagged plan-skeptic-fable, skeptic-fable or design-fable (RISA-2677), else Opus, the row read as the orchestrator prompt
# reads it; a read that fails counts as no flag.
plan_row=$(cd "$main" && backlog_run prd show "$topic" --json 2>/dev/null) || plan_row=""
plan_model=opus plan_model_name=Opus
[[ ! $plan_row =~ \"flags\":\[[^]]*\"(plan-skeptic-fable|skeptic-fable|design-fable)\" ]] || { plan_model=fable plan_model_name=Fable; }
builder_row=""
[[ $(builder_topic) != true ]] || builder_row=--builder
# The plan skeptic's checklist, before the planner writes (RISA-1661): the brief's own text
# (asks/skeptic.ts checklist plan); with the doc unreadable the bullet is dropped, not the prompt.
plan_checklist=$(RISA_CONFIG=${config_at:-${RISA_CONFIG:-}} node "$loops_lib_dir/asks/skeptic.ts" checklist plan ${builder_row:+"$builder_row"} 2>/dev/null || true)
[[ -z $auto ]] || section run-through
# A builder topic's plan (the row's flag builder, RISA-4686) has parts, not slices.
[[ -z $builder_row ]] || section builder
[[ -z $plan_checklist ]] || {
  fill plan_checklist "$plan_checklist"
  section checklist
}
# A store topic's planner (topic.sh): a checkout detached at the trunk, its plan saved
# to the store, and land finishing it; a repo topic's commits on its plan branch.
[[ -z $store_topic ]] || section store-topic
[[ -z $items ]] || {
  switch ids
  fill items "$items"
}
fill plan_model "$plan_model"
fill plan_model_name "$plan_model_name"
fill check_plan "$(printf %q "$loops_lib_dir/check-plan.mjs")"
fill bye_checks "$(role_doc planner)"
section bye
print_prompt plan
