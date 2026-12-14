#!/usr/bin/env bash
# Replace an orchestrator's session with a fresh one. (prd rotate)
#
#   rotate.sh [<topic>] [--mid-wave] [--reason <text>]
#
# The topic defaults to the PRD worktree the shell is in. The session to end is
# prd-<topic>'s live record, else (called from that worktree) the calling
# shell's ancestor claude process: a session started before session.sh.
#
# Refuses when plans/<topic>-plan.md has uncommitted changes (commit _Status_
# first), or, for a topic whose plan is in the planning store, unsaved ones (`backlog
# plans status` in the PRD worktree reads unsaved: save it first), when it finds no session, or when slice worktrees of the topic exist
# (their agents would die with the session; a merged slice's clean worktree doesn't count) unless --mid-wave, which ends them
# too: the fresh session respawns them with --continue. A mid-wave rotation
# for context (--reason context) also waits for the slices still at work (a
# worktree whose _Status_ row isn't handed off or finished): each would come
# back as a --continue agent that reloads its base and reruns its check. Drain
# first; past the hard limit (the session's size record) it goes ahead. A slice
# worktree whose slice-<topic>-<n> record is live and headless runs as its own
# session and outlives this one: it counts for none of these (a plain rotate
# goes ahead with only such slices, saying it leaves them running), and the
# landing closes below wait while one exists (RISA-912).
#
# After a landing (not --mid-wave, no slice worktree, nothing but docs past
# the branch's last landing, none of its items still claimed in-progress), a
# standing (fixes) topic with nothing runnable waiting (sessions/rotate.ts
# standing-close: the dispatcher's pick, as if the topic were closed) is
# closed instead: its commands/rm.sh, then its session ends, one line saying
# why; the dispatcher starts it again once it has work (RISA-952).
#
# The replan close (RISA-998), after the same landing test and before the
# standing close: a row flagged replan (sessions/rotate.ts replan-close: not done or
# hold) closes so its planner rewrites the slices still to run from the trunk.
# With the main checkout on the trunk and the branch merging cleanly into it
# (git merge-tree), commands/rm.sh --replan lands the Markdown tail past the last
# landing (the _Status_ after it, any docs) in the trunk with a local merge,
# removes the worktree and deletes the merged prd/<topic> (origin's too, by
# rm's rule); then the session ends. rm lands that tail before it removes
# anything, so a merge that fails there keeps the worktree, the record and the
# session (RISA-1167). The trunk then holds every landed slice
# and the latest _Status_; the next start branches fresh from it. Otherwise one
# line says why the replan waits, and rotate goes on as usual. When rm marks the
# topic done instead (every slice landed, every item done), done wins: the
# close says the replan is dropped. A failed rm leaves the session running.
#
# Every run, once it knows the topic (with --self, the session), appends one
# rotate event to the run log (landing/run-log.mjs): topic, name, outcome (opened, once
# the hand-off is confirmed: the opener's tab or printed command, and with --self
# the hand-off seen to start; failed, with its line, when the opener fails or
# --self's wait sees no start (RISA-1168); closed; replan; refused, with its
# line), midWave and the reason when given (RISA-1040: a landing with no
# rotation after it shows; landing/land-idle.ts counts neither failed nor refused).
#
# Then it opens rotate-into.sh in a background terminal tab (iTerm2, else tmux) (the opener's
# --background) and returns at once, so the calling session can say its last
# line; the tab ends the old session and starts the fresh one under the same
# name. With neither, it prints that command to run and ends nothing.
#
# A tab iTerm2 doesn't answer (the opener's exit 124: an AppleEvent timed out, -1712, a
# dialog open in it; RISA-2298) marks the host hung (RISA-2142's mark and its one notice:
# dispatch/run.ts --tabs-hung). A rotation that runs unattended (a run-through orchestrator
# or planner: its record's auto, or an orchestrator's plan _Status_) then runs rotate-into.sh
# --headless detached, with no tab, its output in <sessions>/<name>.rotate.log, and says so;
# one that needs someone at its tab (a backlog, researcher or inbox session, any orchestrator
# or planner that asks the user) ends nothing and exits 124, naming the cause and the fix
# (dismiss the iTerm2 dialog, or restart iTerm2).
#
#   rotate.sh --self [--brief <file>] [--reason <text>]
#   rotate.sh --self --brief-path
#
# --self rotates the calling session, found by its ancestor claude pid among the
# live records. A backlog session reopens fresh in the main checkout under the
# same name, model and Remote Control (the main one, backlog, under a new
# captain's name: captain.mjs); --brief puts the file at the top of the
# new prompt (a file it can't use is refused before anything ends, and the file
# is deleted once read). --brief-path prints where to write one. A backlog-<name>
# whose record has role researcher reopens the same way, as a researcher (rotate-into.sh
# reads the role); one with role task is refused: a task never rotates. The inbox
# session reopens fresh the same way in its own directory, on Opus at low
# effort (prd.sh inbox), with no brief: what it handles is on origin/dev. An
# orchestrator behaves as plain rotate (its hand-over is _Status_, so no brief).
# A planner (plan-<topic>, RISA-1395) reopens fresh in its plan worktree under the
# same name: `prd plan <topic> --open`'s session, the planning prompt (--auto when
# its record was run-through), never a resume of the long conversation; --brief
# leads its prompt (--brief-path: .loops/.briefs/plan-<topic>.md). Any other kind,
# an unrecorded caller and a slice agent's shell are refused.
# Once its tab is open, --self waits for the hand-off to start (handoff, below)
# and exits 1 when it didn't: the session carries on. Before the tab it refuses a
# line whose repo keeps its records elsewhere than this session's (RISA-1178).
# The line (the tab's and a slice's detached one) ends with --waiter <this script's pid>
# (RISA-2216): a --self stopped or given up before rotate-into's first step leaves no
# hand-off running behind it, since rotate-into then refuses, ending nothing.
# On a slice branch only a headless slice rotates itself (RISA-912): the calling
# session's record (RISA_SESSION_NAME, slice-<topic>-<n> of this branch) live and
# headless (sessions/slice-session.ts live), and its own by the hooks' rule for an empty
# pid (heartbeat.mjs sessionPidFor: RISA_SESSION_ID is the record's launchId, else sessionId).
# Its rotate-into.sh runs detached, with no tab (no one watches a headless
# slice's), and it reopens through sessions/slice-session.ts start --continue; --brief
# leads its prompt (--brief-path: .loops/.briefs/slice-<topic>-<n>.md).
set -euo pipefail
bin=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../commands/stack-lib.sh
source "$bin/commands/stack-lib.sh"
export RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions}

