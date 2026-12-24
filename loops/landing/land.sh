#!/usr/bin/env bash
# Land a PRD, hotfix or planning branch in dev. Run it only on the dev keeper's
# say-so for that landing.
#
#   land.sh <topic> [-m "feat(<topic>): what it adds (B-1, B-2)"] [--tier <t> [--why "<reason>"]] [--fixes B-n,…] [--force] [--no-review] [--skeptic <id>… | --by-user] [--local] [--hot --by-user|--by-coordinator]
#   land.sh hotfix/<name> --pr|--local [-m "fix(<area>): …"] [--tier <t> [--why "<reason>"]] [--fixes B-n,…] [--force] [--no-review] [--skeptic <id>… | --by-user] [--hot --by-user|--by-coordinator]
#   land.sh plan/<topic> [-m "docs(<topic>): …"] [--hot --by-user|--by-coordinator]
#   land.sh --resume <branch>   finish or undo a landing cut off midway (below)
#   land.sh --queue             the project's landing queue (below), then exit
#
# Two paths:
#   the PR path    prd/ branches, and hotfix/ ones with --pr: the branch's open
#                  PR into dev (the pr command; with none open, land runs landing/pr.sh
#                  to open it first) is merged on GitHub (a merge commit
#                  with the -m subject, pinned to the checked tip with
#                  --match-head-commit, the remote branch deleted), after dev is
#                  pushed to origin (fast-forward only; a pickup of anything but
#                  the backlog files there refuses: land_push_trunk); then
#                  dev-sync (lib.sh) brings the main checkout's dev up to origin/dev.
#   the local path plan/ branches, and hotfix/ ones with --local: one
#                  `git merge --no-ff` in the main checkout, as before, then
#                  dev pushed to origin (push_local_landing, fast-forward only).
# A hotfix must say which: the user chooses ("PR or local?") only for one they
# started (prd.sh hotfix --by), its own session otherwise; a prd/ branch takes
# --local only as the fallback when the PR path fails, on the user's word.
#
# A store topic (inbox.planning, its plan in the inbox store: loops/planning/plan-home.ts):
# the title and the done mark read the store's plan (`plans show`); a prd/ or plan/
# branch whose worktree's pulled copy is unsaved refuses, naming `plans save`; a
# plan/ branch with it saved and nothing committed has nothing to land and exits 0.
# A plan/ landing finishes the plan (commands/plan-finish-front.ts): a row flagged draft needs the
# plan skeptic's go (or a send-back on a held row), a store topic's branch may change
# no plan file, and the row then loses draft. A store topic with no plan/ branch (its
# planner's detached checkout) is finished in the store, with nothing to merge.
# It refuses unless the branch already contains dev's work (`sync`;
# backlog-only commits on dev don't count) and, for a prd/ or hotfix/ branch,
# a CI verdict for its tier (ci/ci.mjs gate, gate.mjs).
# What refuses a landing before any gate, and the cross-repo gates (landing/cross-gate.ts), the landing
# check (landing/land-fence.ts, again after the CI gate) and the tier, are a phase, landing/land-preconditions.ts:
# --force keeps those two gates; --force --by-user skips them, and the report and the to-test file say so.
# The unsynced landing: when dev's commits since the last sync share no file with
# the branch and bring no risky one (landing/dev-brought.ts), land typechecks a temporary
# merge in the branch's worktree (unsynced.sh, in a check lease; none for a
# Markdown-only diff; a typecheck and lint when dev's only risky files are of rules
# with `"unsynced": "lint"`) and lands the unsynced tip, saying so in the merge body and
# the report. Never with --fixes, with --force unless --by-user, on the branch's own brake verdict,
# on a known dev brake (a brake verdict on the tip of dev it measures against or
# on origin/dev's tip after a fetch, or a live dev-brake notice; no verdict is not
# a brake; an unreadable state warns), or with
# RISA_UNSYNCED=off: those keep the drift refusal.
# The land sync (landing/tip-sync.ts; landing-ci-only): CI, not the machine, tests a synced
# tip. Where the drift refusal is one a sync fixes (dev touched the branch's files or
# brought something risky, --fixes, a failed or lease-less typecheck, a second move)
# and a CI tier will run (a prd/ or hotfix/ branch, no --force, a tier above none;
# or tier none on a Markdown-only diff, which has no run to invalidate, RISA-4245),
# land runs `sync --force` in the worktree itself, pushes the branch on the PR path
# and sends the synced tip through the gate: no local check runs on it, and the
# report and the to-test file say so. A merge that stops, a worktree missing, dirty
# or off the tip, or RISA_LAND_SYNC_MAX (3) syncs keep the refusal.
# The watcher: while the gate waits on CI, land reads the trunk every
# RISA_LAND_WATCH seconds (30; off for none); a move a sync fixes stops the gate,
# cancels the tip's run (ci cancel), syncs and requests a fresh run.
# --tier <t>: the tier to wait for; the default is what the diff proposes
# (check-plan.mjs). Below the proposal it needs --why "<reason>", and the report
# names both; `none` under a real proposal takes --force. The gate
# runs just before the merge (after every other refusal): it reads a whole-tier
# verdict for that tier or higher on the tip, or behind only docs and tooling
# commits, and requests the run when there is none. Green lands; a flake outside
# the branch's files lands and is filed after the merge; a failure lands only when
# blame gives all of it to dev, and a dev brake only with --fixes <its item>.
# Infra and unknown refuse with how to retry; a refusal exits with the verdict's code.
# One rerun for a flake: a refusal whose verdict's kind is flake (a flake in the
# branch's own files) requests one fresh run (`ci run <tier> --ref <branch> --wait`)
# and reads the gate once more; a second refusal stands, a watcher's sync doesn't
# reset the count, and the report says so. Infra isn't rerun here: the CI wait has, or
# the gate, which reruns one it finds on the tip once (RISA-4199).
# The landing queue (landing-queue; landing/land-queue-cli.ts, landing/land-line.ts): live
# wherever the landing check asks the hub (the project's claims are on the hub). After
# the last refusal that tests nothing (on the PR path, after the PR and Codex's
# verdict), the landing joins the project's queue (`enter`) and waits to be its head,
# a `hold` in the background renewing its entry while this process lives. At the head,
# and only there: dev-sync brings the local trunk up to origin's (under the backlog
# lock), then the drift check and the land sync, which run with the refusals when the
# queue isn't live, then the gate. A lost lock: at each watcher
# tick while the gate runs (`place`), and at `commit`, which asks the queue for the
# merge just before the journal starts, a landing no longer the head stops the gate,
# cancels the tip's run (ci cancel) and goes back to `enter`: passed by a hot entry, it
# waits second; gone (its lease lapsed), it joins at the back with a new `hold`; then
# the head's sync and the gate again. A re-entry is never hot: the hot lane is the
# first admission's alone, so a hot landing that lost the head rejoins as an ordinary
# entry (RISA-1583). With the watcher off, `commit` alone catches it;
# refused 3 times, the landing refuses, nothing landed. The hot lane:
# --hot, with --by-user or --by-coordinator (whose word it is; the report names them),
# joins ahead of every entry but a head that has begun its merge, and the head it
# passes yields and stays second. It leaves the queue as soon as its merge
# has succeeded, before the steps after it, and the exit trap leaves on every other
# path out. A merge that conflicts at the head keeps its place first (`keep`;
# RISA-2274): the next land within RISA_LAND_QUEUE_KEEP minutes (60) joins behind the
# head, ahead of the entries that queued after it first did. A PR landing with quarantine lines to drop (below) makes that trunk commit,
# after dev-sync, before it leaves (RISA-1578), and the journal's `quarantined` says so.
# A local landing pushes the trunk to origin itself, after its merge and
# before it leaves, fast-forward only under the backlog lock: refused, dev-sync once
# and one push more; refused again, the merge stays local, the coordinator gets a note
# and the report says so. Not live, it pushes the same way, with no queue note
# (RISA-1563); a `publish it with` line is printed only when the merge stayed local.
# Once the gate is green a hub that stops answering is waited for (RISA-4339;
# landing/land-line.ts waitOut: RISA_LAND_HUB_WAIT minutes, 20): at the landing check,
# the queue's go, a re-entry and the journal's steps before the merge. After it the go is
# asked for again (hub_held past the journal's start) and the tip must be the one gated.
# Past the bound, or before the gate, the hub can't answer: the landing exits 75 with the fence's line, unless --force
# --by-user, which lands without the queue and says so in the report. --resume makes
# no queue call, but for a PR landing's quarantine commit still owed (no `quarantined`
# in the journal): it enters (never hot) at its dev-sync step, makes the commit at the
# head and leaves. Not live, none of this runs.
# The tip's own checks (landing/tip-checks.ts), where no CI tier makes them: the context map, and with
# the queue live the tooling tests of a tier-none landing (RISA-1585).
# --force and --no-review each need a land skeptic's go for this topic, tip and
# action (--skeptic <id>, repeated for both; landing/land-skeptic.ts) or the user's word
# (--by-user). A `no` refuses with its why. A --no-review go on an older tip carries to
# the tip over plain trunk merges and docs, the code diff the reviewed one (RISA-2534);
# --force's stays exact-tip. A project with no CI workflow (no
# .github/workflows/*.yml on the trunk or the tip) has no CI gate to force: it lands
# with no tier, no --force and no skeptic, and says so (RISA-3192). On a known brake or an unsynced tip,
# --force needs --by-user, and so does a brake state that couldn't be read
# (GitHub, the fetch of origin/dev, the notice board). Codex out of credits takes
# no land skeptic: --no-review then lands on the code skeptic's go for the tip, as a topic
# wave does, or --by-user (landing/code-gate.ts, RISA-2329). The to-test file and land's output carry the
# verdict, and every Codex decline verdict recorded for the topic since its last
# landing.
# --force skips the check requirement, not the sync, and not the doc budget:
# it also refuses (the config's docBudget hook) when the branch grows a doc that
# is already over its budget, for every kind of branch (a plan branch lands docs).
# On an unsynced tip the hook reads the merge with the trunk, built aside (RISA-1838).
# The PR path also refuses unless the PR is open, its head is the branch's
# local tip, and Codex's verdict on it is clean (the review command): a clean
# verdict on an older head carries over plain dev merges that leave the PR's
# diff alone (landing/codex-review.ts), or over commits that change only Markdown
# (docs_re: a Status commit after the approval), and the report names the
# approved commit; the merge is still pinned to the tip.
# --no-review skips only the verdict. A prd/ branch
# whose whole diff is Markdown (lib.sh, docs_only) needs no verdict: it still
# goes through its open PR, and land says it skipped the verdict.
# The PR's merge (landing/pr-ready.ts) is tried again on a transient GitHub error (lib.sh,
# gh_transient: an HTTP 5xx, GraphQL's "Something went wrong", a timeout), 3 tries
# in all, RISA_LAND_MERGE_SLEEP seconds apart (2, then 4; the tests' 0); after each
# such error it first reads the PR, and a PR GitHub merged despite its error is
# landed, never merged twice (RISA-2103). Any other error stops at once.
# A topic wave (a prd/ branch whose registry row isn't `standing`, or is and has `builder`
# too: a fix topic one builder builds (RISA-4689); its diff not
# Markdown only; no registry or no row counts as a topic) lands on its code review,
# beside Codex's verdict (landing/code-gate.ts, on landing/land-skeptic.ts code): a `go` or `override` recorded
# for its tip, or a go on an older tip with only trunk merges and docs commits since. A
# diff of only Markdown and ci/test-times.json passes it with no record (RISA-4203).
# It is checked before the queue and again in skeptic_report, the pre-merge point
# every path reaches; --by-user passes it, noted in the report; a refusal (cause
# code-review) names the review to run. Its PR head, when it isn't the local tip,
# is pushed (never forced) as under --no-review. A row that can't be read: the
# branch lands on a code go for its tip or a clean Codex verdict, and says which.
# Which PR types wait for Codex's clean verdict is `codexReview`'s (landing/codex-types.ts,
# codexFor; every type by default, RISA-4567). A topic wave whose type is off, or whose
# Codex is out of credits or has no environment, lands on its code review alone, with no
# --no-review. A `standing` row's branch (with no `builder`) and a hotfix/ branch fall back to that code
# review when their type is off, or under --no-review when Codex is out of credits.
#
# After a merge of a prd/ or hotfix/ branch whose diff isn't Markdown only, land
# writes to-test/<date>-<time>-<topic>.md in the main checkout (gitignored: risa
# init adds the line, loops/config/setup.ts): what landed, how to try it, what wasn't
# checked, the follow-ups. Land writes it
# itself so it exists even if the session dies after merging; agents only add
# files there. No file for a plan/ branch, a docs-only landing or a failed merge.
# With inbox.planning the report goes into the inbox store instead (`landings
# write`, landing/landings.ts: to-test-<folder>/<same name>.md), and land prints the
# command that opens it; a store write that fails falls back to the checkout's
# file and says why: the landing never fails over its report.
# The same landings post a notice on the notice board (attention/notice.ts) for six
# hours: "landed <branch> in dev as <sha>: sync at your next wave boundary".
# A landing that changes pnpm-lock.yaml or a package.json runs the install in the
# main checkout only when it is on dev, at the landed tip and clean of those
# files; otherwise, or when the install fails, it says why and posts a notice
# for the dev keeper (lib.sh, main_install). Under the same test, it asks for
# the restart of this machine's services that opt in (restartOnLand,
# jobs/service-landed.ts); otherwise, when one does, a notice says why.
#
# The quarantine (paths.quarantine): the lines naming the items the landing closes
# (the topic's done items, read before the merge) leave the trunk with it, in the
# local merge's own commit, or on the PR path a trunk commit of the list after
# dev-sync, pushed (drop_quarantine; RISA-1416): in the landing queue at the head,
# else at the dev-sync step. Lines naming other items stay.
#
# The landing journal (landing/land-journal.ts, through landing/journal-store.ts): from
# just before its first step that changes anything (the PR path's push, the local merge),
# a landing records each step in the branch's record (the store's: the hub's, else
# .loops/.landing/<branch>.json, RISA_LANDING_DIR) before running it, and removes the
# record at the end; the to-test file's body is written first, always to the local
# folder, so a resume can place it. A journal that can't be read or written stops the
# landing (or the resume), naming the step and the error: never read as "no record". While a record is there, land refuses the
# branch. --resume <branch> reads the record, asks git and GitHub how far it got,
# and then: finish (runs the steps left: the skeptic mark, the to-test file, the
# notice, dev-sync, the flakes), undo (nothing merged: the record goes, a cut-off
# local merge is aborted when MERGE_HEAD is the recorded tip, and the branch must
# go through land and every gate again), done, or ask (exit 3, the record kept:
# an unknown state, or a MERGE_HEAD that isn't the recorded tip, never aborted).
# It never reruns a merge. No record: it says so and exits 0.
#
# Test seams: RISA_LAND_KILL_AT=<step> (a throwaway branch only) kills land
# with SIGKILL just before it records that step, as a crash would.
# RISA_PR_THROWAWAY=1 (a branch with "throwaway" in its name
# only) measures the sync against origin/dev instead of dev, and stops the PR
# path after its refusals, printing the merge it would run: nothing is pushed
# or merged.
set -euo pipefail
# shellcheck source=shared/lib.sh
source "$(dirname "$0")/../shared/lib.sh"
# shellcheck source=unsynced.sh
source "$(dirname "$0")/unsynced.sh"
# shellcheck source=run-phase.sh
source "$(dirname "$0")/run-phase.sh"
use_node || true

