#!/usr/bin/env bash
# Tear down a worktree made by commands/new.sh: take down its stack and data (the stack
# hook's stackDown), drop its test databases (the testDb hook's drop: its own
# and its integration workers' copies), remove the worktree, its session record
# (.loops/.sessions/) and release its slot. Then delete its branch if it's
# fully merged into its parent (slice/<topic>/<n> → prd/<topic>; prd/* and
# plan/* and hotfix/* → the trunk); an unmerged branch is kept (a store topic's
# detached plan-<topic> checkout has none to delete). A merged branch's
# leftover branch on origin (a PR's head) is deleted too, when origin's tip is
# in the parent as well; an unmerged one stays. Refuses uncommitted changes, and a
# PRD worktree whose slices still have worktrees, unless --force. Just before the
# worktree goes (or when it is already gone) its dev server is stopped from serve's
# record (RISA-3335: serve_stack's --stop; with no worktree, the record's pids), then
# any TCP listener whose cwd is in the worktree (lsof, once; skipped without it). Once it is
# gone, one Node (commands/rm-steps.ts, RISA-4430) releases its service copies
# (jobs/service-release.ts: units removed, ports freed, a line each; never fails), stops its
# waits (job watch --stop-for its prd-/plan- session, --stop-from a slice's
# worktree; never fails), and for a topic closed with only blocked items left drops this machine's
# running fleet claim on it (scheduling/claim-release.ts; never fails).
#
# A PRD worktree whose branch is merged into the trunk (or landed there, with only
# docs past its last landing: landing/landed.ts), whose plan's _Status_ has no slice
# left to run and whose items are all landed marks its topic done in the PRD
# registry (backlog prd set <topic> flags=…,done), except a standing
# topic; a plan with no slice table counts once a landing of the branch brought
# code (landing/landed.ts planLeft, as the dispatcher's landedTopics reads it, RISA-1205);
# with the old prose table, or when _Status_ can't be read, it marks nothing and
# says so. With no slice left, the topic's in-progress items are landed first (backlog
# prd sweep, the close-out: RISA-1293). A topic it won't mark done because work is left
# (a slice still to run, an inbox or triaged item: RISA-1248) refuses, removing nothing, unless --force (which
# removes it without marking it done) or --replan; a standing topic never does. With no slice
# left and only blocked or triaged items left (RISA-1268, RISA-2504), it removes it without --force,
# marking nothing done (`Not marking <topic> done: <ids> blocked`, `… <ids> triaged`, or both as
# `<ids> blocked; <ids> triaged`: RISA-3930): the row parks until the item unblocks or is rehomed,
# its branch kept so the dispatcher's landed guard still reads its landing (RISA-4141).
# A held topic with nothing of its own (RISA-2227: its row flagged hold, its branch no commit
# past the trunk, its worktree clean, no live prd-/plan- session) is removed without --force
# all the same, never marked done and its hold kept: its worktree alone made it read running.
# Run by its own session from inside the worktree (which rm then ends), a topic it won't
# mark done (work left, --force too, or a code tail) refuses, removing nothing, and a
# row it fails to mark exits non-zero with the session left up (RISA-2505). A row it fails
# to mark keeps the branch, from anywhere (RISA-4435): the dispatcher's landed guard reads its
# landing there, so the finished topic is never started again on a fresh branch.
# A registry or item list it can't read is work left too (RISA-1976): it refuses, removing
# nothing, unless --force, never deleting a finished topic's branch with its row unmarked.
# Not marking done for another reason (a code tail, no slice table) removes it as before. Such a docs tail is landed in the trunk (a local merge), or
# dropped with the branch when it changes only the topic's own plan.
# A standing topic's PRD worktree (a fixes wave) clears its row's hot files
# instead (backlog prd set <topic> hot=—), merged or not; its flags stay.
# --no-registry does neither: the dispatcher's undo of a start it couldn't
# finish (a fresh prd/ branch from the trunk counts as merged) leaves the row alone.
# A prd/ or plan/ worktree's cost ledger (commands/cost-front.ts) is put on the hub before anything
# goes; while the hub is down rm refuses, removing nothing (no hub configured at all,
# the git-only mode, removes it, saying the ledger was not recorded).
#
# --replan (a prd/ worktree; rotate.sh's replan close, RISA-998): the topic goes
# back to its planner, so its Markdown tail past the last landing (plan-only or
# docs) is landed in the trunk with the same local merge a finished topic's docs tail
# gets, though the topic isn't marked done: the branch is then merged and
# deleted by the rule above (origin's too, when its tip is in the trunk). The merge
# comes first, before any teardown: one that fails exits non-zero naming the
# branch and git's reason, with the worktree and session record kept. A code
# tail, a branch that never landed, a tail that won't merge cleanly or a main
# checkout off the trunk refuses before anything is removed. The done check and its
# done-path tail handling are unchanged: a topic it marks done is done.
#
# With no worktree (RISA-1205: an earlier rm kept the branch for its code tail, and
# land landed that code with the worktree gone, RISA-1200), `rm <topic>` reads the
# topic's prd/ branch from the main checkout instead: when the done check above
# passes (the plan read from the branch's own copy), it lands the branch's docs
# tail into the trunk with the same local merge, marks the row done and deletes the
# merged branch, with no worktree, stack, database or slot to remove. Anything
# short of done (a code tail, a slice left, a branch that never landed, an item
# not landed, --replan or --no-registry) refuses, naming what to run, and
# changes nothing.
#
# With inbox.planning (private-planning-3), the plan comes from the plan's home
# (`backlog plans show <topic> plan --ref <branch>`: the store's copy for a store topic),
# and a worktree whose pulled copy has unsaved edits (`plans status`) is refused before
# anything is removed, --force too: `plans save <topic>` first. A copy only reformatted
# (the same through Prettier as its pull or the store's copy: plan-copy.ts, RISA-1348) is saved.
# A merged slice's pulled copy is not looked at (RISA-2185): its plan is saved from the integration worktree.
#
# A cross-repo topic's PRD worktree (its plan's slices name sides by their Repo
# field: landing/cross.ts, RISA-820) takes its sides with it: for each side with a marker
# (one never started has none and is skipped), it refuses before anything in
# either repo is removed while the side's topic branch isn't merged into the
# side's trunk, unless --force; then, from the side's main checkout with this
# file's own path and the side's config (so its trunk, prefixes and hooks are
# found; RISA_CROSS_HOME names the home's worktree, as commands/new.sh's side run has), it
# removes each of the side's slice worktrees (<home>-<topic>-<n>), then its topic
# worktree (--no-registry: the side's registry is never touched; one already gone,
# by the side's own tidy, is skipped), then drops the marker. Then the home's
# teardown as above. A topic with no Repo field is removed as before.
#
# Several names (RISA-4360) are removed one after another, each by its own run with the
# same flags, past any one's refusal: non-zero when any was refused.
#
# No session starts in the worktree while it goes (RISA-5882): this rm holds the folder by its own pid, from its
# checks to its end, in the records folder a start claims in (RISA_SESSIONS_DIR, where set; sessions/removal-hold.ts),
# and each side's in its own project's before anything ends. A session that is starting there, is being rotated, or
# came up since rm began keeps the worktree: exit 3, --force too. Looked for again just before the folder goes.
# --held-by=<pid>: that process, which waits for this rm, closes the session and holds its start (rotate.sh's close).
# --from=<pid>: the home's rm, which held this side and hands it over.
# --judged=<session>[:<process>:<pid>:<opened, ms>], one a session: the finish of a landed topic (dispatch/finish-act.ts) names each
# session it found idle, or found none of. This rm ends them once every check has passed, that very process alone;
# one that isn't it any more keeps the worktree, as above, and so does a live one of a side, which it judged none of.
# --end-within=<seconds>: how long each of those ends may take.
#
#   loops/commands/rm.sh <name>… [--force] [--keep-branch] [--no-registry] [--replan]
set -euo pipefail
names=() opts=()
for a in "$@"; do if [[ $a == -* ]]; then opts+=("$a"); else names+=("$a"); fi; done
if ((${#names[@]} > 1)); then
  rc=0
  for n in "${names[@]}"; do bash "${BASH_SOURCE[0]}" "$n" ${opts[@]+"${opts[@]}"} || rc=1; done
  exit "$rc"
fi
# shellcheck source=stack-lib.sh
source "$(dirname "$0")/stack-lib.sh"
# shellcheck source=../sessions/end-own.sh
source "$(dirname "$0")/../sessions/end-own.sh"

name=${1:?name}; shift
force="" keep="" registry=1 replan="" held_by="" from="" end_within="" judged=() judges="" ended=()
for a in "$@"; do
  case $a in
    --force) force=1 ;;
    --replan) replan=1 ;;
    --keep-branch) keep=1 ;;
    --no-registry) registry="" ;;
    --held-by=*) held_by=${a#*=} ;;
    --from=*) from=${a#*=} ;;
    --end-within=*) end_within=${a#*=} ;;
    --judged=*) judges=1 judged+=("${a#*=}") ;;
    *) echo "unknown option $a" >&2; exit 1 ;;
  esac