# rotate_log OUTCOME [LINE] → the run's one rotate event (landing/run-log.mjs), once the topic or the
# session is known (log_name set); never fails.
log_name="" log_topic=""
rotate_log() {
  [[ -n $log_name ]] || return 0
  local fields=("name=$log_name" "outcome=$1" "midWave:=$([[ -n $mid_wave ]] && echo true || echo false)")
  [[ -z $log_topic ]] || fields+=("topic=$log_topic")
  [[ -z $reason ]] || fields+=("reason=$reason")
  [[ -z ${2:-} ]] || fields+=("line=$2")
  run_log rotate "${fields[@]}"
}
# refuse LINE → die, logging the refusal once the run's topic or session is known.
refuse() {
  rotate_log refused "$*"
  die "$@"
}

# shown NAME KIND REMOTE → the name the fresh session NAME will wear on Remote Control, as
# session.sh qualifies it (session-names.mjs display; REMOTE as rotate-into.sh passes it), quoted
# for a line: ` as "<name>" on Remote Control`; "" when it can't be worked out, and the lines keep
# their old wording: the rotation never fails over it (RISA-1131). The old session, still running,
# never steps the fresh one's persona off its hash: the draw skips the record of NAME itself
# (captain.mjs machineHeld), so this names the hash's one (or the one that record keeps), as
# session.sh's draw will; the draw itself is session.sh's, unchanged.
shown() {
  local d
  d=$(node "$bin/sessions/session-names.mjs" display "$1" "$2" "$3" "${project_name:-}" 2>/dev/null) || d=""
  [[ -z $d || $d == *$'\n'* ]] || printf ' as "%s" on Remote Control' "$d"
}
# record_remote NAME → the Remote Control name NAME's record keeps, or "".
record_remote() {
  node -e 'try { const r = JSON.parse(process.argv[1]); if (typeof r.remote === "string") process.stdout.write(r.remote) } catch {}' \
    "$(node "$bin/sessions/sessions.mjs" get "$1" 2>/dev/null || true)" 2>/dev/null || true
}

# detach LINE LOG → LINE run by bash in its own process session (a stop of this session's
# never takes it along), its output in LOG; non-zero when it couldn't be started.
detach() {
  node -e 'const fs = require("fs"); const fd = fs.openSync(process.argv[2], "w");
    fs.writeSync(fd, `rotate-into line: ${process.argv[1]}\n`);
    require("child_process").spawn("bash", ["-c", process.argv[1]], { detached: true, stdio: ["ignore", fd, fd] }).unref()' \
    "$1" "$2"
}

# clear_refused NAME → drops NAME's refusal file (rotate-into.sh's, sessions/rotate.ts refusalFile)
# before an opening, so a wait on this opening (handoff-wait) never reads an earlier attempt's
# refusal as its own (RISA-3849). Run before the opener, never after: the tab may refuse at once.
clear_refused() {
  rm -f "$RISA_SESSIONS_DIR/$1.refused"
}