what="" msg="" force="" path="" noreview="" tier="" why="" fixes=""
tierline="" gate_base="" gate_run="" gate_flakes="" to_test_file="" to_test_stem="" to_test_name=""
unsynced_line="" unsynced_report="" cross_skipped="" fence_skipped="" code_row="" code_row_why="" codex_why=""
tip_state="" land_syncs=0 synced_report="" gate_reruns=0 rerun_report="" changed="" changed_refs="" land_here=$(cd "$(dirname "$0")" && pwd)
skeptics="" byuser="" skeptic_tip="" verdict_lines="" resume="" journal_at="" noticed="" split_filed="" head_pushed="" closing="" codex_off="" pr_seen="" pr_head="" number="" url="" code_gate_read=""
queue_list="" queue_live="" queue_id="" queue_holder="" queue_held="" queue_left="" queue_skipped="" local_only=""
hot="" bycoord="" hot_by="" queue_joined="" quarantined=""
queue_cli=$land_here/land-queue-cli.ts
# queue_leave → leave the landing queue, once: the holder ends and the entry goes.
# Called as soon as the merge has succeeded, and from land_log_end on every path out.
queue_leave() {
  [[ -n $queue_id && -z $queue_left ]] || return 0
  queue_left=1
  if [[ -n $queue_holder ]]; then
    kill "$queue_holder" 2> /dev/null || true
    wait "$queue_holder" 2> /dev/null || true
  fi
  # A hub that doesn't answer is tried again (landing/hub-retry.ts); still down, the
  # command's line names the entry and the command that removes it.
  node "$queue_cli" leave --id "$queue_id" > /dev/null ||
    echo "warning: couldn't leave the landing queue (entry $queue_id): its lease drops it" >&2
  return 0
}
ci_bin="$(cd "$(dirname "$0")/../.." && pwd)/ci/ci.mjs"
while (($#)); do
  case $1 in
    -m) msg=${2:?-m "subject"}; shift 2 ;;
    --force) force=1; shift ;;
    --tier)
      tier=${2:-}
      [[ -n $tier && $tier != -* ]] || die "--tier needs a tier (none, static, unit, integration, components, full)"
      shift 2 ;;
    --why)
      why=${2:-}
      [[ -n $why && $why != -* ]] || die "--why needs a reason: --why \"<reason>\""
      shift 2 ;;
    --fixes)
      fixes=${2:-}
      [[ $fixes =~ ^$backlog_id_re(,$backlog_id_re)*$ ]] ||
        die "--fixes takes backlog ids: --fixes ${backlog_id_prefix}1,${backlog_id_prefix}2"
      _f="" && IFS=, read -ra _ids <<< "$fixes"
      for _i in "${_ids[@]}"; do _f+="${_f:+,}$(backlog_id_normalize "$_i")"; done
      fixes=$_f && unset _f _i _ids
      shift 2 ;;
    --recheck) die "--recheck is gone: land waits for the CI tier itself (--tier <t>)" ;;
    --pr) path=pr; shift ;;
    --local) path=local; shift ;;
    --no-review) noreview=1; shift ;;
    --skeptic)
      [[ ${2:-} =~ ^s[0-9]+$ ]] || die "--skeptic takes a verdict's id: --skeptic s1"
      skeptics+=" $2"
      shift 2
      # --skeptic s1 s2: every following verdict id is one more (RISA-2562).
      while [[ ${1:-} =~ ^s[0-9]+$ ]]; do skeptics+=" $1"; shift; done ;;
    --by-user) byuser=1; shift ;;
    --hot) hot=1; shift ;;
    --by-coordinator) bycoord=1; shift ;;
    --resume) resume=1; shift ;;
    --queue) queue_list=1; shift ;;
    --*) die "unknown option $1" ;;
    *) what=$1; shift ;;
  esac