done
dir=$loops/$name
# The records folder a start of its session claims in, as session.sh finds it.
records=${RISA_SESSIONS_DIR:-$loops/.sessions}
# The worktree's service copies (jobs/service-release.ts, the services-3 PRD): their units
# removed and ports freed just before the worktree goes, or with it already gone. It
# prints a line per copy and never fails, and a failure here never stops the removal.
release_services() {
  node "$(dirname "$0")/../jobs/service-release.ts" "$main" "$dir" || echo "rm: couldn't release $name's service copies" >&2
}
# What a removal cut off just after the folder went can leave (RISA-4610): its service copies, its
# slot and its recorded dev server.
release_left() {
  release_services
  node "$loops_lib_dir/commands/slot-front.ts" release "$loops" "$name" </dev/null ||
    die "slot-front.ts release $name: failed (exit $?)"
  serve_stop_recorded "$name" || true
}
# session_record <word> …: sessions.ts on this checkout's records, the one reader and writer of them.
session_record() { RISA_SESSIONS_DIR=$records node "$loops_lib_dir/sessions/sessions.ts" "$@"; }
# stop_worktree_listeners NAME DIR → stops each listener worktree_listeners finds in
# DIR (one no serve record names: started some other way), as serve_stop_recorded
# stops a recorded one, and names each pid and port it stopped (RISA-3335).
stop_worktree_listeners() {
  local found pid port pids=()
  found=$(worktree_listeners "$2")
  [[ -n $found ]] || return 0
  while IFS=$'\t' read -r pid port; do
    [[ " ${pids[*]-} " == *" $pid "* ]] || pids+=("$pid")
  done <<<"$found"
  stop_pids "${pids[@]}"
  while IFS=$'\t' read -r pid port; do
    echo "Stopped a listener left in $1 with no serve record: pid $pid, port $port"
  done <<<"$found"
}