# tab_hung LINE NAME PID → after the opener's 124 (RISA-2298): the host marked hung (its one
# notice). A timed-out AppleEvent may still open the tab (RISA-1959), so first a wait of up to
# RISA_ROTATE_TAB_LATE_WAIT seconds (default 10) for its rotate-into on NAME (PID the session's;
# sessions/rotate.ts handoff-wait): started, and this returns, the caller going on as for an opened
# tab; refused, and it says why and exits 1. Neither, then LINE run headless and detached when the
# rotation runs unattended ($unattended), saying so; else a refusal naming the cause and the fix, exit 124.
unattended="" tabless=""
tab_hung() {
  local log=$RISA_SESSIONS_DIR/$2.rotate.log late rc=0
  node "$bin/dispatch/run.ts" --tabs-hung "$main" "a rotation's tab open ($2) timed out" || true
  late=$(node "$bin/sessions/rotate.ts" handoff-wait "$2" "$3" "${RISA_ROTATE_TAB_LATE_WAIT:-10}") || rc=$?
  if ((rc == 0)); then
    tabless=""
    echo "iTerm2 didn't answer the tab open for $2 in time (-1712), but the tab opened late ($late): no headless start."
    return 0
  elif ((rc == 1)); then
    rotate_log failed "the late tab's rotate-into refused: $late"
    die "rotate: iTerm2 didn't answer the tab open for $2 in time (-1712); the tab opened late, but its rotate-into refused: $late"
  fi
  if [[ -z $unattended ]]; then
    rotate_log failed "iTerm2 didn't answer the tab open (-1712)"
    echo "rotate: iTerm2 didn't answer the tab open for $2 (AppleEvent timed out, -1712), and $2 needs someone at its tab, so it doesn't start headless; nothing was ended. Dismiss the iTerm2 dialog, or restart iTerm2, then rotate again" >&2
    exit 124
  fi
  detach "$1 --headless" "$log" || {
    rotate_log failed "rotate-into didn't start"
    die "rotate: iTerm2 didn't answer the tab open for $2 (-1712), and its headless rotate-into didn't start; nothing was ended"
  }
  tabless=1
  echo "iTerm2 didn't answer the tab open for $2 (AppleEvent timed out, -1712): rotating it headless instead, with no tab (its output: $log)."
}

# handoff LINE TITLE NAME PID AS → --self's opening: the tab, then the truth of it (RISA-1082). The
# opener's "Opened … tab" only says a tab opened; rotate-into.sh in it may still refuse. So wait
# up to RISA_ROTATE_START_WAIT seconds (default 30) for it to start on this session (its first step
# marks the record rotating, or the record is already replaced: sessions/rotate.ts handoff-wait); none,
# and this says so, with rotate-into's reason when it left one, and exits 1. With no tab (neither iTerm2 nor tmux), the
# printed command is the caller's to run: nothing to wait for. The run log's outcome follows:
# opened once started (or printed), failed when the opener fails or no start is seen. AS is shown's
# phrase for the fresh session, or "" (the old wording).
handoff() {
  local line=$1 title=$2 name=$3 pid=$4 as=${5:-} out rc=0 why secs=${RISA_ROTATE_START_WAIT:-30} theirs ours
  # The tab starts in a fresh shell: its rotate-into finds the record under the repo the line cd's
  # to, never this session's RISA_SESSIONS_DIR. Another folder than this one's, and it would refuse
  # where no one reads it (RISA-1178): say so now, before anything ends.
  theirs=$(cd "$loops/.sessions" 2>/dev/null && pwd -P) || theirs=""
  ours=$(cd "$RISA_SESSIONS_DIR" 2>/dev/null && pwd -P) || ours=$RISA_SESSIONS_DIR
  [[ $theirs == "$ours" ]] ||
    refuse "rotate --self: the fresh $name's tab would look for its record in ${theirs:-$loops/.sessions}, but this session's is in $ours; nothing was ended. This session carries on (pid $pid)"
  clear_refused "$name"
  # This script's pid rides along (RISA-2216): stopped or given up before rotate-into's first step,
  # and rotate-into refuses, ending nothing. A printed command (no tab) goes without it.
  local waited="$line --waiter $$"
  if [[ $name == slice-* ]]; then
    # A headless slice (RISA-912): no one watches a tab of its, and its stop must not take
    # rotate-into with it, so it runs detached (its own process session), its output in a log.
    local log=$RISA_SESSIONS_DIR/$name.rotate.log
    detach "$waited" "$log" || { rotate_log failed "rotate-into didn't start"; die "rotate --self: rotate-into didn't start; nothing was ended. This session carries on (pid $pid)"; }
    echo "Started rotate-into for $name in the background (its output: $log)."
  else
    out=$(node "$bin/dispatch/run.ts" --tab -- "$bin/sessions/open-session.sh" --command "$waited" --title "$title" --background) || rc=$?
    # A printed command is the caller's to run after this script ends: without the waiter.
    [[ $out == Opened* ]] || out=${out//" --waiter $$"/}
    [[ -z $out ]] || echo "$out"
    if ((rc == 124)); then
      tab_hung "$waited" "$name" "$pid"
    elif ((rc != 0)); then
      rotate_log failed "the opener failed (exit $rc)"
      exit "$rc"
    elif [[ $out != Opened* ]]; then
      [[ -z $as ]] || echo "Once that runs, the fresh session opens$as."
      rotate_log opened
      exit 0
    fi
  fi
  rc=0
  why=$(node "$bin/sessions/rotate.ts" handoff-wait "$name" "$pid" "$secs") || rc=$?
  case $rc in
    0)
      # Logged at once: rotate-into is about to end this session, maybe taking this script with it.
      rotate_log opened
      if [[ $name == slice-* ]]; then
        echo "The hand-off started ($why): this session (pid $pid) is about to be stopped; a fresh headless $name starts with --continue."
      elif [[ -n $tabless ]]; then
        echo "The hand-off started ($why): this session (pid $pid) is about to be ended; a fresh headless $name starts, with no tab."
      elif [[ -n $as ]]; then
        echo "The hand-off started ($why): this session (pid $pid) is about to be ended; a fresh session opens in that tab$as."
      else
        echo "The hand-off started ($why): this session (pid $pid) is about to be ended; a fresh $name opens in that tab."
      fi
      ;;
    1)
      rotate_log failed "the hand-off did not start: $why"
      die "rotate --self: the hand-off did not start: $why. This session carries on (pid $pid)"
      ;;
    *)
      rotate_log failed "the hand-off did not start within ${secs}s"
      die "rotate --self: the hand-off did not start: no sign of rotate-into on $name within ${secs}s ($([[ $name == slice-* ]] && echo "its output: $RISA_SESSIONS_DIR/$name.rotate.log" || echo "look for the tab titled $title")). This session carries on (pid $pid)"
      ;;
  esac
  exit 0
}

