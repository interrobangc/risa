#!/usr/bin/env bash
# prd <command>: one front door for running PRDs in parallel worktrees.
# Run it from any worktree. Each command is a thin wrapper; the scripts beside
# this one document the details.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
bin=$(dirname "$0")
# The model plan, backlog and hotfix sessions run on unless --model names another.
agent_model=opus
# Every command runs on .nvmrc's Node, whatever shell called it.
use_node || true

# The usage text (loops/usage.ts) for the eight names it prints.
usage() {
  node "$bin/usage.ts" "$prd_cmd" "$backlog_cmd" "$backlog_id_prefix" "$prd_prefix" "$slice_prefix" \
    "$plan_prefix" "$hotfix_prefix" "$trunk"
}

# bin/risa hands over the route it looked up as a leading `--route <record>`; called
# directly (the service job, the dispatcher, land.sh, the rotation scripts), prd.sh
# looks it up itself below.
route= route_given=0
if [[ ${1:-} == --route && $# -ge 2 ]]; then
  route=$2 route_given=1
  shift 2
fi
cmd=${1:-help}; (($#)) && shift

# The command's route (route.ts over the table in routes.ts, RISA-1902): one line, its
# fields split on the unit separator, read and never evaluated. An unknown word (exit 3)
# prints the lookup's one line naming the nearest command and exits 1; any other failure
# is the command's: there is no second route.
route_rc=0 route_err=
if ((!route_given)); then
  route_errf=$(mktemp "${TMPDIR:-/tmp}/risa-route.XXXXXX")
  route=$(node "$bin/route.ts" "$cmd" 2>"$route_errf") || route_rc=$?
  route_err=$(cat "$route_errf"); rm -f "$route_errf"
fi
if ((route_rc == 3)); then
  printf '%s\n' "$route_err" >&2
  exit 1
elif ((route_rc != 0)); then
  [[ -z $route_err ]] || printf '%s\n' "$route_err" >&2
  route_node=$(node -v 2>/dev/null || true); route_major=${route_node#v}; route_major=${route_major%%.*}
  if [[ $route_major =~ ^[0-9]+$ ]] && ((route_major < 24)); then
    echo "risa: the route lookup needs Node 24 or newer (this is $route_node)" >&2
  fi
  exit 1
fi
IFS=$'\x1f' read -r route_name route_spellings route_kind route_context route_file route_runner \
  route_defaults route_pass_word route_words route_main route_help route_gone route_notices \
  route_config <<<"$route" || true
# A front command runs through bin/risa, before this script and its setup.
if [[ $route_kind == front ]]; then
  echo "risa: $cmd runs through bin/risa (risa $cmd)" >&2
  exit 1
fi

# cmd_usage <command> → its lines of the usage text (loops/usage.ts's commandUsage): each
# entry that starts with the command's name, and the indented lines that carry it on.
# None: the whole text.
cmd_usage() {
  node "$bin/usage.ts" "$prd_cmd" "$backlog_cmd" "$backlog_id_prefix" "$prd_prefix" "$slice_prefix" \
    "$plan_prefix" "$hotfix_prefix" "$trunk" "$1"
}
# <command> --help (or -h) as the first argument prints that command's lines
# from usage(), or the whole text when it has none, and exits 0 before the
# command runs: nothing made or changed (RISA-1086). A command whose route's help
# is "self" answers --help itself.
if [[ $route_help == lines && (${1:-} == --help || ${1:-} == -h) ]]; then
  cmd_usage "$cmd"; exit 0
fi
# From a shell whose folder is gone (lib.sh's RISA_GONE_CWD: a worktree `rm` removed,
# RISA-1200), only the commands that never act on the current worktree run; any
# other would act on the folder lib.sh moved to instead, so it refuses in one line.
# Which may run is its route's gone field.
if [[ -n ${RISA_GONE_CWD:-} && -z $route_gone ]]; then
  die "$cmd: this shell's folder $RISA_GONE_CWD is gone (its worktree was removed): run it from the main checkout (cd $main)"
fi
# The commands that wrap new.sh and take a topic or name first refuse an
# argument that starts with a dash and isn't one of their own flags, before any
# worktree, branch or session (new.sh's topic rule stays the backstop).
case $cmd in
  plan | start | slice | hotfix)
    skip=0
    for a in "$@"; do
      if ((skip)); then skip=0; continue; fi
      case $cmd:$a in
        plan:--open | plan:--model=* | hotfix:--open | hotfix:--model=* | hotfix:--by=* | hotfix:--item=*) ;;
        slice:--restart | slice:--continue | start:--by-user) ;;
        plan:--model | hotfix:--model | hotfix:--by | hotfix:--item) skip=1 ;;
        *:-*) { echo "$cmd: unknown flag $a"; cmd_usage "$cmd"; } >&2; exit 1 ;;
      esac
    done
    ;;
esac
# The notice board (notice.mjs): other sessions' live notices on stderr, newest
# first, five lines at most and each once per session, before the commands that
# touch shared work. It never fails the command (an unreadable board prints
# nothing).
notices_dir=${RISA_NOTICES_DIR:-$loops/.notices}
here_session() {
  local h; h=$(here_name)
  if [[ -n ${RISA_SESSION:-} ]]; then echo "$RISA_SESSION"
  elif [[ $h == plan-* ]]; then echo "$h"
  elif [[ -n $h ]]; then echo "prd-$(topic_of "$h")"; fi
}
# Which commands is its route's notices field.
if [[ -n $route_notices ]]; then
  [[ $cmd == check && " $* " == *" --times "* ]] ||
    RISA_NOTICES_DIR=$notices_dir node "$bin/notice.mjs" gate --self "$(here_session 2>/dev/null)" 1>&2 2>/dev/null || true