done
# --queue: the project's landing queue, before any refusal.
if [[ -n $queue_list ]]; then
  queue_rc=0
  node "$queue_cli" list || queue_rc=$?
  exit "$queue_rc"
fi
[[ -n $what ]] || die "which PRD? (${prd_cmd} land <topic>)"
[[ -z $resume || -z $msg$force$path$noreview$tier$why$fixes$skeptics$byuser$hot$bycoord ]] ||
  die "--resume takes only the branch: the journal holds the rest"
case $what in
  "$prd_prefix"* | "$plan_prefix"* | "$hotfix_prefix"*) branch=$what ;;
  *) branch=$prd_prefix$what ;;
esac
topic=${branch#*/}
# --by-user alone passes a topic wave's code review (code_gate).
[[ -z $byuser || -n $force$noreview$hot || $branch == "$prd_prefix"* ]] ||
  die "--skeptic and --by-user go with --force or --no-review, and --by-user with --hot too"
dir=$(land_dir "$branch")
name=$(basename "$dir")
case $branch in
  "$prd_prefix"*)
    if [[ $path == local ]]; then echo "landing $branch locally (--local): the fallback, on the user's word only"
    else path=pr; fi
    ;;
  "$plan_prefix"*) [[ $path != pr ]] || die "a $plan_prefix branch lands locally: drop --pr"; path=local ;;
  "$hotfix_prefix"*)
    # The user chooses only for a hotfix they started (its record's by: prd.sh hotfix;
    # none is the user's); any other's session chooses itself (RISA-1562).
    if [[ -z $path && -z $resume ]]; then
      hotfix_by=$(node "$land_here/../sessions/sessions.ts" get "$name" by 2>/dev/null) || hotfix_by=""
      if [[ -z $hotfix_by || $hotfix_by == user ]]; then
        die "a hotfix lands through a PR or locally, and the user chooses: ask them \"PR or local?\", then pass --pr or --local"
      fi
      die "a hotfix lands through a PR or locally, and $name's session chooses (started by $hotfix_by, not the user): --local for a docs or tooling-only fix or a one-file fix with green CI, else --pr; ask the user nothing"
    fi
    ;;
esac
[[ -z $noreview || $path == pr ]] || die "--no-review is for the PR path only"
[[ -z $tier$why$fixes || -z $force ]] || die "--force skips the gate: drop --tier, --why and --fixes"
[[ -z $skeptics || -z $byuser ]] || die "--skeptic or --by-user, not both"
[[ -z $skeptics || -n $force$noreview ]] || die "--skeptic and --by-user go with --force or --no-review"
# The hot lane: whose word sends the landing to the front.
[[ -z $hot || -n $byuser$bycoord ]] || die "--hot needs whose word it is: --by-user or --by-coordinator"
[[ -z $bycoord || -n $hot ]] || die "--by-coordinator goes with --hot"
[[ -z $bycoord || -z $byuser ]] || die "--hot is on one word: --by-user or --by-coordinator, not both"
if [[ -n $hot ]]; then
  hot_by=user
  [[ -z $bycoord ]] || hot_by=coordinator