# Both openings run the opener under the dispatcher's limit (dispatch/run.ts --tab, RISA-2142): a hung
# one (an iTerm dialog) is killed and fails with a line saying so, exit 124.
# open_tab LINE NAME → plain rotate's opening: the tab (or the printed command), logged opened once
# the opener has done it, failed when it fails (RISA-1168).
open_tab() {
  local rc=0
  clear_refused "$2"
  node "$bin/dispatch/run.ts" --tab -- "$bin/sessions/open-session.sh" --command "$1" --title "$2" --background || rc=$?
  ((rc != 124)) || tab_hung "$1" "$2" "$pid"
  ((rc == 0 || rc == 124)) || { rotate_log failed "the opener failed (exit $rc)"; exit "$rc"; }
  rotate_log opened
}

# slice_caller <topic>/<n> → the calling session as `sessions.mjs caller` prints it
# ("<name>\tslice\t<pid>\t<topic>"), when it is that branch's headless slice: RISA_SESSION_NAME
# is slice-<topic>-<n>, its record live and headless, and the session its own by the hooks'
# rule (heartbeat.mjs sessionPidFor, given RISA_SESSION_ID as the input's session_id). Else exit 1.
slice_caller() {
  local t=${1%/*} n=${1##*/}
  [[ -n $t && $n =~ ^[0-9]+$ && ${RISA_SESSION_NAME:-} == "slice-$t-$n" ]] || return 1
  (cd "$main" && node "$bin/sessions/slice-session.ts" live "$t" "$n") >/dev/null 2>&1 || return 1
  node --input-type=module -e '
    const [bin, name, topic] = process.argv.slice(1);
    const { sessionPidFor } = await import(`${bin}/sessions/heartbeat.mjs`);
    const { defaultDir, readRecord } = await import(`${bin}/sessions/sessions.mjs`);
    const record = readRecord(defaultDir(), name);
    const pid = sessionPidFor(process.env, record, { session_id: process.env.RISA_SESSION_ID ?? "" });
    if (!pid || record?.kind !== "slice") process.exit(1);
    console.log([name, "slice", pid, topic].join("	"));
  ' "$bin" "slice-$t-$n" "$t"
}

topic="" mid_wave="" reason="" self="" brief="" brief_path=""
while (($#)); do
  case $1 in
    --mid-wave) mid_wave=1 ;;
    --reason) reason=${2:?--reason <text>}; shift ;;
    --self) self=1 ;;
    --brief) brief=${2:?--brief <file>}; shift ;;
    --brief-path) brief_path=1 ;;
    -h | --help) sed -n '2,80p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "rotate: unknown option $1 (--mid-wave, --reason <text>, --self, --brief <file>, --brief-path)" ;;
    *) [[ -z $topic ]] || die "rotate: one topic at a time"; topic=$1 ;;
  esac
  shift
done