fi
# A pass command (its route's kind) starts its file here, with its route's variable
# defaults (each set to a folder under .loops when unset), the words its route puts
# first, the user's, and --main where its route says.
if [[ $route_kind == pass ]]; then
  route_list=()
  [[ -z $route_defaults ]] || IFS=, read -ra route_list <<<"$route_defaults"
  for route_def in ${route_list[@]+"${route_list[@]}"}; do
    route_var=${route_def%%=*}
    route_dir=$loops/${route_def#*=}
    export "$route_var=${!route_var:-$route_dir}"
  done
  route_args=()
  [[ -z $route_pass_word ]] || route_args+=("$cmd")
  if [[ -n $route_words ]]; then
    IFS=, read -ra route_list <<<"$route_words"
    route_args+=("${route_list[@]}")
  fi
  [[ $route_main != before ]] || route_args+=(--main "$main")
  route_args+=("$@")
  [[ $route_main != after ]] || route_args+=(--main "$main")
  case $route_file in
    loops/*) route_path=$bin/${route_file#loops/} ;;
    *) route_path=$bin/../$route_file ;;
  esac
  if [[ $route_runner == node ]]; then
    exec node "$route_path" ${route_args[@]+"${route_args[@]}"}
  fi
  exec "$route_path" ${route_args[@]+"${route_args[@]}"}
fi
case $cmd in
  status-watch)
    every=${1:-5}
    [[ $every =~ ^[0-9]+$ ]] && ((every > 0)) || die "status-watch takes a whole number of seconds (default 5)"
    trap 'echo; exit 0' INT TERM
    while :; do
      # Collect first, then redraw, so the screen never sits empty while ls.sh
      # runs. A failed poll shows its error and the watch carries on.
      out=$("$bin/ls.sh" 2>&1) || out+=$'\n'"(${prd_cmd} status failed; retrying)"
      [[ -t 1 ]] && printf '\033[H\033[2J\033[3J'
      printf '%s\n\n%s  ·  every %ss  ·  Ctrl-C to stop\n' "$out" "$(date '+%H:%M:%S')" "$every"
      sleep "$every"
    done
    ;;
  watch)
    t=""
    [[ ${1:-} == "" || ${1:-} == -* ]] || { t=$1; shift; }
    if [[ -z $t ]]; then h=$(here_name); [[ -n $h ]] || die "watch: name a topic, or run it inside its worktree"; t=$(topic_of "$h"); fi
    RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions} RISA_ASKS_DIR=${RISA_ASKS_DIR:-$loops/.asks} \
      exec node "$bin/watch.mjs" "$t" "$@" ;;
  metrics)
    exec node "$bin/metrics.mjs" --main "$main" --run-log "${RISA_RUN_LOG:-$loops/.run-log.jsonl}" \
      --check-log "${RISA_CHECK_LOG:-$loops/.check-times.log}" \
      --flake-log "${RISA_BROWSER_FLAKES:-$loops/.browser-flakes.log}" "$@" ;;
  # The project's dev server and test database, through the config's hooks.
  serve) serve_stack "$@"; exit $? ;;
  wait)
    kind=check
    [[ ${1:-} == "" || ${1:-} == -* ]] || { kind=$1; shift; }
    exec "$bin/lease.sh" wait "$kind" "$@"
    ;;
  test-db | testdb)
    # The hook runs from the main checkout, so `use`/`create` with no name name the
    # .loops worktree the shell is in (RISA-1582).
    if [[ $# -eq 1 && ($1 == use || $1 == create) ]]; then
      here=$(here_name)
      [[ -z $here ]] || set -- "$1" "$here"
    fi
    stack_hook testDb "$@"; exit $?
    ;;
  queue) work_switch queue; exec node "$bin/queue.mjs" "$@" ;;
  status-trim)
    t=""
    [[ ${1:-} == "" || ${1:-} == -* ]] || { t=$1; shift; }
    if [[ -z $t ]]; then h=$(here_name); [[ -n $h ]] || die "status-trim: name a topic, or run it inside its worktree"; t=$(topic_of "$h"); fi
    exec node "$bin/status-trim.mjs" "$t" "$@"
    ;;
  anchors)
    t=""
    [[ ${1:-} == "" || ${1:-} == -* ]] || { t=$1; shift; }
    if [[ -z $t ]]; then h=$(here_name); [[ -n $h ]] || die "anchors: name a topic, or run it inside its worktree"; t=$(topic_of "$h"); fi
    exec node "$bin/anchors.mjs" "$t" --base "$trunk" --plans "$(config_get paths.plans)" "$@"
    ;;
  tier)
    tbase=$trunk
    while (($#)); do
      case $1 in
        --base) tbase=${2:?"usage: ${prd_cmd} tier [--base <ref>]"}; shift 2 ;;
        *) die "usage: ${prd_cmd} tier [--base <ref>]" ;;
      esac
    done
    tip=$(git rev-parse HEAD) || die "not in a git worktree"
    proposed=$(propose_tier "$tbase" "$tip" "" "$(git branch --show-current)") || die "can't propose a tier for $tbase...HEAD"
    { read -r ptier; read -r pwhy; } <<< "$proposed"
    echo "$ptier ($pwhy)"
    [[ -z $(git status --porcelain) ]] || echo "(uncommitted changes don't count: commit them first)" >&2
    ;;
  dev-sync) (($# <= 1)) || die "dev-sync: at most one branch name"; dev_sync "${1:-}" ;;
  plan)
    # --model <m> (or --model=<m>), anywhere: this one session's model, passed to claude --model
    # (default: $agent_model, opus; a topic's planner on Fable when its row is flagged design).
    model="" rest=()
    while (($#)); do
      case $1 in
        --model) [[ -n ${2:-} && ${2:-} != -* ]] || die "plan: --model needs a model name (e.g. opus)"; model=$2; shift ;;
        --model=*) model=${1#--model=}; [[ -n $model ]] || die "plan: --model needs a model name (e.g. opus)" ;;
        *) rest+=("$1") ;;
      esac
      shift
    done
    set -- ${rest[@]+"${rest[@]}"}
    if [[ -z $model && -n ${1:-} && $1 != --open ]]; then
      model=$(node "$bin/planner-model.mjs" "$1" "$main" 2>/dev/null) || model=""
    fi
    model=${model:-$agent_model}
    model_args=(--model "$model")
    if [[ ${1:-} == "" || ${1:-} == --open ]]; then
      (($# <= 1)) || die "plan: give a topic before other arguments"
      wrapper=$(cd "$bin" && pwd)/session.sh
      # Its display name is a captain's (captain.mjs), unlike the last; the record stays backlog.
      captain=$(RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions} node "$bin/captain.mjs" next) ||
        die "plan: couldn't pick the backlog session's captain"
      cd "$main" && exec "$wrapper" backlog --kind backlog -- \
        ${model_args[@]+"${model_args[@]}"} --remote-control "$captain" "$(RISA_CAPTAIN=$captain "$bin/prompt.sh" backlog)"
    fi
    work_switch plan
    topic=$1; shift; open=0 items=()
    for a in "$@"; do
      case $a in
        --open) open=1 ;;
        "$backlog_id_prefix"[0-9]* | "${backlog_former_prefix:-$backlog_id_prefix}"[0-9]*) items+=("$(backlog_id_normalize "$a")") ;;
        *) die "plan: unknown argument $a" ;;
      esac
    done
    dir=$loops/plan-$topic
    [[ -d $dir ]] || "$bin/new.sh" plan "$topic"
    cmd_line="cd $dir && $bin/session.sh plan-$topic -- --model $(printf %q "$model") --remote-control plan-$topic \"\$($bin/prompt.sh plan $topic ${items[*]:-})\""
    if ((open)); then
      if [[ ${RISA_OPEN_HERE:-} != 1 && (! -t 0 || ! -t 1) ]]; then
        # No terminal (a tool call, RISA-1421): as hotfix --open (RISA-1418), claude
        # here would run one turn inline and exit, so open a background tab instead.
        # RISA_OPEN_HERE=1 keeps the session here anyway (the tests' in-place path).
        line="cd $(printf %q "$dir") && $(printf %q "$(cd "$bin" && pwd)/session.sh") plan-$topic --kind plan --topic $(printf %q "$topic") --"
        line+=" --model $(printf %q "$model") --remote-control plan-$topic"
        line+=" \"\$($(printf %q "$(cd "$bin" && pwd)/prompt.sh") plan $(printf %q "$topic")"
        for a in ${items[@]+"${items[@]}"}; do line+=" $(printf %q "$a")"; done
        line+=")\""
        exec "$bin/open-session.sh" --command "$line" --title "plan-$topic" --background
      fi
      cd "$dir" && exec "$bin/session.sh" "plan-$topic" --kind plan --topic "$topic" -- \
        ${model_args[@]+"${model_args[@]}"} --remote-control "plan-$topic" "$("$bin/prompt.sh" plan "$topic" ${items[@]+"${items[@]}"})"
    fi
    echo
    echo "Start its planning session in a new terminal (or rerun with --open):"
    echo "  $cmd_line"
    ;;
  inbox)
    # The inbox session (prompt.sh inbox): Opus at low effort, fast mode off
    # (session.sh gives the inbox kind inbox-settings.json: the context hook,
    # effortLevel and fastMode in one file), opened bare: in its own directory
    # outside the repository, so neither AGENTS.md nor the project's memory loads.
    # --dir and --managed are the reopen's and rotation's (open-session.mjs,
    # rotate-into.sh): the recorded directory, and the dispatcher's record. They
    # pass no --model, so a reopen or rotation is always on the machine config's
    # sessions.inboxModel (machine.mjs inbox-model: opus without it; low effort,
    # for fast, accurate replies); a hand start's --model wins.
    # With an inbox store (the config's inbox group) it is one session for every
    # project on this machine: opened from the main checkout of the inbox keeper
    # (home.mjs inbox-repo: the machine config's first repo with inbox whose work
    # switch is on, the one whose dispatcher keeps it alive; none on: the first
    # with inbox), so its record, name and prompt are the same whichever project
    # runs this. RISA_INBOX_FROM marks the hop, so it is made once; an inherited
    # RISA_SESSIONS_DIR (a session's, under the project it hops from) moves to the
    # keeper's, so the record lands there (RISA-1072).
    if [[ -z ${RISA_INBOX_FROM:-} ]] && config_get inbox.repo > /dev/null 2>&1; then
      home=$(node "$loops_lib_dir/home.mjs" inbox-repo) ||
        die "inbox: no repo in the machine config has an inbox group"
      if [[ -n $home && $(cd "$home" 2> /dev/null && pwd -P) != "$(cd "$main" && pwd -P)" ]]; then
        [[ -z ${RISA_SESSIONS_DIR:-} ]] || export RISA_SESSIONS_DIR=$home/.loops/.sessions
        cd "$home" && RISA_INBOX_FROM=$main exec "$loops_lib_dir/prd.sh" inbox "$@"
      fi
    fi
    unset RISA_INBOX_FROM
    model=$(node "$loops_lib_dir/machine.mjs" inbox-model) || die "inbox: the machine config didn't load"
    dir=${RISA_INBOX_DIR:-$HOME/.risa/inbox} managed=()
    while (($#)); do
      case $1 in
        --model) [[ -n ${2:-} && ${2:-} != -* ]] || die "inbox: --model needs a model name (e.g. opus)"; model=$2; shift ;;
        --model=*) model=${1#--model=}; [[ -n $model ]] || die "inbox: --model needs a model name (e.g. opus)" ;;
        --dir) [[ -n ${2:-} ]] || die "inbox: --dir needs a directory"; dir=$2; shift ;;
        --managed) managed=(--managed) ;;
        *) die "inbox: unknown argument $1 (--model <m>, --dir <d>, --managed)" ;;
      esac
      shift
    done
    fresh=0
    [[ -d $dir ]] || { mkdir -p "$dir" || die "inbox: can't create $dir"; fresh=1; }
    dir=$(cd "$dir" && pwd -P)
    if top=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null); then
      die "inbox: $dir is inside the git repository $top, where AGENTS.md would load; set RISA_INBOX_DIR to a directory outside any repository"
    fi
    d=$dir
    while :; do
      for f in CLAUDE.md CLAUDE.local.md AGENTS.md; do
        [[ ! -e $d/$f ]] || die "inbox: $d/$f would load into the inbox session; set RISA_INBOX_DIR to a directory with none above it"
      done
      [[ $d != / ]] || break
      d=$(dirname "$d")
    done
    ((fresh)) && echo "Made $dir for the inbox session. Its first open asks whether you trust this folder: choose Yes, once." >&2
    wrapper=$(cd "$bin" && pwd)/session.sh
    prompt_text=$("$bin/prompt.sh" inbox)
    cd "$dir" && RISA_MAIN=$main exec "$wrapper" inbox --kind inbox ${managed[@]+"${managed[@]}"} -- --model "$model" --remote-control inbox "$prompt_text"
    ;;
  slice) work_switch slice; exec "$bin/new.sh" slice "$@" ;;
  hotfix)
    name=${1:?"usage: ${prd_cmd} hotfix <name> [--open] [--model <m>] [--by <who>] [--item <id>] [\"<the fix>\"]"}; shift
    open=0 fix="" model=$agent_model by="" item=""
    while (($#)); do
      case $1 in
        --open) open=1 ;;
        --by) by=${2:-}; shift ;;
        --by=*) by=${1#--by=} ;;
        --item) [[ -n ${2:-} && ${2:-} != -* ]] || die "hotfix: --item needs an item id"; item=$2; shift ;;
        --item=*) item=${1#--item=} ;;
        --model) [[ -n ${2:-} && ${2:-} != -* ]] || die "hotfix: --model needs a model name (e.g. opus)"; model=$2; shift ;;
        --model=*) model=${1#--model=}; [[ -n $model ]] || die "hotfix: --model needs a model name (e.g. opus)" ;;
        -*) die "hotfix: unknown option $1 (--open, --model <m>, --by <who>, --item <id>)" ;;
        *) [[ -z $fix ]] || die "hotfix: give the fix as one quoted argument"; fix=$1 ;;
      esac
      shift
    done
    # The name, before any worktree, branch or install (RISA-1654): one of the
    # command's own words (`hotfix list` once made .loops/hotfix-list) or a name
    # new.sh's worktree rule refuses.
    name_rule="a hotfix name is lowercase letters, digits and dashes, starting with a letter or digit, and none of list, help, rm, show, status"
    case $name in
      list | help | rm | show | status) die "hotfix: refused \"$name\": $name_rule" ;;
    esac
    [[ $name =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "hotfix: refused \"$name\": $name_rule"
    case $by in
      user | coordinator | tender | orchestrator | agent | "") ;;
      *) die "hotfix: --by user, coordinator, tender, orchestrator or agent, not '$by'" ;;
    esac
    dir=$loops/hotfix-$name
    # --item (RISA-1683): the item read before the worktree; a done one, or one a
    # hotfix with a live worktree claimed, refuses. Its title and notes are the brief
    # when none is given, and a given brief starts with its id (RISA-1736); the claim
    # waits for the session (claim_item, below).
    # The reservation (RISA-1735): from before the check to the claim, the item is this
    # start's, a symlink in $loops/.hotfix-items naming its pid and hotfix (made in one
    # step, so two starts can't both take it); a second start refuses while that pid
    # lives, and takes over one whose start died. Any exit lets it go: a failed open
    # claims nothing and leaves the item free.
    claimed="" reserved=""
    release_item() { [[ -z $reserved ]] || rm -f "$reserved"; reserved=""; }
    reserve_item() {
      local res=$loops/.hotfix-items/$1 holder
      mkdir -p "$loops/.hotfix-items" || die "hotfix: couldn't make $loops/.hotfix-items"
      if ! ln -s "$$ $name" "$res" 2>/dev/null; then
        holder=$(readlink "$res" 2>/dev/null) || holder=""
        if [[ -n $holder ]] && kill -0 "${holder%% *}" 2>/dev/null; then
          die "hotfix: $1 is being taken by another start (hotfix-${holder#* }, pid ${holder%% *}): nothing made"
        fi
        # Its start died before the claim: stale, taken over under a lock (RISA-1742), so
        # two starts meeting one dead holder can't both remove it and link their own: the
        # second finds the first's link and refuses. A lock its maker left past 10 s goes.
        local lock=$res.takeover
        if ! _mkdir_excl "$lock"; then
          _lock_older "$lock" 10 && rmdir "$lock" 2>/dev/null && _mkdir_excl "$lock" ||
            die "hotfix: $1 is being taken by another start: nothing made"
        fi
        [[ $(readlink "$res" 2>/dev/null) != "$holder" ]] || rm -f "$res"
        if ! ln -s "$$ $name" "$res" 2>/dev/null; then
          rmdir "$lock" 2>/dev/null || true
          die "hotfix: $1 is being taken by another start: nothing made"
        fi
        rmdir "$lock" 2>/dev/null || true
      fi
      reserved=$res
      trap release_item EXIT
    }
    if [[ -n $item ]]; then
      item_text=$(cd "$main" && backlog_run show "$item") || die "hotfix: couldn't read $item ($backlog_cmd show $item)"
      item_id=$(sed -n '1s/ · .*//p' <<<"$item_text")
      reserve_item "$item_id"
      # Read again under the reservation: a start that claimed it meanwhile shows.
      item_text=$(cd "$main" && backlog_run show "$item_id") || die "hotfix: couldn't read $item_id ($backlog_cmd show $item_id)"
      item_title=$(sed -n '1{s/^[^·]* · [^·]* · //;s/ (archived in [^)]*)$//;p;}' <<<"$item_text")
      item_status=$(sed -n 's/^  status: \([a-z-]*\).*/\1/p' <<<"$item_text")
      item_notes=$(awk 'f; /^$/ { f = 1 }' <<<"$item_text")
      case $item_status in
        ready | landed | staging | live | dropped) die "hotfix: $item_id is done ($item_status): nothing to fix" ;;
      esac
      if [[ $item_status == in-progress ]]; then
        while IFS= read -r other; do
          [[ -n $other ]] || continue
          if [[ $other == "$name" ]]; then claimed=1; continue; fi
          [[ -d $loops/hotfix-$other ]] &&
            die "hotfix: $item_id is claimed by hotfix-$other, whose worktree ($loops/hotfix-$other) still lives"
        done < <(sed -n 's/.*Hotfix hotfix-\([a-z0-9-]*\) opened by .*/\1/p' <<<"$item_notes")
      fi
      if [[ -n $fix ]]; then
        fix="$item_id: $fix"
      else
        fix="$item_id: $item_title${item_notes:+

