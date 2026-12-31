# shellcheck shell=bash
# Whether a branch's PR asks for a Codex review (RISA-4567): sourced by pr.sh and review.sh
# after shared/lib.sh. The row and the flags are read as a landing reads them (landing/code-row.ts;
# landing/codex-types.ts), so the ask, the wait and the landing's gate agree.
# Callers set $branch and $topic; $codex_die names review.sh's own refusal (die by default).

# code_row_read → code_row, once: standing (the registry row's flag), builder (that flag and
# `builder` too: a fix topic one builder builds, whose landing has a code review as a topic's
# has, RISA-4689), topic (no flag `standing`, no registry or no row, as commands/skeptic-front.ts's gate
# reads them) or unread (code_row_why).
code_row="" code_row_why=""
code_row_read() {
  [[ -z $code_row ]] || return 0
  local out errf read rc=0
  errf=$(mktemp "${TMPDIR:-/tmp}/risa-land-row.XXXXXX")
  out=$(cd "$main" && backlog_run prd show "$topic" --json 2> "$errf") || rc=$?
  read=$(node "$loops_lib_dir/landing/code-row.ts" "$topic" "$rc" "$errf" <<< "$out") ||
    read=$'unread\nlanding/code-row.ts failed'
  rm -f "$errf"
  code_row=${read%%$'\n'*} code_row_why=""
  [[ $read != *$'\n'* ]] || code_row_why=${read#*$'\n'}
}
# codex_asked → succeeds when $branch's PR type asks Codex (landing/codex-types.ts codexFor), and sets
# codex_why to what decided it. The row is read only when the answer hangs on it. Asked once; a config
# that doesn't load stops the script.
codex_said="" codex_why=""
codex_asked() {
  local kind=prd
  [[ $branch != "$hotfix_prefix"* ]] || kind=hotfix
  if [[ -z $codex_said ]]; then
    codex_said=$(node "$loops_lib_dir/landing/codex-types.ts" for "$kind" "$code_row" "$topic") &&
      if [[ $codex_said == row ]]; then
        code_row_read
        codex_said=$(node "$loops_lib_dir/landing/codex-types.ts" for "$kind" "$code_row" "$topic")
      fi || "${codex_die:-die}" "which PR types ask Codex couldn't be read (landing/codex-types.ts)"
  fi
  codex_why=${codex_said#* }
  [[ $codex_said == on\ * ]]
}
