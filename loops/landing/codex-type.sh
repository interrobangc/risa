# shellcheck shell=bash
# Whether a branch's PR asks for a Codex review (RISA-4567): sourced by pr.sh, review.sh and
# land.sh after shared/lib.sh, so the ask, the wait and the landing's gate agree. The flags are
# `codexReview` in the project's and the machine's config (landing/codex-types.ts).
# Callers set $branch and $topic; $codex_die names review.sh's own refusal (die by default).

# code_row_read → code_row, once: standing (the registry row's flag), builder (that flag and
# `builder` too: a fix topic one builder builds, whose landing has a code review as a topic's
# has, RISA-4689), topic (no flag `standing`, no registry or no row, as commands/skeptic-front.ts's gate
# reads them) or unread (code_row_why).
code_row="" code_row_why=""
code_row_read() {
  [[ -z $code_row ]] || return 0
  local out errf err rc=0
  errf=$(mktemp "${TMPDIR:-/tmp}/risa-land-row.XXXXXX")
  out=$(cd "$main" && backlog_run prd show "$topic" --json 2> "$errf") || rc=$?
  err=$(cat "$errf")
  rm -f "$errf"
  if ((rc)); then
    if grep -qE " doesn't exist \(is .* checked out there\?\)$|has no \".+\" table$" <<< "$err" ||
      grep -qF "no PRD row \"$topic\"" <<< "$err"; then
      code_row=topic
    else
      code_row=unread code_row_why=$(head -1 <<< "${err:-exit $rc}")
    fi
    return 0
  fi
  rc=0
  node -e 'let r; try { r = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch { process.exit(2); }
    const has = (f) => Array.isArray(r?.flags) && r.flags.includes(f);
    process.exit(!has("standing") ? 1 : has("builder") ? 3 : 0)' <<< "$out" || rc=$?
  case $rc in
    0) code_row=standing ;;
    1) code_row=topic ;;
    3) code_row=builder ;;
    *) code_row=unread code_row_why="its JSON didn't parse" ;;
  esac
}
# codex_asked → succeeds when $branch's PR type asks Codex: a hotfix/ branch's `hotfix`, a
# prd/ branch's `fixTopic` when its row is standing (a builder's too), else `topic`; sets codex_why to what
# decided it. A row that can't be read asks when either of the two does; the row is read
# only when they differ. The flags are read once; a config that doesn't load stops the script.
codex_types="" codex_why=""
codex_asked() {
  local type=topic
  [[ -n $codex_types ]] || codex_types=$(node "$loops_lib_dir/landing/codex-types.ts") ||
    "${codex_die:-die}" "which PR types ask Codex couldn't be read (landing/codex-types.ts)"
  if [[ $branch == "$hotfix_prefix"* ]]; then
    type=hotfix
  elif [[ $(codex_flag topic) != "$(codex_flag fixTopic)" ]]; then
    code_row_read
    case $code_row in
      standing | builder) type=fixTopic ;;
      unread) [[ $(codex_flag topic) == on ]] || type=fixTopic ;;
    esac
  fi
  codex_why=$(sed -n "s/^$type o[nf]* //p" <<< "$codex_types")
  [[ $(codex_flag "$type") == on ]]
}
codex_flag() { sed -n "s/^$1 \(o[nf]*\) .*/\1/p" <<< "$codex_types"; }