[[ -n $self || (-z $brief && -z $brief_path) ]] || die "rotate: --brief and --brief-path go with --self"
[[ -z $brief || -z $brief_path ]] || die "rotate: --brief or --brief-path, not both"
if [[ -n $self ]]; then
  [[ -z $topic ]] || die "rotate --self: takes no topic (it rotates the calling session)"
  branch=$(git branch --show-current 2>/dev/null) || branch=""
  if [[ $branch == "$slice_prefix"* ]]; then
    # Only a headless slice's own session (RISA-912); a subagent's shell carries its orchestrator's.
    caller=$(slice_caller "${branch#"$slice_prefix"}") ||
      die "rotate --self: refused on a slice branch: this shell carries its orchestrator's session (hand off to your orchestrator)"
  else
    caller=$(node "$bin/sessions/sessions.mjs" caller 2>&1) || die "rotate --self: $caller (only a recorded session rotates itself)"
  fi
  IFS=$'\t' read -r self_name self_kind self_pid self_topic <<<"$caller"
  log_name=$self_name
  [[ $self_kind != prd && $self_kind != slice && $self_kind != plan ]] || log_topic=$self_topic
  case $self_kind in
    slice)
      [[ -z $mid_wave ]] || refuse "rotate --self: --mid-wave is for an orchestrator; $self_name is a slice"
      if [[ -n $brief_path ]]; then
        mkdir -p "$loops/.briefs"
        echo "$loops/.briefs/$self_name.md"
        exit 0
      fi
      line="cd $(printf %q "$main") && $(printf %q "$bin/sessions/rotate-into.sh") $self_name $self_pid"
      if [[ -n $brief ]]; then
        why=$(node "$bin/sessions/rotate.ts" brief-check "$brief") || refuse "rotate --self: $why; nothing was ended"
        brief=$(cd "$(dirname "$brief")" && pwd)/$(basename "$brief")
        line+=" --brief $(printf %q "$brief")"
      fi
      [[ -z $reason ]] || line+=" --reason $(printf %q "$reason")"
      echo "Rotating $self_name: pid $self_pid (the calling session)${brief:+, with a brief}: a fresh headless session of the slice starts with --continue."
      handoff "$line" "$self_name" "$self_name" "$self_pid" ""
      ;;
    backlog)
      [[ -z $mid_wave ]] || refuse "rotate --self: --mid-wave is for an orchestrator; $self_name is a backlog session"
      # The record's role (session-roles, RISA-2082): a task is one short known run and never
      # rotates; a researcher reopens as a backlog session does, rotate-into carrying its role.
      self_role=$(node "$bin/sessions/sessions.mjs" get "$self_name" role 2>/dev/null) || self_role=""
      [[ $self_role != task ]] ||
        refuse "rotate --self: $self_name is a task session, which never rotates (one short known run, like a hotfix): finish the step in flight, tell the coordinator what is left (with none live, $prd_cmd ask --report), and end with $prd_cmd bye; nothing was ended"
      if [[ -n $brief_path ]]; then
        mkdir -p "$loops/.briefs"
        echo "$loops/.briefs/$self_name.md"
        exit 0
      fi
      line="cd $(printf %q "$main") && $(printf %q "$bin/sessions/rotate-into.sh") $self_name $self_pid"
      if [[ -n $brief ]]; then
        why=$(node "$bin/sessions/rotate.ts" brief-check "$brief") || refuse "rotate --self: $why; nothing was ended"
        brief=$(cd "$(dirname "$brief")" && pwd)/$(basename "$brief")
        line+=" --brief $(printf %q "$brief")"
      fi
      [[ -z $reason ]] || line+=" --reason $(printf %q "$reason")"
      title=""
      if [[ $self_name == backlog ]]; then
        # The main backlog session's next one is a new captain (captain.mjs): its Remote Control name and tab title.
        title=$(node "$bin/sessions/captain.mjs" next) || refuse "rotate --self: couldn't pick the next captain; nothing was ended"
        line+=" --captain $title"
      fi
      # rotate-into.sh's Remote Control name: the captain drawn for the main one, else the record's.
      remote=$title
      [[ -n $remote ]] || remote=$(record_remote "$self_name")
      as=$(shown "$self_name" backlog "${remote:-$self_name}")
      if [[ $self_role == researcher ]]; then
        echo "Rotating $self_name: pid $self_pid (the calling session)${brief:+, with a brief}: a fresh researcher opens${as:- under the same name}."
      elif [[ -n $as ]]; then
        echo "Rotating $self_name: pid $self_pid (the calling session)${brief:+, with a brief}: the fresh session opens$as."
      else
        echo "Rotating $self_name: pid $self_pid (the calling session)${brief:+, with a brief}${title:+, as $title}."
      fi
      handoff "$line" "${title:-$self_name}" "$self_name" "$self_pid" "$as"
      ;;
    inbox)
      [[ -z $mid_wave ]] || refuse "rotate --self: --mid-wave is for an orchestrator; $self_name is the inbox session"
      [[ -z $brief && -z $brief_path ]] || refuse "rotate --self: the inbox session hands off with no brief (its lines are in its inbox: the inbox store, else the trunk)"
      line="cd $(printf %q "$main") && $(printf %q "$bin/sessions/rotate-into.sh") $self_name $self_pid"
      [[ -z $reason ]] || line+=" --reason $(printf %q "$reason")"
      remote=$(record_remote "$self_name")
      as=$(shown "$self_name" inbox "${remote:-$self_name}")
      echo "Rotating $self_name: pid $self_pid (the calling session)${as:+: the fresh session opens$as}."
      handoff "$line" "$self_name" "$self_name" "$self_pid" "$as"
      ;;
    plan)
      # A planner (RISA-1395): a fresh one in its plan worktree, never a resume of this conversation.
      [[ -z $mid_wave ]] || refuse "rotate --self: --mid-wave is for an orchestrator; $self_name is a planner"
      if [[ -n $brief_path ]]; then
        mkdir -p "$loops/.briefs"
        echo "$loops/.briefs/$self_name.md"
        exit 0
      fi
      pdir=$loops/$self_name
      [[ -n $self_topic && $self_name == "plan-$self_topic" && -d $pdir ]] ||
        refuse "rotate --self: no plan worktree $self_name in $loops; nothing was ended"
      line="cd $(printf %q "$pdir") && $(printf %q "$bin/sessions/rotate-into.sh") $self_name $self_pid"
      if [[ -n $brief ]]; then
        why=$(node "$bin/sessions/rotate.ts" brief-check "$brief") || refuse "rotate --self: $why; nothing was ended"
        brief=$(cd "$(dirname "$brief")" && pwd)/$(basename "$brief")
        line+=" --brief $(printf %q "$brief")"
      fi
      [[ -z $reason ]] || line+=" --reason $(printf %q "$reason")"
      remote=$(record_remote "$self_name")
      as=$(shown "$self_name" plan "${remote:-$self_name}")
      # A run-through planner asks no one: with no tab it may start headless (tab_hung).
      [[ $(node "$bin/sessions/sessions.mjs" get "$self_name" auto 2>/dev/null) != true ]] || unattended=1
      echo "Rotating $self_name: pid $self_pid (the calling session)${brief:+, with a brief}: a new planner of $self_topic opens$as (a fresh session, not a resume)."
      handoff "$line" "$self_name" "$self_name" "$self_pid" "$as"
      ;;
    prd)
      [[ -z $brief && -z $brief_path ]] || refuse "rotate --self: an orchestrator hands over through _Status_, not a brief"
      topic=$self_topic
      ;;
    *)
      refuse "rotate --self: $self_name is a $self_kind session: only backlog, inbox and plan sessions and orchestrators rotate themselves (a hotfix has no _Status_ to resume from, and recovery is one-shot)"
      ;;
  esac