fi
[[ -z $tier$why$fixes || $branch != "$plan_prefix"* ]] || die "a $plan_prefix branch has no check gate: drop --tier, --why and --fixes"
pr_seam "$branch"
# The run log (landing/run-log.ts): this landing's start, and on every exit its end:
# the exit code, whether it merged, and its seconds. It never fails or stops a landing.
# The unsynced typecheck's own EXIT trap (unsynced.sh's restore) runs in its own
# process (lease.sh run … unsynced.sh typecheck), so it never clears this one;
# land_log_end is re-armed after it anyway, should that ever change.
# A landing that exits non-zero without landing is a refusal: land-end also carries its
# cause (refuse_cause, set just before each refusal path: drift, ci, brake, time-gate,
# fence, usage, stale-head, codex, code-review, docs-budget, precondition, resume,
# skeptic, card, tier, tip-moved, queue, gh) and why (refuse_why, the refusal's first line, 200 characters
# at most). die keeps its message as the why (lib.sh's, plus that). Every die after the
# EXIT trap below follows a refuse_cause= (land-causes.test.mjs); a die before it
# (argument parsing: no land-end is logged), a die inside a lib.sh helper and a set -e
# exit stay other.
landed=false refuse_cause="" refuse_why="" finishing=""
die() {
  refuse_why=${refuse_why:-$*}
  echo "$*" >&2
  exit 1
}
land_log_end() {
  local rc=$?
  trap - EXIT
  # Ended (TERM) while the steps past the merge ran: the journal knows how far they got.
  [[ -z $finishing ]] || journal_at=$(journal_step_left) || true
  # Every path out leaves the landing queue (once; queue_leave).
  queue_leave || true
  # Refused at the push, or by hub_held before the merge: nothing changed, so the journal goes.
  [[ -n $resume || $landed == true || ($journal_at != push && -z $holding) ]] || journal_drop || true
  local refusal=() first
  if [[ $landed != true ]] && ((rc)); then
    refusal=("cause=${refuse_cause:-other}")
    first=${refuse_why%%$'\n'*}
    [[ -z $first ]] || refusal+=("why=${first:0:200}")
  fi
  run_log land-end "branch=$branch" "path=$path" "exit:=$rc" "landed:=$landed" "seconds:=$SECONDS" "reruns:=$gate_reruns" \
    "step=$journal_at" ${refusal[@]+"${refusal[@]}"}
  exit "$rc"
}
# The landing journal (landing/land-journal.ts; the header says what it holds), by
# branch. A failed call stops the landing with a line naming the step and the error.
# Its local folder keeps the to-test drafts and the keep lists.
journal_dir=${RISA_LANDING_DIR:-$loops/.landing}
journal_body=$journal_dir/${branch//\//-}.to-test.md
# A kept place in the landing queue (land-queue-cli.ts keep; RISA-2274), beside the journal.
queue_keep_file=$journal_dir/${branch//\//-}.keep.json
journal_bin="$(dirname "$0")/land-journal.ts"
# kill_seam NAME → the tests' cut-off: RISA_LAND_KILL_AT=NAME kills a throwaway
# branch's landing here (each journal step, `quarantine`, and a local landing's `push`).
kill_seam() {
  if [[ -n ${RISA_LAND_KILL_AT:-} && $RISA_LAND_KILL_AT == "$1" && $branch == *throwaway* ]]; then
    kill -KILL $$
  fi
}
# journal VERB [args…] → the journal CLI on this branch's record; its error on stderr.
journal() { node "$journal_bin" "$1" --branch "$branch" --root "$loops" "${@:2}"; }
# journal_failed WHAT ERR → stop the landing: the journal call failed.
journal_failed() {
  refuse_cause=fence
  die "land: the landing journal of $branch couldn't $1 (${2:-no error given}): the landing stopped there; once the journal answers, \`${prd_cmd} land --resume $branch\` finishes or undoes what it recorded"
}
# journal_step STEP [key=value…] → record STEP as the one about to run. Before a landing's
# merge it waits for a hub that doesn't answer, its lines on stderr, and sets hub_waited.
hub_waited="" holding="" gated_tip=""
journal_step() {
  local err errf rc=0
  kill_seam "$1"
  journal_at=$1
  if [[ -z $resume && $landed != true ]]; then
    errf=$(mktemp "${TMPDIR:-/tmp}/risa-land-journal.XXXXXX")
    journal step --wait "$@" 2>&1 >/dev/null | tee "$errf" >&2 || rc=$?
    hub_waited=$(<"$errf")
    err=$(tail -1 "$errf")
    rm -f "$errf"
    ((rc == 0)) || journal_failed "record its $1 step" "$err"
    return 0
  fi
  err=$(journal step "$@" 2>&1 >/dev/null) || journal_failed "record its $1 step" "$err"
}
# journal_note key=value… → add fields to the step in hand (no kill seam).
journal_note() {
  local err
  err=$(journal note "$@" 2>&1 >/dev/null) || journal_failed "note ${1%%=*} at its $journal_at step" "$err"
}
# journal_drop → the record goes, and the to-test draft; returns 1 (its error printed)
# when the record couldn't be removed.
journal_drop() {
  local err
  rm -f "$journal_body"
  err=$(journal drop 2>&1 >/dev/null) || {
    echo "land: the landing journal of $branch couldn't be dropped (${err:-no error given})" >&2
    return 1
  }
}
# journal_has → 0 the branch has a record, 1 none; a journal that can't be read stops
# here with its error (2 the config, 3 the journal), never read as "no record".
journal_has() {
  local err rc=0
  err=$(journal has 2>&1 >/dev/null) || rc=$?
  ((rc > 1)) || return "$rc"
  echo "land: the landing journal of $branch can't be read (${err:-exit $rc}): nothing changed" >&2
  return 3
}
# The landing's start, one process (landing/land-start.ts, RISA-3465): the skeptic records'
# folder, from its one source (skeptic-dir.ts's skepticDir, RISA-3128); the run log's
# land-start line; the branch's retry signal (land-retry.ts: two or more failed attempts
# since its last landing report land-retry:<step>; a signal never fails or stops a
# landing); and whether the landing queue is live (land-line.ts queueLive, no queue
# call), read unless this is a resume.
start_out=$(node "$land_here/../commands/land-start-front.ts" start --main "$main" --branch "$branch" --path "$path" \
  ${resume:+--resume} </dev/null 2>/dev/null) ||
  { echo "land: couldn't read the skeptic folder (skeptic-dir.ts)" >&2; exit 2; }
{ IFS= read -r skeptic_dir; IFS= read -r queue_live; start_lines=$(cat); } <<< "$start_out" || true
unset start_out
trap land_log_end EXIT
[[ -z $start_lines ]] || printf '%s\n' "$start_lines"
# land_signal ARGS… → landing/land-retry.ts on this run log (a signal: it never fails or stops
# a landing). rescue land-resume: a third --resume in 7 days reports.
land_signal() {
  node "$land_here/../commands/land-start-front.ts" "$@" --loops "$loops" </dev/null 2>/dev/null || true
}

# A store topic's planning (inbox.planning; loops/planning/plan-home.ts, asked through
# `plans show|status`): with the setting off, or for a repo topic, the repo's files.
planning=""
[[ $(config_get inbox.planning 2>/dev/null || true) != true ]] || planning=1
# plan_text KIND REF → the topic's KIND file (prd, plan) at REF: with the setting on,
# `plans show` (the store's copy for a store topic, the repo's at REF for the rest);
# else the repo's at REF. Fails when there is none.
plan_text() {
  if [[ -n $planning ]]; then
    (cd "$main" && backlog_run plans show "$topic" "$1" --ref "$2" 2>/dev/null)
  else
    git -C "$main" show "$2:$(config_get paths.plans 2>/dev/null || echo plans)/$topic-$1.md" 2>/dev/null
  fi
}

# phase_refused → ends the landing on a phase's refusal (run_phase), its cause, first line and
# exit the phase's; nothing on any other answer.
phase_refused() {
  [[ $phase_outcome == refuse ]] || return 0
  refuse_cause=$phase_cause
  refuse_why=$phase_why
  # `said`: its own line, or another, is on stderr already.
  [[ -n ${phase_said:-} ]] || echo "$phase_why" >&2
  exit "$phase_exit"
}
# precondition STAGE [ARG…] → that stage of what refuses a landing before any gate
# (landing/land-preconditions-acts.ts: first, last, finish); its values in phase_*.
precondition() {
  local id ids=()
  for id in $skeptics; do ids+=(--skeptic "$id"); done
  phase_ended="" phase_plan_idle="" phase_verdicts="" phase_skeptic_tip="" phase_tier="" phase_tier_why="" phase_tierline=""
  phase_checkline="" phase_cross_skipped="" phase_fence_skipped=""
  run_phase "$land_here/land-preconditions-acts.ts" "$1" --branch "$branch" --main "$main" --loops "$loops" \
    --trunk "$trunk" --base "$drift_ref" --worktree "$dir" --skeptic-dir "$skeptic_dir" ${force:+--force} \
    ${byuser:+--by-user} ${ids[@]+"${ids[@]}"} "${@:2}"
  phase_refused
}
# tip_phase STAGE [ARG…] → that stage of the tip's way to its merge (landing/tip-acts.ts: enter, join, head,
# sync, gate, commit, turn, pickup). What the stages leave for each other is one value, tip_state, which
# only an answer that names it replaces: the bounds on syncs and lost places are counted in it.
tip_phase() {
  run_phase "$land_here/tip-acts.ts" "$1" "--state=$tip_state" --branch "$branch" --what "$what" --path "$path" \
    --main "$main" --loops "$loops" --worktree "$dir" --trunk "$trunk" --base "$drift_ref" "--docs=$docs_re" \
    --skeptic-dir "$skeptic_dir" "--row=$code_row" "--fixes=$fixes" "--tier=$tier" ${force:+--force} ${byuser:+--by-user} \
    ${queue_live:+--queue} "--queue-id=$queue_id" --keep-file "$queue_keep_file" "${@:2}"
  tip_state=${phase_tip_state:-$tip_state}
}
# tip_sync WHY [--tooling] → the trunk synced into the branch, so the synced tip is what the gate tests; else a
# refusal. The PR and its code review, once read, are read again on the synced tip, before the gate asks for a
# CI run: a go that won't carry to it refuses here, naming the round to run (RISA-2707, RISA-2711).
tip_sync() {
  tip_phase sync "--reason=$1" "${@:2}"
  phase_refused
  synced_report=$phase_synced_report land_syncs=$phase_syncs
  if [[ -n $pr_seen ]]; then pr_ready; elif [[ -n $code_gate_read ]]; then code_gate; fi
}
# A resume skips every refusal: what it may do is the journal's (resume_landing).
if [[ -z $resume ]]; then
  # What refuses a landing before any gate, but the drift, which is judged between the two halves.
  first_args=()
  [[ $path != pr ]] || first_args=(--pr)
  precondition first ${first_args[@]+"${first_args[@]}"}
  [[ -z $phase_ended ]] || exit 0
  plan_idle=$phase_plan_idle verdict_lines+=$phase_verdicts skeptic_tip=$phase_skeptic_tip
  code_row=${phase_row:-} code_row_why=${phase_row_why:-} codex_why=${phase_codex_off:-}
  # A merge a killed landing left would read as uncommitted changes.
  if [[ -d $dir ]]; then unsynced_clear "$dir"; fi
  # With the queue live the drift waits for the head (queue_head): before the queue's wait, only what
  # would refuse there. A drift a sync fixes is synced once the tier is known.
  tip_phase enter --fresh
  phase_refused
  changed_refs=${phase_refs:-} drift_sync=$phase_reason
  precondition last "--tier=$tier" "--why=$why"
  cross_skipped=$phase_cross_skipped fence_skipped=$phase_fence_skipped
  if [[ $branch != "$plan_prefix"* && -z $force ]]; then
    tier=$phase_tier why=$phase_tier_why tierline=$phase_tierline checkline=$phase_checkline
  fi
  [[ -z $drift_sync ]] || tip_sync "$drift_sync"
fi
# land_pickup_ok SHA → true when the trunk land_push_trunk (lib.sh) just picked up, at SHA, takes the branch as
# an unsynced landing would (RISA-1519). False, or a stage that failed, keeps land_push_trunk's refusal; the
# merge's typecheck refusing (a conflict, a held lease, a worktree off its tip) ends the landing with its own.
land_pickup_ok() {
  tip_phase pickup --sha "$1"
  [[ -z $phase_cause ]] || phase_refused
  [[ $phase_outcome == go && $phase_pickup == yes ]]
}
# queue_enter → with the queue live, into the project's landing queue, waited in until its head, then queue_head.
queue_enter() {
  [[ -n $queue_live ]] || return 0
  queue_join
  queue_head
}
# queue_join [--fresh] → the wait in the queue, with a holder in the background renewing the entry while this
# process lives. Hot (--hot) on the first admission only (RISA-1583). A hub that can't answer: exit 75, unless
# --force --by-user, which lands without the queue (queue_skipped, for the report).
queue_join() {
  tip_phase join ${queue_joined:+--again} "--hot=$hot_by" "$@"
  phase_refused
  queue_joined=1 queue_id=$phase_queue_id queue_skipped=${phase_queue_skipped:-$queue_skipped}
  # One holder an entry: a re-entry that got its entry back keeps it; a new entry (the
  # old one gone) ends the old holder and starts its own.
  if [[ -n $queue_holder && ($queue_held != "$queue_id" || -z $queue_id) ]]; then
    kill "$queue_holder" 2> /dev/null || true
    wait "$queue_holder" 2> /dev/null || true
    queue_holder="" queue_held=""
  fi
  if [[ -n $queue_id && -z $queue_holder ]]; then
    node "$queue_cli" hold --id "$queue_id" --pid $$ < /dev/null > /dev/null 2>&1 &
    queue_holder=$! queue_held=$queue_id
  fi
}
# queue_head → at the head: the local trunk up to origin's (the landing ahead merged there), then the
# drift, synced where only a sync lands it; the gate runs next, on the synced tip.
queue_head() {
  tip_phase head
  phase_refused
  [[ $phase_outcome != sync ]] || tip_sync "$phase_reason"
}
# gate_to_commit → round the gate until its go for the merge: the tip's checks, the unsynced landing's, the
# landing check, the migrations and the queue's go, one stage. A sync it asks for, a flake's one rerun
# (counted before it runs) and a lost place in the queue each go round again.
gate_to_commit() {
  local rerun=""
  while :; do
    tip_phase gate "--reruns=$gate_reruns" "--rerun=$rerun" "--skipped=$fence_skipped" \
      "--changed=$changed" "--changed-at=$changed_refs"
    phase_refused
    checkline=${phase_checkline:-$checkline} fence_skipped=${phase_fence_skipped:-$fence_skipped}
    gate_base=${phase_gate_base:-$gate_base} gate_run=${phase_gate_run:-$gate_run}
    gate_flakes=${phase_gate_flakes:-} rerun_report=${phase_rerun_report:-$rerun_report} rerun=""
    if [[ $phase_outcome == sync ]]; then
      tip_sync "$phase_reason" ${phase_tooling:+--tooling}
      continue
    fi
    case ${phase_next:-} in
      rerun) gate_reruns=$((gate_reruns + 1)) rerun=$phase_rerun ;;
      lost)
        echo "$phase_lost: back to the landing queue"
        queue_enter
        ;;
      *)
        gated_tip=$phase_gated unsynced_line=${phase_unsynced_line:-} unsynced_report=${phase_unsynced_report:-}
        return 0
        ;;
    esac
  done
}
# hub_held → after a journal step before the merge that waited for the hub (hub_waited):
# the landing check, the queue's go and the tip again, since another machine may have
# claimed the topic or taken the head meanwhile (a lease lapses in two minutes). One lost
# refuses: nothing is merged, and the journal goes (land_log_end).
hub_held() {
  [[ -n $hub_waited ]] || return 0
  hub_waited="" holding=1
  tip_phase commit --gated "$gated_tip" "--skipped=$fence_skipped"
  phase_refused
  fence_skipped=${phase_fence_skipped:-$fence_skipped}
  holding=""
}
# hot_line → the landing report's line for a landing sent to the front (--hot), naming
# whose word it was; none outside the queue, where it changed nothing.
hot_line() {
  [[ -n $hot_by && -n $queue_id ]] || return 0
  if [[ $hot_by == user ]]; then echo "hot lane: by the user"; else echo "hot lane: by a coordinator"; fi
}
# push_local_landing → a local landing's push of the trunk to origin after its merge
# (in the landing queue, before it leaves; RISA-1563: queue or not): fast-forward only
# (never forced), under the backlog lock, never fatal. Refused: dev-sync once and one
# push more. Refused again: the merge stays local (local_only, for the report) and, in
# the queue, the coordinator gets a note.
push_local_landing() {
  local machine
  if (with_backlog_lock git -C "$main" push --quiet origin "refs/heads/$trunk:refs/heads/$trunk"); then
    pushed_short=$(git -C "$main" rev-parse --short "refs/heads/$trunk")
    echo "pushed $trunk to origin ($pushed_short)"
    return 0
  fi
  echo "origin refused the push of $trunk: dev-sync, then one push more"
  if (dev_sync "$branch") &&
    (with_backlog_lock git -C "$main" push --quiet origin "refs/heads/$trunk:refs/heads/$trunk"); then
    pushed_short=$(git -C "$main" rev-parse --short "refs/heads/$trunk")
    echo "pushed $trunk to origin ($pushed_short) after dev-sync"
    return 0
  fi
  local_only="the merge is in the main checkout's $trunk only: origin refused its push twice, and the next push of $trunk publishes it"
  echo "$local_only" >&2
  [[ -n $queue_id ]] || return 0
  machine=$(node --input-type=module -e 'const { thisMachine } = await import(process.argv[1]); console.log(thisMachine())' \
    "$land_here/../store/live-backend.ts" 2> /dev/null) || machine=""
  [[ -n $machine ]] || machine=$(hostname -s 2> /dev/null || echo "?")
  node "$queue_cli" note "$branch landed on $machine in the local $trunk only: the local $trunk holds a merge origin has not got (origin refused its push twice); the next push of $trunk publishes it" ||
    echo "warning: couldn't tell the coordinator that the merge is local only (ignored)" >&2
  return 0
}

