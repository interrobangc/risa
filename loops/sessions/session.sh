#!/usr/bin/env bash
# Run a recorded claude session: an orchestrator, planner, slice, side agent,
# backlog, hotfix, recovery, inbox, tender or coordinator session.
#
#   session.sh <name> [--kind prd|plan|slice|side|backlog|hotfix|recovery|inbox|tender|coordinator] [--role researcher|task] [--topic <t>] [--auto] [--managed] [--headless [--resume] [--cli claude|codex]] [--alone start|rotation] -- <claude args…>
#   session.sh <name> --plain [--kind …] [--topic <t>] [--auto] [--managed] [--alone start|rotation] -- <command…>
#
# --plain: the args after -- are the whole command, run as given. The start claim, the record
# (with plain true, which `end` reads: sessions.ts endTarget), the trace, the temp folder and
# the exec as the recorded pid are the same; it adds no flag, reads none of the command's
# args (no model, conversation id or Remote Control name), asks no version, permission mode or
# skeptic agents, and skips the host's claude-session (so the account and settings are left as
# inherited) and the memory sync, which needs that account's folder. The command gets
# RISA_SESSION_NAME, never RISA_CONTEXT_HOOK. Not with --headless, which is claude's own launch.
#
# --alone (a slice's launcher, RISA-3511; the opener's tender and coordinator, RISA-2123): exit 3, starting nothing, while the name has a live
# session, another start or (but for the rotation's own start) a rotation under way, whenever
# it began: asked once the start claim is held (sessions.ts claim --alone).
#
# Runs ${RISA_CLAUDE_BIN:-claude} with the args as this script's child, in
# the foreground (the terminal stays the session's), and keeps
# .loops/.sessions/<name>.json (sessions.ts): at start pid, kind, topic,
# started, the command, the model (claude's --model, if given), remote (its --remote-control, as given;
# claude gets it qualified, session-names.ts), dir (where it runs), auto and
# managed (--managed: the dispatcher started it), session (a hotfix's Claude
# conversation id, below), role (--role, a backlog kind's researcher or task:
# which prompt a rotation renders; written blank on every start without it, so a
# later session under the name never keeps an old role), persona (with a Remote Control
# name: the one its display name wears when stepped off its hash, else cleared),
# builder (a builder topic's session, builder-topic.ts; cleared on every other start),
# release (every kind's: this tool folder's package.json version, which a new
# release's cycle compares, release-cycle.ts, RISA-1559, and tidy keeps while the
# session lives; empty when it can't be read),
# clearing rotating, ended, selfEnded (end-session.sh) and exit, and handedOff
# (sessions/bye.ts: the worktrees and
# branches a session handed off) on a fresh start, not a continued one (claude's
# --continue or --resume, or --headless --resume), whose hand-off still stands
# (RISA-1635); when it exits, ended and exit, but
# only while the record's pid is still this session's (sessions.ts set
# --if-pid): a second session opened under the same name keeps its record
# live, and this one says so on stderr. It exits with the session's code. The
# record stays until commands/rm.sh removes the worktree. A second start under the name
# while the first is still starting (its wrapper live, its record not yet
# written) exits at once, before claude: the start claim (sessions.ts claim,
# <name>.pending, RISA-1961), which the opener and the keep-alive also read.
#
# --headless (RISA-438; every kind, RISA-912, RISA-1202, RISA-2298): the same steps up
# to the launch, then a Claude Code background session (headless.ts launch: `claude --bg`,
# no tab owns it) in place of claude in the foreground. The record then has
# headless (the string "true"), pid (the session's own, from `agents --json`:
# not this script's, which is gone at once), started (that pid's start, from
# ps), sessionId (the row's: the UUID --bg chose, RISA-3012), launchId (the UUID the
# launcher made, its env's RISA_SESSION_ID, RISA-2577), bgId (its
# background id: the sessionId's first 8 hex digits), configDir (the Claude config
# folder it runs under) and settingsFile (its own settings, with Risa's hooks,
# status line and an env block: the daemon's environment wins over this
# script's; a slice's are the prd kind's plus its hand-off Stop hook and its
# own context hook, a side's the prd kind's plus its job result Stop hook,
# headless.ts settingsFor), plus today's fields. It exits 0 once the session is listed, or 1
# with headless.ts's one line (an untrusted folder, no row in time), with no
# record written. A headless session's end is not this script's to record:
# isLive reads its pid, and `headless.ts stop` writes ended. --headless
# --resume: a dead headless record woken with its conversation and saved
# options; the only claude arg is the prompt, this script adds no --settings,
# --name or Remote Control name of its own (any other flag starts a copy
# without the saved options), and the record takes the woken row's sessionId and bgId
# (its own where the row has none), keeps its settingsFile, model and remote,
# and gets reopened (the time of the resume, ISO, RISA-1313): its command has
# no --continue or --resume of claude's, so this marker is what tells the stuck
# watch (dispatch/dispatch-stuck.ts reopenedAtOf) it was reopened. Every
# other start clears reopened.
#
# claude is always given --permission-mode (RISA-1391): the args' own, else the
# machine config's sessions.permissionMode (machine.ts permission-mode, default
# auto); --headless --resume adds none (its saved options keep the mode). And it is
# given --agents, Risa's skeptic agents (asks/skeptic-agents.ts, RISA-2324), after the
# prompt unless the args carry their own, once the real claude's --version passed the
# minimum (a stand-in, RISA_CLAUDE_BIN, skips that, the trace saying so);
# --headless --resume adds none: its saved options keep the launch's (claude 2.1.340).
#
# --headless --cli codex (codex-adapter-later): the launch is headless.ts's Codex launch
# (`headless.ts launch … --cli codex`: a detached `codex exec` through the agent adapter), the
# args `--model <m>` and the prompt; no --permission-mode, --agents or --settings is added
# (Codex takes none), and the record gets cli codex. With --resume, the record's Codex
# session is resumed through the runner (headless.ts): a live one takes the prompt as input,
# a dead one a new driver resuming its thread. Every other start clears cli.
#
# Each start step before claude's exec (lib.sh, the start claim, the permission mode,
# the session id, the release, the names, the host's claude-session, the record) writes
# its name and elapsed ms to the session's log (<sessions>/<name>.log). The claim and
# every read-only answer come from one Node start (sessions/session-start.ts, RISA-3588:
# the claim first, then the answers, each in files of its own), bounded as a whole
# (RISA_START_STEP_TIMEOUT seconds, default 30), and the record's write (with the claim's
# release) is a second: past the bound, one line names each step that never answered and
# what the start does instead: the names, session id and release are skipped and the
# start goes on; the claim, the permission mode, claude-session and the record stop it,
# as their failures do (RISA-1963). Every stop before claude (a failed step, a die of the
# script's own) names its reason in that log too (RISA-2308, RISA-2311), and a node on
# PATH older than Risa's 24 stops the start there, naming it (the answers' own Node
# version, else `node -v` when they never ran): the machine's Node is its own config to
# fix, never switched here.
# RISA_START_NOTE, when set, is that log's second line (why the caller started it so:
# headless after a failed start, RISA-2298), and not passed on.
#
# Memory: with an inbox store, `backlog memory sync --when start` runs before every launch
# (tab or headless) and `--when end` after a tab session ends, in the session's config
# folder; a failure is one `memory: not synced (<reason>)` line, never the session's.
#
# The kind and topic default from the name (prd-<topic>, plan-<topic>,
# slice-<topic>-<n>, side-<job id>, hotfix-<name>, backlog, backlog-<name>, inbox,
# tender, coordinator, recover: kind recovery). A side in a tab (`risa job agent`,
# RISA-1926) gets its job result Stop hook and the context watch's and usage hooks in its
# settings, and RISA_SESSION_NAME and RISA_CONTEXT_HOOK. Every Claude kind's settings take
# posted mail (host.ts acceptingInbox, offload-last-hop-4); a foreground kind with no settings
# file of its own gets RISA_SESSION_NAME and the inbox recorder as RISA_CONTEXT_HOOK.
# A side's host kind is its own (side), so no
# account choice moves it off the folder it is given (RISA_CLAUDE_CONFIG_DIR). The
# pid is the claude process itself: a shell that records its own pid, then
# execs claude. Outside any repo, the project is RISA_MAIN's (RISA-1038).
set -euo pipefail
# Before the first `cd`: lib.sh unsets CDPATH too, but it is sourced from $bin,
# and with CDPATH set a relative $0's `cd` prints its match, so bin would hold
# it twice (RISA-1052).
unset CDPATH
bin=$(cd "$(dirname "$0")/.." && pwd)
# Run from a node_modules install (RISA-2303), the hook block bin/risa has: every node
# this script starts, and their children, preloads the hook that strips Risa's own .ts
# modules (loops/commands/ts-hook.mjs). A session opened in a tab (agent-job.ts's tab line,
# open-session.sh) starts from the terminal's environment, not bin/risa's, and its
# standing sweep starts cost/cost.ts, which reaches the cost folder's TypeScript (RISA-2705).
# Once per environment, so a start through bin/risa adds no second copy.
ts_root=$(cd "$bin/.." && pwd)
if [[ $ts_root == */node_modules/* && ${NODE_OPTIONS:-} != *"$ts_root/loops/commands/ts-hook.mjs"* ]]; then
  export NODE_OPTIONS="--import \"$ts_root/loops/commands/ts-hook.mjs\"${NODE_OPTIONS:+ $NODE_OPTIONS}"
fi
unset ts_root

# The start trace (RISA-1963): each step before claude's exec, its name and how long
# it took, one line in the session's log (<sessions>/<name>.log) as it ends, so a
# start that stalls names its step. Lines from before the log is known (lib.sh finds
# the sessions folder) wait in start_buf. Times in ms: EPOCHREALTIME's, else whole
# seconds (bash 3.2).
#   start_step STEP → the line for STEP, the time since the last step's end
start_now() {
  if [[ ${EPOCHREALTIME:-} =~ ^([0-9]+)[.,]([0-9]{3}) ]]; then
    start_ms=$((10#${BASH_REMATCH[1]}${BASH_REMATCH[2]}))
  else
    start_ms=$(($(date +%s) * 1000))
  fi
}
start_now
start_t0=$start_ms start_at=$start_ms start_log="" start_buf=()
start_line() {
  local line="$(date -u +%Y-%m-%dT%H:%M:%SZ) session.sh ${start_name:-?} start: $1"
  if [[ -n $start_log ]]; then
    printf '%s\n' "$line" >> "$start_log" 2> /dev/null || true
  else
    start_buf+=("$line")
  fi
}
start_step() {
  start_now
  start_line "$1 $((start_ms - start_at))ms"
  start_at=$start_ms
}
start_name=${1:-}
start_line "begun (pid $$)"
# Why the caller started it this way (RISA_START_NOTE: a headless start after a failed
# one, RISA-2298), in the trace before any step.
[[ -z ${RISA_START_NOTE:-} ]] || start_line "$RISA_START_NOTE"
unset RISA_START_NOTE

# bounded STEP NOTE CMD… (RISA-1963) → runs CMD (stdin /dev/null), its stdout in
# bounded_out and its code returned, but for at most RISA_START_STEP_TIMEOUT seconds
# (default 30): past that CMD is killed, one line naming STEP and NOTE (what the start
# does instead) goes to stderr and the trace (none with an empty NOTE: the caller names
# what never answered), and it returns 124. The bound
# interrupts the wait itself (USR1 from the watchdog), so even a CMD that a kill
# can't stop holds the start no longer. The kill reaches all CMD started: a
# function's subshells and the node they exec (memory_run's backlog_run), not just
# CMD's shell, which would leave them holding a lock and working on after claude
# starts (RISA-2007). Its tree is listed first (lib.sh's pid_tree), then each pid is
# killed, all in the session's own process group: never a group of its own, which
# would escape a kill of the session's (RISA-2007's reverted slice 239).
# CMD's stderr goes to stderr once it ends; when CMD fails, its last lines go to the
# trace too (`STEP failed (exit N): …`), so a start that stops in a tab that then
# closes still names its reason in the log (RISA-2308).
no_answer() {
  echo "session.sh: ${start_name:-?}'s start step $1 gave no answer in ${RISA_START_STEP_TIMEOUT:-30}s; $2" >&2
  start_line "$1 gave no answer in ${RISA_START_STEP_TIMEOUT:-30}s; $2"
}
bounded() {
  local step=$1 note=$2 secs=${RISA_START_STEP_TIMEOUT:-30} pid watch code=0 out err p
  shift 2
  bounded_out="" bounded_late=""
  out=$(mktemp "${TMPDIR:-/tmp}/risa-start.XXXXXX") || out=/dev/null
  err=$(mktemp "${TMPDIR:-/tmp}/risa-start.XXXXXX") || err=/dev/stderr
  "$@" < /dev/null > "$out" 2> "$err" &
  pid=$!
  trap 'bounded_late=1' USR1
  (
    trap 'kill "$s" 2> /dev/null; exit 0' TERM
    # The real sleep, never PATH's: a test's fake sleep (test-support/recover-fixture.mjs) returns
    # at once and logs each call.
    /bin/sleep "$secs" &
    s=$!
    wait "$s" && kill -USR1 $$
  ) < /dev/null > /dev/null 2>&1 &
  watch=$!
  wait "$pid" || code=$?
  if [[ -n $bounded_late ]] && ((code > 128)); then
    for p in $(pid_tree "$pid"); do kill -KILL "$p" 2> /dev/null || true; done
    trap - USR1
    [[ $out == /dev/null ]] || rm -f "$out"
    [[ $err == /dev/stderr ]] || { cat "$err" >&2 2> /dev/null; rm -f "$err"; }
    [[ -z $note ]] || no_answer "$step" "$note"
    return 124
  fi
  kill -TERM "$watch" 2> /dev/null || true
  wait "$watch" 2> /dev/null || true
  trap - USR1
  if [[ $err != /dev/stderr ]]; then
    cat "$err" >&2 2> /dev/null || true
    ((code == 0)) || start_line "$step failed (exit $code): $(tail -n 5 "$err" 2> /dev/null | tr '\n' ' ')"
    rm -f "$err"
  fi
  if [[ $out != /dev/null ]]; then
    bounded_out=$(< "$out")
    rm -f "$out"
  fi
  return "$code"
}

# Outside any repo (the inbox, in its own directory), find_repo would find this
# script's own checkout, not the session's project: there RISA_MAIN (the
# project's main checkout; prd.sh inbox passes it) wins, and lib.sh is sourced
# from it, so the project's machine entry, config and .loops are the session's.
# Inside a repo the current directory decides, as for every command.
# With RISA_CLAUDE_BIN (a stand-in claude) it exits 1, writing nothing, when the records
# folder is a `.loops/.sessions` outside the temp dir: a real checkout's (RISA-2310).
here=$PWD
if [[ -n ${RISA_MAIN:-} && -d $RISA_MAIN ]] && ! git -C "$here" rev-parse --git-dir > /dev/null 2>&1; then
  cd "$RISA_MAIN" > /dev/null || exit 2
fi
# old_node: lib.sh sets it to stop, and loads no further, when the PATH's Node can't read the
# config and nvm has no Node 24; the stop is below, once the trace's log is open.
old_node=ask
# shellcheck source=shared/lib.sh
source "$bin/shared/lib.sh"
# Every stop before claude names its reason in the trace too (RISA-2311): a start in a
# tab that then closes leaves it in the log. Lines from before the log is known are
# written there once it is (below).
die() {
  [[ -z ${answers:-} ]] || rm -rf "$answers"
  echo "$*" >&2
  start_line "$*"
  exit 1
}
cd "$here" > /dev/null
export RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions}
# A stand-in claude never writes into a real checkout's records folder (RISA-2310): checked
# before the log is opened, so the refusal leaves neither log nor record there.
if [[ -n ${RISA_CLAUDE_BIN:-} ]]; then
  # P's real path, through its nearest existing ancestor when P doesn't exist yet.
  realish_dir() {
    local cur=$1 rest="" up
    [[ $cur == /* ]] || cur=$PWD/$cur
    while [[ ! -d $cur ]]; do
      up=${cur%/*} up=${up:-/}
      [[ $up != "$cur" ]] || break
      rest=/${cur##*/}$rest cur=$up
    done
    printf '%s%s\n' "$(cd -P "$cur" 2> /dev/null && pwd -P)" "$rest"
  }
  _real=$(realish_dir "$RISA_SESSIONS_DIR")
  _tmp=$(realish_dir "${RISA_TEST_TEMP:-${TMPDIR:-/tmp}}")
  _tmp=${_tmp%/}
  if [[ $_real == */.loops/.sessions && $_real != "$_tmp"/* ]]; then
    die "session.sh: RISA_CLAUDE_BIN names a stand-in claude, and $_real is a real checkout's records folder; point RISA_SESSIONS_DIR at a temp folder (RISA-2310)"
  fi
  unset _real _tmp
fi
start_step lib.sh
# The trace's log, now the sessions folder is known; the lines so far go first.
if [[ $start_name =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] && mkdir -p "$RISA_SESSIONS_DIR" 2> /dev/null; then
  start_log=$RISA_SESSIONS_DIR/$start_name.log
  for _l in ${start_buf[@]+"${start_buf[@]}"}; do printf '%s\n' "$_l" >> "$start_log" 2> /dev/null || true; done
  unset _l
fi
# old_node_stop VERSION → the stop on a Node older than Risa's own (explained at its check below).
old_node_stop() {
  die "session.sh: Risa needs Node 24 or newer, found $1 ($(command -v node 2> /dev/null || echo "none on PATH")); the machine's default Node is to fix (nvm alias default 24)"
}
[[ $old_node != stop ]] || old_node_stop "$(node -v 2> /dev/null || echo none)"
unset old_node
name=${1:-}; (($#)) && shift
[[ -n $name && $name != -* ]] || die "usage: session.sh <name> [--kind prd|plan|slice|side|backlog|hotfix|recovery|inbox|tender|coordinator] [--role researcher|task] [--topic <t>] [--auto] [--managed] -- <claude args…>, or --plain -- <command…>"
kind="" topic="" role="" alone="" auto=false managed=false headless=false resume=false plain=false cli=""
case $name in
  prd-*) kind=prd topic=${name#prd-} ;;
  plan-*) kind=plan topic=${name#plan-} ;;
  slice-?*-[0-9]*) kind=slice topic=${name#slice-} topic=${topic%-*} ;;
  side-?*) kind=side ;;
  hotfix-*) kind=hotfix topic=${name#hotfix-} ;;
  backlog | backlog-*) kind=backlog ;;
  inbox) kind=inbox ;;
  tender) kind=tender ;;
  coordinator) kind=coordinator ;;
  recover) kind=recovery ;;
esac
while (($#)); do
  case $1 in
    --kind) kind=${2:?--kind prd|plan|slice|side|backlog|hotfix|recovery|inbox|tender|coordinator}; shift ;;
    --role) role=${2:?--role researcher|task}; shift ;;
    --topic) topic=${2:?--topic <t>}; shift ;;
    --auto) auto=true ;;
    --managed) managed=true ;;
    --headless) headless=true ;;
    --resume) resume=true ;;
    --plain) plain=true ;;
    --cli) cli=${2:?--cli claude|codex}; shift ;;
    --alone) alone=${2:?--alone start|rotation}; shift ;;
    --) shift; break ;;
    *) die "session.sh: unknown option $1 (--kind, --role, --topic, --auto, --managed, --headless, --resume, --cli, --alone, then -- and claude's args; --plain, then -- and a whole command)" ;;
  esac
  shift
done
case $kind in
  prd | plan | slice | side | backlog | hotfix | recovery | inbox | tender | coordinator) ;;
  *) die "session.sh: --kind prd|plan|slice|side|backlog|hotfix|recovery|inbox|tender|coordinator (${kind:-none from the name $name})" ;;
esac
case $role in
  "" | researcher | task) ;;
  *) die "session.sh: --role researcher|task, not $role" ;;
esac
[[ -z $role || $kind == backlog ]] || die "session.sh: --role goes with a backlog session, not $kind"
role_field="role=$role"
if $plain && $headless; then die "session.sh: --plain doesn't go with --headless: a headless session is claude's own background launch, and --plain runs the command given"; fi
if $resume && ! $headless; then die "session.sh: --resume goes with --headless"; fi
case $cli in "" | claude) codex=false ;; codex) codex=true ;; *) die "session.sh: --cli claude|codex, not $cli" ;; esac
if $codex && ! $headless; then die "session.sh: --cli codex goes with --headless"; fi
if $headless; then
  case $kind in prd | plan | slice | side | hotfix | backlog | recovery | inbox | tender | coordinator) ;; *) die "session.sh: only plan, prd, slice, side, hotfix, backlog, recovery, inbox, tender and coordinator sessions run headless, not $kind" ;; esac
  if $resume && (($# != 1)); then die "session.sh: --headless --resume takes one claude arg, the prompt"; fi
fi
claude_bin=${RISA_CLAUDE_BIN:-claude}
# A plain command is set aside whole, so nothing below that reads or adds claude's args sees it.
plain_cmd=()
if $plain; then
  (($#)) || die "session.sh: --plain needs a command after --"
  plain_cmd=("$@")
  set --
fi

# What the start asks Node (sessions/session-start.ts), from claude's args first: whether
# they give their own --permission-mode or --agents; a hotfix's conversation id (below); and
# the Remote Control name (below).
# An empty or blank claude arg is a prompt that never came (a `$(cat <gone file>)`): the
# session would open idle, with no orders (RISA-3557). No flag's value is ever empty.
given_mode=false given_agents=false
for a in "$@"; do
  [[ $a == *[![:space:]]* ]] || die "session.sh: $name was given an empty argument (its prompt?): refusing to open a session with no orders"
  case $a in
    --permission-mode | --permission-mode=*) given_mode=true ;;
    --agents | --agents=*) given_agents=true ;;
  esac
done
# The Claude conversation's id, kept so a reopen resumes that one by id
# (sessions/open-session.ts) rather than by --continue (RISA-1186): a hotfix started
# from inside another claude session (`hotfix --open` from a backlog session)
# inherited that session's child-session environment, and its saved transcript,
# though in the worktree's projects folder, was one --continue didn't pick (that
# environment is cleared below now, RISA-1187; the id stays the surer way). A
# fresh hotfix is given an id (--session-id); one named by --session-id or
# --resume <id> keeps that; --continue leaves the record's.
claude_session="" want_session_id=false prev=""
# Headless, --bg picks the id and the record keeps the row's (headless.ts launch, RISA-3012).
if [[ $kind == hotfix ]] && ! $headless && ! $plain; then
  want_session_id=true
  for a in "$@"; do
    if [[ $prev == --session-id || $prev == --resume || $prev == -r ]] && [[ $a != -* ]]; then claude_session=$a; want_session_id=false; break; fi
    case $a in
      --session-id=* | --resume=*) claude_session=${a#*=}; want_session_id=false; break ;;
      --continue | -c | --resume | -r | --fork-session | --session-id) want_session_id=false ;;
    esac
    prev=$a
  done
fi
# The Remote Control name, kept so a rotation reopens under the same one.
remote="" prev=""
for a in "$@"; do
  if [[ $prev == --remote-control ]]; then remote=$a; break; fi
  case $a in --remote-control=*) remote=${a#--remote-control=}; break ;; esac
  prev=$a
done
# The host's kind: the tender and the coordinator go as the role backlog (claude-session, below).
host_kind=$kind
[[ $kind != tender ]] || host_kind=backlog
[[ $kind != coordinator ]] || host_kind=backlog

# The start claim and every read-only answer, in one Node start (RISA-3588). The claim
# (sessions.ts claim, RISA-1961) comes first, before every slow step: from here to the
# record's write just before the exec the wrapper can stall for minutes, and the record
# alone shows no session, so the opener's tab retry and the keep-alive read the claim
# (sessions.ts pending) as a session starting. A second wrapper for the name, while another
# live one holds the claim or has started its session since this one began, exits here,
# before it reaches claude (--alone: exit 3, also for any live session or rotation, RISA-3511).
# The claim goes as the record is written (the child below, or the headless record), else
# when this script exits. Each answer is read back below in the order the steps were once
# run, each with its own refusal. Node is told the .ts module's kind is no news: a copied
# loops/ (a test's fixture) may sit under a package.json naming no type, and the warning
# would reach the session's stderr.
answers=$(mktemp -d "${TMPDIR:-/tmp}/risa-answers.XXXXXX") || die "session.sh: couldn't make a folder for $name's start answers"
ask=(--out "$answers" --claim "$name" $$ --begun "$start_t0" ${alone:+--alone "$alone"} --release "$bin/../package.json")
$plain || ask+=(--claude-session "$host_kind" "${main:-$(pwd -P)}" "$name" "$(pwd -P)")
if ! $resume && ! $plain && ! $codex; then
  # The permission mode, always explicit (RISA-1391): the args' own --permission-mode, else
  # the machine config's sessions.permissionMode (machine.ts, default auto), so a session
  # never takes whatever mode its tab inherits. Risa's skeptic agents (asks/skeptic-agents.ts,
  # RISA-2324), defined at each launch: first the real claude's version against the minimum
  # their definitions need, a claude too old (or one whose version can't be read) stopping
  # the start; a stand-in (RISA_CLAUDE_BIN: tests, a wrapper) skips that, the trace saying
  # so. Then the definitions as JSON, given as --agents after the prompt (below, once the
  # record's command is taken) unless the args carry their own. Neither for --headless
  # --resume: its saved options keep the launch's, and any flag on that resume starts a copy
  # without them (headless.ts).
  $given_mode || ask+=(--mode)
  [[ -n ${RISA_CLAUDE_BIN:-} ]] || ask+=(--claude-version "$claude_bin")
  $given_agents || ask+=(--agents)
fi
! $want_session_id || ask+=(--session-id)
[[ -z $remote ]] || ask+=(--names "$name" "$kind" "$remote" "$project_name" "$role")
answers_rc=0
bounded answers "" node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "$bin/sessions/session-start.ts" "${ask[@]}" || answers_rc=$?
start_step answers
# Each step's answer into ans_<step>_{code,ms,out,err} (bash 3.2: no maps), the folder gone.
for _s in node claim session-id release permission-mode claude-version agents claude-session session-names; do
  _v=ans_${_s//-/_}
  if [[ -f $answers/$_s.code ]]; then
    read -r "${_v}_code" "${_v}_ms" < "$answers/$_s.code" || true
    # read, not $(< …): no fork per answer.
    IFS= read -r -d '' "${_v}_out" < "$answers/$_s.out" || true
    _c=${_v}_code
    [[ ${!_c} == 0 ]] || printf -v "${_v}_err" '%s' "$(tail -n 5 "$answers/$_s.err" | tr '\n' ' ')"
  else
    printf -v "${_v}_code" '%s' ""
  fi
done
unset _s _v _c
rm -rf "$answers"
answers=""
# answer STEP NOTE → ans_code and ans_out, STEP's exit and answer, and its trace line: its
# time, else its failure's words; a step that never answered is 124 when the bound ended the
# run (one line naming STEP and NOTE, what the start does instead), else the run's own exit.
answer() {
  local v=ans_${1//-/_}
  local c=${v}_code ms=${v}_ms out=${v}_out err=${v}_err
  ans_out=""
  if [[ -n ${!c} ]]; then
    ans_code=${!c} ans_out=${!out}
    if ((ans_code == 0)); then start_line "$1 ${!ms}ms"; else start_line "$1 failed (exit $ans_code): ${!err}"; fi
  elif ((answers_rc == 124)); then
    ans_code=124
    no_answer "$1" "$2"
  else
    ans_code=$((answers_rc ? answers_rc : 1))
  fi
}

# Risa's own Node (package.json engines: 24 or newer), checked, never switched
# (RISA-2311): a tab runs this script straight, with the PATH the machine gives a new
# shell, and an older node there (an nvm default left on 20) fails a later step on
# Risa's ES modules. The start stops at once instead, naming that node; the fix is the
# machine's (`nvm alias default 24`). The answers' own version (they claim nothing under
# 24), else `node -v` when they never ran (a Node too old to load them).
if [[ -n $ans_node_code ]]; then start_node=$ans_node_out; else start_node=$(node -v 2> /dev/null || echo none); fi
[[ $start_node =~ ^v([0-9]+)\. ]] && ((BASH_REMATCH[1] >= 24)) || old_node_stop "$start_node"
unset start_node

release_claim() { [[ ! -e $RISA_SESSIONS_DIR/$name.pending ]] || node "$bin/sessions/sessions.ts" release "$name" "$1" 2> /dev/null || true; }
wrapper_pid=$$
# A start that exits before claude says so in the trace, with its exit (RISA-2308).
start_stopped() { ((!$1)) || start_line "stopped (exit $1) before claude"; }
answer claim "not starting"
case $ans_code in
  0) trap 'start_stopped $?; release_claim "$wrapper_pid"' EXIT ;;
  3)
    if [[ -n $alone ]]; then
      echo "session.sh: $ans_out" >&2
      start_line "$ans_out: nothing started"
      exit 3
    fi
    die "session.sh: $name is already starting or started (pid $ans_out) since this start began; this second start exits"
    ;;
  # Killed past the bound, the claim may have been taken just before: the trap lets it go.
  124) trap 'start_stopped $?; release_claim "$wrapper_pid"' EXIT; exit 1 ;;
  *) die "session.sh: couldn't claim $name's start: $ans_out" ;;
esac

if ! $resume && ! $plain && ! $codex; then
  if ! $given_mode; then
    answer permission-mode "not starting"
    ((ans_code != 124)) || exit 1
    ((ans_code == 0)) || die "session.sh: the machine config didn't load"
    set -- --permission-mode "$ans_out" "$@"
  fi
  if [[ -n ${RISA_CLAUDE_BIN:-} ]]; then
    start_line "claude-version skipped: RISA_CLAUDE_BIN ($claude_bin) is a stand-in"
  else
    answer claude-version "not starting"
    ((ans_code != 124)) || exit 1
    ((ans_code == 0)) || die "session.sh: not starting $name: its Claude Code failed the version check (the line above)"
  fi
fi
agents_json=""
if ! $resume && ! $plain && ! $codex && ! $given_agents; then
  answer agents "not starting"
  ((ans_code != 124)) || exit 1
  ((ans_code == 0)) || die "session.sh: Risa's skeptic agents didn't load"
  agents_json=$ans_out
fi
# Claude Code's side (host.ts claude-session; its uses below), read before the names: it ran
# before them, so a names step that never answered left it answered.
claude_lines=""
if ! $plain; then
  answer claude-session "not starting: its account and settings are unknown"
  ((ans_code == 0)) || exit 2
  claude_lines=$ans_out
fi

# The command as a line, each long argument (the prompt) cut short.
command=$claude_bin
if $plain; then command=${plain_cmd[0]}; fi
if $codex; then command="codex exec"; elif $headless; then command+=" --bg"; fi
for a in "$@" ${plain_cmd[@]+"${plain_cmd[@]:1}"}; do
  ((${#a} > 120)) && a="${a:0:117}..."
  command+=" $(printf %q "$a")"
done
# The agents go after the prompt, and out of the command line: each launch builds its own.
[[ -z $agents_json ]] || set -- "$@" --agents "$agents_json"

# The model claude was given, kept so a reopen or rotation uses the same one.
model="" prev=""
for a in "$@"; do
  if [[ $prev == --model ]]; then model=$a; break; fi
  case $a in --model=*) model=${a#--model=}; break ;; esac
  prev=$a
done

# A fresh hotfix's conversation id (above): its answer, given as --session-id. It comes
# before claude-session in the one Node start, so one that never answered stopped the start
# above, and no record keeps a last conversation's id for a fresh one (RISA-1974).
if $want_session_id; then
  answer session-id "claude picks the conversation id, and the record keeps none"
  if ((ans_code == 0)); then
    claude_session=$ans_out
    set -- --session-id "$claude_session" "$@"
  fi
fi
session_field=${claude_session:+"session=$claude_session"}
# The release every session starts on (release-cycle.ts, RISA-1559; tidy keeps a live
# session's, RISA-2112): empty when unreadable.
answer release "the record's release is left empty"
release_field="release=$ans_out"

# A fresh start clears the record's handedOff (sessions/bye.ts), so a new session under an
# old name doesn't inherit what the last one handed off; a continued conversation
# (claude's --continue or --resume; --headless --resume below) keeps it (RISA-1635).
handed_field=handedOff=
for a in "$@"; do
  case $a in --continue | -c | --resume | -r | --resume=*) handed_field="" ;; esac
done

# The name the outside sees (session-names.ts; the only place names are
# qualified): `<name> (<project>)`, led by `<Abbr> <Name> · ` for a persona; the main
# backlog's shows `backlog (<project>)` and the admiral it was given. It replaces
# claude's --remote-control name and goes as its --name too, unless the args carry
# one. The record's remote keeps the name as given.
# The same draw gives the persona the first record keeps (session-names.ts start:
# one stepped off its hash, else none), so the machine's other sessions read the
# stepped one from the start (RISA-1064).
display="" persona_field=""
if [[ -n $remote ]]; then
  # Past its bound the plain qualified name stands, with no persona (RISA-1963).
  answer session-names "it goes by $remote ($project_name), with no persona"
  case $ans_code in
    0) named=$ans_out ;;
    124) named="$remote ($project_name)" ;;
    *) die "session.sh: couldn't name $name for the outside" ;;
  esac
  { read -r display || true; read -r persona || true; } <<< "$named"
  [[ -n $display ]] || die "session.sh: couldn't name $name for the outside"
  persona_field="persona=$persona"
  # Headless, the launcher gives the --name (headless.ts launch --display).
  has_name=$headless
  for a in "$@"; do
    case $a in --name | --name=* | -n) has_name=true ;; esac
  done
  out=() prev=""
  for a in "$@"; do
    if [[ $prev == --remote-control ]]; then
      out+=("$display")
      $has_name || out+=(--name "$display")
      has_name=true
    else
      case $a in
        --remote-control=*)
          out+=("--remote-control=$display")
          $has_name || out+=(--name "$display")
          has_name=true
          ;;
        *) out+=("$a") ;;
      esac
    fi
    prev=$a
  done
  set -- "${out[@]}"
fi

# Whether a topic's session is a builder's (builder-topic.ts, RISA-4686): asked at every start, so
# a mark set or taken off since the last one is in the record, where the context hook and the
# dispatcher read it. No answer leaves the field empty: the session is sized as an orchestrator.
builder_field=builder=
if [[ $kind == prd && -n $topic ]] && ! $plain; then
  if bounded builder "its record says it is no builder" env RISA_CONFIG="${config_at:-${RISA_CONFIG:-}}" node "$bin/sessions/builder-topic.ts" "$topic" "${main:-$(pwd -P)}"; then
    [[ $bounded_out != true ]] || builder_field=builder=true
  elif [[ -z $bounded_late ]]; then
    echo "session.sh: couldn't tell whether $topic is a builder topic; $name's record says it is not" >&2
  fi
  start_step builder
fi

# A brief left from before never leads a later prompt: whoever uses one has
# already read it into this session's args (rotate-into.sh). It goes only once the launch
# succeeded (headless, its launch printed; in a tab, its record written), so a failed
# launch keeps it for the next start (RISA-4104).
drop_brief=""
[[ ! $name =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || drop_brief=$loops/.briefs/$name.md

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
# The same to the ms (RISA-1973: the record's `started` and `ended`, so the start claim tells two starts
# under a second apart), from EPOCHREALTIME; the seconds form where it is unset (bash 3.2).
now_ms() {
  if [[ ${EPOCHREALTIME:-} =~ ^([0-9]+)[.,]([0-9]{3}) ]]; then
    TZ=UTC0 printf '%(%Y-%m-%dT%H:%M:%S)T.%sZ\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
  else
    now
  fi
}

# Claude Code's side, from the host layer (host.ts claude-session): the config
# folder this claude gets (its variable set, unset for Claude Code's default,
# or left as it is when nothing names one), the settings its kind runs with
# (one line of JSON) and whether they carry Risa's hooks; the session's name, so its record's
# account (the dispatcher's headroom pick) opens every launch of it. The context watch
# (context.ts) comes in through those settings:
# orchestrators, planners, backlog, tender, coordinator and inbox sessions get its hook, so the user's own
# sessions never run it. Any other kind clears what it could inherit from a
# session that started it. The tender goes as the role backlog: the backlog
# session's settings and account (its limits are context.ts's for its record).
# The coordinator goes the same way. Where it runs goes too: the host records that folder
# trusted in that account's .claude.json first (host.ts trustFolder, RISA-2675), so no
# session Risa opens in a new worktree waits on Claude Code's trust dialog; every launcher
# (sessions/open-session.ts, the dispatcher's starts, prd.sh, rotate-into.sh) comes through here.
# A failed write is one stderr line, and the start goes on.
{ read -r claude_env || true; read -r settings || true; read -r hooks || true; } <<< "$claude_lines"
case $claude_env in
  "") ;;
  *=*) export "${claude_env?}" ;;
  *) unset "$claude_env" ;;
esac
# Nor an inherited inbox mark (offload-last-hop-4): only a session's own settings give it one.
unset RISA_SESSION_NAME RISA_SESSION_PID RISA_CONTEXT_HOOK RISA_CONTEXT_LINK RISA_INBOX_ACCEPT RISA_NO_HAND_OVER
# Nor the Claude Code session it was started from (RISA-1187): every shell a
# claude session runs carries that session's identity (CLAUDECODE,
# CLAUDE_CODE_SESSION_ID, CLAUDE_CODE_CHILD_SESSION, ...), and a claude started
# with it takes itself for that session's subprocess: the parent's child in its
# lineage, its transcript saving off or not one --continue picks. These are the
# variables Claude Code sets for its own shells, and the ones it clears itself
# when it launches a fresh session. CLAUDE_CONFIG_DIR (the account, set above),
# Claude Code's settings variables (CLAUDE_CODE_USE_BEDROCK, ...) and RISA_* stay.
unset CLAUDECODE CLAUDE_PID CLAUDE_EFFORT AI_AGENT TRACEPARENT \
  CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_SESSION_ATTENDED \
  CLAUDE_CODE_CHILD_NOTES_DIR CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS \
  CLAUDE_CODE_BRIDGE_SESSION_ID CLAUDE_CODE_BRIDGE_CHILD_HELD_TO_AUTO \
  CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN \
  CLAUDE_CODE_STARTER_MAY_HOLD_CONNECTOR_FILE CLAUDE_CODE_CHROME_MCP_ORG_DENIED \
  CLAUDE_CODE_EVAL_INTERVIEW_SESSION CLAUDE_CODE_HOST_WORKTREE CLAUDE_CODE_HOST_WORKTREE_FENCE
# A side in a tab (RISA-1926) carries no settings file of its own (no `hooks` line), but its
# context watch, usage hooks and job result Stop hook (host.ts sessionSettings) read these too.
# Every other kind in the foreground (hotfix, recovery, ...: no settings file) gets the inbox
# recorder's hook from its settings (host.ts withInboxHook, offload-last-hop-4), which reads them.
if $plain; then
  # Who it is, for risa's own commands; the hooks' variables are claude's.
  export RISA_SESSION_NAME=$name
elif ! $headless; then
  if [[ -n $hooks || $kind == side ]]; then
    export RISA_SESSION_NAME=$name RISA_CONTEXT_HOOK=$bin/sessions/context.ts
  else
    export RISA_SESSION_NAME=$name RISA_CONTEXT_HOOK=$bin/sessions/inbox-record.ts
  fi
  # The `risa` on PATH, when it links to this release (RISA-1315): the hooks run the
  # release it links to then (context-link.sh), so a relink moves this session's hook.
  # A pin or a dev checkout `risa` doesn't link to keeps this release's.
  risa_link=$(command -v risa 2> /dev/null || true)
  own_risa=$(readlink -f "$bin/../bin/risa" 2> /dev/null || true)
  if [[ -n $risa_link && -n $own_risa && $(readlink -f "$risa_link" 2> /dev/null || true) == "$own_risa" ]]; then
    export RISA_CONTEXT_LINK=$risa_link
  fi
fi
# Risa's own skills (loops/plugin, RISA-4683): a Claude Code plugin folder in this release, so
# claude lists and opens risa:landing and the rest with no file in the project's repo. Each skill
# runs `risa doc <skill> --extras` as it opens, for the project's added steps (doc.ts), which
# claude refuses, or leaves unrun, without an allow rule: that one read-only command is allowed
# for this session alone (the user, 2026-12-19: "Allow risa doc only"), as the backlog's are
# below (its `risa *` covers it). A background resume keeps the launch's flags and takes none;
# a Codex session has no skills and reads the same text with `risa doc <skill>`.
if ! $plain && ! $resume && ! $codex; then
  [[ $kind == backlog ]] || set -- "--allowedTools=Bash(risa doc *)" "$@"
  set -- --plugin-dir "$bin/plugin" "$@"
fi

# The settings as JSON (claude --settings takes it as is): the hooks above, and what a
# managed session drops of Claude Code's unused load (host.ts dropsFor, RISA-1323).
if [[ -n $settings ]] && ! $headless; then set -- --settings "$settings" "$@"; fi

# A backlog session's usual commands, allowed for this session alone (RISA-2678): Risa's own
# and read-only git, which stopped it on permission prompts. A launch flag, one word
# (--allowedTools=, comma-separated, so the list never takes the prompt after it); no
# settings file of the user's is written (RISA-1385: Risa adds no allow rule).
if [[ $kind == backlog ]] && ! $plain; then
  backlog_allowed=("Bash(risa *)" "Bash(git status *)" "Bash(git log *)" "Bash(git diff *)"
    "Bash(git show *)" "Bash(git rev-parse *)" "Bash(git ls-files *)" "Bash(git merge-base *)"
    "Bash(git worktree list *)")
  set -- "--allowedTools=$(IFS=,; echo "${backlog_allowed[*]}")" "$@"
fi

# The project's Claude memory through its store (loops/providers/memory-copy.ts, `backlog memory
# sync`), in the config folder settled above: before every launch, tab or headless, and
# after a tab session ends. --when lets it skip the store when nothing changed (at a
# start, only while its last read is under ten minutes old). A failure (no network, a
# refusal) is one line and the session starts or ends as usual; after a failed start the
# end doesn't try again (one line a session, and no second wait on a store that was
# down: the next start sends what changed). A project with no inbox store, or
# RISA_MEMORY_SYNC=off, runs no process for it.
#   memory_sync WHEN → the sync, its failure printed as one line; always returns 0
memory_run() {
  local dir=()
  [[ -z ${CLAUDE_CONFIG_DIR:-} ]] || dir=(--config-dir "$CLAUDE_CONFIG_DIR")
  cd "${main:-$PWD}" && backlog_run memory sync --when "$1" --quiet ${dir[@]+"${dir[@]}"} 2>&1
}
memory_failed=""
memory_sync() {
  local rc=0 out reason
  [[ ${RISA_MEMORY_SYNC:-} != off && -z $memory_failed ]] || return 0
  [[ -n $(config_get inbox.repo 2> /dev/null || true) ]] || return 0
  if [[ $1 == start ]]; then
    bounded memory "it starts with the memory folder as it is" memory_run "$1" || rc=$?
    out=$bounded_out
    if ((rc == 124)); then memory_failed=1; return 0; fi
  else
    out=$(memory_run "$1" < /dev/null) || rc=$?
  fi
  if ((rc)); then
    memory_failed=1
    # The reason: the command's own line (`backlog: …`), else its last line.
    reason=$(grep -m1 '^backlog: ' <<< "$out" || true)
    [[ -n $reason ]] || reason=$(grep -v '^[[:space:]]*$' <<< "$out" | tail -n 1 || true)
    reason=${reason#backlog: }
    echo "memory: not synced (${reason:-exit $rc})" >&2
  elif [[ -n $out ]]; then
    printf '%s\n' "$out" >&2
  fi
  return 0
}
if ! $plain; then
  memory_sync start
  start_step memory
fi

# The session's temp folder (RISA-2522), RISA_SESSION_TMP: <root>/<name>, the root
# RISA_TMP_ROOT else ~/.risa/tmp, the one path the Claude settings allow (README,
# _Session temp files_), so no session waits on a prompt to write /tmp. Claude gets it
# as TMPDIR and as CLAUDE_CODE_TMPDIR (its own scratchpad) at the exec below, or
# through its settings headless (headless.ts); this script's own steps keep the
# inherited TMPDIR. Made 0700, as Claude Code asks of its folder; one that can't be
# made leaves claude the inherited ones and says so.
# Node's compile cache moves with it (RISA-3915): a default inherited from whoever started
# this one (bin/risa's, under the inherited TMPDIR, the user's cache folder or any session's
# temp folder), or none, becomes this session's own; a folder set on purpose is kept.
session_tmp=${RISA_TMP_ROOT:-$HOME/.risa/tmp}/$name
if mkdir -p "$session_tmp" 2> /dev/null && chmod 700 "$session_tmp" 2> /dev/null; then
  export RISA_SESSION_TMP=$session_tmp
  cache_of=${NODE_COMPILE_CACHE:-}
  cache_of=${cache_of%/node-compile-cache}
  if [[ -z $cache_of || ${NODE_COMPILE_CACHE:-} == "${TMPDIR:-}/node-compile-cache" ||
    ${NODE_COMPILE_CACHE:-} == "${XDG_CACHE_HOME:-$HOME/.cache}/risa/node-compile-cache" ]] ||
    [[ $cache_of != "$NODE_COMPILE_CACHE" && ${cache_of%/*} == "${session_tmp%/*}" ]]; then
    export NODE_COMPILE_CACHE=$session_tmp/node-compile-cache
  fi
else
  unset RISA_SESSION_TMP
  echo "session.sh: couldn't make $session_tmp; $name keeps the inherited temp folder" >&2
fi
start_step tmp

# A standing session's start runs the standing sweep (cost/cost-standing.ts, RISA-1546):
# the last sessions' tagged transcripts into the hub's cost rows. In the background,
# in this session's own process group (no setsid or nohup), from the main checkout,
# its output to the session's log (<sessions>/<name>.log); it never stops the session.
case $kind in
  backlog | inbox | coordinator | tender)
    sweep_main=${main:-$(pwd -P)}
    mkdir -p "$RISA_SESSIONS_DIR" 2> /dev/null || true
    (cd "$sweep_main" && RISA_MAIN=$sweep_main exec node "$bin/cost/cost.ts" ledger --standing) \
      < /dev/null >> "$RISA_SESSIONS_DIR/$name.log" 2>&1 &
    ;;
esac

# Headless: the background launch, then the record from what it printed, and done.
if $headless; then
  if $resume; then
    launch=(launch "$name" --resume)
    # Taken before the launch, so the woken session's first heartbeat comes after it.
    kept=(reopened="$(now)")
  else
    launch=(launch "$name" "$kind" --display "${display:-$name}")
    ! $codex || launch+=(--cli codex)
    # cli= first: a Claude launch clears a Codex record's, a Codex one prints its own.
    kept=(model="$model" remote="$remote" reopened= handedOff= cli= "$role_field" ${persona_field:+"$persona_field"})
  fi
  printed=$(node "$bin/sessions/headless.ts" "${launch[@]}" -- "$@") || exit 1
  start_step "headless launch"
  [[ -z $drop_brief ]] || rm -f "$drop_brief"
  fields=()
  while IFS= read -r line; do [[ -z $line ]] || fields+=("$line"); done <<< "$printed"
  node "$bin/sessions/sessions.ts" set "$name" --release "$wrapper_pid" kind="$kind" topic="$topic" command="$command" auto="$auto" managed="$managed" \
    dir="$(pwd -P)" rotating= ended= selfEnded= exit= bye= removing= lander= plain= "$release_field" "$builder_field" ${kept[@]+"${kept[@]}"} headless=true ${fields[@]+"${fields[@]}"} ||
    die "session.sh: $name started headless but its record wasn't written"
  exit 0
fi

# The child records its own pid, then becomes claude, so the recorded pid is
# the session's. In the foreground, so claude keeps the terminal and its input.
# It also leaves the pid in PIDFILE, so the end is recorded only against it.
pidfile=$(mktemp "${TMPDIR:-/tmp}/risa-session.XXXXXX")
trap 'rc=$?; [[ -s $pidfile ]] || start_stopped $rc; rm -f "$pidfile"; release_claim "$wrapper_pid"' EXIT
# The record's write is bounded and traced too (bounded, start_step: exported for the
# child, and taken back off before claude gets its environment). The record written,
# the start claim goes (its wrapper's pid, RISA_CLAIM_PID), then the exec.
code=0
if $plain; then plain_field=plain=true; set -- "${plain_cmd[@]}"; else plain_field=plain=; set -- "$claude_bin" "$@"; fi
export -f bounded no_answer pid_tree start_now start_line start_step
RISA_CLAIM_PID=$wrapper_pid drop_brief=$drop_brief start_name=$start_name start_log=$start_log start_at=$start_at start_t0=$start_t0 \
  bash -c 'bounded record "not starting" node "$1" set "$2" --release "$RISA_CLAIM_PID" pid=$$ kind="$3" topic="$4" started="$5" command="$6" auto="$7" managed="$8" model="$9" remote="${10}" dir="${11}" rotating= ended= selfEnded= exit= bye= removing= lander= reopened= headless= sessionId= launchId= bgId= configDir= settingsFile= cli= ${13:+"${13}"} ${14:+"${14}"} ${15:+"${15}"} ${16:+"${16}"} "${17}" "${18}" "${19}" &&
  echo $$ > "${12}" && start_step record && { [[ -z $drop_brief ]] || rm -f "$drop_brief"; } && unset drop_brief && start_now && start_line "exec $((start_ms - start_t0))ms since begun" &&
  export -nf bounded no_answer pid_tree start_now start_line start_step && unset start_name start_log start_at start_t0 RISA_CLAIM_PID &&
  shift 19 && export RISA_SESSION_PID=$$ &&
  { [[ -z ${RISA_SESSION_TMP:-} ]] || export TMPDIR=$RISA_SESSION_TMP CLAUDE_CODE_TMPDIR=$RISA_SESSION_TMP; } && exec "$@"' _ \
  "$bin/sessions/sessions.ts" "$name" "$kind" "$topic" "$(now_ms)" "$command" "$auto" "$managed" "$model" "$remote" "$(pwd -P)" "$pidfile" "$persona_field" "$session_field" "$release_field" "$handed_field" "$role_field" "$plain_field" "$builder_field" "$@" || code=$?

pid=$(cat "$pidfile" 2>/dev/null || true)
if [[ -z $pid ]]; then
  echo "session.sh: $name never started; its record is left as it is" >&2
else
  rc=0
  node "$bin/sessions/sessions.ts" set "$name" --if-pid "$pid" ended="$(now_ms)" exit="$code" 2>/dev/null || rc=$?
  if ((rc == 3)); then
    echo "session.sh: $name's record belongs to a newer session now; its end (pid $pid) isn't recorded" >&2
  elif ((rc)); then
    echo "session.sh: couldn't record the end of $name" >&2
  fi
fi
$plain || memory_sync end
exit "$code"
