#!/usr/bin/env bash
# Bring the PRD machinery back after a restart, a crash or a usage limit.
# (prd recover)
#
#   recover.sh                    take the single-instance lock (.loops/.recover.lock:
#                                 a second recover exits 75 without acting), then
#                                 run the inventory's actions, in order:
#                                 1. start the stack engine (the stackEngine
#                                    hook's start: Docker Desktop here) and wait
#                                    for it
#                                 2. keep the dispatcher's intent to reopen
#                                    (.loops/.dispatch-intent.json) before its
#                                    stale lock goes; clear stale locks (never a
#                                    live one; the dispatcher's when its pid is
#                                    gone) and migrate markers with no worktree
#                                 3. the shared test database (the testDb hook: up)
#                                 4. stacks, one at a time (the stackStart hook:
#                                    start it, wait for its database, migrate,
#                                    never seed), with a marker in .loops/.migrate/
#                                    while it runs; a marker left by a crash or a
#                                    failed start reruns it; with no stackStart
#                                    hook each is named and left as it is
#                                 5. dev servers (the serve hook, through the
#                                    migrations check: serve_stack)
#                                 6. the dispatcher, a detached process with its
#                                    output in .loops/.dispatch.log (no tab), when it was running (the down
#                                    record, a stale lock or a kept intent says
#                                    so), unless a lock couldn't be cleared or
#                                    its intent couldn't be kept (a failed test
#                                    Postgres, stack or server is listed but
#                                    doesn't hold it); it waits for the new one to hold its lock
#                                    (RISA_RECOVER_DISPATCH_SECS, 60) and only
#                                    then drops the intent
#                                 7. print the gc offers; delete the down
#                                    record once used
#                                 8. open the recovery agent in this terminal
#                                    (claude --remote-control recover, in the
#                                    main checkout; prompt.sh recover): it tells
#                                    live orchestrators and planners to carry on
#                                    and reopens dead ones (prd open),
#                                    leaving managed ones to the dispatcher
#   recover.sh --no-agent         steps 1-7 only: print the sessions instead
#   recover.sh --unattended       for a job with no terminal (the watchdog):
#                                 the recovery agent starts as a background session,
#                                 and a failure files one report (prd ask
#                                 --report, topic recover; RISA_RECOVER_REPORT=off
#                                 files none: the watchdog's later tries in one
#                                 incident; =dispatcher files none when the
#                                 dispatcher is all that failed: the machine's
#                                 incident report names it). A stay-down mark (prd down
#                                 --stay) makes it do nothing
#   recover.sh --at HH:MM         sleep until then (tomorrow's when it has
#                                 passed), then recover: after a usage limit
#   recover.sh --wait             probe with `claude -p` every
#                                 RISA_RECOVER_PROBE_SECS (600) until one
#                                 succeeds, then recover (after --at, if both)
#   recover.sh --dry-run          the inventory (every .loops worktree's class and
#                                 why, stale and live locks, Docker, the shared
#                                 test Postgres, disk, the down record) and the
#                                 actions recovery would take, in order; changes
#                                 nothing
#   recover.sh --dry-run --json   the same as JSON (for the recovery agent);
#                                 a dry run never launches anything
#
# build/inventory.ts decides the classes and actions; commands/inventory-facts.ts collects
# the facts (read-only: git, the stack hooks' read-only forms, lsof, df). Every step is
# skipped when it's already done, so a recover after a good one only prints (and opens
# the recovery agent again). A recover by hand (not --unattended, not a dry run)
# deletes the stay-down mark (.loops/.stay-down.json): the machine comes back.
#
# Env: RISA_RECOVER_DISPATCH_SECS (60: the wait for the reopened dispatcher's lock),
# RISA_RECOVER_PROBE_SECS (600), RISA_RECOVER_STEP_SECS (300: --at's
# longest sleep before it rechecks the clock); RISA_CLOCK_FILE (tests: a
# file holding the current epoch second, in place of the clock).
set -euo pipefail
# shellcheck source=stack-lib.sh
source "$(dirname "$0")/stack-lib.sh"
bin=$(dirname "$0")