# The worktrees the checks held for this rm, by their holds' files (sessions/removal-hold.ts), let go at its end,
# whatever it is. One a killed rm left is dead with it, and the next removal takes it over.
held=()
let_go() {
  local h line
  for h in ${held[@]+"${held[@]}"}; do
    # A side's may be its own rm's by now. One that runs is nobody else's to take, so none comes between the two.
    { IFS= read -r line <"$h"; } 2>/dev/null || continue
    [[ $line != "{\"pid\":$$,"* ]] || rm -f "$h"
  done
}
trap let_go EXIT
# end_judged NAME:PROCESS:PID → ends that session, judged idle by rm's caller; another process's by now keeps the
# worktree, and so does one that can't be ended, or not within the seconds of --end-within (the dispatcher's limit for one command, RISA-5585), which fails rm.
end_judged() {
  local who process pid ending watch p rc=0
  IFS=: read -r who process pid <<<"$1"
  RISA_SESSIONS_DIR=$records bash "$loops_lib_dir/sessions/end-session.sh" "$who" --judged "$process" "$pid" &
  ending=$!
  (
    [[ -n $end_within ]] || exit 0
    /bin/sleep "$end_within"
    for p in $(pid_tree "$ending"); do kill -KILL "$p" || true; done
  ) </dev/null >/dev/null 2>&1 &
  watch=$!
  wait "$ending" || rc=$?
  for p in $(pid_tree "$watch"); do kill "$p" 2>/dev/null || true; done
  wait "$watch" 2>/dev/null || true
  ((rc != 3)) || { echo "rm: $who was started again since it was judged idle; nothing was removed" >&2; exit "$kept_code"; }
  ((rc == 0)) || die "rm: couldn't end $who; nothing was removed"
  ended+=("$who:$process")
  echo "rm: ended $who, judged idle"
}
# Every refusal, in one Node (commands/rm-checks.ts, RISA-4577), in the order they have always been
# checked and while nothing is removed: where the name's work is, a removal cut off earlier, --replan's
# combinations, uncommitted changes, an unsaved plan copy, live slice worktrees, a caller inside the
# worktree (build's rmFirst, build/rm-rules.ts), then a cross-repo topic's sides, the cost hub, the
# registry step and whether git's admin folder can be written. What it found comes back as fd 3's lines.
# `left=<line>` is a refusal before which what a cut-off removal left is released; any other ending but
# 0 is the checks' own, said by them, and ends rm with it.
planning=""
[[ $(config_get inbox.planning 2>/dev/null || true) != true ]] || planning=1
gone="" branch="" record="" detached_plan="" slice_merged=false end_self="" real_dir="" cost_topic=""
topic="" home_topic="" mark="" config_to="" config_unset="" config_said="" left="" checked="" slice_record=""
kept_code="" look="" up=()
sides=() ends=() mark_done="" flags="" held_free="" tail_kind="" tail_act="" tail_n=0 replan_tail="" parked="" clear_hot="" landing_tree=""
backlog_at="" hub=${RISA_RM_HUB:-}
checks_rc=0
{ facts=$(node "$loops_lib_dir/commands/rm-checks.ts" --main "$main" --loops "$loops" --dir "$dir" --name "$name" \
  --project "$project_name" --trunk "$trunk" --sessions "$records" --hold $$ \
  ${held_by:+--held-by "$held_by"} ${from:+--from "$from"} ${judges:+--judged "${judged[*]}"} \
  --prefixes "$prd_prefix $slice_prefix $plan_prefix $hotfix_prefix" \
  ${force:+--force 1} ${keep:+--keep 1} ${registry:+--registry 1} ${replan:+--replan 1} ${planning:+--planning 1} \
  3>&1 >&4 4>&-); } 4>&1 || checks_rc=$?