fi

here=$(here_name)
here_topic=""
[[ -n $here && $(git -C "$loops/$here" branch --show-current 2>/dev/null) == "$prd_prefix"* ]] && here_topic=$(topic_of "$here")
topic=${topic:-$here_topic}
[[ -n $topic ]] || die "rotate: name a topic, or run it inside a PRD's worktree"
dir=$loops/$topic
[[ $(git -C "$dir" branch --show-current 2>/dev/null) == "$prd_prefix$topic" ]] || die "rotate: no PRD worktree for $topic ($dir on $prd_prefix$topic)"
name=prd-$topic
log_name=$name log_topic=$topic

plan=plans/$topic-plan.md
[[ -z $(git -C "$dir" status --porcelain -- "$plan" 2>/dev/null) ]] ||
  refuse "rotate: $plan has uncommitted changes: commit _Status_ first, so the fresh session reads where you are"
# A store topic's pulled plan is excluded from git: its unsaved edits hold the same way.
# Best effort: a status that can't be read (no config, no store) holds nothing.
saved=$(cd "$dir" && backlog_run plans status "$topic" --dir "$dir" 2>/dev/null) || true
[[ $saved != unsaved:* ]] ||
  refuse "rotate: $topic's plan has unsaved changes (${saved#unsaved: }): $backlog_cmd plans save $topic first, so the fresh session reads where you are"

# The topic's slice worktrees, by number: the facts below read whether each runs headless.
slice_dirs=() slice_branches=() slice_nums=()
for d in "$loops"/*/; do
  b=$(git -C "$d" branch --show-current 2>/dev/null) || continue
  [[ $b == "$slice_prefix$topic/"* ]] || continue
  slice_dirs+=("$d") slice_branches+=("$b") slice_nums+=("${b##*/}")