dry=0 format=--text at="" wait=0 agent=1 unattended=0
while (($#)); do
  case $1 in
    --dry-run | -n) dry=1 ;;
    --json) format=--json ;;
    --facts) format=--facts ;;
    --at) (($# > 1)) || die "recover: --at takes a time (HH:MM)"; at=$2; shift ;;
    --at=*) at=${1#--at=} ;;
    --wait) wait=1 ;;
    --no-agent) agent=0 ;;
    --unattended) unattended=1 ;;
    -h | --help) sed -n '2,68p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "recover: unknown option $1 (--dry-run, --json, --at HH:MM, --wait, --no-agent, --unattended)" ;;
  esac
  shift
done
[[ -z $at || $at =~ ^([01]?[0-9]|2[0-3]):[0-5][0-9]$ ]] || die "recover: --at takes a 24-hour time, HH:MM (got $at)"
((dry == 0)) || [[ -z $at && $wait == 0 ]] || die "recover: --dry-run doesn't wait; drop --at and --wait"

inventory() { node "$bin/inventory-facts.ts" --main "$main" "$@"; }

lock=$loops/.recover.lock intent=$loops/.dispatch-intent.json
locked=0 busy=0 reason="" failed=() left=()

# die: as lib.sh's, remembering why for the unattended report.
die() { echo "$*" >&2; reason=$*; exit 1; }

# ask WORD ARG… → one of recover's rules (recover-lib.ts), its key=value lines in $answer. One
# that prints none failed, which is never an answer: it ends the recover.
ask() {
  local rc=0
  answer=$(node "$bin/recover-lib.ts" "$@") || rc=$?
  ((rc == 0)) && [[ $answer == *=* ]] || die "recover: recover-lib.ts $1 failed (exit $rc)"
}

if ((dry == 0)); then
  ask live recover "$main"
  [[ $answer == refused= ]] || die "${answer#refused=}"
fi

# take_lock → hold .loops/.recover.lock (a dead holder's is taken over); another
# live recover holding it: say so and exit 75, having done nothing.
take_lock() {
  local holder code=0
  mkdir -p "$loops"
  holder=$(node "$bin/recover-lib.ts" lock "$lock" "$$") || code=$?
  if ((code == 75)); then
    echo "recover: another recover is running (pid ${holder:-?}): nothing done" >&2
    busy=1
    exit 75
  fi
  ((code == 0)) || die "recover: couldn't take its lock ($lock)"
  locked=1
}
release_lock() {
  ((locked)) || return 0
  [[ $(cat "$lock" 2>/dev/null) != "$$" ]] || rm -f "$lock"
  locked=0
}