while IFS= read -r fact; do
  case $fact in
    left=*) left=${fact#*=} ;;
    checked=*) checked=1 ;;
    slice_record=*) slice_record=${fact#*=} ;;
    held=*) held+=("${fact#*=}") ;;
    end=*) ends+=("${fact#*=}") ;;
    up=*) up+=("${fact#*=}") ;;
    look=*) look=1 ;;
    kept_code=*) kept_code=${fact#*=} ;;
    gone=*) gone=1 ;;
    branch=*) branch=${fact#*=} ;;
    record=*) record=${fact#*=} ;;
    detached_plan=*) detached_plan=${fact#*=} ;;
    slice_merged=*) slice_merged=${fact#*=} ;;
    end_self=*) end_self=${fact#*=} ;;
    real_dir=*) real_dir=${fact#*=} ;;
    cost_topic=*) cost_topic=${fact#*=} ;;
    topic=*) topic=${fact#*=} ;;
    home_topic=*) home_topic=${fact#*=} ;;
    mark=*) mark=1 ;;
    config=*) config_to=${fact#*=} ;;
    config_unset=*) config_unset=1 ;;
    config_said=*) config_said=${fact#*=} ;;
    landing_tree=*) landing_tree=1 ;;
    side=*) sides+=("${fact#*=}") ;;
    cost=*) hub=${fact#*=} ;;
    done=*) mark_done=${fact#*=} ;;
    flags=*) flags=${fact#*=} ;;
    tail=*) tail_kind=${fact#*=} ;;
    tail_act=*) tail_act=${fact#*=} ;;
    tail_n=*) tail_n=${fact#*=} ;;
    replan_tail=*) replan_tail=${fact#*=} ;;
    parked=*) parked=1 ;;
    held_free=*) held_free=${fact#*=} ;;
    clear_hot=*) clear_hot=${fact#*=} ;;
    backlog_config=*) backlog_at=${fact#*=} ;;
  esac
done <<<"$facts"
if [[ -n $left ]]; then
  release_left
  echo "$left" >&2; exit 1
fi
((checks_rc == 0)) || exit "$checks_rc"
# An answer cut short is no answer: nothing is removed on half of one.
[[ -n $checked ]] || die "rm: rm-checks.ts ended without its whole answer; nothing was removed"
cross=$loops_lib_dir/landing/cross.ts
# registry_set TOPIC KEY=VALUE → the row's write, from the main checkout on the config the checks
# chose (a pin to backlog_run, which then looks nothing up).
registry_set() {
  (cd "$main" && if [[ -n $backlog_at ]]; then unset RISA_CONFIG_FOUND; export RISA_CONFIG=$backlog_at; fi &&
    backlog_run prd set "$1" "$2" >/dev/null)
}

# From here to its end no landing starts from the worktree: this rm holds the landings' tree (landing/landing-tree.ts)
# by its pid, and what a killed one left there, its databases too, goes first. One that started since the checks
# refuses the removal.
if [[ -n $landing_tree ]]; then
  (cd "$main" && node "$loops_lib_dir/commands/rm-checks.ts" landing-tree "$main" "$dir" "$branch" "$$") ||
    die "rm: nothing was removed"
fi

# --replan's tail (a topic not marked done): landed now, before any teardown (RISA-1167), with the
# local merge a finished topic's docs tail gets, so the branch is merged and goes. A merge that
# fails (the check above passed, but the trunk or the main checkout moved since) is aborted and
# refuses with git's reason while the worktree, its session record and the session are all still
# here: rotate's replan close then leaves the session running, the latest _Status_ not lost.
if [[ -n $replan_tail ]]; then
  if merge_out=$(git -C "$main" merge --quiet --no-ff -m "docs(${branch#"$prd_prefix"}): the Markdown after its last landing, for a replan" "$branch" 2>&1); then
    echo "Landed $branch's $tail_n commit(s) past its last landing in $(parent_of "$branch") as $(git -C "$main" rev-parse --short HEAD), for a replan (publish: git -C $main push origin $(parent_of "$branch"))"
  else
    git -C "$main" merge --abort 2>/dev/null || true
    why=$(grep -m1 -E '^(error|fatal|CONFLICT)' <<<"$merge_out" || true)
    [[ -n $why ]] || why=$(grep -v '^[[:space:]]*$' <<<"$merge_out" | tail -n1 || true)
    die "rm --replan: $branch's $tail_n commit(s) past its last landing didn't merge into $(parent_of "$branch") (${why:-git merge failed}); nothing was removed"
  fi
fi

# The sessions its caller judged idle, before any teardown.
for e in ${ends[@]+"${ends[@]}"}; do end_judged "$e"; done

# Closed on purpose (RISA-1571): past every refusal and before any teardown, its session
# record says rm is taking it down (removing=<time>). A session that ends while its worktree
# is still here (rm's own end of its caller, or rm stopping part way and the caller ending
# anyway) is then no death to the dispatcher's pick, which would reopen it. A reopen
# (session.sh) clears it. Which record is marked is the checks' answer (one that is there,
# readable or not: an unreadable one is written again, with the mark alone).
if [[ -n $mark ]]; then
  session_record set "$record" "removing=$(date -u +%Y-%m-%dT%H:%M:%SZ)" ||
    echo "rm: couldn't mark $record's record as being removed (the dispatcher may reopen it as a death)" >&2
fi

# The sides go first (read above): from each side's main checkout with this file's
# own path, the side's config (RISA_CONFIG and its mark) and none of this repo's
# trunk or main, RISA_CROSS_HOME naming the home's worktree, as commands/new.sh runs a side;
# its slice worktrees (which folders are its: build's sideDirs, asked a side at its turn), then its
# topic worktree, then its marker. A worktree already gone is skipped; a removal that fails stops
# here, the home's worktree kept.
side_rm() {
  (cd "$1" && env -u RISA_MAIN -u TRUNK -u RISA_SESSIONS_DIR RISA_CONFIG="$3" RISA_CONFIG_FOUND="$3" RISA_CROSS_HOME="$dir" RISA_RM_HUB="$hub" \
    bash "$loops_lib_dir/commands/rm.sh" "$2" --no-registry --from=$$ ${judges:+--judged=} ${force:+--force})
}
# side_failed RC DIR → ends this rm on a side's: kept for a session is no failure, here either.
side_failed() {
  (($1 != kept_code)) || { echo "rm: side $side's $2 is kept for its session ($side_main); $name stays" >&2; exit "$kept_code"; }
  die "rm: couldn't remove side $side's $2 ($side_main); $name stays"
}
for entry in ${sides[@]+"${sides[@]}"}; do
  IFS=$'\t' read -r side side_main s_topic s_worktree side_config <<<"$entry"
  side_dirs=$(node "$loops_lib_dir/commands/rm-checks.ts" side-dirs "$project_name" "$home_topic" "$s_topic" "$side_main")
  # The list on a descriptor of its own: a side's rm and its hooks keep the caller's stdin, and one that
  # reads it takes none of the names.
  while IFS= read -r d <&9; do
    [[ -n $d ]] || continue
    side_rm "$side_main" "$d" "$side_config" || side_failed $? "$d"
  done 9<<<"$side_dirs"
  if [[ -d $s_worktree ]]; then
    side_rm "$side_main" "$s_topic" "$side_config" || side_failed $? "$s_topic"
  else
    echo "Side $side: $s_topic is already gone; skipped"
  fi
  node "$cross" unmark "$project_name" "$home_topic" --main "$side_main"
  echo "Dropped side $side's marker for $s_topic"
done

# A prd/ or plan/ worktree's cost record (commands/cost-front.ts, RISA-560): its transcripts'
# rows put on the hub (checked above) before anything goes, so the totals outlive
# the worktree and transcript cleanup. A failure still says why; rm goes on.
if [[ -z $gone && -n $cost_topic ]] && ! cost_out=$(node "$(dirname "$0")/cost-front.ts" ledger "$cost_topic" 2>&1); then
  why=$(grep -m1 -E '^[A-Za-z]*Error' <<<"$cost_out" || true)
  [[ -n $why ]] || why=$(grep -v '^[[:space:]]*$' <<<"$cost_out" | tail -n1 || true)
  echo "cost ledger: ${why:-it failed} (rm goes on)" >&2
fi

# Its dev server (RISA-3335): one `serve` recorded stops before the stack and the worktree
# go, by the same stop `serve --stop` runs (serve_stack: the hook's stop, then the record's
# pids); with the worktree gone, the record's pids alone. A failure never stops the removal.
if [[ -f $(serve_record "$name") ]]; then
  if [[ -z $gone ]]; then
    serve_stack "$name" --stop || echo "rm: couldn't stop $name's dev server ($(tool_command prd) serve $name --stop)" >&2
  else
    serve_stop_recorded "$name" || true
  fi
fi
# Then any listener on a TCP port whose cwd is in the worktree, a dev server no record
# names (started some other way, RISA-3335): stopped the same way, each pid and port named.
[[ -z $real_dir ]] || stop_worktree_listeners "$name" "$real_dir"
# Its stack, its data and its env files (the stack hook; nothing without a stack).
# A repo with no stack hooks has neither to do (RISA-973). With no worktree
# (RISA-1205), the rm that removed it took these, and its slot, already.
if [[ -z $gone ]] && has_hook stackDown; then
  stack_hook stackDown "$dir" >/dev/null || die "couldn't take down $name's stack; the worktree stays ($(tool_command prd) stack down $name)"
fi
# Its test databases, worker copies too (the testDb hook; nothing when that server isn't running).
if [[ -z $gone ]] && has_hook testDb; then
  stack_hook testDb drop "$name" || echo "couldn't drop $name's test database ($(tool_command prd) test-db list)" >&2
fi
# A config read from inside this worktree (its own, either form, found or pinned)
# goes with it: the steps after the removal (run log, backlog tool) load the
# main checkout's instead, or none when it has none (the checks' answer: build's configRepoint).
if [[ -n $config_to ]]; then
  export RISA_CONFIG=$config_to RISA_CONFIG_FOUND=$config_to
elif [[ -n $config_unset ]]; then
  [[ -z $config_said ]] || echo "$config_said" >&2
  unset RISA_CONFIG RISA_CONFIG_FOUND
fi
slot=()
if [[ -n $look ]]; then
  # A session its program's service brought back asked nobody: looked for once more, just before the folder goes.
  look_rc=0
  node "$loops_lib_dir/commands/rm-checks.ts" look "$records" "$dir" $$ "$held_by" "$end_self" "$record $slice_record" "${up[*]-}" "$judges" "${ended[*]-}" || look_rc=$?
  if ((look_rc != 0)); then
    [[ -z $mark ]] || session_record set "$record" removing= || true
    exit "$look_rc"
  fi
fi
if [[ -z $gone ]]; then
  # Git can delete the folder and then fail on its admin folder (`.git/worktrees/<name>`:
  # Directory not empty, a stray write into it, RISA-1958): with the folder gone, a prune
  # drops the dangling entry and the removal goes on. A real refusal (the folder still
  # here: dirty, locked) or an entry the prune left stops rm as before.
  if ! git -C "$main" worktree remove ${force:+--force} "$dir"; then
    [[ ! -e $dir ]] || exit 1
    git -C "$main" worktree prune
    if git -C "$main" worktree list --porcelain | grep -qxF "worktree ${real_dir:-$dir}"; then
      echo "rm: $dir is gone but git still lists it after a prune" >&2
      exit 1
    fi
    echo "rm: git left $name's admin folder behind; rm pruned it" >&2
  fi
  # The caller was inside it (its own session, above): keep a cwd that exists.
  [[ -z $end_self ]] || cd "$main"
  # Its slot goes first of the steps below, in their Node.
  slot=(--slot-loops "$loops")
fi
# What becomes of the branch (commands/rm-fate.ts, build's branchFate), said last. A slice has nothing
# between its steps and that, so the steps' Node goes on to it; any other's follows the registry's writes.
fate=(--main "$main" --name "$name" --parent "$(parent_of "$branch")")
[[ -z $branch ]] || fate+=(--branch "$branch")
[[ -z $gone ]] || fate+=(--gone 1)
[[ -z $landing_tree ]] || fate+=(--dir "$dir" --hold "$$")
[[ -z $detached_plan ]] || fate+=(--detached-plan "$detached_plan")
[[ -z $keep ]] || fate+=(--keep 1)
[[ -z $parked ]] || fate+=(--parked "$topic")
[[ $tail_act != drop ]] || fate+=(--drop-tail "$tail_kind")
[[ -z $mark_done ]] || fate+=(--mark-done "$mark_done" --flags "$flags")
[[ -z $end_self ]] || fate+=(--ends-record "$record")
fate+=(--tail-n "$tail_n")
# The steps after the removal, in one Node (commands/rm-steps.ts, RISA-4430; each was its own
# start), none failing rm but its slot's release (first, in the same Node). Its waits (commands/job-watch.ts, RISA-1708): a topic's, planner's or hotfix's worktree
# stops the live waits that would tell its session, a slice's those declared from it, so none
# ends into a mailbox nobody reads or keeps a stall check quiet for a slice that is gone. Its
# service copies released. A parked topic's fleet claim (RISA-1769): a topic closed with only
# blocked items left isn't done, so this machine's running claim on it is dropped, never left
# for the lane step to land; a topic marked done keeps it (it lands). A slice's end in the run
# log (landing/run-log.ts), for prd metrics. A slice's own session (RISA-2110): a headless
# slice idles after its hand-off, so its live record is ended below (end-session.sh stops a
# headless one through claude stop; rm-steps exits 10 for it). A dead one's end is only
# recorded (RISA-3500: the daemon drops an idle session's process before the rm).
steps=(--main "$main" --dir "$dir" --name "$name" ${slot[@]+"${slot[@]}"})
case $record in prd-* | plan-* | hotfix-*) steps+=(--stop-for "$record") ;; esac
fated=""
if [[ $branch == "$slice_prefix"* ]]; then
  steps+=(--stop-from "${real_dir:-$dir}" --slice-end "$branch" --merged "$slice_merged")
  steps+=(--slice-record "$slice_record" --sessions "$records")
  steps+=(--fate 1 "${fate[@]}")
  fated=1