if [[ -z $resume ]]; then
  [[ -n $msg ]] || msg=$(land_subject "$branch")
  # Decided before the merge, while the diff against dev still exists.
  want_to_test=""
  if [[ $branch != "$plan_prefix"* ]] && ! docs_only "$drift_ref" "$branch"; then want_to_test=1; fi
  changed=$(git -C "$main" diff --name-only "$drift_ref...$branch")
  # The gate reads these files again only when the trunk or the tip moved since `enter` read both
  # (changed_refs, RISA-3465).
  # The to-test file's commits: read only for a landing that writes one (render_to_test).
  commits=""
  [[ -z $want_to_test ]] ||
    commits=$(git -C "$main" log --first-parent --format='- %s (`%h`)' "$drift_ref..$branch" | grep -vE "\): merge (origin/)?$trunk( |\$)" | head -30 || true)
fi
checkline=${checkline:-}
# render_to_test PR_URL → before the merge, the to-test file's body into the
# journal ($journal_body), with @@LANDED_AS@@ for the commit the merge makes,
# and its name: with the store holding reports ($planning), the stem
# (<date>-<time>-<topic>) in $to_test_stem; else to-test/<date>-<time>-<topic>.md
# in the main checkout, in $to_test_file. place_to_test writes it after the merge,
# a resume too.
render_to_test() {
  [[ -n $want_to_test ]] || return 0
  local slug stem file="" title docs_only_diff=1 notes=() n
  slug=${topic//\//-}
  stem="$(date +%Y-%m-%d-%H%M)-$slug"
  [[ -n $planning ]] || file=$(free_to_test_file "$stem")
  mkdir -p "$journal_dir" 2>/dev/null || journal_body=$(mktemp "${TMPDIR:-/tmp}/risa-land-journal.XXXXXX")
  rm -f "$journal_body"
  # What this landing went without or did on the way, in the report's order.
  [[ $path != local ]] || local_note="landed locally: no PR and no Codex review"
  for n in "$codex_off" "$head_pushed" "${local_note:-}" "$unsynced_report" "$synced_report" "$cross_skipped" "$fence_skipped" "$queue_skipped"; do
    [[ -z $n ]] || notes+=("--note=$n")
  done
  # The topic's plain title: its PRD's (or plan's) first heading, on the branch (a
  # store topic's: the store's).
  title=$(plan_text prd "$branch" || plan_text plan "$branch" || true)
  [[ -n $changed ]] && ! grep -qEv "$exempt_re" <<< "$changed" || docs_only_diff=""
  backlog_run list --all --prd "$topic" --json 2>/dev/null |
    node "$land_here/land-report.ts" --out "$journal_body" "--topic=$topic" "--branch=$branch" "--trunk=$trunk" \
      "--path=$path" "--worktree=$name" "--main=$main" "--subject=$msg" --heading="$(head -1 <<< "$title")" "--url=${1:-}" \
      "--commits=$commits" "--changed=$changed" "--docs-and-tooling=$docs_only_diff" "--check=$checkline" "--tier=$tierline" \
      "--force=$force" "--no-review=$noreview" "--verdicts=$verdict_lines" ${notes[@]+"${notes[@]}"} ||
    [[ -s $journal_body ]] || { echo "couldn't write the to-test file's body ($journal_body)"; return 0; }
  if [[ -n $planning ]]; then to_test_stem=$stem; else to_test_file=$file; fi
}
# free_to_test_file STEM → the main checkout's to-test/STEM.md, or the first free
# STEM-2.md, STEM-3.md, ….
free_to_test_file() {
  local file="$main/to-test/$1.md" n=1
  while [[ -e $file ]]; do n=$((n + 1)); file="$main/to-test/$1-$n.md"; done
  echo "$file"
}
skeptic_report() {
  local declines
  code_gate
  [[ -z $skeptic_tip || $(git -C "$main" rev-parse "$branch") == "$skeptic_tip" ]] || {
    refuse_cause=tip-moved
    die "$branch's tip moved after the skeptic's check: nothing landed"
  }
  declines=$(node "$(dirname "$0")/land-skeptic.ts" declines --dir "$skeptic_dir" --topic "$topic" 2>/dev/null) || declines=""
  [[ -z $declines ]] || verdict_lines+=$(sed 's/^/- /' <<< "$declines")$'\n'
  if [[ -n $verdict_lines ]]; then
    echo "The skeptic's verdicts, for the landing and run-through reports:"
    printf '%s' "$verdict_lines"
  fi
}
# pr_phase STAGE [ARG…] → that stage of the PR's checks, the code review or the merge
# (landing/pr-ready-acts.ts: ready, code, merge); a refusal ends the landing.
pr_phase() {
  run_phase "$land_here/pr-ready-acts.ts" "$1" --branch "$branch" --main "$main" ${byuser:+--by-user} "${@:2}"
  phase_refused
}
# code_gate → a topic wave lands only on its code review for the tip (landing/code-gate.ts, which says
# what one is), read afresh on every call: skeptic_report's sees a sync's new tip, and blockers recorded for
# the same tip while the landing waited in the queue or CI (RISA-2247). Once called, tip_sync asks again on
# the synced tip (code_gate_read).
code_gate() {
  code_gate_read=1
  [[ $branch == "$prd_prefix"* ]] || return 0
  local clean=""
  [[ $pr_seen != clean ]] || clean=$pr_head
  pr_phase code --base "$drift_ref" "--docs=$docs_re" --skeptic-dir "$skeptic_dir" --row "$code_row" \
    "--row-why=$code_row_why" "--verdicts=$verdict_lines" "--codex-clean=$clean"
  verdict_lines+=$phase_verdicts
}
# closing_items → the ids (comma-separated) of the items this landing closes: the
# topic's items marked done (ready), read before the merge makes them landed.
# A local landing whose merge can't hold the list (neither the main checkout nor the
# branch's changes have it) has no line to drop: no read (RISA-3465).
closing_items() {
  local list
  list=$(config_get paths.quarantine 2>/dev/null || true)
  [[ -n $list ]] || return 0
  [[ $path != local || -e $main/$list ]] || grep -qxF "$list" <<< "$changed" || return 0
  backlog_run list --all --prd "$topic" --json 2>/dev/null | node -e '
    let items = []; try { items = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch {}
    console.log(items.filter((i) => i.status === "ready").map((i) => i.id).join(","));
  ' 2>/dev/null || true
}
# quarantine_drop amend|commit|owed → the quarantine lines of the items this landing closes
# ($closing) leave the main checkout's trunk (landing/quarantine-drop.ts): in the local merge
# just made, or as a trunk commit; owed only asks. No closing item: no process.
quarantine_drop() {
  [[ -n $closing ]] || { [[ $1 != owed ]]; return; }
  node "$land_here/quarantine-drop.ts" "$1" --main "$main" --topic "$topic" --trunk "$trunk" --closing "$closing"
}
# quarantine_commit WHY → the PR path's quarantine commit: dev-sync (the local trunk up
# to GitHub's merge), then drop_quarantine commit under the backlog lock; once made,
# `quarantined` in the journal, so the dev-sync step doesn't make it twice. Returns 1,
# nothing recorded, when dev-sync stopped.
quarantine_commit() {
  (dev_sync "$1") || return 1
  (with_backlog_lock quarantine_drop commit) || echo "warning: the quarantine's lines for $closing stay (ignored)" >&2
  quarantined=1
  journal_note quarantined=1
}
# quarantine_at_head → in the landing queue, a PR landing's quarantine commit, owed,
# right after its merge and before it leaves (RISA-1578): the next head's gate never
# sees the trunk move under it. dev-sync stopped: the dev-sync step tries again.
quarantine_at_head() {
  [[ -n $queue_id ]] && quarantine_drop owed || return 0
  kill_seam quarantine
  quarantine_commit "$branch at the landing queue's head" ||
    echo "warning: dev-sync stopped at the landing queue's head: the quarantine commit waits for the dev-sync step" >&2
}
# queue_turn → the queue's go alone (tip-acts.ts turn); 1 when the head was lost, for another queue_join.
queue_turn() {
  tip_phase turn
  phase_refused
  [[ ${phase_next:-} == lost ]] || return 0
  echo "$phase_lost: back to the landing queue"
  return 1
}
# quarantine_resume → a resume at dev-sync that still owes the quarantine commit (no
# `quarantined` in the journal), with the queue live: enters the queue as an ordinary
# entry, takes its go (`commit`), makes the commit at the head and leaves. Not live, or
# nothing owed: nothing (the dev-sync step commits, as today).
quarantine_resume() {
  echo "the quarantine commit for $closing is still owed: into the landing queue for it"
  queue_join --fresh
  until queue_turn; do queue_join; done
  quarantine_commit "$branch at the landing queue's head" || true
  queue_leave
}

# journal_start STEP → the to-test body, then the journal's first record: STEP
# and everything a resume needs to finish without this shell.
journal_start() {
  render_to_test "${url:-}"
  closing=$(closing_items)
  journal_step "$1" "branch=$branch" "path=$path" "tip=${start_tip:-$(git -C "$main" rev-parse "$branch")}" "msg=$msg" \
    "topic=$topic" "number=${number:-}" "url=${url:-}" "wantToTest=$want_to_test" "toTest=$to_test_file" "toTestStem=$to_test_stem" \
    "toTestBody=$journal_body" "changed=$changed" "gateFlakes=$gate_flakes" "gateBase=$gate_base" \
    "gateRun=$gate_run" "pid=$$" "closing=$closing" "${@:2}"
}
# journal_step_left → the step the journal still names, for a phase past the merge that ended with no
# answer; with the record gone, the last one.
journal_step_left() {
  local k v out rc=0
  out=$(mktemp "${TMPDIR:-/tmp}/risa-land-journal.XXXXXX")
  journal fields > "$out" 2>/dev/null || rc=$?
  ((rc != 1)) || echo splits
  while IFS= read -r -d '' k && IFS= read -r -d '' v; do
    [[ $k != step ]] || echo "$v"
  done < "$out"
  rm -f "$out"
}
# finish_from STEP → the steps past the merge, from STEP on (landing/land-after.ts), then the
# end: exit 0, 5 when the flakes weren't all filed, 3 when the journal's record is left. A resume
# that owes the quarantine's commit takes its turn in the landing queue between two runs.
finish_from() {
  local backlog_config="" after=()
  backlog_config=$(
    # shellcheck source=backlog-config.sh
    source "$loops_lib_dir/backlog-config.sh"
    cd "$main" && backlog_config "$loops_lib_dir/.." || exit 2
    # Still marked as found from the current directory: the environment's own, unchanged.
    [[ -n ${RISA_CONFIG_FOUND:-} ]] || echo "${RISA_CONFIG:-}"
  ) || backlog_config=none
  after=(--branch "$branch" --main "$main" --loops "$loops" --trunk "$trunk" --worktree "$name" --skeptic-dir "$skeptic_dir"
    --land-pid "$$" "--local-only=$local_only" "--backlog-config=$backlog_config" ${resume:+--resume})
  finishing=1
  run_phase "$land_here/land-after-acts.ts" --from "$1" "${after[@]}"
  if [[ $phase_outcome == go && ${phase_queue:-} == quarantine ]]; then
    quarantine_resume
    run_phase "$land_here/land-after-acts.ts" --from dev-sync --queued "${after[@]}"
  fi
  finishing=""
  journal_at=${phase_step:-$(journal_step_left)}
  phase_refused
  exit "${phase_exit_code:-1}"
}
# resume_push → a resumed local landing's push of the trunk, when origin's trunk
# doesn't hold the local one's tip (or can't be fetched).
resume_push() {
  if git -C "$main" fetch --quiet origin "$trunk" 2>/dev/null &&
    git -C "$main" merge-base --is-ancestor "refs/heads/$trunk" "refs/remotes/origin/$trunk" 2>/dev/null; then
    return 0
  fi
  push_local_landing
}
# resume_landing → --resume: the journal's record and what git and GitHub say
# now (landing/land-journal.ts decide), then finish, undo, done or ask (exit 3).
resume_landing() {
  local k v step="" pid="" gd mh="" devhas=0 originhas="" prs="" running=0 action from abort why gh_r
  local has_rc=0
  journal_has || has_rc=$?
  if ((has_rc == 1)); then
    echo "no cut-off landing of $branch: there's no landing journal, so nothing to finish or undo"
    exit 0
  fi
  ((has_rc == 0)) || { echo "ask: nothing changed: ask the user" >&2; exit 3; }
  # Only a resume that finds a journal rescued something (RISA-1821).
  land_signal rescue land-resume --evidence "land --resume $branch"
  while IFS= read -r -d '' k && IFS= read -r -d '' v; do
    case $k in
      step) step=$v ;; path) path=$v ;; tip) tip=$v ;; msg) msg=$v ;; number) number=$v ;; url) url=$v ;;
      wantToTest) want_to_test=$v ;; toTest) to_test_file=$v ;; toTestBody) journal_body=$v ;;
      toTestStem) to_test_stem=$v ;; toTestName) to_test_name=$v ;;
      changed) changed=$v ;; gateFlakes) gate_flakes=$v ;; gateBase) gate_base=$v ;; gateRun) gate_run=$v ;;
      pid) pid=$v ;; noticed) noticed=$v ;; splitsFiled) split_filed=$v ;; closing) closing=$v ;; quarantined) quarantined=$v ;;
    esac
  done < <(journal fields)
  if [[ -z $step ]]; then
    echo "ask: the landing journal of $branch can't be read; nothing changed: ask the user" >&2
    exit 3
  fi
  echo "the landing of $branch was cut off at its $step step (the ${path:-unknown} path, tip ${tip:0:7})"
  gd=$(git -C "$main" rev-parse --absolute-git-dir)
  [[ ! -e $gd/MERGE_HEAD ]] || mh=$(head -1 "$gd/MERGE_HEAD")
  [[ -z ${tip:-} ]] || ! git -C "$main" merge-base --is-ancestor "$tip" "refs/heads/$trunk" 2>/dev/null || devhas=1
  if [[ $path == pr ]]; then
    if [[ -n ${tip:-} ]] && git -C "$main" fetch --quiet origin "$trunk" 2>/dev/null; then
      originhas=0
      ! git -C "$main" merge-base --is-ancestor "$tip" "refs/remotes/origin/$trunk" 2>/dev/null || originhas=1
    fi
    prs=unknown
    if [[ -n ${number:-} ]] && gh_r=$(gh_repo 2>/dev/null); then
      prs=$(host_cli gh pr view "$number" -R "$gh_r" --json state -q .state 2>/dev/null | tr '[:upper:]' '[:lower:]') || prs=unknown
      [[ $prs == open || $prs == merged || $prs == closed ]] || prs=unknown
    fi
  fi
  [[ -z $pid || $pid == "$$" ]] || ! kill -0 "$pid" 2>/dev/null || running=1
  { read -r action; read -r from; read -r abort; read -r why; } < <(journal decide \
    --merge-head "$mh" --dev-has "$devhas" --origin-has "$originhas" --pr "$prs" --running "$running")
  [[ -n $action ]] || { echo "ask: the landing journal of $branch can't be read; nothing changed: ask the user" >&2; exit 3; }
  echo "$action: $why"
  case $action in
    done)
      journal_drop || exit 3
      echo "nothing left to do: the journal is gone"
      exit 0
      ;;
    undo)
      if [[ -n $abort ]]; then
        git -C "$main" merge --abort || { echo "couldn't abort the merge in $main; the journal stays: ask the user" >&2; exit 3; }
        echo "aborted the cut-off merge of ${tip:0:7} in $main"
      fi
      journal_drop || exit 3
      echo "undone: nothing of $branch landed. Land it again with \`${prd_cmd} land\`: every refusal and gate runs again."
      exit 0
      ;;
    finish)
      journal_step "$step" "pid=$$"
      landed=true
      # A local landing cut off between its merge and its push (RISA-1563): origin's
      # trunk lacks the local tip, so the push runs now (fast-forward only, safe to
      # repeat); refused twice, local_only and the publish line say so.
      [[ $path != local ]] || resume_push
      finish_from "$from"
      ;;
    *)
      echo "nothing changed and the landing journal of $branch stays: ask the user" >&2
      exit 3
      ;;
  esac
}
[[ -z $resume ]] || resume_landing