done
# What the rest reads, in one node start (sessions/rotate-facts.ts, RISA-3710: each was its own,
# ~2 s a rotation): the topic's outstanding runs (not mid-wave), its held slices, which slices run
# headless, the session's live pid and auto, the plan's run-through mode and the fresh session's
# Remote Control name. Best effort, each read as its old call's failure read.
f_out=5 f_runs="" f_held="" f_headless="" f_pid="" f_auto="" f_through=0 f_shown=""
facts=$(cd "$main" && node "$bin/sessions/rotate-facts.ts" rotation "$topic" "$dir/$plan" "$name" "${project_name:-}" \
  "$([[ -n $mid_wave ]] && echo - || echo "$dir")" ${slice_nums[@]+"${slice_nums[@]}"} 2>/dev/null) || true
while IFS=$'\t' read -r k v; do
  case $k in
    outstanding) f_out=$v ;;
    outstanding-runs) f_runs=$v ;;
    held) f_held=$v ;;
    headless) f_headless=$v ;;
    pid) f_pid=$v ;;
    auto) f_auto=$v ;;
    run-through) f_through=$v ;;
    shown) f_shown=$v ;;
  esac
done <<<"$facts"

# A wave's run decides whether its slices have more to do: no new session until it's back.
if [[ -z $mid_wave ]]; then
  case $f_out in
    0) ;;
    10) refuse "rotate: $topic has a requested run with no verdict: $f_runs. Wait for it, or pass --mid-wave on the user's word" ;;
    *) refuse "rotate: can't tell whether $topic has a requested run out (GitHub can't be read). Try again, or pass --mid-wave on the user's word" ;;
  esac
fi

# A slice whose slice-<topic>-<n> record is live and headless (sessions/slice-session.ts live) is its own
# session: it outlives this one, so it neither stops a plain rotate nor is held (RISA-912).
# A merged slice (slice_merged) with a clean tree is done: the handbook keeps its worktree until
# the wave's run is green, and the context hook says to rotate then, so it counts for nothing
# (RISA-1338). Unmerged commits or uncommitted changes to tracked files still count; untracked
# files don't (test output, a copied env file: rotate removes nothing, so nothing is lost), and
# the refusal names each counted worktree's reason (RISA-1420). A clean worktree whose only reason
# is unmerged commits and whose _Status_ row reads `held` (handed off, merged later on purpose) is
# kept: it stops nothing, and the output names it (RISA-1711).
slices="" headless="" kept="" counted=()
# Best effort: a plan that can't be read holds nothing.
held_nums=" $f_held "
for i in ${slice_dirs[@]+"${!slice_dirs[@]}"}; do
  d=${slice_dirs[$i]} b=${slice_branches[$i]}
  dirty=$(git -C "$d" status --porcelain --untracked-files=no 2>/dev/null | wc -l | tr -d ' ')
  if slice_merged "$d" && ((dirty == 0)); then
    continue
  fi
  if [[ " $f_headless " == *" ${b##*/} "* ]]; then
    headless+="${headless:+ }$(basename "$d")"
  elif ((dirty == 0)) && [[ $held_nums == *" ${b##*/} "* ]] &&
    [[ -n $(git -C "$d" rev-list -n 1 "$(parent_of "$b")..HEAD" 2>/dev/null) ]]; then
    kept+="${kept:+ }$(basename "$d")"
  else
    slices+="${slices:+ }$(basename "$d")"
    why=()
    if ! slice_merged "$d"; then
      if [[ -n $(git -C "$d" rev-list -n 1 "$(parent_of "$b")..HEAD" 2>/dev/null) ]]; then
        why+=("unmerged commits")
      else
        why+=("no commits yet")
      fi
    fi
    ((dirty == 0)) || why+=("uncommitted changes in $dirty file$( ((dirty == 1)) || echo s)")
    counted+=("$(basename "$d"): $(IFS=,; echo "${why[*]}" | sed 's/,/, /g')")
  fi
done
if [[ -n $slices && -z $mid_wave ]]; then
  refuse "rotate: slice worktrees of $topic still exist ($(IFS=';'; echo "${counted[*]}" | sed 's/;/; /g')): merge them first, or pass --mid-wave on the user's word (their agents end too)"
fi

# The record's live pid; the ancestor only from the topic's own worktree.
if [[ -n $f_pid ]]; then
  pid=$f_pid how="its record"
elif [[ $here_topic == "$topic" ]] && found=$(node "$bin/sessions/sessions.mjs" self 2>/dev/null); then
  pid=${found%% *} how="the calling shell's ancestor claude"
elif [[ $here_topic == "$topic" ]]; then
  refuse "rotate: no session to end: no live record $name, and this shell isn't under a claude process"
else
  refuse "rotate: no session to end: no live record $name (without one, run it from $topic's own session)"
fi