fi
[[ -z $parked || -n $mark_done ]] || steps+=(--claim "$topic")
# A planner's worktree (fleet-reconciler): its plan claimed the topic for this machine. With no topic worktree
# here the claim is dropped with it, so the machine that starts the topic claims it anew.
if [[ $record == plan-* && ! -d $loops/${record#plan-} ]]; then steps+=(--claim "${record#plan-}"); fi
steps_rc=0
(cd "$main" && node "$loops_lib_dir/commands/rm-steps.ts" "${steps[@]}") || steps_rc=$?
# A slot it couldn't release (the steps' 12, said by them) ends rm here, as it always did.
((steps_rc != 12)) || exit 1
# Its session record (session.sh), if it had one: the session itself isn't
# touched (a planner removes its worktree, then ends with prd end).
if [[ -n $record ]]; then
  session_record drop "$record" || echo "rm: couldn't drop $record's session record; the removal goes on" >&2
fi
# A live slice session (rm-steps' 10, above) is ended; a failed end never fails rm. 11: the branch
# git wouldn't delete, said by the steps, ends rm. 20: a step threw before the branch's fate, which
# is then asked below.
case $steps_rc in
  0) ;;
  10)
    fated=""
    if said=$(RISA_SESSIONS_DIR=$records bash "$loops_lib_dir/sessions/end-session.sh" "$slice_record" 2>&1); then
      echo "rm: ended $slice_record's session"
    else
      echo "rm: couldn't end $slice_record's session ($(tail -n1 <<<"$said"))" >&2
    fi
    ;;
  11) exit 1 ;;
  20) fated="" ;;
  *)
    fated=""
    echo "rm: $name's steps after its removal stopped part way (commands/rm-steps.ts, exit $steps_rc)" >&2
    ;;
