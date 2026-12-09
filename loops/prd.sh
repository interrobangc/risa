#!/usr/bin/env bash
# prd <command>: one front door for running PRDs in parallel worktrees.
# Run it from any worktree. Each command is a thin wrapper; the scripts beside
# this one document the details.

# Run by path, this file starts the front door (loops/cli.ts), which does every
# command's setup (the route, where it runs, --help, the gone-folder rule, the flag
# check, the notice board) and starts the command: a bash one by starting this file
# again with the arguments as received and RISA_FRONT_PID set to its own process id.
# That value is this process ($$: the front door replaced itself with bash) or its
# parent ($PPID: a `bash` on PATH that starts the real one as a child): it goes, before
# anything is sourced, and the arm runs. Any other value (a nested call's, stale) goes
# too, and the front door runs once more. Bash 3.2 syntax: the login job uses /bin/bash.
if [[ -n ${RISA_FRONT_PID:-} && (${RISA_FRONT_PID} == "$$" || ${RISA_FRONT_PID} == "$PPID") ]]; then
  unset RISA_FRONT_PID
else
  unset RISA_FRONT_PID
  front=$(dirname "$0")/cli.ts
  # From a folder that's gone Node can't start: name it and move up, as bin/risa does.
  if [[ ! -d $PWD ]]; then
    export RISA_GONE_CWD=$PWD
    front_at=$PWD
    while [[ -n $front_at && ! -d $front_at ]]; do front_at=${front_at%/*}; done
    cd "${front_at:-/}" || exit 1
  fi
  # The node on PATH when it is 24 or newer, else nvm's Node 24 first on PATH.
  front_node=$(node -v 2> /dev/null || true)
  front_major=${front_node#v}
  front_major=${front_major%%.*}
  if [[ $front_major =~ ^[0-9]+$ ]] && ((front_major >= 24)); then
    exec node "$front" "$@"
  fi
  front_dir=$(node "$(dirname "$0")/host.mjs" node-dir 24 2> /dev/null || true)
  if [[ -n $front_dir ]]; then
    export PATH=$front_dir:$PATH
    exec node "$front" "$@"
  fi
  # Neither: the old Node prints its own error, or the front door's first statement
  # refuses it before any step runs; then the one line.
  node "$front" "$@" || true
  if [[ $front_major =~ ^[0-9]+$ ]]; then
    echo "risa: the route lookup needs Node 24 or newer (this is $front_node)" >&2
  fi
  exit 1
fi
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
bin=$(dirname "$0")
# The model plan, backlog and hotfix sessions run on unless --model names another.
agent_model=opus
# Every command runs on .nvmrc's Node, whatever shell called it.
use_node || true

# The command word, past the `--route <record>` bin/risa hands the front door, which
# passes it on: the front door has looked it up, refused what it refuses and run the
# setup, so only a bash command arrives here.
if [[ ${1:-} == --route && $# -ge 2 ]]; then shift 2; fi
cmd=${1:-help}; (($#)) && shift
case $cmd in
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
    # With no --item, a rerun restores the item its record names, and that runs the
    # same reservation and checks as --item (RISA-2187): one another hotfix has since
    # claimed refuses; one this hotfix holds, or one still unclaimed, resumes.
    restored=""
    [[ -n $item ]] || restored=$(node "$bin/sessions.mjs" get "hotfix-$name" item 2>/dev/null) || restored=""
    if [[ -n $item || -n $restored ]]; then
      item=${item:-$restored}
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
      if [[ -n $restored ]]; then
        [[ -z $fix || $fix == "$item_id: "* ]] || fix="$item_id: $fix"
      elif [[ -n $fix ]]; then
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
    # Its item, in its record too (land_subject cites it in the landing commit, the
    # prompt in every commit). With no item given or restored, an agent-started hotfix
    # (by anyone but the user) files one (RISA-2156): an urgent item, in progress with
    # the claim note, so the fix it lands is an urgent item's and
    # `ship --by coordinator --for <id>` can ship it.
    filed=""
    if [[ -z $item ]]; then
      who=${by:-$(node "$bin/sessions.mjs" get "hotfix-$name" by 2>/dev/null)}
      # A filing the hub queued (`queued f<n>`, hub.md) is accepted, not failed: it is
      # recorded, and no start files again till --item names the item it made.
      queued=$(node "$bin/sessions.mjs" get "hotfix-$name" filing 2>/dev/null) || queued=""
      if [[ -n $queued ]]; then
        die "hotfix: hotfix-$name's urgent item is still queued ($queued): once the backlog has it, rerun with --item <its id>"
      fi
      if [[ -n $who && $who != user ]]; then
        title=${fix%%$'\n'*}
        ((${#title} <= 100)) || title="${title:0:99}…"
        out=$(cd "$main" && backlog_run add bug "${title:-hotfix-$name, started by $who}" --prd fixes-urgent \
          --status in-progress --note "Hotfix hotfix-$name opened by $who" --anyway) ||
          die "hotfix: hotfix-$name is made, but its urgent item wasn't filed: ${out##*$'\n'}"
        queued=$(sed -n 's/^queued \(f[0-9]*\):.*/\1/p' <<<"$out" | tail -n 1)
        if [[ -n $queued ]]; then
          node "$bin/sessions.mjs" set "hotfix-$name" filing="$queued" ||
            die "hotfix: hotfix-$name's urgent item is queued ($queued), but its record couldn't say so"
          die "hotfix: hotfix-$name is made, but its urgent item is queued ($queued): once the backlog has it, rerun with --item <its id>"
        fi
        item_id=$(sed -n 's/^added //p' <<<"$out" | tail -n 1)
        [[ -n $item_id ]] || die "hotfix: hotfix-$name is made, but its urgent item wasn't filed: $out"
        filed=1 item=$item_id claimed=1
        echo "Filed $item_id, an urgent item for hotfix-$name: cite it in every commit subject."
        [[ -z $fix ]] || fix="$item_id: $fix"
      fi
    fi
    if [[ -n $item ]]; then
      node "$bin/sessions.mjs" set "hotfix-$name" item="$item_id" filing= ||
        die "hotfix: couldn't record hotfix-$name's item $item_id"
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
        # 67 (its wrapper still starting 45s after its claim) is a start: the item is claimed.
        rc=0
        "$bin/open-session.sh" --command "$line" --title "hotfix-$name" --background --session "hotfix-$name" --claim-wait 45 || rc=$?
        if ((rc == 124)); then
          # iTerm2 didn't answer the tab's AppleEvent (-1712, a dialog open in it; RISA-2298): the
          # host marked hung (RISA-2142's mark, its one notice). A hotfix the user started needs
          # them at its tab, so it stops, naming the fix; any other starts headless, saying so.
          who=${by:-$(node "$bin/sessions.mjs" get "hotfix-$name" by 2>/dev/null)}
          node "$bin/dispatch/run.ts" --tabs-hung "$main" "hotfix-$name's tab open timed out" || true
          [[ $who != user ]] ||
            die "hotfix: iTerm2 didn't answer hotfix-$name's tab open (AppleEvent timed out, -1712), and a hotfix started --by user needs you at its tab, so nothing started${item:+; $item_id is left as it was}: dismiss the iTerm2 dialog, or restart iTerm2, then rerun"
          note="headless: iTerm2 didn't answer the tab open (AppleEvent timed out, -1712), so hotfix-$name (by ${who:-agent}) started with no tab (RISA-2298)"
          rc=0
          out=$(cd "$dir" && RISA_START_NOTE=$note "$wrapper" "hotfix-$name" --kind hotfix --topic "$name" --headless -- \
            --model "$model" --permission-mode "$pmode" --remote-control "hotfix-$name" "$("$bin/prompt.sh" hotfix "$name" ${fix:+"$fix"})" 2>&1) || rc=$?
          ((rc == 0)) ||
            die "hotfix: iTerm2 didn't answer hotfix-$name's tab open (-1712), and its headless start failed too ($(printf '%s\n' "$out" | sed '/^[[:space:]]*$/d' | tail -n 1)); nothing started${item:+; $item_id is left as it was}: dismiss the iTerm2 dialog, or restart iTerm2, then rerun"
          echo "hotfix-$name: iTerm2 didn't answer its tab open (AppleEvent timed out, -1712): started it headless instead, with no tab (the start log says so: ${RISA_SESSIONS_DIR:-$loops/.sessions}/hotfix-$name.log)."
          claim_item
          exit 0
        fi
        ((rc == 0 || rc == 67)) ||
          die "hotfix: hotfix-$name's session didn't open${item:+; $item_id is left as it was}${filed:+ (filed for it: its next start takes it)}"
        ((rc == 0)) || echo "hotfix-$name: still starting: confirm hotfix-$name in risa status"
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
  # The route table names a bash command this case has no arm for.
  *) echo "risa: $cmd: the front door sent a command prd.sh has no arm for" >&2; exit 1 ;;
esac