if [[ $path == local ]]; then
  code_gate
  queue_enter
  gate_to_commit
  skeptic_report
  [[ $branch != "$plan_prefix"* || -n ${plan_idle:-} ]] || precondition finish
  # The trunk's commit before the merge and the tip the journal records, in one read.
  { read -r trunk_before; read -r start_tip; } < <(git -C "$main" rev-parse HEAD "$branch" 2>/dev/null) || true
  [[ -n $trunk_before ]] || trunk_before=$(git -C "$main" rev-parse HEAD)
  journal_start merge
  hub_held
  git -C "$main" merge --no-ff -m "$msg" ${unsynced_line:+-m "$unsynced_line"} "$branch" || {
    refuse_cause=resume
    die "the merge of $branch stopped: \`${prd_cmd} land --resume $branch\` undoes it"
  }
  landed=true
  relink_types "$main" "$trunk_before"
  # The merge is in and not yet pushed: nothing about a list may stop the landing here.
  quarantine_drop amend || echo "warning: the quarantine's lines for $closing stay (ignored)" >&2
  kill_seam push
  push_local_landing
  queue_leave
  echo
  # The main checkout is on the trunk (checked before the merge): its pushed tip is HEAD's.
  echo "Landed $branch in $trunk as ${pushed_short:-$(git -C "$main" rev-parse --short HEAD)}: $msg"
  [[ -z $local_only ]] || echo "Landed in the local $trunk only: $local_only"
  [[ -z $queue_skipped ]] || echo "Landed without the landing queue: $queue_skipped"
  hot_line
  [[ -z $tierline ]] || echo "Landed at $tierline"
  [[ -z $synced_report ]] || echo "Landed after a sync by land: $synced_report"
  [[ -z $unsynced_report ]] || echo "$unsynced_report"
  [[ -z $rerun_report ]] || echo "Landed after one rerun for a flake: $rerun_report"
  finish_from mark