Its notes:
$item_notes}"
      fi
    fi
    if [[ -d $dir ]]; then
      echo "Worktree hotfix-$name already exists at $dir."
      # A rerun with no fix text starts a fresh session that has no fix in its prompt (RISA-1633).
      [[ -n $fix ]] || ((!open)) ||
        echo "hotfix: no fix given, so hotfix-$name's new session starts with none in its prompt: give the fix as the last argument to brief it." >&2
    else "$bin/new.sh" hotfix "$name"; fi
    # Who started it (RISA-1562), in its session record (sessions.mjs), which its
    # prompt and land.sh read: a user-started hotfix asks "PR or local?", any other
    # runs through. --by sets it; else a first start records user from a terminal
    # the user drives, agent otherwise, and a rerun keeps it.
    if [[ -z $by ]] && [[ -z $(node "$bin/sessions.mjs" get "hotfix-$name" by 2>/dev/null) ]]; then
      if [[ -t 0 && -t 1 ]]; then by=user; else by=agent; fi
    fi
    if [[ -n $by ]]; then
      node "$bin/sessions.mjs" set "hotfix-$name" kind=hotfix topic="$name" by="$by" ||
        die "hotfix: couldn't record who started hotfix-$name"
    fi
    # claim_item: the item in progress, with a note naming this hotfix and its
    # starter, once its session opens (a failed open claims nothing); a rerun of the
    # hotfix that claimed it already adds nothing.
    claim_item() {
      [[ -n $item && -z $claimed ]] || { release_item; return 0; }
      local who=${by:-$(node "$bin/sessions.mjs" get "hotfix-$name" by 2>/dev/null)}
      (cd "$main" && backlog_run set "$item_id" status=in-progress --note "Hotfix hotfix-$name opened by ${who:-agent}") ||
        die "hotfix: hotfix-$name is open, but $item_id wasn't claimed: $backlog_cmd set $item_id status=in-progress"
      release_item
    }
    # The mode every other session gets (RISA-1422): open-session.mjs's, from one source.
    pmode=$(permission_mode) || die "hotfix: the machine config didn't load"
    if ((open)); then
      wrapper=$(cd "$bin" && pwd)/session.sh
      if [[ ${RISA_OPEN_HERE:-} != 1 && (! -t 0 || ! -t 1) ]]; then
        # No terminal (a tool call, RISA-1418): claude here would run one turn inline
        # and exit. Open a background tab instead, as `open --background` does.
        # RISA_OPEN_HERE=1 keeps the session here anyway (the tests' in-place path).
        line="cd $(printf %q "$dir") && $(printf %q "$wrapper") hotfix-$name --kind hotfix --topic $(printf %q "$name") --"
        line+=" --model $(printf %q "$model") --permission-mode $(printf %q "$pmode") --remote-control hotfix-$name"
        line+=" \"\$($(printf %q "$(cd "$bin" && pwd)/prompt.sh") hotfix $(printf %q "$name")${fix:+ $(printf %q "$fix")})\""
        "$bin/open-session.sh" --command "$line" --title "hotfix-$name" --background --session "hotfix-$name" ||
          die "hotfix: hotfix-$name's session didn't open${item:+; $item_id is left as it was}"
        claim_item
        exit 0
      fi
      # In place, the session runs in this shell from here: it is opening.
      claim_item
      cd "$dir" && exec "$wrapper" "hotfix-$name" --kind hotfix --topic "$name" -- \
        --model "$model" --permission-mode "$pmode" --remote-control "hotfix-$name" "$("$bin/prompt.sh" hotfix "$name" ${fix:+"$fix"})"
    fi
    # No --open: the session that asked carries on in it, so the item is its now.
    claim_item
    echo
    echo "Start its session in a new terminal (or rerun with --open; or carry on in the one that asked for it):"
    echo "  cd $dir && $bin/session.sh hotfix-$name -- --model $(printf %q "$model") --permission-mode $(printf %q "$pmode") --remote-control hotfix-$name \"\$($bin/prompt.sh hotfix $name $(printf %q "${fix:-<the fix>}"))\""
    ;;
  start)
    topic=${1:?topic}
    # --by-user: the user starts a design topic its review hasn't cleared (RISA-1412).
    by_user=0 args=()
    for a in "$@"; do if [[ $a == --by-user ]]; then by_user=1; else args+=("$a"); fi; done
    set -- "${args[@]}"
    work_switch start
    if [[ -d $loops/$topic ]]; then
      echo "Worktree $topic already exists at $loops/$topic."
      echo
      echo "Open its orchestrator in a new terminal:"
      echo "  cd $loops/$topic && $bin/session.sh prd-$topic -- --model $agent_model --remote-control prd-$topic \"\$($bin/prompt.sh orchestrator $topic)\""
    else
      # A design topic starts only on a design review's go for its current plan.
      if ! why=$(RISA_SKEPTIC_DIR=${RISA_SKEPTIC_DIR:-$loops/.skeptic} node "$bin/skeptic.mjs" gate "$topic"); then
        [[ -n $why ]] || die "start: the design review gate failed for $topic (above), so it didn't start"
        ((by_user)) || die "start: $topic: $why (--by-user starts it anyway, on the user's word)"
        echo "$topic: $why: starting it anyway, on the user's word (--by-user)."
      fi
      exec "$bin/new.sh" prd "$@"
    fi
    ;;
  check)
    if [[ " $* " == *" --times "* ]]; then  # the summary runs no check, from any checkout
      since=""
      while (($#)); do
        case $1 in
          --times) ;;
          --since) since=${2:-}; [[ -n $since ]] || die "check --since needs a date"; shift ;;
          *) die "check --times takes only --since <date>" ;;
        esac
        shift
      done
      exec node "$bin/check-times.mjs" --log "${RISA_CHECK_LOG:-$loops/.check-times.log}" ${since:+--since "$since"}
    fi
    name=$(here_name); [[ -n $name ]] || die "run ${prd_cmd} check inside a .loops worktree"
    dir=$loops/$name; quick=0 why=""
    while (($#)); do
      case $1 in
        --quick) quick=1; why=${2:-}; [[ -n $why && $why != -* ]] || die "check --quick needs a reason: --quick \"<why>\""; shift ;;
        *) die "check: unknown argument $1 (--quick \"<why>\"; --times [--since <date>])" ;;
      esac
      shift
    done
    # shellcheck source=unsynced.sh
    source "$bin/unsynced.sh"
    unsynced_clear "$dir"
    [[ -z $(git -C "$dir" status --porcelain) ]] || die "commit your changes first: the check is recorded against a commit"
    record=$(checked_file "$dir")
    # The plan (check-plan.mjs) names the diff's own tests, and the tooling tests
    # join when it touches the tooling. A quick check stays quick: what a diff needs
    # beyond it is the landing's tier. A slice's --quick is the slice check.
    asked=full
    if ((quick)); then
      asked=quick
      [[ $(git -C "$dir" branch --show-current) == "$slice_prefix"* ]] && asked=slice
    fi
    base=$(check_base "$dir" "$asked")
    # A plan that fails (its line is above) or gives no mode runs no check.
    changed=$(git -C "$dir" diff --name-only "$base" HEAD) ||
      die "check: git couldn't list the changes since $base, so no check ran"
    # A slice's own changes, not the trunk's it merged (lib.sh: slice_own_changes,
    # RISA-1474); check-hook.sh lists them the same way.
    if [[ $asked == slice ]]; then
      changed=$(slice_own_changes "$dir" "$base" <<< "$changed") ||
        die "check: git couldn't list the slice's own changes since $base, so no check ran"
    fi
    plan=$(node "$bin/check-plan.mjs" --mode "$asked" --repo "$dir" --base "$base" --head HEAD <<< "$changed") ||
      die "check: the check plan (check-plan.mjs) failed, so no check ran"
    pmode="" ptooling="" pown=""
    { read -r pmode || true; read -r ptooling || true; read -r pown || true; } <<< "$plan"
    [[ -n $pmode ]] || die "check: the check plan (check-plan.mjs) gave no mode, so no check ran"
    rm -f "$record"
    # A check lease (lease.sh; RISA_CHECK_SLOTS, default 2) around it, so a
    # wave of loops finishing together doesn't run every pnpm check at once.
    # The project's check (the config's check hook) prints its own steps;
    # check-hook.sh runs it, then the tooling tests when the plan says so.
    echo "The $pmode check of the diff since ${base:0:7}${why:+ ($why)}."
    [[ $ptooling != 0 ]] && echo "The diff touches the tooling: the tooling tests join after the project's check."
    # The steps it will run (check-hook.sh --steps) set the budget's samples
    # (check-run.sh, RISA_CHECK_STEPS); none read, the budget takes any steps'.
    # The count of test files it will run (check-hook.sh --files) grows the
    # budget with them (RISA_CHECK_FILES, RISA-1462); none read, no count.
    # A prd/ or hotfix/ tip's check is a wave gate's or a landing's: it takes a
    # freed check lease ahead of slice checks (lease.sh, RISA_LEASE_PRIORITY).
    # Its usual time (check-budget.mjs --expect) places it in the lease queue:
    # a short check goes ahead of a long one queued not long before (RISA-1516).
    priority=""
    case $(git -C "$dir" branch --show-current) in "$prd_prefix"* | "$hotfix_prefix"*) priority=1 ;; esac
    # Its status tested here, not left to set -e (RISA-1601): a failed check exits
    # with its code, and no passing line or record follows it.
    check_rc=0
    # shellcheck disable=SC2086
    (cd "$dir" && use_node &&
      steps=$("$bin/check-hook.sh" --steps "$pmode" "$base" "$ptooling" $pown 2> /dev/null || true) &&
      files=$("$bin/check-hook.sh" --files "$pmode" "$base" "$ptooling" $pown 2> /dev/null || true) &&
      expect=$(node "$bin/check-budget.mjs" --expect 1 --mode "$pmode" --branch "$(git branch --show-current)" \
        --worktree "$(basename "$dir")" --log "${RISA_CHECK_LOG:-$loops/.check-times.log}" --steps "$steps" \
        --files "$files" 2> /dev/null || true) &&
      RISA_CHECK_STEPS=$steps RISA_CHECK_FILES=$files RISA_LEASE_EXPECT=$expect \
        RISA_LEASE_PRIORITY=$priority "$bin/lease.sh" run check --label "pnpm check${pmode:+ ($pmode)}" -- \
        "$bin/check-run.sh" "$pmode" "$why" -- "$bin/check-hook.sh" "$pmode" "$base" "$ptooling" $pown) || check_rc=$?
    if ((check_rc)); then
      echo "$pmode check failed (exit $check_rc) on $(git -C "$dir" rev-parse --short HEAD): no passing record written" >&2
      exit "$check_rc"
    fi
    if [[ $pmode == quick || $pmode == slice ]]; then
      echo "$(git -C "$dir" rev-parse HEAD) quick $base $why" > "$record"
      echo "quick check passed on $(git -C "$dir" rev-parse --short HEAD) ($(git -C "$dir" branch --show-current)): $why"
    else
      echo "$(git -C "$dir" rev-parse HEAD) full" > "$record"
      echo "pnpm check passed on $(git -C "$dir" rev-parse --short HEAD) ($(git -C "$dir" branch --show-current))"
    fi
    ;;
  sync)
    name=$(here_name); [[ -n $name ]] || die "run ${prd_cmd} sync inside a PRD's worktree"
    dir=$loops/$name; branch=$(git -C "$dir" branch --show-current)
    [[ $branch == "$prd_prefix"* || $branch == "$plan_prefix"* || $branch == "$hotfix_prefix"* ]] ||
      die "$branch isn't a $prd_prefix, $plan_prefix or $hotfix_prefix branch"
    # shellcheck source=unsynced.sh
    source "$bin/unsynced.sh"
    unsynced_clear "$dir"
    # A sync that changes the pin relinks .risa-types (relink_types, RISA-1981).
    sync_before=$(git -C "$dir" rev-parse HEAD)
    sync_force=""
    case ${1:-} in
      "") ;;
      --force) sync_force=1 ;;
      *) die "sync: unknown option $1 (--force merges even when dev's changes don't need it)" ;;
    esac
    # A pulled plan's edit an earlier sync couldn't save goes to the store first
    # (backlog/plan-sync.mjs retry, RISA-1242); one that fails again keeps its copies.
    # Only a worktree holding a pulled copy (a recorded base) starts node for it.
    if [[ -f $(git -C "$dir" rev-parse --path-format=absolute --git-path "risa-plans/${branch#*/}.base") ]]; then
      node "$bin/../backlog/plan-sync.mjs" retry "${branch#*/}" "$dir" || true
    fi
    # CI reads the branch's own copy of its two lists, so a sync always brings
    # dev's in. A list-only change keeps a CI verdict (check-plan.mjs, keepsVerdict).
    lists=$(trunk_lists "$branch")
    # Test files dev took out of quarantine and this branch lacks dev's copy of:
    # taking only the list would run the old, unfixed file unquarantined, so these
    # make a merge, as --force does (RISA-1287).
    unquarantined=$(trunk_unquarantined "$branch")
    # sync_merge MESSAGE [MOVED PLAN FILES] → merge dev into the branch. A CI list
    # the branch only took from dev in an earlier skip-merge sync takes dev's side
    # (trunk_list_taken, RISA-1299); any other conflict stops it. Git's output stays
    # in a variable, so only a failure prints it.
    sync_merge() {
      local out f
      out=$(git -C "$dir" merge --no-ff --no-commit -m "$1" "$trunk" 2>&1) || true
      if ! git -C "$dir" rev-parse -q --verify MERGE_HEAD >/dev/null; then
        printf '%s\n' "$out"
        [[ -z ${2:-} ]] || node "$bin/../backlog/plan-sync.mjs" drop "$sync_topic" "$dir"
        die "the merge of $trunk into $branch didn't start"
      fi
      if [[ -n ${2:-} ]]; then
        # The plan files' CONFLICT lines are resolved here: the merge takes the
        # deletion, and the branch's copies go back as the worktree's pulled copy.
        # shellcheck disable=SC2086
        git -C "$dir" rm -q --cached --ignore-unmatch -- $2
        node "$bin/../backlog/plan-sync.mjs" restore "$sync_topic" "$dir"
      fi
      for f in ${ci_lists[@]+"${ci_lists[@]}"}; do
        if trunk_list_taken "$branch" "$f"; then git -C "$dir" checkout "$trunk" -- "$f"; fi
      done
      # A CHANGELOG.md the trunk changed is rebuilt, conflicted or not: the trunk's
      # released sections as it has them, the branch's own lines under Unreleased
      # (sync-changelog.mjs, RISA-1339).
      if [[ -f $dir/CHANGELOG.md ]]; then node "$bin/sync-changelog.mjs" apply "$dir"; fi
      if [[ -n $(git -C "$dir" diff --name-only --diff-filter=U) ]]; then
        printf '%s\n' "$out"
        die "the merge of $trunk into $branch stopped on conflicts: resolve them and commit"
      fi
      git -C "$dir" commit -q --no-edit
    }
    # sync_aside → plans_moved: plan files the trunk moved to the store and this
    # branch still tracks (backlog/plan-sync.mjs aside), the branch's changed copies
    # set aside. The merge or fast-forward takes the deletion; restore brings the
    # copies back as the worktree's pulled copy, saved to the store.
    sync_aside() {
      sync_topic=${branch#*/} plans_moved=""
      local plans
      plans=$(config_get paths.plans)
      if [[ -n $(git -C "$dir" diff --name-only --diff-filter=D "HEAD...$trunk" -- \
        "$plans/$sync_topic-prd.md" "$plans/$sync_topic-plan.md" "$plans/$sync_topic-history.md") ]]; then
        plans_moved=$(node "$bin/../backlog/plan-sync.mjs" aside "$sync_topic" "$dir" "$trunk")
      fi
    }
    if [[ -z $(trunk_drift "$branch") && -z $lists ]]; then
      echo "$branch is up to date with $trunk (only backlog commits are newer, if any)"
    elif [[ -z $(trunk_drift "$branch") ]]; then
      sync_merge "chore(${branch#*/}): merge $trunk into $branch (CI lists)"
      echo "Merged $trunk's CI lists into $branch (nothing else but backlog commits). No recheck needed"
    elif [[ -z $sync_force && -z $unquarantined ]] && unsynced_safe "$branch" "$trunk"; then
      # A branch whose own commits have all landed has no file of its own, so the
      # skip would leave it at its stale tip and the next slice would branch from
      # there: land merges with --no-ff, so its tip is in the trunk's history and a
      # fast-forward brings it level (RISA-1592).
      if git -C "$dir" merge-base --is-ancestor "$branch" "$trunk"; then
        sync_aside
        if ! git -C "$dir" merge -q --ff-only "$trunk"; then
          [[ -z $plans_moved ]] || node "$bin/../backlog/plan-sync.mjs" drop "$sync_topic" "$dir"
          die "the fast-forward of $branch to $trunk failed"
        fi
        # The fast-forward took the trunk's deletion of the moved plan files: the
        # store's copy comes back as the worktree's pulled copy (RISA-1846).
        [[ -z $plans_moved ]] || node "$bin/../backlog/plan-sync.mjs" restore "$sync_topic" "$dir"
        echo "$branch had nothing unlanded: fast-forwarded it to $trunk. No recheck needed"
        relink_types "$dir" "$sync_before"
        exit 0
      fi
      if [[ -n $lists ]]; then
        # shellcheck disable=SC2086
        git -C "$dir" checkout "$trunk" -- $lists
        # shellcheck disable=SC2086
        git -C "$dir" commit -q -m "chore(${branch#*/}): take $trunk's CI lists" -- $lists
        echo "Took $trunk's CI lists ($(echo $lists | tr ' ' ',')) into $branch"
      fi
      echo "$branch needs no merge: $trunk's changes share no file with it and bring nothing risky. No recheck needed (${prd_cmd} sync --force merges anyway, when you need that code)"
    else
      if [[ -z $sync_force && -n $unquarantined ]]; then
        # shellcheck disable=SC2086
        echo "$trunk took $(echo $unquarantined | tr ' ' ',') out of quarantine and changed it since $branch last merged: merging"
      fi
      sync_aside
      sync_merge "chore(${branch#*/}): merge $trunk into $branch" "$plans_moved"
      echo "Merged $trunk into $branch. If seeds or migrations changed: $(project_command datastoreReset). Then: ${prd_cmd} check"
    fi
    relink_types "$dir" "$sync_before"
    ;;
  ask | asks | answer)
    # The asking session and topic default to the worktree's: plan-<t> → plan-<t>, else prd-<topic>.
    export RISA_ASKS_DIR=${RISA_ASKS_DIR:-$loops/.asks}
    export RISA_SKEPTIC_DIR=${RISA_SKEPTIC_DIR:-$loops/.skeptic}
    here=$(here_name) here_args=()
    if [[ $cmd == ask && -n $here ]]; then
      if [[ $here == plan-* ]]; then here_args=(--here-topic "${here#plan-}" --here-session "$here")
      else here_topic=$(topic_of "$here"); here_args=(--here-topic "$here_topic" --here-session "prd-$here_topic"); fi
    fi
    exec node "$bin/ask.mjs" "$cmd" "$@" ${here_args[@]+"${here_args[@]}"}
    ;;
  skeptic)
    # The recording session and topic default to the worktree's, as for ask.
    export RISA_SKEPTIC_DIR=${RISA_SKEPTIC_DIR:-$loops/.skeptic}
    here=$(here_name) here_args=()
    if [[ ${1:-} == record && -n $here ]]; then
      if [[ $here == plan-* ]]; then here_args=(--here-topic "${here#plan-}" --here-session "$here")
      else here_topic=$(topic_of "$here"); here_args=(--here-topic "$here_topic" --here-session "prd-$here_topic"); fi
    fi
    exec node "$bin/skeptic.mjs" "$@" ${here_args[@]+"${here_args[@]}"}
    ;;
  notice | notices)
    # The posting session and topic default to the worktree's, as for ask.
    here=$(here_name) here_args=()
    if [[ $cmd == notice && -n $here ]]; then
      if [[ $here == plan-* ]]; then here_args=(--here-topic "${here#plan-}" --here-session "$here")
      else here_topic=$(topic_of "$here"); here_args=(--here-topic "$here_topic" --here-session "prd-$here_topic"); fi
    fi
    RISA_NOTICES_DIR=$notices_dir exec node "$bin/notice.mjs" "$cmd" "$@" ${here_args[@]+"${here_args[@]}"}
    ;;
  help | -h | --help) usage ;;
  *) usage >&2; exit 1 ;;
esac