# A standing topic with no slice in flight and nothing runnable waiting closes instead (RISA-952):
# a fresh session would hold the lane idle. Its rm (from the main checkout, so no shell is left in
# a removed directory) leaves the row standing, not done; then the session ends here.
# Only after a landing: not mid-wave, and nothing but docs past the branch's last landing in the
# trunk (landing/landed.mjs's tail, as commands/rm.sh reads it); its claimed items are checked in sessions/rotate.ts. The
# registry first: only a standing row loads the dispatcher's facts. No registry: rotate as now.
landed=""
if [[ -z $mid_wave && -z $slices && -z $headless && -z $kept ]]; then
  if git -C "$main" merge-base --is-ancestor "$prd_prefix$topic" "$trunk" 2>/dev/null; then
    landed=1
  else
    read -r tail_kind _ < <(node "$bin/landing/landed.mjs" tail "$main" "$prd_prefix$topic" "$trunk" "$topic" 2>/dev/null) || tail_kind=""
    case $tail_kind in empty | plan | docs) landed=1 ;; esac
  fi
fi
if [[ -n $landed ]] && rows=$(cd "$main" && backlog_run prd list --json 2>/dev/null); then
  # The replan close (RISA-998): only on the trunk, and only for a branch that merges cleanly, so
  # rm --replan lands its Markdown tail and the branch it deletes is merged. Its checks and the
  # standing close's run in one start (sessions/rotate.ts closes, RISA-3710): exit 4 is a replan
  # now; a replan that waits says why, then the standing close's verdict as standing-close's.
  rc=0 waits="" why=""
  closes=$(node "$bin/sessions/rotate.ts" closes "$topic" "$main" "$trunk" "$prd_prefix$topic" <<<"$rows") || rc=$?
  while IFS=$'\t' read -r k v; do
    case $k in waits) waits=$v ;; why) why=$v ;; esac
  done <<<"$closes"
  [[ -z $waits ]] || echo "The replan of $topic waits: $waits. Rotating as usual."
  if ((rc == 4)); then
    rc=0
    out=$(cd "$main" && "$bin/commands/rm.sh" "$topic" --replan) || rc=$?
    if ((rc == 0)) && grep -q "^Marked $topic done" <<<"$out"; then
      echo "Replan dropped: $topic is done."
    elif ((rc == 0)); then
      echo "Closing $name for a replan: the dispatcher plans $topic again from the trunk."
    fi
    [[ -z $out ]] || echo "$out"
    ((rc == 0)) || refuse "rotate: closing $topic for a replan failed (above); $name was left running"
    echo "Ending $name (pid $pid): its worktree is gone."
    # Logged before the end: ending the caller's own session may take this script with it.
    rotate_log replan
    end_pid "$pid" "$name"
    exit 0
  fi
  case $rc in
    0)
      echo "Closing $name instead of rotating: $why (the dispatcher starts it again when it has work)."
      (cd "$main" && "$bin/commands/rm.sh" "$topic") || refuse "rotate: closing $topic failed (above); $name was left running"
      echo "Ending $name (pid $pid): its worktree is gone."
      # Logged before the end: ending the caller's own session may take this script with it.
      rotate_log closed
      end_pid "$pid" "$name"
      exit 0
      ;;
    1) ;;
    *) echo "rotate: couldn't tell whether $topic has anything runnable ($why): rotating as usual" >&2 ;;
  esac
fi

# A context rotation under the hard limit waits for the slices still at work (B-877).
if [[ -n $mid_wave && $reason == context && -n $slices ]]; then
  nums=()
  for s in $slices; do nums+=("${s##*-}"); done
  rc=0
  held=$(node "$bin/sessions/rotate.ts" context-hold "$dir/$plan" "$name" "$pid" "${nums[@]}") || rc=$?
  ((rc != 1)) || refuse "rotate: a context rotation under the hard limit waits for the slices still at work ($held): each would come back as a --continue agent that reloads its base and reruns its check. Drain first: merge their hand-offs, then plain rotate (past the hard limit it goes ahead; on the user's word, --reason user)"
fi

line="cd $(printf %q "$dir") && $(printf %q "$bin/sessions/rotate-into.sh") $name $pid"
[[ -z $reason ]] || line+=" --reason $(printf %q "$reason")"
# A run-through orchestrator (the record's auto, else the plan's _Status_, as rotate-into reads
# them) asks no one: with no tab it may start headless (tab_hung).
[[ $f_auto != true && $f_through != 1 ]] || unattended=1
# rotate-into.sh opens an orchestrator under its own name (the facts' shown, as shown phrases it).
as=""
[[ -z $f_shown ]] || as=$(printf ' as "%s" on Remote Control' "$f_shown")
echo "Rotating $name: pid $pid (from $how)${slices:+, mid-wave (the agents of $slices end too)}${headless:+, leaving $headless running headless}${kept:+, leaving $kept held unmerged}${as:+: the fresh session opens$as}."
[[ -z $self ]] || handoff "$line" "$name" "$name" "$pid" "$as"
open_tab "$line" "$name"