esac

# A finished topic's docs past its last landing: landed in the trunk with a local
# merge, as a plan/ branch lands (only in a main checkout on the trunk; a merge that
# stops is aborted and the branch kept); a tail that changes only its own plan
# (the status after the landing) or nothing at all is dropped with the branch (build's tailAct).
if [[ $tail_act == land ]]; then
  if [[ $(git -C "$main" symbolic-ref --quiet --short HEAD 2>/dev/null) != "$(parent_of "$branch")" ]]; then
    echo "Kept $branch's $tail_n docs commit(s) past its last landing: the main checkout isn't on $(parent_of "$branch") to land them"
  elif git -C "$main" merge --quiet --no-ff -m "docs($mark_done): the docs after its last landing" "$branch" >/dev/null 2>&1; then
    echo "Landed $branch's $tail_n docs commit(s) past its last landing in $(parent_of "$branch") as $(git -C "$main" rev-parse --short HEAD) (publish: git -C $main push origin $(parent_of "$branch"))"
  else
    git -C "$main" merge --abort 2>/dev/null || true
    echo "Kept $branch: its $tail_n docs commit(s) past its last landing didn't merge cleanly into $(parent_of "$branch")" >&2
  fi
fi

# Mark it done through the main checkout's backlog tool (one commit on the trunk); a
# failure here doesn't undo the removal.
row_left=""
if [[ -n $mark_done ]]; then
  if registry_set "$mark_done" "flags=$flags"; then
    echo "Marked $mark_done done in the PRD registry (flags $flags)"
  else
    echo "couldn't mark $mark_done done (${backlog_cmd} prd set $mark_done flags=$flags)" >&2
    row_left=1
  fi
