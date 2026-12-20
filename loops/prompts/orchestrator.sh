# shellcheck shell=bash
# prompts/orchestrator.sh: prompt.sh orchestrator <topic> [--auto] [--resume],
# the PRD orchestrator in .loops/<topic>, or the builder of a builder topic (builder.sh). Its words are orchestrator.md. Sourced by prompt.sh after shared.sh
# and topic.sh, with $topic set.
auto="" resume=""
for flag in "${@:3}"; do
  case $flag in
    --auto) auto=1 ;;
    --resume) resume=1 ;;
    *) echo "orchestrator takes --auto and --resume, not $flag" >&2; exit 1 ;;
  esac
done
# The backlog session is named after the main checkout's folder, as Claude Code
# names a session: lowercased, each other character a dash.
fill session_base "$(basename "$main" | tr "[:upper:]" "[:lower:]" | tr -c "a-z0-9\\n" -)"
# A lander topic (fix-lander, PRD _The orchestrator's part_): lander_marker when this
# machine holds the topic's marker (dispatch/lander-store.ts writeMarker's file; no hub, no node),
# lander_topic when the row reads with the flag `lander` (empty when the read fails). The
# flag puts the section lander before the wave bullets; a marker with no flag read puts
# lander-hold in their place. Neither: the prompt is as before, byte for byte.
lander_marker="" lander_topic=""
[[ ! -f ${RISA_LANDER_DIR:-$main/.loops/.lander}/$topic.json ]] || lander_marker=1
lander_row=$(cd "$main" && backlog_run prd show "$topic" --json 2>/dev/null) || lander_row=""
[[ ! $lander_row =~ \"flags\":\[[^]]*\"lander\" ]] || lander_topic=1
# A topic row (skeptic-placement, PRD _The wave step_): no flag `standing`, read as
# lander_topic reads the row's flags; a read that fails counts as a topic, as land's
# code gate does. Its wave's code is reviewed before its tests, and Codex reviews its PR
# beside that; a `standing` row (a fix topic) has Codex's review alone. The reviewer is Opus; a row flagged
# code-skeptic-fable, skeptic-fable or design-fable reviews on Fable (RISA-2674, RISA-2677).
standing_row="" code_model=opus
[[ ! $lander_row =~ \"flags\":\[[^]]*\"standing\" ]] || standing_row=1
[[ ! $lander_row =~ \"flags\":\[[^]]*\"(code-skeptic-fable|skeptic-fable|design-fable)\" ]] || code_model=fable
# A builder topic (RISA-4686) has its own prompt, with the same flags: one session builds it
# whole. Switched here, where every start, reopen and rotation of a topic's session renders.
if [[ $(builder_topic) == true ]]; then
  # shellcheck source=prompts/builder.sh
  source "$prompts/builder.sh"
fi
[[ $topic != fixes-* ]] || section fixes-topic
[[ -z $prefs_doc ]] || section prefs-line
fix_topics_section
[[ -z $store_topic ]] || switch store-topic
[[ -z $doc_budget_cmd ]] || switch doc-budget
# The wave bullets: code's when the lander's marker stands and the row doesn't say so
# (lander-hold), else the orchestrator's, after the lander's when the row is a lander one.
if [[ -n $lander_marker && -z $lander_topic ]]; then
  section lander-hold
else
  [[ -z $lander_topic ]] || section lander
  if [[ -z $standing_row ]]; then section code-review; else section standing; fi
fi
fill bye_checks "$(role_doc orchestrator)"
section bye
[[ -z $resume ]] || section resume
# Unattended (--auto) or attended; attended and not resuming asks for the landing mode first.
if [[ -n $auto ]]; then
  section run-through
else
  section attended
  [[ -n $resume ]] || section ask-first
fi
fill code_model "$code_model"
print_prompt orchestrator