fi

# The PR path.
# pr_ready → the PR's checks and its code review on the branch's local tip (landing/pr-ready.ts), and
# the merge pinned to that tip; tip_sync asks again once it moves the tip. Its first answer
# opened or found the PR. What Codex said (pr_seen) and of which head goes in with the next call.
pr_ready() {
  local id args=("--codex-off=$codex_why")
  for id in $skeptics; do args+=(--skeptic "$id"); done
  ((land_syncs == 0)) || args+=(--synced)
  pr_phase ready --what "$what" --trunk "$trunk" --base "$drift_ref" "--docs=$docs_re" --skeptic-dir "$skeptic_dir" \
    "--subject=$msg" "--tier=$tier" "--why=$why" "--number=$number" "--repo=${_gh_repo:-}" "--row=$code_row" \
    "--row-why=$code_row_why" "--verdicts=$verdict_lines" "--before=$pr_seen" ${noreview:+--no-review} ${args[@]+"${args[@]}"}
  number=$phase_number url=$phase_url _gh_repo=$phase_repo pr_seen=$phase_state pr_head=$phase_head
  codex_off=$phase_codex_off head_pushed=${phase_head_pushed:-$head_pushed} verdict_lines+=$phase_verdicts
  merge=(pr merge "$number" -R "$_gh_repo" --merge --subject "$msg" --match-head-commit "$phase_tip" --delete-branch)
}
pr_ready
queue_enter
gate_to_commit
[[ -z $unsynced_line ]] || merge+=(--body "$unsynced_line")
skeptic_report
if [[ ${RISA_PR_THROWAWAY:-} == 1 ]]; then
  echo "RISA_PR_THROWAWAY: every refusal passed; stopping before the merge. It would push $trunk, then run:"
  [[ -z $unsynced_report ]] || echo "$unsynced_report"
  printf ' %q' gh "${merge[@]}"; echo
  exit 0
fi

journal_start push
hub_held
land_push_trunk
journal_step merge
hub_held
pr_phase merge --number "$number" --repo "$_gh_repo" "--url=$url" -- "${merge[@]}"
landed=true
quarantine_at_head
queue_leave
echo
echo "Landed $branch in $trunk through PR #$number ($url): $msg"
[[ -z $queue_skipped ]] || echo "Landed without the landing queue: $queue_skipped"
hot_line
[[ -z $tierline ]] || echo "Landed at $tierline"
[[ -z $synced_report ]] || echo "Landed after a sync by land: $synced_report"
[[ -z $unsynced_report ]] || echo "$unsynced_report"
[[ -z $rerun_report ]] || echo "Landed after one rerun for a flake: $rerun_report"
finish_from mark