fi

if [[ -n $clear_hot ]]; then
  if registry_set "$clear_hot" "hot=—"; then
    echo "Cleared $clear_hot's hot files in the PRD registry (its wave is over)"
  else
    echo "couldn't clear $clear_hot's hot files (${backlog_cmd} prd set $clear_hot hot=—)" >&2
  fi
fi

[[ -z $held_free ]] || echo "$held_free is held with nothing of its own: removed, its hold kept"
# The branch: kept with why, or deleted, origin's leftover too (build's branchFate, by commands/rm-fate.ts).
# A row it couldn't mark done keeps the branch (RISA-4435) and ends rm non-zero from anywhere (RISA-1976,
# RISA-2505: its own session then isn't ended but told); a parked topic keeps it too (RISA-4141).
if [[ -z $fated ]]; then
  node "$loops_lib_dir/commands/rm-fate.ts" "${fate[@]}" ${row_left:+--row-left 1} || exit $?
fi
# Its own session (an orchestrator's, a planner's, a hotfix's an agent started) called this from inside the worktree (above):
# this was its last step, so end it, as prd end would.
if [[ -n $end_self ]]; then
  echo "Ending $record (pid $end_self): its worktree is gone, so this was its last step."
  # A background session through its job, never a signal (end-own.sh, RISA-4340).
  end_own_pid "$end_self" "$record"
fi