# report TEXT → one report in the asks queue (unattended: nobody watches this
# terminal). Filing it failing is only a warning.
report() {
  # A rule that fails files it: an unread rule never keeps a failure quiet.
  local instead
  instead=$(node "$bin/recover-lib.ts" report "${RISA_RECOVER_REPORT:-on}" "$reason" ${failed[@]+"${failed[@]}"}) || instead=""
  instead=${instead#instead=}
  [[ -z $instead ]] || { echo "recover: ($instead) $1" >&2; return 0; }
  RISA_ASKS_DIR=${RISA_ASKS_DIR:-$loops/.asks} node "$bin/ask-front.ts" ask --topic recover --session recover \
    --report "$1" </dev/null >/dev/null 2>&1 || echo "recover: couldn't file the report: $1" >&2
}

on_exit() {
  local code=$?
  release_lock
  ((unattended && code != 0 && !busy)) || return 0
  local what=$reason
  if [[ -z $what ]]; then
    what=$(printf '%s, ' ${failed[@]+"${failed[@]}"}); what=${what%, }
    what="didn't recover: ${what:-exit $code}"
  fi
  report "${prd_cmd} recover --unattended stopped: ${what%.}. See ${prd_cmd} recover --dry-run, fix it, then ${prd_cmd} recover."
}

now_secs() {
  if [[ -n ${RISA_CLOCK_FILE:-} ]]; then cat "$RISA_CLOCK_FILE"; else date +%s; fi
}

# wait_until EPOCH → sleep in steps of at most RISA_RECOVER_STEP_SECS until
# then (a laptop asleep doesn't count sleep(1) time, so it rechecks the clock).
# fmt_wait SECS → 3h05m, or 4m10s under an hour.
fmt_wait() { if (($1 >= 3600)); then printf '%dh%02dm' $(($1 / 3600)) $(($1 % 3600 / 60)); else fmt_secs "$1"; fi; }

wait_until() {
  local left step=${RISA_RECOVER_STEP_SECS:-300}
  [[ $step =~ ^[0-9]+$ ]] && ((step > 0)) || die "recover: RISA_RECOVER_STEP_SECS must be a whole number of seconds"
  while :; do
    ask wait "$1" "$(now_secs)" "$step"
    left=${answer#sleep=}
    ((left > 0)) || return 0
    sleep "$left"
  done
}

wait_for_time() {
  local target left
  target=$(node "$bin/recover-lib.ts" until "$1" "$(now_secs)")
  left=$((target - $(now_secs)))
  echo "Waiting until $1 (in $(fmt_wait "$left")), then recovering. Ctrl-C to stop."
  wait_until "$target"
}

# wait_for_claude → probe with a one-word headless prompt until one exits 0.
wait_for_claude() {
  local every=${RISA_RECOVER_PROBE_SECS:-600} n=1 said
  [[ $every =~ ^[0-9]+$ ]] && ((every > 0)) || die "recover: RISA_RECOVER_PROBE_SECS must be a whole number of seconds"
  echo "Waiting for Claude to answer (a claude -p probe every $(fmt_wait "$every")), then recovering. Ctrl-C to stop."
  while :; do
    said=$(node "$loops_lib_dir/providers/command.ts" answers "$main" </dev/null 2>&1) && break
    # 2: no account to ask on, which no wait mends.
    (($? != 2)) || die "recover: Claude can't be asked (its account can't be told): $said"
    echo "  probe $n: no answer yet (usage limit?); next at $(date -r $(($(now_secs) + every)) +%H:%M 2>/dev/null || echo "+$(fmt_secs "$every")")"
    n=$((n + 1))
    sleep "$every"
  done
  echo "  probe $n: Claude answered."
}

# start_engine → start the stack engine (the stackEngine hook) and wait for it.
start_engine() {
  local engine
  engine=$(fact name "$(stack_hook stackEngine status 2>/dev/null || true)"); engine=${engine:-the stack engine}
  echo "• $engine isn't running: starting it"
  stack_hook stackEngine start </dev/null >/dev/null ||
    die "recover: $engine didn't start (the stackEngine hook); start it by hand, then rerun"
  echo "  $engine is up"
}

# clear_lock PATH → remove a stale lock the inventory named (only lock paths).
# The dispatcher's stays while its intent couldn't be kept: it's the only record.
clear_lock() {
  local kept=0
  [[ ! -f $intent ]] || kept=1
  ask clear "$main" "$1" "$kept"
  [[ $answer == stays= ]] || { echo "  ${answer#stays=}" >&2; return 1; }
  rm -rf "$1"
  echo "• cleared stale lock ${1#"$main"/}"
}

# keep_intent → write the dispatcher's intent to reopen, atomically.
keep_intent() {
  local at
  at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  printf '{ "at": "%s", "why": "recover reopens the dispatcher" }\n' "$at" >"$intent.tmp" && mv "$intent.tmp" "$intent" ||
    { echo "  couldn't keep the dispatcher's intent ($intent)" >&2; return 1; }
}

# reopen_dispatcher → `dispatch --restart` (it detaches the dispatcher itself, through the
# service when installed, and waits for its lock up to RISA_DISPATCH_START_SECS), its output in
# .loops/.dispatch.log; then wait until the dispatcher holds its lock; only then drop the
# intent. Any failure keeps the intent for the next run.
reopen_dispatcher() {
  local limit=${RISA_RECOVER_DISPATCH_SECS:-60} deadline pid
  echo "• the dispatcher (it was running)"
  (
    cd "$main" || exit 1
    RISA_NO_HAND_OVER=1 "$(cd "$bin/../.." && pwd)/bin/risa" --no-pin dispatch --restart </dev/null >>"$loops/.dispatch.log" 2>&1
  ) || echo "  the restart failed (see .loops/.dispatch.log)" >&2
  deadline=$(($(now_secs) + limit))
  until pid=$(dispatch_pid); do
    (($(now_secs) < deadline)) || { echo "  it didn't take its lock within ${limit}s; its intent is kept" >&2; return 1; }
    sleep 1
  done
  rm -f "$intent"
  echo "  running (pid $pid)"
}

# stack_up NAME → start its stack again (the stackStart hook: it waits for the
# stack's database and migrates, retried once, never seeding). The migrate
# marker (.loops/.migrate/NAME, when it started) stands while it runs, so a crash
# leaves it for the next recover to report and rerun. A failed start keeps it
# only when the hook got to its migrate (its migrating=yes fact) or a cut-off
# one was already marked: a failure before that (the stack's start, its
# database's wait, no stack at all) is no migrate cut off.
stack_up() {
  local dir=$loops/$1 marker=$loops/.migrate/$1 facts err rc=0 had=0
  echo "• stack $1"
  if [[ -f $marker ]]; then
    had=1
    echo "  a migrate here was cut off (started $(cat "$marker" 2>/dev/null)): rerunning it"
  else
    mkdir -p "$loops/.migrate" && date -u +%Y-%m-%dT%H:%M:%SZ >"$marker" || echo "  couldn't write the migrate marker" >&2
  fi
  err=$(mktemp "${TMPDIR:-/tmp}/risa-recover-err.XXXXXX")
  facts=$(stack_hook stackStart "$dir" </dev/null 2>"$err") || rc=$?
  [[ ! -s $err ]] || sed 's/^/  /' "$err"
  rm -f "$err"
  ask marker "$rc" "$had" "$(fact migrating "$facts")"
  [[ $answer == marker=keep ]] || rm -f "$marker"
  ((rc == 0)) || return 1
  echo "  up and migrated ($(fact project "$facts"))"
}

# after_infrastructure SESSION… → the last step, once the machine is back: the
# recovery agent (prompt.sh recover) in this terminal, in the main checkout. It
# messages the live sessions and reopens the dead ones; with --no-agent, or when
# a lock or the dispatcher (or its intent) didn't recover, it only lists them.
after_infrastructure() {
  local n trees=() k v next="" not_back=()
  for n in "$@"; do trees+=("$loops/$n"); done
  ask after "$agent" "$unattended" "$#" ${trees[@]+"${trees[@]}"} ${failed[@]+"${failed[@]}"}
  next=$(fact next "$answer")
  [[ $next != none ]] || { echo; echo "No PRD or plan sessions to carry on or reopen."; return 0; }
  echo
  echo "Sessions to carry on or reopen (each PRD and plan worktree):"
  while IFS='=' read -r k v; do
    [[ $k != session ]] || echo "  ${v%%$'\t'*}  in ${v#*$'\t'}"
  done <<<"$answer"
  echo
  if [[ $next == held ]]; then
    echo "Not opening the recovery agent until everything above recovers. Then: ${prd_cmd} recover"
  elif [[ $next == list ]]; then
    echo "--no-agent: to message and reopen them, run ${prd_cmd} recover again without it, or ${prd_cmd} open <name> for each."
  else
    local wrapper prompt
    wrapper=$(cd "$bin/.." && pwd)/sessions/session.sh
    for n in ${failed[@]+"${failed[@]}"} ${left[@]+"${left[@]}"}; do not_back+=(--not-back "$n"); done
    prompt=$("$bin/../prompt.sh" recover ${not_back[@]+"${not_back[@]}"})
    if [[ $next == background ]]; then
      echo "Starting the recovery agent (claude --remote-control recover) as a background session, in the main checkout."
      (cd "$main" && "$wrapper" recover --kind recovery --headless -- --remote-control recover "$prompt") </dev/null 2>&1 | sed 's/^/  /'
      ((PIPESTATUS[0] == 0)) || { echo "  couldn't start the recovery agent" >&2; failed+=("the recovery agent"); }
    else
      echo "Opening the recovery agent (claude --remote-control recover) in the main checkout."
      release_lock
      cd "$main" && exec "$wrapper" recover --kind recovery -- --remote-control recover "$prompt"
    fi
  fi
}

run_actions() {
  local list step target gc=() sessions=() landings=() record=""
  list=$(inventory --json | node "$bin/recover-lib.ts" actions)
  if grep -q $'^docker start\t' <<<"$list"; then
    start_engine
    list=$(inventory --json | node "$bin/recover-lib.ts" actions)
  fi
  while IFS=$'\t' read -r -u 3 step target; do
    case $step in
      "") ;;
      "docker start") die "recover: the stack engine still doesn't answer" ;;
      keep-dispatch-intent) keep_intent || failed+=("the dispatcher's intent") ;;
      clear-lock) clear_lock "$target" || failed+=("lock $target") ;;
      "test-db up")
        echo "• the shared test Postgres"
        stack_hook testDb up </dev/null >/dev/null 2>&1 && echo "  up" || { echo "  didn't start" >&2; failed+=("test Postgres"); }
        ;;
      "stack up") stack_up "$target" || failed+=("stack $target") ;;
      leave-stack)
        # No stackStart hook: the project starts its own (RISA-5725). Said, and told to the recovery agent; no failure.
        echo "• stack $target: not up by the stackReady hook, and the config sets no stackStart hook: left as it is (${prd_cmd} stack up $target)"
        left+=("stack $target")
        ;;
      serve)
        echo "• dev server $target"
        # Through the migrations check: refused, it shows the hook's line and the reset.
        serve_stack "$target" </dev/null 2>&1 | sed 's/^/  /' || failed+=("server $target")
        ;;
      dispatch)
        # Held only by a lock that couldn't be cleared or the intent that couldn't be kept; a
        # test Postgres, stack or server that didn't come up stays in `failed` (listed, exit 1)
        # but no longer keeps the dispatcher shut.
        ask holds ${failed[@]+"${failed[@]}"}
        if [[ $answer == holds=yes ]]; then
          echo "• the dispatcher: not reopened while something above didn't recover (its intent is kept)"
        else
          reopen_dispatcher || failed+=("dispatcher")
        fi
        ;;
      drop-dispatch-intent) rm -f "$intent" && echo "• the dispatcher runs: dropped its kept intent" ;;
      resume-landing) landings+=("$target") ;;
      offer-gc) gc+=("$target") ;;
      open-session) sessions+=("$target") ;;
      delete-down-record) record=$target ;;
      *) echo "  unknown action $step $target: skipped" >&2 ;;
    esac
  done 3<<<"$list"

  if ((${#landings[@]})); then
    echo
    echo "Landings cut off midway (the recovery agent resumes them first: ${prd_cmd} land --resume <branch>):"
    printf '  %s\n' "${landings[@]}"
  fi
  if ((${#gc[@]})); then
    echo
    echo "Merged slices to clean up (${prd_cmd} gc; a dirty one is kept until its changes are committed or discarded):"
    printf '  %s\n' "${gc[@]}"
  fi
  if [[ -n $record ]]; then
    if ((${#failed[@]})); then
      echo "Kept the down record ($record): rerun ${prd_cmd} recover once the failures below are fixed."
    else
      rm -f "$record"
      echo "• used the down record, deleted it"
    fi
  fi
  if ((${#failed[@]})); then
    echo >&2
    echo "Didn't recover:" >&2
    printf '  %s\n' "${failed[@]}" >&2
  fi
  if ((${#failed[@]} == 0)); then
    echo
    echo "Recovered."
  fi
  after_infrastructure ${sessions[@]+"${sessions[@]}"}
  ((${#failed[@]} == 0)) || exit 1
}

if ((dry)); then
  inventory "$format"
  [[ $format == --text ]] && printf '\nDry run: nothing was changed.\n'
  exit 0
fi
stay=$loops/.stay-down.json
if [[ -f $stay ]]; then
  if ((unattended)); then
    echo "recover: stay-down ($stay, ${prd_cmd} down --stay): nothing done; ${prd_cmd} recover by hand brings it back"
    exit 0
  fi
  rm -f "$stay" && echo "• deleted the stay-down mark (${prd_cmd} down --stay): the watchdog may recover again"
fi
trap on_exit EXIT
take_lock
[[ -z $at ]] || wait_for_time "$at"
((wait == 0)) || wait_for_claude
run_actions
