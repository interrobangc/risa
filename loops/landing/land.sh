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
# A plan/ landing finishes the plan (landing/plan-finish.ts): a row flagged draft needs the
# plan skeptic's go (or a send-back on a held row), a store topic's branch may change
# no plan file, and the row then loses draft. A store topic with no plan/ branch (its
# planner's detached checkout) is finished in the store, with nothing to merge.
# It refuses unless the branch already contains dev's work (`sync`;
# backlog-only commits on dev don't count) and, for a prd/ or hotfix/ branch,
# a CI verdict for its tier (ci/ci.mjs gate, gate.mjs).
# Between the two, the cross-repo gates (landing/cross-gate.ts): the tool's own prd/
# branch of a plan with sides (landing/cross.ts) refuses until each side's topic branch
# is clean and synced with its trunk (a side not started yet only holds the home's
# last landing, and an earlier one prints that it waits); a side's branch
# (one with a marker) until the home landed and its risaVersion names an installed
# release whose tag carries that landing. --force keeps them; --force --by-user
# skips them, and the report and the to-test file say so.
# Then the landing check (landing/land-fence.ts): with `claims` on the hub, a prd/ branch
# refuses while another machine's running claim holds its topic, or while the hub
# can't be asked; --force --by-user skips it as it skips the cross-repo gates. It
# runs again after the CI gate, before the landing's journal starts.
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
# The land sync (land_sync; landing-ci-only): CI, not the machine, tests a synced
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
# lock), then the drift check and land_sync, which run with the refusals when the
# queue isn't live, then the gate. A lost lock: at each watcher
# tick while the gate runs (`place`), and at `commit`, which asks the queue for the
# merge just before the journal starts, a landing no longer the head stops the gate,
# cancels the tip's run (ci cancel) and goes back to `enter`: passed by a hot entry, it
# waits second; gone (its lease lapsed), it joins at the back with a new `hold`; then
# the head's sync and the gate again. A re-entry is never hot: the hot lane is the
# first admission's alone, so a hot landing that lost the head rejoins as an ordinary
# entry (RISA-1583). With the watcher off, `commit` alone catches it;
# refused QUEUE_LOSS_MAX (3) times, the landing refuses, nothing landed. The hot lane:
# --hot, with --by-user or --by-coordinator (whose word it is; the report names them),
# joins ahead of every entry but a head that has begun its merge, and the head it
# passes yields and stays second. It leaves the queue as soon as its merge
# has succeeded, before the steps after it, and the exit trap leaves on every other
# path out. A merge that conflicts at the head keeps its place first (`keep`, queue_keep;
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
# The tooling gate (tooling_gate; RISA-1585): with the queue live, a tier-none landing
# whose changed files (against the synced trunk) check-plan's quick mode calls tooling
# runs the project's tooling tests (commands.toolingTests, else its check) at the head,
# in the branch's worktree on its tip, in a check lease: green lands (its check line
# says so), red refuses as a red CI verdict does (exit 5, the command's last lines on
# stderr), each run a land-tooling run-log line. Docs only, or not live: nothing runs.
# A tip lacking the trunk is synced first (land_sync's tooling mode, RISA-2813), so
# the tests run on the landing's merge. A passing check recorded on the same tip, which
# holds the trunk, is read instead of rerun (RISA-1980).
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
# wave does, or --by-user (credits_gate, RISA-2329). The to-test file and land's output carry the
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
# The PR's merge (merge_pr) is tried again on a transient GitHub error (lib.sh,
# gh_transient: an HTTP 5xx, GraphQL's "Something went wrong", a timeout), 3 tries
# in all, RISA_LAND_MERGE_SLEEP seconds apart (2, then 4; the tests' 0); after each
# such error it first reads the PR, and a PR GitHub merged despite its error is
# landed, never merged twice (RISA-2103). Any other error stops at once.
# A topic wave (a prd/ branch whose registry row isn't `standing`, or is and has `builder`
# too: a fix topic one builder builds (RISA-4689); its diff not
# Markdown only; no registry or no row counts as a topic) lands on its code review,
# beside Codex's verdict (code_gate; landing/land-skeptic.ts code): a `go` or `override` recorded
# for its tip, or a go on an older tip with only trunk merges and docs commits since. A
# diff of only Markdown and ci/test-times.json passes it with no record (RISA-4203).
# It is checked before the queue and again in skeptic_report, the pre-merge point
# every path reaches; --by-user passes it, noted in the report; a refusal (cause
# code-review) names the review to run. Its PR head, when it isn't the local tip,
# is pushed (never forced) as under --no-review. A row that can't be read: the
# branch lands on a code go for its tip or a clean Codex verdict, and says which.
# Which PR types wait for Codex's clean verdict is `codexReview`'s (codex-type.sh,
# codex_asked; every type by default, RISA-4567). A topic wave whose type is off, or whose
# Codex is out of credits or has no environment, lands on its code review alone, with no
# --no-review. A `standing` row's branch (with no `builder`) and a hotfix/ branch fall back to that code
# review when their type is off, or under --no-review when Codex is out of credits
# (credits_gate).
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
# shellcheck source=codex-type.sh
source "$(dirname "$0")/codex-type.sh"
use_node || true

what="" msg="" force="" path="" noreview="" tier="" why="" fixes=""
proposal="" proposal_why="" tierline="" gate_base="" gate_run="" gate_flakes="" gate_kind="" to_test_file="" to_test_stem="" to_test_name=""
unsynced="" unsynced_tc="" unsynced_line="" unsynced_report="" cross_skipped="" fence_skipped=""
resync_why="" land_syncs=0 synced_report="" gate_reruns=0 gate_rerun="" rerun_report="" land_here=$(cd "$(dirname "$0")" && pwd)
skeptics="" byuser="" skeptic_tip="" verdict_lines="" stale_pushed="" resume="" journal_at="" noticed="" split_filed="" head_pushed="" closing="" codex_off=""
queue_list="" queue_live="" queue_id="" queue_holder="" queue_held="" queue_left="" queue_skipped="" local_only=""
sync_reread="" verdict_before="" hot="" bycoord="" hot_by="" queue_back="" queue_losses=0 QUEUE_LOSS_MAX=3 queue_joined="" quarantined=""
queue_cli=$land_here/land-queue-cli.ts
# queue_keep → at the landing queue's head, a merge that conflicts refuses the landing,
# which leaves the queue; first its place is kept (landing/land-queue-cli.ts keep, RISA-2274):
# the next land of the branch within the bound joins ahead of the entries that queued
# after it first did (behind the head then; the next entry lands meanwhile). Sets
# queue_kept to the refusal's clause naming it and until when; outside the queue, or
# a keep that fails, nothing. The refusal also names the trunk commits that touched the
# conflicted files, a hotfix marked (sync_clash, RISA-1975): a hotfix waiting ahead in the
# queue is a clash no check at entry sees.
queue_kept=""
queue_keep() {
  [[ -n $queue_id && -z $queue_left && -z $queue_kept ]] || return 0
  queue_kept=$(node "$queue_cli" keep --id "$queue_id" --file "$queue_keep_file" 2> /dev/null) || queue_kept=""
}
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
landed=false refuse_cause="" refuse_why=""
die() {
  refuse_why=${refuse_why:-$*}
  echo "$*" >&2
  exit 1
}
land_log_end() {
  local rc=$?
  trap - EXIT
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
# A kept place in the landing queue (queue_keep; RISA-2274), beside the journal.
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
start_out=$(node "$land_here/land-start.ts" --main "$main" --branch "$branch" --path "$path" \
  --log "${RISA_RUN_LOG:-$loops/.run-log.jsonl}" ${resume:+--resume} </dev/null 2>/dev/null) ||
  { echo "land: couldn't read the skeptic folder (skeptic-dir.ts)" >&2; exit 2; }
{ IFS= read -r skeptic_dir; IFS= read -r queue_live; start_lines=$(cat); } <<< "$start_out" || true
unset start_out
trap land_log_end EXIT
[[ -z $start_lines ]] || printf '%s\n' "$start_lines"
# land_signal ARGS… → landing/land-retry.ts on this run log (a signal: it never fails or stops
# a landing). rescue land-resume: a third --resume in 7 days reports.
land_signal() {
  RISA_RUN_LOG=${RISA_RUN_LOG:-$loops/.run-log.jsonl} node "$land_here/land-retry.ts" "$@" </dev/null 2>/dev/null || true
}
# read_queue_live → whether the landing queue is live (landing/land-line.ts queueLive;
# no queue call), in queue_live. A resume reads it only for a quarantine commit still
# owed (finish_from's dev-sync), and makes no other queue call.
read_queue_live() {
  if node --input-type=module -e 'const { queueLive } = await import(process.argv[1]); process.exit(queueLive() ? 0 : 1)' \
    "$land_here/land-line.ts" 2>/dev/null; then
    queue_live=1
  fi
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
    git -C "$main" show "$2:plans/$topic-$1.md" 2>/dev/null
  fi
}

# plan_finish [ARG…] → landing/plan-finish.ts for this topic (a plan/ landing: the skeptic's
# verdict on a draft row, a store topic's plans leak; then the row loses draft; with
# --check it only judges), on the backlog's config as backlog_run reads it. Refuses
# (dies, cause skeptic) with its reason; its exit 3 (CARD_EXIT) is the card gate's
# refusal, cause card.
plan_finish() {
  local out rc=0
  out=$(
    # shellcheck source=backlog-config.sh
    source "$loops_lib_dir/backlog-config.sh"
    backlog_config "$loops_lib_dir/.." || exit 2
    cd "$main" && node "$land_here/plan-finish.ts" "$topic" --repo "$main" --trunk "$drift_ref" \
      --skeptic-dir "$skeptic_dir" "$@" 2>&1
  ) || rc=$?
  ((rc == 0)) || {
    refuse_cause=skeptic
    ((rc != 3)) || refuse_cause=card
    die "${out:-landing/plan-finish.ts failed (exit $rc)}"
  }
  plan_out=$out
  [[ -z $out ]] || echo "$out"
}

# land_sync WHY → instead of the drift refusal, merge the trunk into the branch in
# its worktree (`sync --force`) and let CI test the synced tip: no local check runs
# on it. Only where a CI gate will run (a prd/ or hotfix/ branch, no --force, a tier
# above none, or tier none on a Markdown-only diff: no run to invalidate), from a clean worktree at the branch's tip, at most LAND_SYNC_MAX times
# a landing; else, or on a merge that stops, the drift refusal. The tooling gate's
# call (tooling_sync=1, RISA-2813) syncs at tier none too, for the tooling tests to run
# on the synced tip; its other guards stand. On the PR path the
# branch goes to origin (never forced), and a
# landing past its PR check reads the PR again (pr_ready). A landing past its code
# gate reads it again on the synced tip (code_gate), so a go that won't carry there
# refuses, naming the round to run, before the gate requests a CI run, never after a
# green one (RISA-2707, RISA-2711).
LAND_SYNC_MAX=${RISA_LAND_SYNC_MAX:-3}
# land_again → how a sync-and-retry hint ends: on the PR path the synced tip must
# reach the PR and get its review first, or the next land refuses on a stale PR
# head (RISA-1600). On a topic wave (code_gated) land pushes the synced tip itself, asks
# Codex about it, and its code gate names any review the tip needs (RISA-3211).
land_again() {
  if [[ $path == pr ]] && code_gated && [[ $code_row != unread ]]; then
    echo "then land again: it pushes the synced tip itself, and its code gate names any review the synced tip needs"
  elif [[ $path == pr ]]; then
    echo "then \`${prd_cmd} pr $what\` to push the synced tip, \`${prd_cmd} review $what --wait\` for the new head, and land again"
  else
    echo "then land again"
  fi
}
# brake_refusal → the drift refusal on a live dev brake whose fix isn't on the trunk
# (unsynced_dev_brake), on every path a drift takes: the unsynced go, a sync and a
# conflict alike (RISA-2777); a fixed one passes, for the sync it makes (RISA-2757).
# Read once per trunk tip (brake_seen): judge_unsynced reads it on the go path
# once a conflict hasn't refused, and land_sync before any sync, the gate's
# watcher's too. --force (the user's word) and --fixes (a fix of the brake) skip
# it, as before.
brake_seen=""
brake_refusal() {
  local sha
  [[ -z $force && -z $fixes ]] || return 0
  sha=$(git -C "$main" rev-parse "$drift_ref")
  if [[ $sha != "$brake_seen" ]]; then
    unsynced_dev_brake "$sha"
    brake_seen=$sha
  fi
  [[ -n $dev_brake && -z $dev_brake_fixed ]] || return 0
  refuse_cause=brake
  drift_refusal "$dev_brake"
}
# sync_clash → after land's sync stops on a conflict in $dir: the trunk commits the
# branch lacks that touch the conflicted files, as landed (first parent: a merge counts
# against the trunk before it, which a pathspec log can drop), at most 3, each
# "<hash> <subject>", " (hotfix)" after one whose subject names a merged $hotfix_prefix
# branch or whose merged tip a $hotfix_prefix ref points at; not by a `fix(` subject,
# which every fix topic's landing carries (RISA-1975). No files, or a log that fails or finds none: nothing.
sync_clash() {
  local files=$'\n' f line sha="" subject="" hit="" log out="" n=0
  while IFS= read -r f; do [[ -z $f ]] || files+="$f"$'\n'; done < <(git -C "$dir" diff --name-only --diff-filter=U 2> /dev/null)
  [[ $files != $'\n' ]] || return 0
  log=$(git -C "$main" log --first-parent --diff-merges=first-parent --name-only --format=$'\x01%h %s' \
    "$branch..$drift_ref" 2> /dev/null) || return 0
  while IFS= read -r line; do
    if [[ $line == $'\x01'* ]]; then
      line=${line#$'\x01'} sha=${line%% *} subject=${line#* } hit=""
    elif [[ -n $line && -n $sha && -z $hit && $files == *$'\n'"$line"$'\n'* ]]; then
      hit=1
      out+="${out:+, }$sha $subject"
      if [[ $subject == *"'$hotfix_prefix"* || $subject == *"/$hotfix_prefix"* ]] ||
        git -C "$main" for-each-ref --points-at "$sha^2" --format='%(refname:lstrip=2)' refs/heads refs/remotes 2> /dev/null |
        grep -q -e "^$hotfix_prefix" -e "^[^/]*/$hotfix_prefix"; then
        out+=" (hotfix)"
      fi
      n=$((n + 1))
      ((n < 3)) || break
    fi
  done <<< "$log"
  echo "$out"
}
land_sync() {
  local why=$1 out clash tested="CI tests the synced tip" md=""
  [[ -z ${tooling_sync:-} ]] || tested="the tooling tests run on the synced tip"
  brake_refusal
  resync_why=""
  # A Markdown-only diff at tier none has no run a sync would invalidate: land syncs
  # it too (a clean merge; a conflict still refuses), and nothing tests it (RISA-4245).
  [[ $tier != none || -n ${tooling_sync:-} ]] || ! docs_only "$drift_ref" "$branch" || {
    md=1 tested="its diff is Markdown only, so no check runs on it"
  }
  [[ ($branch == "$prd_prefix"* || $branch == "$hotfix_prefix"*) && -z $force && -n $tier &&
    ($tier != none || -n ${tooling_sync:-} || -n $md) ]] ||
    drift_refusal "$why"
  ((land_syncs < LAND_SYNC_MAX)) || drift_refusal "$why; land synced it $land_syncs times already"
  [[ -d $dir ]] || drift_refusal "$why"
  [[ $(git -C "$dir" rev-parse HEAD) == $(git -C "$main" rev-parse "$branch") ]] || drift_refusal "$why; $dir isn't at $branch's tip"
  [[ -z $(git -C "$dir" status --porcelain) ]] || drift_refusal "$why; uncommitted changes in $dir"
  echo "$drift_ref moved ($why): land syncs $branch, and $tested"
  # The launcher (bin/risa) runs the sync: it finds Node 24, and --no-pin keeps this release.
  out=$(cd "$dir" && "$(cd "$land_here/../.." && pwd)/bin/risa" --no-pin sync --force 2>&1) || {
    printf '%s\n' "$out" >&2
    refuse_cause=drift
    queue_keep
    clash=$(sync_clash) || clash=""
    die "$drift_ref has moved since $branch last synced ($why), and land's sync stopped: finish the merge in $dir (or \`${prd_cmd} sync --force\` there)${clash:+; the clash: $clash}, $(land_again)${queue_kept:+; $queue_kept}"
  }
  land_syncs=$((land_syncs + 1))
  unsynced="" unsynced_tc="" unsynced_line="" unsynced_report=""
  synced_report="land synced \`$trunk\` into the branch ($land_syncs time$( ((land_syncs == 1)) || echo s), last: $why): no local check ran on the synced tip, only CI's $tier tier"
  [[ -z ${tooling_sync:-} ]] ||
    synced_report="land synced \`$trunk\` into the branch ($land_syncs time$( ((land_syncs == 1)) || echo s), last: $why): the tooling tests ran on the synced tip"
  [[ -z $md ]] ||
    synced_report="land synced \`$trunk\` into the branch ($land_syncs time$( ((land_syncs == 1)) || echo s), last: $why): its diff is Markdown only, so no check ran on the synced tip"
  echo "synced: $(git -C "$main" rev-parse --short "$branch")"
  if [[ $path == pr ]]; then
    # A dropped connection is tried again; a rejection stops at once, naming git's reason (RISA-3822).
    git_push_retry -C "$main" push --quiet origin "refs/heads/$branch:refs/heads/$branch" || {
      refuse_cause=stale-head
      die "land synced $branch but couldn't push it: $push_err (never forced: if origin's copy has moved, find out why first); nothing landed"
    }
  fi
  [[ -z ${pr_read:-} ]] || { sync_reread=1; pr_ready; sync_reread=""; }
  [[ -z ${code_gate_read:-} ]] || code_gate
}

# land_fence [wait] → the landing check (landing/land-fence.ts): its refusal, unless --force
# --by-user skips it (echoed, and kept in fence_skipped for the landing report). Run
# with the other refusals and again after the gate, never after a journal_start: a
# refusal there would leave a cut-off landing, and a skip would miss the report (but for
# hub_held, whose refusal drops the journal). With `wait` (after the gate) it waits for a
# hub that doesn't answer, unless its refusal would be skipped anyway.
land_fence() {
  local rc=0 line skip wait=${1:-}
  [[ -z $force || -z $byuser ]] || wait=""
  # It passes any other branch with no hub call (plan/ and hotfix/ are never claimed):
  # no process for it (RISA-3465).
  [[ $branch == "$prd_prefix"* ]] || return 0
  # Its retries' lines (a hub that doesn't answer yet) go to stderr as they come.
  line=$(node "$land_here/land-fence.ts" check --branch "$branch" --main "$main" ${wait:+--wait}) || rc=$?
  ((rc)) || return 0
  if [[ -z $force || -z $byuser ]]; then
    refuse_cause=fence
    die "${line:-the landing check (landing/land-fence.ts) failed (exit $rc)}"
  fi
  skip="the landing check was skipped (--force --by-user): ${line:-exit $rc}"
  [[ $skip != "$fence_skipped" ]] || return 0
  fence_skipped=$skip
  echo "$fence_skipped"
}
# land_migrations → the migration clash check (landing/land-migrations.ts) against the trunk
# as the landing sees it (drift_ref), in the project's paths.migrations (else its
# default): a migration the branch adds must number above every one there. A clash
# refuses with its lines and the next free number; --force never skips it. Run beside
# the last land_fence, so the queue's go comes after it. A branch that adds no file
# under the folder can't clash: no process for it (RISA-3465; the folder's default is
# land-migrations.ts's DEFAULT_MIGRATIONS).
land_migrations() {
  local rc=0 out dir
  dir=$(config_get paths.migrations 2>/dev/null || true)
  out=$(git -C "$main" diff --diff-filter=A --name-only "$drift_ref...$branch" -- "$(m=${dir:-db/migrations} && echo "${m%/}")/" 2>/dev/null) || out=x
  [[ -n $out ]] || return 0
  out=$(node "$land_here/land-migrations.ts" "$main" "$drift_ref" "$branch" ${dir:+"$dir"} 2>&1) || rc=$?
  ((rc)) || return 0
  refuse_cause=precondition
  die "${out:-the migration check (landing/land-migrations.ts) failed (exit $rc)}"
}
# taken_why → why land syncs over merge_taken's files: a sync settles each (CI
# lists the branch only took; CHANGELOG.md's Unreleased lines).
taken_why() {
  local f lists="" why=""
  for f in $merge_taken; do
    [[ $f == CHANGELOG.md ]] || lists+="${lists:+ }$f"
  done
  [[ -z $lists ]] || why="$drift_ref changed CI lists $branch took from it ($lists)"
  [[ " $merge_taken " != *" CHANGELOG.md "* ]] ||
    why+="${why:+; }the merge with $drift_ref conflicts only in CHANGELOG.md's Unreleased lines, which the sync settles"
  echo "$why"
}
# merge_conflicts → whether merging the trunk (drift_ref) into the branch stops on
# a conflict (git merge-tree: no worktree touched). Dev-brought's verdict can go
# ahead over one (Markdown both sides changed isn't shared; a file on one side and
# a directory on the other shares no path), and the unsynced typecheck's merge
# then refused only after the CI gate (RISA-1588). A merge-tree that can't run
# says nothing: the typecheck's merge still judges it. A conflict on a CI list the
# branch only took is none, as for sync and pr (merge_conflicts_outside, RISA-1628),
# but the typecheck's merge and the landing's would still stop on it: it sets
# merge_taken, and callers sync first (sync takes the trunk's copy). So with a
# CHANGELOG.md conflict only in Unreleased lines, which sync's rebuild settles
# (landing/sync-changelog.ts, RISA-1765): it joins merge_taken, and land syncs over it.
merge_conflicts() {
  merge_conflicts_outside "$drift_ref" "$branch" changelog
}
# taken_lists_moved → the CI lists the trunk (drift_ref) changed again since the
# branch last merged it, where the branch holds an older copy it took
# (trunk_lists, trunk_list_taken; space-separated). trunk_drift leaves CI lists
# out, but the landing's merge stops on these (both sides changed them from the
# merge base), so they are drift a sync fixes (RISA-1631). A list only the trunk
# changed isn't named: the merge brings it in.
taken_lists_moved() {
  local base f out=""
  base=$(git -C "$main" merge-base "$branch" "$drift_ref") || return 0
  for f in $(trunk_lists "$branch" "$drift_ref"); do
    git -C "$main" diff --quiet "$base" "$branch" -- "$f" || out+="${out:+ }$f"
  done
  echo "$out"
}
# judge_drift → judge_unsynced when the trunk drifted (trunk_drift); with no
# drift but a CI list the branch took and the trunk changed again
# (taken_lists_moved), resync_why: only a sync lands it.
# A trunk and tip it judged clean already (drift_clean: both shas) aren't judged again:
# the same two commits get the same answer (RISA-3465).
drift_clean=""
# REFS, when given, is that read (`<trunk sha> <tip sha>`) made just before; drift_refs
# keeps the last read.
drift_refs=""
judge_drift() {
  local taken refs=${1:-}
  [[ -n $refs ]] || refs=$(git -C "$main" rev-parse "$drift_ref" "$branch" 2>/dev/null | paste -sd ' ' -) || refs=""
  drift_refs=$refs
  [[ -z $refs || $refs != "$drift_clean" ]] || return 0
  if [[ -n $(trunk_drift "$branch" "$drift_ref") ]]; then
    judge_unsynced
    return 0
  fi
  taken=$(taken_lists_moved)
  [[ -z $taken ]] || resync_why="$drift_ref changed CI lists $branch took from it ($taken)"
  [[ -n $taken ]] || drift_clean=$refs
}
# code_gated → succeeds for a topic wave: a prd/ branch whose row isn't standing, or is a
# builder's (RISA-4689), and whose diff against the trunk isn't Markdown only.
code_gated() {
  [[ $branch == "$prd_prefix"* ]] || return 1
  code_row_read
  [[ $code_row != standing ]] || return 1
  ! docs_only "$drift_ref" "$branch"
}
# A resume skips every refusal: what it may do is the journal's (resume_landing).
if [[ -z $resume ]]; then
  has_rc=0
  journal_has || has_rc=$?
  ((has_rc != 3)) || { refuse_cause=fence; die "land: $branch's landing journal can't be read: nothing landed"; }
  ((has_rc != 0)) || {
    refuse_cause=resume
    die "a landing of $branch was cut off midway (its landing journal holds it): \`${prd_cmd} land --resume $branch\` finishes or undoes it first"
  }
  # A store topic's planner works in a checkout detached at the trunk: with no plan
  # branch, land finishes the plan in the store (its pulled copy saved) and stops.
  # The main checkout's git dir and the ref its HEAD is on, read with the branch in one
  # call (RISA-3465); a call that fails reads the branch alone first, as before.
  pre=$(git -C "$main" rev-parse --absolute-git-dir --symbolic-full-name HEAD "$branch" 2>/dev/null) || pre=""
  if [[ -z $pre ]] && ! git -C "$main" rev-parse --verify --quiet "$branch" >/dev/null; then
    [[ -n $planning && $branch == "$plan_prefix"* ]] || { refuse_cause=precondition; die "no branch $branch"; }
    if [[ -d $dir ]]; then
      saved=$(cd "$main" && backlog_run plans status "$topic" --dir "$dir" 2>/dev/null) || true
      [[ $saved != unsaved:* ]] || {
        refuse_cause=precondition
        die "$topic's pulled plan in $dir has unsaved edits (${saved#unsaved: }): run \`$backlog_cmd plans save $topic\` in $dir first, then land"
      }
    fi
    plan_finish
    echo "$topic: plan finished in the store"
    exit 0
  fi
  [[ -n $pre ]] || pre=$(git -C "$main" rev-parse --absolute-git-dir --symbolic-full-name HEAD 2>/dev/null) || pre=""
  { read -r main_git_dir; read -r main_head; } <<< "$pre" || true
  [[ $main_head == "refs/heads/$trunk" ]] || { refuse_cause=precondition; die "the main checkout isn't on $trunk"; }
  [[ ! -e $main_git_dir/MERGE_HEAD ]] || {
    refuse_cause=precondition
    die "the main checkout is in the middle of a merge"
  }
  # A store topic's pulled copy (plans status in its worktree): unsaved edits refuse,
  # so mark_topic_done never judges a stale store plan; a plan branch whose plan is
  # saved and that has nothing committed has nothing left to land.
  if [[ -n $planning && ($branch == "$plan_prefix"* || $branch == "$prd_prefix"*) && -d $dir ]]; then
    saved=$(cd "$main" && backlog_run plans status "$topic" --dir "$dir" 2>/dev/null) || true
    case $saved in
      unsaved:*) refuse_cause=precondition; die "$topic's pulled plan in $dir has unsaved edits (${saved#unsaved: }): run \`$backlog_cmd plans save $topic\` in $dir first, then land" ;;
      saved)
        if [[ $branch == "$plan_prefix"* ]] && (($(git -C "$main" rev-list --count "$drift_ref..$branch") == 0)); then
          plan_finish --branch "$branch"
          echo "Landed already: $topic's plan is in the store, and $branch has nothing more to land"
          exit 0
        fi
        ;;
    esac
  fi
  (($(git -C "$main" rev-list --count "$drift_ref..$branch") > 0)) || {
    refuse_cause=precondition
    die "nothing to land: $branch has no commits that $drift_ref lacks"
  }
  # A plan's finish refuses early; it clears the row's draft just before the merge. A
  # check that finds nothing to change (plan-finish.ts's IDLE_LINE) needs no finish.
  plan_idle="" plan_out=""
  if [[ $branch == "$plan_prefix"* ]]; then
    # Not in a subshell: a refusal keeps its cause (plan_out holds what it printed).
    plan_finish --branch "$branch" --check > /dev/null
    [[ ${plan_out##*$'\n'} != "finish: nothing to change" ]] || plan_idle=1
  fi
  # The project's doc budget (the config's docBudget hook; none set: no budget).
  # Exit 1 is a breach; any other failure is a hook that didn't run. (A mistyped
  # hooks key never skips it: lib.sh refuses a config that doesn't load.) First of
  # the refusals that read the branch, so none waits on or asks CI (RISA-1588).
  # On an unsynced tip it reads the merge with the trunk (lib.sh's budget_merge), not the tip:
  # each side within a budget can still merge over it (RISA-1838).
  if config_get hooks.docBudget >/dev/null 2>&1; then
    budget_rc=0 budget_head=$branch budget_base=$trunk
    if ! git -C "$main" merge-base --is-ancestor "$drift_ref" "$branch" && budget_head=$(budget_merge); then
      budget_base=$drift_ref
    else
      budget_head=$branch
    fi
    run_hook docBudget land "$budget_base" --head "$budget_head" --repo "$main" || budget_rc=$?
    ((budget_rc != 1)) || [[ $budget_head == "$branch" ]] || {
      refuse_cause=docs-budget
      die "the merge of $branch with $drift_ref (${budget_head:0:8}, built only to measure) grows a doc that is over its budget: sync and trim it, then land"
    }
    ((budget_rc != 1)) || { refuse_cause=docs-budget; die "$branch grows a doc that is over its budget: trim it, then land"; }
    ((budget_rc == 0)) || {
      refuse_cause=docs-budget
      die "the doc budget (the config's docBudget hook) failed to run (exit $budget_rc): fix it, then land"
    }
  fi
  # skeptic_stderr FILE → the line of land-skeptic.ts's stderr that names a crash (its
  # first Error line, else its first line), for a crash's refusal; removes FILE.
  skeptic_stderr() {
    { grep -m1 -E 'Error' "$1" || head -n1 "$1"; } 2>/dev/null || true
    rm -f "$1"
  }
  # skeptic_pass FILE → land-skeptic.ts's stderr on a go or a no-go (exit 0 or 1), passed
  # through to land's own (a warning such as codex-review's unloaded config names the
  # cause of a no-go); removes FILE.
  skeptic_pass() {
    cat "$1" >&2 2>/dev/null || true
    rm -f "$1"
  }
  # authorize ACTION TIP [WHY] → the skeptic's go or the user's word for --ACTION, noted
  # for the report; anything else refuses, naming both ways (and WHY, when given).
  authorize() {
    local action=$1 tip=$2 because="${3:+; $3}" id out args=()
    if [[ -n $byuser ]]; then
      verdict_lines+="- \`--$action\`: on the user's word (--by-user)"$'\n'
      echo "--$action: on the user's word (--by-user)"
      return 0
    fi
    [[ -n $skeptics ]] || {
      refuse_cause=skeptic
      die "--$action needs a skeptic's go (--skeptic <id>: \`${prd_cmd} prompt skeptic land --evidence <file>\`, then \`${prd_cmd} skeptic record --kind land --action $action --tip $tip …\`) or the user's word (--by-user)$because"
    }
    for id in $skeptics; do args+=(--id "$id"); done
    # A no-review go carries over a sync (land-skeptic.ts landCarriedGo; RISA-2534).
    [[ $action != no-review ]] || args+=(--trunk "$drift_ref" --repo "$main" --docs "$docs_re")
    local rc=0 err
    err=$(mktemp "${TMPDIR:-/tmp}/risa-land-skeptic.XXXXXX")
    out=$(node "$(dirname "$0")/land-skeptic.ts" check --dir "$skeptic_dir" --topic "$topic" --tip "$tip" --action "$action" "${args[@]}" 2> "$err") || rc=$?
    # A no-go is exit 1; exit 2 or more is a crash, never read as a refusal (RISA-2804).
    if ((rc < 2)); then skeptic_pass "$err"; else err=$(skeptic_stderr "$err"); fi
    ((rc < 2)) || {
      refuse_cause=skeptic
      die "--$action: the skeptic's go couldn't be read (landing/land-skeptic.ts check crashed, exit $rc: ${out:-no output}${err:+; stderr: $err}); not a refusal: rerun once it reads"
    }
    ((rc == 0)) || {
      refuse_cause=skeptic
      die "--$action refused: $out$because"
    }
    verdict_lines+="- \`--$action\`: skeptic $out"$'\n'
    echo "--$action: skeptic $out"
  }
  # force_brake → why a skeptic's go can't force this landing: a known dev brake
  # (unsynced_dev_brake: dev's tip or origin's newer one), or a brake verdict on
  # the branch's tip; else `unread<TAB>why` when either state couldn't be read
  # (fail closed: an unread state isn't no brake). Empty when it's all read clean.
  force_brake() {
    local sha out rc=0
    unsynced_dev_brake "$(git -C "$main" rev-parse "$drift_ref")"
    if [[ -n $dev_brake ]]; then echo "$dev_brake"; return 0; fi
    sha=$(git -C "$main" rev-parse "$branch")
    out=$(cd "$main" && node "$ci_bin" "$sha" 2>/dev/null) || rc=$?
    if ((rc == 1)) && grep -q "^verdict: brake · [^ ]* · ${sha:0:8} · " <<< "$out"; then
      echo "CI reads a brake on $branch's tip ${sha:0:8}"
    elif [[ -n $dev_brake_unread ]]; then
      printf 'unread\t%s\n' "$dev_brake_unread"
    fi
    return 0
  }
  if [[ -n $force ]]; then
    skeptic_tip=$(git -C "$main" rev-parse "$branch")
    authorize force "$skeptic_tip"
    if [[ -z $byuser ]]; then
      brake=$(force_brake)
      [[ $brake != unread$'\t'* ]] || refuse_cause=brake
      [[ $brake != unread$'\t'* ]] ||
        die "a skeptic's go needs dev's brake state, and it couldn't be read (${brake#unread$'\t'}): retry once it reads, or --force --by-user, on the user's word"
      [[ -z $brake ]] || refuse_cause=brake
      [[ -z $brake ]] || die "a skeptic's go doesn't cover a brake ($brake): --force --by-user, on the user's word"
    fi
  fi
  # drift_refusal [WHY] → today's refusal, with why it couldn't land unsynced.
  # With the branch's worktree gone (RISA-1200), it names what to run from the main
  # checkout instead of a command in the missing folder: a prd/ branch with only
  # Markdown past its last landing, `rm`, which lands a docs tail from the branch
  # with no worktree (RISA-1205); else the command that puts the worktree back.
  drift_refusal() {
    local back tail_kind="" line
    if [[ -d $dir ]]; then
      line="$drift_ref has moved since $branch last synced${1:+ ($1)}: run \`${prd_cmd} sync --force\` in $dir, $(land_again): the CI gate tests the synced tip"
    else
      case $branch in
        "$plan_prefix"*) back="${prd_cmd} plan $topic" ;;
        "$hotfix_prefix"*) back="${prd_cmd} hotfix $topic" ;;
        *)
          back="${prd_cmd} start $topic"
          read -r tail_kind _ < <(node "$(dirname "$0")/landed.ts" tail "$main" "$branch" "$trunk" "$topic" 2>/dev/null) || tail_kind=""
          ;;
      esac
      case $tail_kind in
        empty | plan | docs)
          line="$drift_ref has moved since $branch last synced${1:+ ($1)}, and its worktree is gone; all it has past its last landing is Markdown, which rm lands: from the main checkout, run \`cd $main && ${prd_cmd} rm $topic\`" ;;
        *) line="$drift_ref has moved since $branch last synced${1:+ ($1)}, and its worktree is gone: from the main checkout, run \`cd $main && $back\` to put it back, then \`${prd_cmd} sync --force\` in it, $(land_again): the CI gate tests the synced tip" ;;
      esac
    fi
    refuse_cause=${refuse_cause:-drift} # a brake's refusal set brake first
    die "$line${queue_kept:+; $queue_kept}"
  }
  # judge_unsynced → the refusals that need no CI: sets unsynced, sets resync_why
  # when a sync fixes it (land_sync runs once the tier is known), or refuses.
  judge_unsynced() {
    local go why
    [[ ${RISA_UNSYNCED:-} != off ]] || drift_refusal "RISA_UNSYNCED=off"
    [[ -z $force || -n $byuser ]] || drift_refusal "a skeptic's go doesn't cover an unsynced tip: sync, or --force --by-user on the user's word"
    if [[ -n $fixes ]]; then resync_why="a landing with --fixes lands only synced"; return 0; fi
    # A sync verdict: land_sync reads the brake before it syncs (RISA-2777).
    IFS=$'\t' read -r go why _ <<< "$(unsynced_verdict "$drift_ref" "$branch")"
    if [[ $go != go ]]; then resync_why=$why; return 0; fi
    # Refused now, not after the CI wait: a merge that conflicts lands only synced.
    # It refuses with no CI brake read (no GitHub call): it refuses either way. A live
    # dev-brake notice whose fix isn't on the trunk (local, read with no GitHub call)
    # names the refusal instead: it is what the `sync --force` the conflict asks for
    # would hit next (RISA-2804).
    if merge_conflicts; then
      queue_keep
      if [[ -z $force ]]; then
        unsynced_dev_brake "$(git -C "$main" rev-parse "$drift_ref")" notices
        if [[ -n $dev_brake && -z $dev_brake_fixed ]]; then
          refuse_cause=brake
          drift_refusal "$dev_brake"
        fi
      fi
      drift_refusal "the merge with $drift_ref conflicts"
    fi
    # Refused now too (RISA-1685): a known dev brake whose fix isn't on the trunk
    # refuses an unsynced landing and its sync alike (RISA-2777), not after a CI
    # run asked first. land_unsynced reads it again, for a brake set during the
    # wait. --force got here on the user's word.
    brake_refusal
    if [[ -n $merge_taken ]]; then
      resync_why="$(taken_why)"
      return 0
    fi
    # A brake whose fix is on the trunk already (dev_brake_fixed: only a notice no
    # trunk run has cleared yet) is a sync, as with no brake (RISA-2757).
    if [[ -z $force && -n $dev_brake && -n $dev_brake_fixed ]]; then
      resync_why="$dev_brake, and its fix is on $trunk"
      return 0
    fi
    if ! docs_only "$drift_ref" "$branch"; then
      unsynced_tc=1
      [[ -d $dir ]] || drift_refusal "no worktree to typecheck the merge in"
      [[ $(git -C "$dir" rev-parse HEAD) == $(git -C "$main" rev-parse "$branch") ]] ||
        drift_refusal "$dir isn't at $branch's tip"
      [[ -z $(git -C "$dir" status --porcelain) ]] || drift_refusal "uncommitted changes in $dir"
    fi
    unsynced=1
  }
  # A merge a killed landing left would read as uncommitted changes.
  if [[ -d $dir ]]; then unsynced_clear "$dir"; fi
  # entry_conflicts → before the landing joins the queue, a trial merge with the trunk
  # as its head will see it: the local one, and origin's (fetched; the head's dev-sync
  # brings it in). A merge that stops on a conflict no sync of land's settles refuses at
  # once, naming the files and the sync to run, and, for a topic wave, the code review
  # round the synced tip will need: a merge that resolves a conflict carries no go
  # (landing/codex-review.ts's carry). Not after the queue's wait and a sync that stops (RISA-2723).
  # A live dev brake whose fix isn't on the trunk refuses first (brake_refusal, skipped
  # on --force and --fixes as elsewhere): the `sync --force` the conflict line asks for
  # would hit it next (RISA-2842).
  entry_conflicts() {
    local ref refs=("$drift_ref") files round review=""
    if [[ $drift_ref != origin/* ]] && git -C "$main" fetch --quiet origin "$trunk" 2>/dev/null &&
      git -C "$main" rev-parse --verify --quiet "refs/remotes/origin/$trunk" >/dev/null; then
      refs+=("origin/$trunk")
    fi
    for ref in "${refs[@]}"; do
      ! git -C "$main" merge-base --is-ancestor "$ref" "$branch" || continue
      merge_conflicts_outside "$ref" "$branch" changelog || continue
      brake_refusal
      files=$({ git -C "$main" merge-tree --write-tree --no-messages --name-only "$ref" "$branch" 2>/dev/null || true; } |
        tail -n +2 | { grep . || true; } | paste -sd , - | sed 's/,/, /g')
      if [[ -z $byuser ]] && code_gated && [[ $code_row != unread ]]; then
        round=$(node "$land_here/land-skeptic.ts" round --dir "$skeptic_dir" --topic "$topic" \
          --tip "$(git -C "$main" rev-parse "$branch")" --repo "$main" 2>/dev/null) || round=""
        [[ -z $round ]] ||
          review="; a merge that resolves a conflict carries no code review, so the synced tip needs $topic's round $round (\`${prd_cmd} prompt skeptic code --topic $topic --tip <the synced tip> --round $round --evidence <diff file>\`, then record the verdict) before it lands"
      fi
      drift_refusal "the merge with $ref conflicts${files:+ in $files}$review"
    done
    for ref in "${refs[@]}"; do
      ! git -C "$main" merge-base --is-ancestor "$ref" "$branch" || continue
      entry_carry "$ref"
    done
  }
  # entry_carry REF → for a topic wave whose tip's code review passes, the head's carry
  # check (landing/land-skeptic.ts code, as code_gate) on the clean trial merge with REF:
  # a go that won't carry to it (the trunk changed the topic's hunks) refuses now, with
  # the head's line naming the review the synced tip needs; not after the queue's wait
  # and the head's sync (RISA-2780). A merge that stops, or a check that can't run, is
  # the head's to judge.
  # entry_carry_unread RC OUT ERR → land-skeptic.ts code crashed at entry (exit RC >= 2):
  # one stderr line naming it, its stdout's line and its stderr's (skeptic_stderr ERR);
  # the queue head's code_gate judges it (and dies on it). Never on a no-go's exit 1,
  # whose line is its stdout alone (RISA-2804).
  entry_carry_unread() {
    local err
    err=$(skeptic_stderr "$3")
    echo "the entry carry check couldn't run (landing/land-skeptic.ts code crashed, exit $1: $(head -1 <<< "${2:-no output}")${err:+; stderr: $err}); the queue head's code review gate judges it" >&2
  }
  entry_carry() {
    local ref=$1 tip tree trial out rc=0 err
    [[ -z $byuser ]] && code_gated && [[ $code_row != unread ]] || return 0
    tip=$(git -C "$main" rev-parse "$branch")
    err=$(mktemp "${TMPDIR:-/tmp}/risa-land-skeptic.XXXXXX")
    out=$(node "$land_here/land-skeptic.ts" code --dir "$skeptic_dir" --topic "$topic" --tip "$tip" \
      --trunk "$drift_ref" --repo "$main" --docs "$docs_re" 2> "$err") || rc=$?
    ((rc < 2)) || { entry_carry_unread "$rc" "$out" "$err"; return 0; }
    skeptic_pass "$err"
    ((rc == 0)) || return 0
    tree=$(git -C "$main" merge-tree --write-tree --no-messages "$branch" "$ref" 2>/dev/null) || return 0
    trial=$(GIT_AUTHOR_NAME=risa GIT_AUTHOR_EMAIL=risa@localhost GIT_COMMITTER_NAME=risa \
      GIT_COMMITTER_EMAIL=risa@localhost git -C "$main" commit-tree "${tree%%$'\n'*}" -p "$tip" -p "$ref" \
      -m "land: trial merge of $ref" 2>/dev/null) || return 0
    err=$(mktemp "${TMPDIR:-/tmp}/risa-land-skeptic.XXXXXX")
    out=$(node "$land_here/land-skeptic.ts" code --dir "$skeptic_dir" --topic "$topic" --tip "$trial" \
      --trunk "$ref" --repo "$main" --docs "$docs_re" 2> "$err") || rc=$?
    ((rc < 2)) || { entry_carry_unread "$rc" "$out" "$err"; return 0; }
    skeptic_pass "$err"
    ((rc != 0)) || return 0
    out=${out//$trial/<the synced tip>}
    out=${out//${trial:0:7}/the synced tip}
    refuse_cause=code-review
    die "$branch merges $ref cleanly, but its code review won't carry to the synced tip: $out once synced (\`${prd_cmd} sync --force\` in $dir), then land"
  }
  # With the queue live the drift check and its sync wait for the head (queue_head);
  # before the queue's wait, only a merge that conflicts (entry_conflicts).
  if [[ -z $queue_live ]]; then
    judge_drift
  else
    entry_conflicts
  fi
  if [[ -d $dir ]]; then
    [[ -z $(git -C "$dir" status --porcelain) ]] || { refuse_cause=precondition; die "uncommitted changes in $dir"; }
  fi
  # The cross-repo gates (landing/cross-gate.ts): the tool's own prd/ branch of a plan
  # with sides lands once each side is synced and fully checked; a side's branch
  # (one with a marker) once the home landed and its risaVersion's release carries
  # that. A branch with neither passes untouched. --force keeps them; --force
  # --by-user skips them, and the report says so.
  cross_rc=0
  cross_line=$(node "$(dirname "$0")/cross-gate.ts" check --branch "$branch" --main "$main" 2>&1) || cross_rc=$?
  if ((cross_rc)); then
    [[ -n $force && -n $byuser ]] || {
      refuse_cause=ci
      die "${cross_line:-the cross-repo gate (landing/cross-gate.ts) failed (exit $cross_rc)}"
    }
    cross_skipped="the cross-repo gate was skipped (--force --by-user): ${cross_line:-exit $cross_rc}"
    echo "$cross_skipped"
  elif [[ -n $cross_line ]]; then
    echo "$cross_line" # a pass's notes: a side that waits for a later landing
  fi
  # The landing check (landing/land-fence.ts): with `claims` on the hub, a prd/ branch whose
  # topic another machine's running claim holds, or a hub that can't be asked, refuses;
  # --force --by-user skips it as it skips the cross-repo gate. Again before the journal.
  land_fence
  # A project with no CI workflow has no CI gate to pass: it lands with no CI tier,
  # needing neither --force nor a skeptic for it, and the report says so.
  if [[ ($branch == "$prd_prefix"* || $branch == "$hotfix_prefix"*) && -z $force ]] && no_ci_workflow "$main" "$drift_ref" "$branch"; then
    [[ -z $tier ]] || echo "--tier $tier dropped: the project has no CI workflow"
    tier="" why=""
    checkline="none needed (the project has no CI workflow)"
    echo "check: $checkline"
  elif [[ ($branch == "$prd_prefix"* || $branch == "$hotfix_prefix"*) && -z $force ]]; then
    proposed=$(propose_tier "$drift_ref" "$branch" "$tier") || {
      refuse_cause=tier
      die "unknown tier $tier (none, static, unit, integration, components, full)"
    }
    { read -r proposal; read -r proposal_why; read -r tier_status; } <<< "$proposed"
    tier=${tier:-$proposal}
    [[ $tier_status != refused ]] || {
      refuse_cause=tier
      die "--tier none skips the gate, and this diff proposes $proposal ($proposal_why): declare a tier, or --force with a skeptic's go or --by-user"
    }
    [[ $tier_status != below || -n $why ]] || {
      refuse_cause=tier
      die "--tier $tier is below the proposal, $proposal ($proposal_why): add --why \"<reason>\", or declare $proposal"
    }
    tierline="tier $tier (proposed $proposal: $proposal_why)"
    [[ $tier_status != below ]] || tierline+="; below the proposal because: $why"
    echo "tier: $tierline"
    [[ $tier != none ]] || checkline="none needed (docs and tooling only)"
  fi
  # A drift only a sync fixes: land syncs the branch itself when CI will test the
  # synced tip (land_sync), else today's refusal.
  [[ -n $queue_live || -z $resync_why ]] || land_sync "$resync_why"
fi
# trunk_needs_sync → whether the trunk has moved, since the last look, in a way only
# a sync fixes (judge_unsynced's verdict); sets resync_why. A fetch first when the
# drift is measured against origin.
watch_seen="" watch_conflict=""
trunk_needs_sync() {
  local now go why taken
  if [[ $drift_ref == origin/* ]]; then fetch_trunk 2>/dev/null || return 1; fi
  now=$(git -C "$main" rev-parse "$drift_ref")
  [[ $now != "$watch_seen" ]] || return 1
  watch_seen=$now
  if [[ -z $(trunk_drift "$branch" "$drift_ref") ]]; then
    taken=$(taken_lists_moved)
    [[ -n $taken ]] || return 1
    resync_why="$drift_ref changed CI lists $branch took from it ($taken), while CI ran"
    return 0
  fi
  if [[ ${RISA_UNSYNCED:-} == off || -n $fixes ]]; then
    resync_why="$trunk moved while CI ran"
    return 0
  fi
  IFS=$'\t' read -r go why _ <<< "$(unsynced_verdict "$drift_ref" "$branch")"
  if [[ $go == go ]]; then
    # A move whose merge conflicts stops the gate too (watch_conflict: run_gate
    # refuses once the run is cancelled), not after the run (RISA-1588).
    if ! merge_conflicts; then
      [[ -n $merge_taken ]] || return 1
      resync_why="$(taken_why), while CI ran"
      return 0
    fi
    watch_conflict=1
    resync_why="the merge with $drift_ref conflicts, while CI ran"
    return 0
  fi
  resync_why="$why, while CI ran"
}
# context_gate (RISA-2444) → before every tier's gate: the context map (check-plan.mjs's
# CONTEXT_MAP) is docs to the tiers, the tooling tests and a carried CI verdict, so a
# landing whose diff against the trunk changes it, in a repo whose tip holds its reader
# (loops/context-map.ts: Risa's own), runs the context check in the branch's worktree
# on its tip, once a tip: it is what catches a bad merge of the map; then the map's
# format check (RISA-2449). No worktree there,
# at the tip and clean, refuses; red refuses as a red gate does (exit 5).
context_map=docs/context-map.json
context_checked=""
# Its read of the trunk and the tip (context_refs) is the drift check's after a run_gate
# with no gate (judge_drift's REFS); the landing's changed files are read again only
# when either moved since (changed_refs, RISA-3465).
context_refs=""
context_gate() {
  local tip changed out refs
  refs=$(git -C "$main" rev-parse "$drift_ref" "$branch" 2>/dev/null | paste -sd ' ' -) || refs=""
  context_refs=$refs
  tip=${refs#* }
  [[ -n $refs ]] || tip=$(git -C "$main" rev-parse "$branch")
  [[ $tip != "$context_checked" ]] || return 0
  if [[ -n $refs && $refs == "${changed_refs:-}" ]]; then
    changed=$landing_changed
  else
    changed=$(git -C "$main" diff --name-only "$drift_ref...$branch")
  fi || {
    refuse_cause=ci
    die "couldn't read $branch's changed files for the context check: nothing landed"
  }
  grep -qxF "$context_map" <<< "$changed" || return 0
  # a tip cut before mjs-to-ts holds the reader as .mjs
  local reader=loops/context-map.ts
  git -C "$main" cat-file -e "$tip:$reader" 2> /dev/null || reader=loops/context-map.mjs
  git -C "$main" cat-file -e "$tip:$reader" 2> /dev/null || return 0
  [[ -d $dir && $(git -C "$dir" rev-parse HEAD) == "$tip" && -z $(git -C "$dir" status --porcelain) ]] || {
    refuse_cause=ci
    die "$branch changes $context_map, whose context check runs in its worktree at its tip, and $dir isn't there, at ${tip:0:7} and clean: nothing landed"
  }
  context_refs=""
  out=$(cd "$dir" && node "$reader" --check 2>&1) || {
    refuse_cause=ci
    echo "$out" >&2
    refuse_why="$branch's $context_map fails the context check on ${tip:0:7}: nothing landed"
    echo "$refuse_why" >&2
    exit 5
  }
  # The context check reads the map's content, not its format, and nothing else at tier
  # none runs Prettier on it (RISA-2449); a tip cut before the format check lacks it.
  local fmt="" fout
  if git -C "$main" cat-file -e "$tip:loops/checks/format-check.ts" 2> /dev/null; then
    fout=$(cd "$dir" && node loops/checks/format-check.ts --check "$context_map" 2>&1) || {
      refuse_cause=ci
      echo "$fout" >&2
      refuse_why="$branch's $context_map fails the format check on ${tip:0:7}: nothing landed"
      echo "$refuse_why" >&2
      exit 5
    }
    fmt="; format ok"
  fi
  context_checked=$tip
  checkline="context check passed on ${tip:0:7} ($out)$fmt"
  echo "check: $checkline"
}
# run_gate → the CI gate on the tip, just before the merge. A refusal exits with
# the verdict's code; nothing has landed. The watcher: while the gate waits, a look
# at the trunk every RISA_LAND_WATCH seconds (30; off for none); a move only a sync
# fixes stops the gate, cancels the tip's run (ci cancel) and returns with
# resync_why set, for land_sync and a fresh run; a move whose merge conflicts
# stops it the same way, then refuses (watch_conflict). In the landing queue each tick asks
# the entry's place first (queue_place): no longer the head, the gate stops the same
# way and returns with queue_back set, for queue_reenter.
run_gate() {
  context_gate
  if [[ -z $tier || $tier == none ]]; then
    [[ $tier != none ]] || tooling_gate
    return 0
  fi
  local out code=0 tip0 key value land_ok="" kind="" ran="" at="" passed="" pid every=${RISA_LAND_WATCH:-30} waited=0
  tip0=$(git -C "$main" rev-parse "$branch")
  gate_base=$(git -C "$main" rev-parse "$drift_ref")
  watch_seen=$gate_base
  out=$(mktemp "${TMPDIR:-/tmp}/risa-land-gate.XXXXXX")
  (cd "$main" && exec node "$ci_bin" gate "$branch" --tier "$tier" --base "$gate_base" --out "$out" \
    ${fixes:+--fixes "$fixes"}) &
  pid=$!
  trap 'kill -TERM "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; exit 143' TERM INT
  if [[ $every != off ]]; then
    while kill -0 "$pid" 2>/dev/null; do
      sleep 1
      waited=$((waited + 1))
      ((waited >= every)) || continue
      waited=0
      kill -0 "$pid" 2>/dev/null || continue
      queue_place
      [[ -n $queue_back ]] || trunk_needs_sync || continue
      kill -TERM "$pid" 2>/dev/null
      wait "$pid" 2>/dev/null || true
      trap - TERM INT
      trap land_log_end EXIT
      rm -f "$out"
      if [[ -n $queue_back ]]; then
        echo "$queue_back: stopping its run"
      else
        echo "$drift_ref moved under the gate ($resync_why): stopping its run"
      fi
      (cd "$main" && node "$ci_bin" cancel "$tip0") || echo "warning: couldn't cancel every run of ${tip0:0:7}" >&2
      [[ -z $watch_conflict ]] || { queue_keep; drift_refusal "the merge with $drift_ref conflicts"; }
      return 0
    done
  fi
  wait "$pid" || code=$?
  trap - TERM INT
  trap land_log_end EXIT
  while IFS='=' read -r key value; do
    case $key in
      land) land_ok=$value ;; kind) kind=$value ;; ranTier) ran=$value ;;
      commit) at=$value ;; run) gate_run=$value ;; flakes) gate_flakes=$value ;;
      trunkPassed) passed=$value ;;
    esac
  done < "$out"
  rm -f "$out"
  if ((code != 0)) || [[ $land_ok != 1 ]]; then
    if [[ $kind == flake ]] && ((gate_reruns < 1)); then
      rerun_flake "$tip0" "$gate_run"
      return 0
    fi
    # A red branch verdict on a tip that lacks the trunk's changes (RISA-1691): the
    # trunk may have fixed what failed (in a file the branch doesn't touch, so no
    # sync was due), so land syncs once and the gate tests the synced tip
    # (gate_then_unsynced). One sync per red: synced already, it refuses as before;
    # --fixes and RISA_UNSYNCED=off never land on a red's sync. Nor does a failure the
    # verdict's own trunk comparison passed (trunkPassed, RISA-3845): the trunk's tip
    # didn't fix it, so it refuses at once, naming that run.
    local unfixed=""
    [[ -z $passed ]] || unfixed="; its failing tests pass on $drift_ref's tip (run $passed), so a sync can't fix them"
    if [[ $kind == file && -z $passed && $land_syncs == 0 && -z $fixes && ${RISA_UNSYNCED:-} != off ]] &&
      [[ -n $(trunk_drift "$branch" "$drift_ref") ]]; then
      resync_why="the $tier gate failed on a tip that lacks $drift_ref's changes"
      echo "the $tier gate refused $branch on a tip that lacks $drift_ref's changes (run $gate_run): syncing once, then the gate on the synced tip"
      return 0
    fi
    echo "the $tier gate refused $branch$unfixed: nothing landed" >&2
    refuse_cause=ci
    ((code != 1)) || refuse_cause=brake
    [[ $kind != time ]] && ((code != 6)) || refuse_cause=time-gate
    refuse_why="the $tier gate refused $branch (${kind:-no verdict})$unfixed: nothing landed"
    exit "$((code == 0 ? 5 : code))"
  fi
  [[ $(git -C "$main" rev-parse "$branch") == "$tip0" ]] || {
    refuse_cause=tip-moved
    die "$branch's tip moved during the gate: nothing landed"
  }
  gate_kind=$kind
  checkline="CI $kind at $ran on ${at:0:7} (run $gate_run)"
  echo "check: $checkline"
}
# tooling_gate → run_gate at tier none (RISA-1585): with the landing queue live (so at
# its head, after its sync), check-plan.mjs --mode quick reads the landing's changed
# files against the synced trunk, docs left out (check-plan.mjs --not-docs: Markdown but a
# prompt's words, RISA-2659, and the context map, which has run_gate's context_gate; quick
# mode counts loops/docs/*.md as tooling); its tooling line
# non-zero, the project's tooling tests (commands.toolingTests, else its check, as the prompts pick it) run in the branch's
# worktree on its tip, in a check lease, once a tip (a re-entry doesn't rerun them).
# Their exit code is the gate's verdict: green sets the check line; red refuses as a red
# CI verdict does (exit 5, the command's last lines on stderr; 75 when no check lease
# came free); a tip that moved meanwhile refuses as the CI gate's does. Each run is a
# land-tooling run-log line. Docs only, or not live: nothing.
# A passing check already recorded for the tip (RISA-1980): the worktree's check record
# (checked_file, which `check` writes) names the tip, and it was a full check or a
# quick one whose diff began at the trunk it lands on, on a tip holding that trunk with
# no merge since it (check-hook.sh moves a prd branch's quick base to its last slice or
# sync merge, so the record's base doesn't say what it tested): the gate reads it, says
# so and runs nothing (its run-log line's record names the mode). A tip lacking the
# trunk is synced first (land_sync with tooling_sync, RISA-2813): the tests run on the
# landing's merge, so a record on the unsynced tip, full or not, no longer counts (it
# reverses RISA-2739's "a full record needs no trunk"). A changed tip, a quick
# base elsewhere or a quick record on a tip lacking the trunk or with a merge since it
# runs them. So does a capped
# record (`--capped`, RISA-2174): its unit step narrowed past the cap, leaving tests
# to CI that tier none never runs; the gate says so.
# A full check's record on another commit of the tip's tree (one amended or committed again
# unchanged since) is read as the tip's own (RISA-4624); a quick one's isn't, its diff being
# of its own commit.
# A passing tooling run recorded on the tip's tree (RISA-2374, RISA-2426): a job that ran
# the same command in the worktree, bare or after the project's datastore start
# (`<commands.datastoreStart> &&`, RISA-4624; tooling-record.ts; lib.sh's tooling_record_file)
# on content the tip's tree equals, dirty files then committed unchanged included: read
# as a full check's record is, on the tip after any sync. A failed, capped or stale
# run, another tree or another command runs them; a capped one on the tree says so.
tooling_tested=""
tooling_gate() {
  [[ -n $queue_live ]] || return 0
  local tip plan cmd log pid changed_files rc=0 started=$SECONDS
  tip=$(git -C "$main" rev-parse "$branch")
  [[ $tip != "$tooling_tested" ]] || return 0
  changed_files=$(git -C "$main" diff --name-only "$drift_ref...$branch") || {
    refuse_cause=ci
    die "couldn't read $branch's changed files for its tooling tests: nothing landed"
  }
  changed_files=$(node "$land_here/../check-plan.mjs" --not-docs <<< "$changed_files") || {
    refuse_cause=ci
    die "check-plan.mjs couldn't tell $branch's docs from its other changed files for its tooling tests: nothing landed"
  }
  [[ -n $changed_files ]] || return 0
  plan=$(node "$land_here/../check-plan.mjs" --mode quick --repo "$main" <<< "$changed_files") || {
    refuse_cause=ci
    die "check-plan.mjs couldn't read $branch's changed files for its tooling tests: nothing landed"
  }
  [[ $(sed -n 2p <<< "$plan") != 0 ]] || return 0
  cmd=$(project_command toolingTests 2>/dev/null) || cmd=$(project_command check) || {
    refuse_cause=ci
    die "the config sets neither commands.toolingTests nor commands.check, for $branch's tooling tests: nothing landed"
  }
  # A tip lacking the trunk: sync it, so the tests run on the landing's merge (RISA-2813).
  if ! git -C "$main" merge-base --is-ancestor "$drift_ref" "$tip" 2> /dev/null; then
    tooling_sync=1 land_sync "its tooling tests run on the merge with $drift_ref"
    tip=$(git -C "$main" rev-parse "$branch")
  fi
  [[ -d $dir && $(git -C "$dir" rev-parse HEAD) == "$tip" && -z $(git -C "$dir" status --porcelain) ]] || {
    refuse_cause=ci
    die "$branch changes tooling, whose tests run in its worktree at its tip, and $dir isn't there, at ${tip:0:7} and clean: nothing landed"
  }
  local rec_tip="" rec_mode="" rec_base="" rec_rest=""
  read -r rec_tip rec_mode rec_base rec_rest 2> /dev/null < "$(checked_file "$dir")" || true
  [[ $rec_mode != full || $rec_tip == "$tip" ||
    $(git -C "$main" rev-parse -q --verify "$rec_tip^{tree}" 2> /dev/null) != $(git -C "$main" rev-parse "$tip^{tree}") ]] || rec_tip=$tip
  local rec_capped=""
  [[ $rec_base == --capped || ($rec_mode == quick && $rec_rest == --capped*) ]] && rec_capped=1
  if [[ $rec_tip == "$tip" && -n $rec_capped ]]; then
    echo "the $rec_mode check recorded on ${tip:0:7} was capped (its unit step narrowed past RISA_AFFECTED_CAP, leaving tests to CI): not reading it"
  elif [[ $rec_tip == "$tip" ]] && { [[ $rec_mode == full ]] ||
    { git -C "$main" merge-base --is-ancestor "$drift_ref" "$tip" 2> /dev/null &&
      [[ $rec_mode == quick && -n $rec_base &&
        $(git -C "$main" rev-parse -q --verify "$rec_base^{commit}" 2> /dev/null) == $(git -C "$main" rev-parse "$drift_ref^{commit}") &&
        -z $(git -C "$main" rev-list --first-parent --merges -n 1 "$tip" --not "$drift_ref" 2> /dev/null) ]]; }; }; then
    run_log land-tooling "branch=$branch" "tip=$tip" "exit:=0" "seconds:=0" "record=$rec_mode"
    tooling_tested=$tip
    checkline="tooling tests not run again: read the passing $rec_mode check recorded on ${tip:0:7}"
    echo "check: $checkline"
    return 0
  fi
  local run_tree="" run_state="" run_cmd="" tip_tree
  read -r run_tree run_state run_cmd 2> /dev/null < "$(tooling_record_file "$dir")" || true
  tip_tree=$(git -C "$main" rev-parse "$tip^{tree}")
  if [[ $run_tree == "$tip_tree" && $run_cmd == "$cmd" && $run_state == capped ]]; then
    echo "the tooling run (\`$cmd\`) recorded on ${tip:0:7}'s tree was capped (a step narrowed past its cap, leaving tests to CI): not reading it"
  elif [[ $run_tree == "$tip_tree" && $run_cmd == "$cmd" && $run_state == pass ]]; then
    run_log land-tooling "branch=$branch" "tip=$tip" "exit:=0" "seconds:=0" "record=tooling-run"
    tooling_tested=$tip
    checkline="tooling tests not run again: read the passing \`$cmd\` run recorded on ${tip:0:7}'s tree"
    echo "check: $checkline"
    return 0
  fi
  echo "tier none, and $branch changes tooling: running its tooling tests (\`$cmd\`) on ${tip:0:7} at the landing queue's head"
  log=$(mktemp "${TMPDIR:-/tmp}/risa-land-tooling.XXXXXX")
  (cd "$main" && RISA_LEASE_PRIORITY=1 exec "$land_here/../lease.sh" run check --label "tooling tests of $branch" -- \
    bash -c 'cd "$1" && eval "$2"' tooling-tests "$dir" "$cmd") > "$log" 2>&1 &
  pid=$!
  trap 'kill -TERM "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; rm -f "$log"; exit 143' TERM INT
  wait "$pid" || rc=$?
  trap - TERM INT
  trap land_log_end EXIT
  run_log land-tooling "branch=$branch" "tip=$tip" "exit:=$rc" "seconds:=$((SECONDS - started))"
  if ((rc)); then
    tail -n 20 "$log" >&2
    rm -f "$log"
    refuse_cause=ci
    if ((rc == 75)); then
      refuse_why="no check lease came free for $branch's tooling tests (or they exited 75): nothing landed; land again"
      echo "$refuse_why" >&2
      exit 75
    fi
    refuse_why="the tooling tests (\`$cmd\`) failed on ${tip:0:7} (exit $rc): nothing landed"
    echo "$refuse_why" >&2
    exit 5
  fi
  rm -f "$log"
  [[ $(git -C "$main" rev-parse "$branch") == "$tip" ]] || {
    refuse_cause=tip-moved
    die "$branch's tip moved during the tooling tests: nothing landed"
  }
  tooling_tested=$tip
  checkline="tooling tests (\`$cmd\`) passed on ${tip:0:7}"
  echo "check: $checkline"
}
# rerun_flake TIP RUN → the one rerun: the gate refused on a flake in the branch's
# own files (kind=flake; its exit code is a real failure's), so request one fresh
# run of the tip, as the wave gate does (the gate alone would read the same
# verdict again), and set gate_rerun for gate_then_unsynced to read the gate once
# more. Its exit code is the new verdict's; the gate reads that verdict.
rerun_flake() {
  local pid rc=0
  gate_reruns=$((gate_reruns + 1))
  gate_rerun=1
  echo "the $tier gate refused $branch on a flake in its own files (run $2): requesting one fresh run, then the gate once more"
  (cd "$main" && exec node "$ci_bin" run "$tier" --ref "$branch" --wait) &
  pid=$!
  trap 'kill -TERM "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; exit 143' TERM INT
  wait "$pid" || rc=$?
  trap - TERM INT
  trap land_log_end EXIT
  echo "the fresh run of ${1:0:7} ended (exit $rc): reading the gate again"
  rerun_report="CI reran ${1:0:7} once at $tier: run $2 flaked in the branch's own files"
}
# typecheck_merge DEV [lint] → the temporary merge's typecheck (and lint, with
# `lint`: the verdict asked for it), in a check lease taken
# (a failed or lease-less one sets resync_why; other failures refuse),
# from the main checkout (so the worktree's own leases can be told apart). TERM
# and INT reach it: a background job ignores INT, so both go on as TERM. A
# landing's check: it takes a freed slot ahead of slice checks (RISA_LEASE_PRIORITY).
typecheck_merge() {
  local here pid rc=0 what=typecheck
  [[ -z ${2:-} ]] || what="typecheck and lint"
  here=$(cd "$(dirname "$0")" && pwd)
  (cd "$main" && RISA_LEASE_PRIORITY=1 exec "$here/../lease.sh" run check --label "unsynced $what of $branch" -- \
    "$here/unsynced.sh" typecheck "$dir" "$(git -C "$main" rev-parse "$branch")" "$1" ${2:+"$2"}) &
  pid=$!
  trap 'kill -TERM "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; exit 143' TERM INT
  wait "$pid" || rc=$?
  trap - TERM INT
  trap land_log_end EXIT
  case $rc in
    0) ;;
    3) queue_keep; drift_refusal "the merge with $drift_ref conflicts" ;;
    4)
      resync_why="the merged result doesn't typecheck"
      [[ -z ${2:-} ]] || resync_why="the merged result doesn't pass its typecheck and lint"
      return 0
      ;;
    5) drift_refusal "its worktree holds a check or browser lease" ;;
    6) drift_refusal "$dir isn't clean at $branch's tip" ;;
    75) resync_why="no check lease came free for the typecheck"; return 0 ;;
    *) drift_refusal "the typecheck stopped (exit $rc)" ;;
  esac
}
# gate_then_unsynced → the CI gate, then the unsynced landing; when either finds a
# trunk move only a sync fixes, land_sync and round again, so the synced tip goes
# through the gate. A trunk move a gate saw no sign of is judged after it.
# A flake's one rerun (rerun_flake) rounds again too, to read the gate once more,
# and a lock lost under the gate (queue_back) goes back to the queue first.
gate_then_unsynced() {
  while :; do
    run_gate
    if [[ -n $queue_back ]]; then
      queue_reenter
      continue
    fi
    if [[ -n $gate_rerun ]]; then
      gate_rerun=""
      continue
    fi
    # With no gate run, the context gate's read of the trunk and the tip is this one's.
    if [[ -z $resync_why && -z $unsynced ]]; then judge_drift "$([[ -n $tier ]] || echo "$context_refs")"; fi
    [[ -n $resync_why ]] || land_unsynced
    [[ -n $resync_why ]] || return 0
    land_sync "$resync_why"
  done
}
# refuse_dev_brake SHA → the drift refusal when dev is known to be braked; one whose
# fix is on the trunk already sets resync_why instead (RISA-2757). A
# state it couldn't read is no known brake here: it warns, once, and goes on.
refuse_dev_brake() {
  [[ -z $force ]] || return 0 # --force got here on the user's word
  unsynced_dev_brake "$1"
  if [[ -n $dev_brake && -n $dev_brake_fixed ]]; then
    resync_why="$dev_brake, and its fix is on $trunk"
    return 0
  fi
  [[ -z $dev_brake ]] || refuse_cause=brake
  [[ -z $dev_brake ]] || drift_refusal "$dev_brake"
  if [[ -n $dev_brake_unread && -z $dev_brake_warned ]]; then
    echo "warning: dev's brake state couldn't all be read ($dev_brake_unread): going on as if there's no brake" >&2
    dev_brake_warned=1
  fi
}
# land_unsynced → after the CI gate, before the merge: judge dev and its brake,
# typecheck, and read both again. If dev moved, do it once more. A refusal a sync
# fixes (dev's files, a failed or lease-less typecheck, a second move) returns
# with resync_why set, for land_sync; the rest refuse. (No return codes: a function
# run as a condition loses set -e.)
land_unsynced() {
  [[ -n $unsynced ]] || return 0
  [[ $gate_kind != brake ]] || refuse_cause=brake
  [[ $gate_kind != brake ]] || drift_refusal "CI reads a brake, so it lands only synced"
  local tip0 pass go now base lint md verdict n ran shared
  tip0=$(git -C "$main" rev-parse "$branch")
  for pass in 1 2; do
    verdict=$(unsynced_verdict "$drift_ref" "$branch")
    IFS=$'\t' read -r go now base _ <<< "$verdict"
    lint=$(cut -f4 <<< "$verdict") md=$(cut -f5 <<< "$verdict")
    if [[ $go != go ]]; then resync_why=$now; return 0; fi
    refuse_dev_brake "$now"
    [[ -z $resync_why ]] || return 0
    [[ -z $unsynced_tc ]] || typecheck_merge "$now" "$lint"
    [[ -z $resync_why ]] || return 0
    if [[ $drift_ref == origin/* ]]; then
      fetch_trunk || drift_refusal "couldn't read origin/$trunk again"
    fi
    [[ $(git -C "$main" rev-parse "$drift_ref") != "$now" ]] && {
      if ((pass > 1)); then resync_why="it moved again during the typecheck"; return 0; fi
      echo "$drift_ref moved during the typecheck: judging it once more"
      continue
    }
    [[ -z $unsynced_tc ]] || refuse_dev_brake "$now"
    [[ -z $resync_why ]] || return 0
    break
  done
  [[ $(git -C "$main" rev-parse "$branch") == "$tip0" ]] || {
    refuse_cause=tip-moved
    die "$branch's tip moved during the typecheck: nothing landed"
  }
  n=$(unsynced_commits "$base" "$now")
  ran="only the merged result's typecheck ran"
  [[ -z $lint ]] || ran="only the merged result's typecheck and lint ran"
  [[ -n $unsynced_tc ]] || ran="Markdown only, so no typecheck ran"
  ((n == 1)) && n="1 commit" || n="$n commits"
  shared="sharing no file with it"
  # Markdown both sides changed isn't shared, but the merge took it (RISA-1482).
  if [[ -n $md ]]; then
    local md_n=${md%% *} md_files="Markdown files"
    ((md_n != 1)) || md_files="Markdown file"
    shared="sharing no code file with it (the merge also took $md_n $md_files both changed: ${md#* })"
  fi
  unsynced_line="Landed on an unsynced tip: $trunk had $n since the last sync, $shared"
  # Dev brought lint rules: the body says the merge was linted under them.
  [[ -z $lint || -z $unsynced_tc ]] || unsynced_line+="; only the merged result's typecheck and lint ran"
  # Printed with the other "Landed …" lines, once the merge is in (RISA-1481).
  unsynced_report="landed on an unsynced tip: \`$trunk\` had $n since the last sync, $shared; $ran"
}
# land_pickup_ok SHA → true when the trunk land_push_trunk (lib.sh) just picked up,
# at SHA, can take the branch as an unsynced landing would (RISA-1519): the same
# refusals as judge_unsynced and land_unsynced (RISA_UNSYNCED=off, --fixes, a
# skeptic's --force, a CI brake, dev-brought's verdict, a conflicting merge, dev's
# brake), then the merge's typecheck, with the lint the verdict asks for, in the
# worktree. False keeps land_push_trunk's refusal; typecheck_merge's own refusals
# (a conflict, a held lease, a worktree off its tip) still die with theirs.
land_pickup_ok() {
  local verdict lint resync_was=$resync_why ok=0
  [[ ${RISA_UNSYNCED:-} != off && -z $fixes && $gate_kind != brake ]] || return 1
  [[ -z $force || -n $byuser ]] || return 1
  verdict=$(unsynced_verdict "$1" "$branch")
  [[ $verdict == go$'\t'* ]] || return 1
  lint=$(cut -f4 <<< "$verdict")
  ! merge_conflicts_outside "$1" "$branch" || return 1
  if [[ -z $force ]]; then
    unsynced_dev_brake "$1"
    [[ -z $dev_brake ]] || return 1
  fi
  docs_only "$1" "$branch" && return 0
  [[ -d $dir && $(git -C "$dir" rev-parse HEAD) == $(git -C "$main" rev-parse "$branch") ]] || return 1
  [[ -z $(git -C "$dir" status --porcelain) ]] || return 1
  resync_why=""
  typecheck_merge "$1" "$lint"
  [[ -z $resync_why ]] || ok=1
  resync_why=$resync_was
  return "$ok"
}
# flake_args → the `ci file` arguments for this landing. A local landing whose merge
# origin refused (local_only) files without a push, like its trunk.
flake_args() {
  printf '%s\n' file "$branch" --base "$gate_base" --run "$gate_run"
  if [[ $path == local && -n $local_only ]]; then echo --no-push; fi
}
flake_retry() {
  [[ $gate_flakes == 1 ]] || return 0
  local args=()
  while read -r line; do args+=("$line"); done < <(flake_args)
  echo "${prd_cmd} ci ${args[*]}"
}
# file_flakes → file the verdict's flakes, after the merge. It can't undo the
# landing: a failure is reported, added to the to-test file, and returned as 5.
file_flakes() {
  [[ $gate_flakes == 1 ]] || return 0
  local args=() retry
  while read -r line; do args+=("$line"); done < <(flake_args)
  retry=$(flake_retry)
  (cd "$main" && node "$ci_bin" "${args[@]}") && return 0
  echo "landed, but the flakes weren't all filed. Retry: $retry" >&2
  report_bullet "- The flakes weren't all filed. Retry: \`$retry\`"
  return 5
}
# report_bullet TEXT → TEXT added to the landing report (the store's, else the to-test
# file), as file_flakes's retry is.
report_bullet() {
  if [[ -n $to_test_name ]]; then
    (cd "$main" && node "$land_here/landings.ts" append "$to_test_name" --text "$1") ||
      echo "couldn't add a line to the landing report $to_test_name" >&2
  elif [[ -n $to_test_file ]]; then echo "$1" >> "$to_test_file"; fi
}
# file_splits → for a prd/ or hotfix/ landing, one `Split <path>` backlog item per code
# file its merge pushed past the line limit (checks/line-limit.ts file-splits, on the config
# backlog_run reads; a repo with no lines:check script files nothing). Its merge is the
# trunk's merge commit, on any ancestry path from the landed tip, whose second parent is
# the tip: off the first-parent chain when dev-sync merged origin's (RISA-2356). A failure never
# fails the landing: one line, added to the landing report too (RISA-2326).
file_splits() {
  [[ $branch == "$prd_prefix"* || $branch == "$hotfix_prefix"* ]] || return 0
  local t merge rc=0 why
  t=${tip:-$(git -C "$main" rev-parse "$branch" 2>/dev/null)} || t=""
  merge=$(git -C "$main" rev-list --ancestry-path --merges --parents "$t..refs/heads/$trunk" 2>/dev/null |
    awk -v t="$t" '$3 == t { print $1 }' | tail -1) || merge=""
  if [[ -z $t || -z $merge ]]; then
    why="couldn't find the merge of ${t:0:7} in $trunk"
  else
    (
      cd "$main" &&
        # shellcheck source=backlog-config.sh
        source "$loops_lib_dir/backlog-config.sh" &&
        backlog_config "$loops_lib_dir/.." &&
        node "$land_here/../checks/line-limit.ts" file-splits --repo "$main" --base "$merge^1" --head "$merge" \
          --topic "$topic" --backlog "$loops_lib_dir/commands/backlog-front.ts"
    ) || rc=$?
    ((rc == 0)) && return 0
    why="checks/line-limit.ts file-splits exited $rc (above)"
  fi
  echo "landed, but the split items for files pushed past the line limit weren't filed: $why" >&2
  report_bullet "- The split items for files pushed past the line limit weren't filed: $why. File them by hand: \`node loops/checks/line-limit.ts follow-ups --base ${merge:-<merge>}^1 --head ${merge:-<merge>}\` lists the files."
  return 0
}

# queue_enter → with the queue live, join the project's landing queue and wait to be
# its head (landing/land-queue-cli.ts enter; its progress on stderr), keeping the entry's id,
# with a holder in the background renewing it while this process lives; then
# queue_head. The hub can't answer (exit 75, the fence's line): the landing exits 75,
# unless --force --by-user, which lands without the queue (queue_skipped, for the
# report). Not live: nothing.
queue_enter() {
  [[ -n $queue_live ]] || return 0
  queue_join
  queue_head
}
# queue_join → queue_enter's join and holder, without the head's sync. Hot (--hot) on
# the first admission only: a re-entry joins as an ordinary entry (RISA-1583).
queue_join() {
  local rc=0 idf errf line wait="" hot_args=()
  [[ -z $hot_by || -n $queue_joined ]] || hot_args=(--hot --by "$hot_by")
  # A re-entry waits for a hub that doesn't answer, unless the queue would be skipped.
  [[ -z $queue_joined || (-n $force && -n $byuser) ]] || wait=1
  queue_joined=1
  idf=$(mktemp "${TMPDIR:-/tmp}/risa-land-queue.XXXXXX")
  errf=$(mktemp "${TMPDIR:-/tmp}/risa-land-queue.XXXXXX")
  node "$queue_cli" enter --branch "$branch" ${hot_args[@]+"${hot_args[@]}"} ${wait:+--wait} --keep-file "$queue_keep_file" 2>&1 > "$idf" | tee "$errf" >&2 || rc=$?
  queue_id=$(head -1 "$idf")
  line=$(tail -1 "$errf")
  rm -f "$idf" "$errf"
  if ((rc == 75)); then
    if [[ -z $force || -z $byuser ]]; then
      refuse_cause=fence refuse_why="${line:-the landing queue got no answer from the hub}"
      exit 75
    fi
    queue_id=""
    queue_skipped="the landing queue was skipped (--force --by-user): ${line:-no answer from the hub}"
    echo "$queue_skipped"
  elif ((rc)); then
    refuse_cause=queue
    die "$branch couldn't join the landing queue (landing/land-queue-cli.ts enter, exit $rc): nothing landed"
  fi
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
# queue_place → in the landing queue, whether this landing is still its head
# (landing/land-queue-cli.ts place, one renew): not, it sets queue_back to why. The hub
# can't answer: nothing set (commit asks again before the merge).
queue_place() {
  queue_back=""
  [[ -n $queue_id ]] || return 0
  local rc=0
  node "$queue_cli" place --id "$queue_id" > /dev/null 2>&1 || rc=$?
  case $rc in
    1) queue_back="$branch is no longer the landing queue's head (a hot landing passed it)" ;;
    2) queue_back="$branch's entry is gone from the landing queue (dropped)" ;;
  esac
  return 0
}
# queue_reenter → a lost lock (queue_back, the gate stopped and its run cancelled):
# back to queue_enter, which waits where the entry is (passed by a hot one) or joins
# at the back (gone), then the head's sync; the gate runs again after.
queue_reenter() {
  echo "$queue_back: back to the landing queue"
  queue_back="" resync_why="" unsynced="" unsynced_tc="" unsynced_line="" unsynced_report=""
  queue_enter
}
# queue_head → at the head (or with the queue skipped): the local trunk up to origin's
# (dev-sync, under the backlog lock: the landing ahead merged on origin, and the drift
# check reads the local trunk), then the drift check and land_sync in today's order;
# the gate runs next, on the synced tip.
queue_head() {
  if [[ $drift_ref == origin/* ]]; then
    fetch_trunk || {
      refuse_cause=queue
      die "couldn't fetch origin/$trunk at the landing queue's head: nothing landed"
    }
  else
    (dev_sync "$branch at the landing queue's head") || {
      refuse_cause=queue
      die "dev-sync stopped at the landing queue's head: fix what it says, then land again; nothing landed"
    }
  fi
  judge_drift
  [[ -z $resync_why ]] || land_sync "$resync_why"
}
# queue_commit → the queue's go for the merge, after the last land_fence and before
# the journal starts. Refused (no longer the head, or the entry gone): returns 1 with
# queue_back set, for queue_reenter; nothing is pushed or merged. The QUEUE_LOSS_MAXth
# refusal refuses the landing, nothing landed. It waits for a hub that doesn't answer
# (landing/land-queue-cli.ts commit).
queue_commit() {
  [[ -n $queue_id ]] || return 0
  local rc=0
  node "$queue_cli" commit --id "$queue_id" || rc=$?
  ((rc)) || return 0
  if ((rc == 75)); then
    refuse_cause=fence refuse_why="the landing queue couldn't ask the hub for $branch's merge"
    exit 75
  fi
  queue_losses=$((queue_losses + 1))
  ((queue_losses < QUEUE_LOSS_MAX)) || refuse_cause=queue
  ((queue_losses < QUEUE_LOSS_MAX)) ||
    die "$branch lost the landing queue's lock before its merge: nothing landed; land again (it lost it $queue_losses times)"
  queue_back="$branch lost the landing queue's lock before its merge"
  return 1
}
# gate_to_commit → the gate, the last landing check and the queue's go for the merge;
# a refused go goes back to the queue (queue_reenter) and round again. The last two may
# wait long for the hub, so the tip must still be the one the gate passed.
gate_to_commit() {
  while :; do
    gate_then_unsynced
    gated_tip=$(git -C "$main" rev-parse "$branch")
    land_fence wait
    land_migrations
    if queue_commit; then
      same_tip
      return 0
    fi
    queue_reenter
  done
}
same_tip() {
  [[ $(git -C "$main" rev-parse "$branch") == "$gated_tip" ]] || {
    refuse_cause=tip-moved
    die "$branch's tip moved after its gate: nothing landed"
  }
}
# hub_held → after a journal step before the merge that waited for the hub (hub_waited):
# the landing check, the queue's go and the tip again, since another machine may have
# claimed the topic or taken the head meanwhile (a lease lapses in two minutes). One lost
# refuses: nothing is merged, and the journal goes (land_log_end).
hub_held() {
  [[ -n $hub_waited ]] || return 0
  hub_waited="" holding=1
  land_fence wait
  queue_commit || {
    refuse_cause=queue
    die "$branch lost the landing queue's head while the hub didn't answer: nothing landed; land again"
  }
  same_tip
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
  # The drift check's read of the trunk and the tip just before, if any: the context
  # gate reads these files again only when either has moved since (RISA-3465).
  changed_refs=$drift_refs landing_changed=$changed
  # The to-test file's commits: read only for a landing that writes one (render_to_test).
  commits=""
  [[ -z $want_to_test ]] ||
    commits=$(git -C "$main" log --first-parent --format='- %s (`%h`)' "$drift_ref..$branch" | grep -vE "\): merge (origin/)?$trunk( |\$)" | head -30 || true)
fi
checkline=${checkline:-}
# try_lines → the to-test file's "What to try" bullets (no "- "). A diff that is
# only docs and tooling (exempt_re: what needs no check) has no screen to open:
# the commands to try, from the main checkout. Anything else: the project's
# landing hook (its dev URL and sign-ins).
try_lines() {
  if [[ -n $changed ]] && ! grep -qEv "$exempt_re" <<< "$changed"; then
    local prd backlog tests
    prd=$prd_cmd backlog=$backlog_cmd
    tests=$(config_get commands.toolingTests 2>/dev/null) || tests=""
    echo "Only docs and tooling changed: no app screen to open. Try the commands the commits above name, in $main."
    ! grep -q '^loops/' <<< "$changed" || echo "The PRD tooling: \`$prd help\` lists its commands."
    ! grep -q '^backlog/' <<< "$changed" || echo "The backlog: \`$backlog\` lists it; \`$backlog help\` its commands."
    [[ -z $tests ]] || echo "Its tests: \`$tests\`."
    return 0
  fi
  landing_hook try "$main"
}
# render_to_test PR_URL → before the merge, the to-test file's body into the
# journal ($journal_body), with @@LANDED_AS@@ for the commit the merge makes,
# and its name: with the store holding reports ($planning), the stem
# (<date>-<time>-<topic>) in $to_test_stem; else to-test/<date>-<time>-<topic>.md
# in the main checkout, in $to_test_file. place_to_test writes it after the merge,
# a resume too.
render_to_test() {
  [[ -n $want_to_test ]] || return 0
  local slug stem file="" items open_items title unchecked=()
  slug=${topic//\//-}
  stem="$(date +%Y-%m-%d-%H%M)-$slug"
  [[ -n $planning ]] || file=$(free_to_test_file "$stem")
  mkdir -p "$journal_dir" 2>/dev/null || journal_body=$(mktemp "${TMPDIR:-/tmp}/risa-land-journal.XXXXXX")
  [[ -z $force ]] || unchecked+=("the check was skipped (--force)")
  [[ -z $noreview ]] || unchecked+=("merged without a clean Codex verdict (--no-review)")
  [[ -z $codex_off ]] || unchecked+=("$codex_off")
  [[ -z $head_pushed ]] || unchecked+=("$head_pushed")
  [[ $path != local ]] || unchecked+=("landed locally: no PR and no Codex review")
  [[ -z $unsynced_report ]] || unchecked+=("$unsynced_report")
  [[ -z $synced_report ]] || unchecked+=("$synced_report")
  [[ -z $cross_skipped ]] || unchecked+=("$cross_skipped")
  [[ -z $fence_skipped ]] || unchecked+=("$fence_skipped")
  [[ -z $queue_skipped ]] || unchecked+=("$queue_skipped")
  [[ $checkline != "none needed"* ]] || unchecked+=("no check ran: $checkline")
  unchecked+=("browser checks: land can't see which ran; the landing report says")
  # The topic's plain title: its PRD's (or plan's) first heading, on the branch (a
  # store topic's: the store's).
  title=$(plan_text prd "$branch" || plan_text plan "$branch" || true)
  title=$(head -1 <<< "$title")
  title=${title#\# }; title=${title#PRD: }; title=${title#Plan: }
  items=$(backlog_run list --all --prd "$topic" --json 2>/dev/null | node -e '
    let items = []; try { items = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch {}
    const rows = (st) => items.filter((i) => st.includes(i.status)).map((i) => `- ${i.id} ${i.title}`);
    console.log("ITEMS"); console.log(rows(["ready"]).join("\n") || "- (none marked done)");
    console.log("OPEN"); console.log(rows(["in-progress", "triaged", "inbox"]).join("\n") || "- (none)");
  ' 2>/dev/null || true)
  open_items=$(sed -n '/^OPEN$/,$p' <<< "$items" | sed 1d)
  items=$(sed -n '/^ITEMS$/,/^OPEN$/p' <<< "$items" | sed '1d;$d')
  {
    echo "# Landed: ${title:-$topic}"
    echo
    echo "$msg (topic \`$topic\`)"
    echo
    echo "- Branch: \`$branch\`, landed in \`$trunk\` as \`@@LANDED_AS@@\` on $(date '+%Y-%m-%d %H:%M')"
    [[ -z ${1:-} ]] || echo "- Pull request: $1"
    echo
    echo "## What landed"
    echo
    echo "${items:-- (none marked done)}"
    echo
    echo "## What changed"
    echo
    echo "${commits:-- (none)}"
    echo
    echo "## What to try, and where"
    echo
    try_lines | sed 's/^/- /'
    echo "- Changed files, to find the screen or tool:"
    sed 's/^/  - /' <<< "$(head -20 <<< "$changed")"
    echo
    echo "## What wasn't checked"
    echo
    {
      # "none needed" is said once, as the check that didn't run.
      [[ -z $checkline || $checkline == "none needed"* ]] || echo "- The check that ran: $checkline."
      [[ -z $tierline ]] || echo "- The landing's $tierline."
      printf -- '- %s\n' "${unchecked[@]}"
    } | awk '!seen[$0]++'
    echo
    if [[ -n $verdict_lines ]]; then
      echo "## What the skeptic said"
      echo
      printf '%s' "$verdict_lines"
      echo
    fi
    echo "## Follow-ups and still open"
    echo
    echo "${open_items:-- (none)}"
    echo
    echo "## After landing"
    echo
    next_steps | sed 's/^  /- /'
  } > "$journal_body" || { echo "couldn't write the to-test file's body ($journal_body)"; return 0; }
  if [[ -n $planning ]]; then to_test_stem=$stem; else to_test_file=$file; fi
}
# free_to_test_file STEM → the main checkout's to-test/STEM.md, or the first free
# STEM-2.md, STEM-3.md, ….
free_to_test_file() {
  local file="$main/to-test/$1.md" n=1
  while [[ -e $file ]]; do n=$((n + 1)); file="$main/to-test/$1-$n.md"; done
  echo "$file"
}
# place_to_test → after the merge, the to-test file from its body, naming the
# commit the landing made; one already there (written before a cut-off) stays.
# With $to_test_stem (the store holds reports), it goes into the store through
# `landings write` (idempotent: a resume writes no second one), its name kept in the
# journal (toTestName); a write that fails falls back to the checkout's file.
place_to_test() {
  [[ -n $want_to_test && (-n $to_test_file || -n $to_test_stem) ]] || return 0
  local commit with_sha why
  if [[ -n $to_test_name ]]; then
    echo "landing report: $to_test_name (inbox store) · open: ${prd_cmd} landings show $to_test_name (already written)"
    return 0
  fi
  if [[ -n $to_test_file && -e $to_test_file ]]; then echo "to-test file: $to_test_file (already written)"; return 0; fi
  [[ -e $journal_body ]] || { echo "couldn't write the to-test file: its body ($journal_body) is gone"; to_test_file=""; to_test_stem=""; return 0; }
  if [[ $path == pr ]]; then
    git -C "$main" fetch -q origin "$trunk" 2>/dev/null || true
    commit=$(git -C "$main" rev-parse --short "origin/$trunk" 2>/dev/null || git -C "$main" rev-parse --short "$trunk")
  else
    commit=$(git -C "$main" rev-parse --short "$trunk")
  fi
  if [[ -z $to_test_file ]]; then
    with_sha="${journal_body%.md}.landed.md"
    if sed "s/@@LANDED_AS@@/$commit/" "$journal_body" > "$with_sha" &&
      to_test_name=$( (cd "$main" && node "$land_here/landings.ts" write --name "$to_test_stem" --from "$with_sha") 2> "$with_sha.err"); then
      rm -f "$with_sha" "$with_sha.err"
      journal_note "toTestName=$to_test_name"
      kill_seam to-test-written
      echo "landing report: $to_test_name (inbox store) · open: ${prd_cmd} landings show $to_test_name"
      return 0
    fi
    why=$(grep -m1 '^landings: ' "$with_sha.err" 2>/dev/null || grep -m1 . "$with_sha.err" 2>/dev/null || true)
    why=${why#landings: }
    rm -f "$with_sha" "$with_sha.err"
    to_test_name=""
    echo "couldn't write the landing report to the store: ${why:-landings write failed}"
    to_test_file=$(free_to_test_file "$to_test_stem")
    journal_note "toTest=$to_test_file"
  fi
  mkdir -p "$(dirname "$to_test_file")" &&
    sed "s/@@LANDED_AS@@/$commit/" "$journal_body" > "$to_test_file" ||
    { echo "couldn't write $to_test_file"; to_test_file=""; return 0; }
  echo "to-test file: $to_test_file"
}
# landed_sha → the landed commit: origin's trunk on the PR path, else the trunk.
landed_sha() {
  if [[ $path == pr ]]; then
    git -C "$main" rev-parse "origin/$trunk" 2>/dev/null || git -C "$main" rev-parse "$trunk"
  else
    git -C "$main" rev-parse "$trunk"
  fi
}
# landed_facts → for the install and the restart, one read (RISA-3465): landed_at, the
# landed commit (landed_sha's), and the main checkout's HEAD: head_at, its commit, and
# head_ref, the ref it is on (HEAD when detached). Unread: landed_at is landed_sha's.
landed_at="" head_at="" head_ref=""
landed_facts() {
  local out="" ref=$trunk
  [[ $path != pr ]] || ref=origin/$trunk
  out=$(git -C "$main" rev-parse "$ref" HEAD --symbolic-full-name HEAD 2>/dev/null) ||
    { [[ $ref != "$trunk" ]] && out=$(git -C "$main" rev-parse "$trunk" HEAD --symbolic-full-name HEAD 2>/dev/null); } || out=""
  { read -r landed_at; read -r head_at; read -r head_ref; } <<< "$out" || true
  [[ -n $landed_at ]] || landed_at=$(landed_sha 2>/dev/null) || landed_at=""
}
# landing_session → the session a landing's notices come from.
landing_session() {
  case $branch in
    "$prd_prefix"*) echo "prd-$topic" ;;
    "$plan_prefix"*) echo "plan-${topic//\//-}" ;;
    "$hotfix_prefix"*) echo "hotfix-${topic//\//-}" ;;
    *) echo "${branch%%/*}-${topic//\//-}" ;;
  esac
}
# post_landed → after a code landing (the same test as the to-test file's: a
# prd/ or hotfix/ branch whose diff isn't Markdown only), the notice board's
# "landed, sync at your next wave boundary" line for six hours (attention/notice.ts),
# from the topic's session. A failure to post only warns: it never fails the landing.
post_landed() {
  [[ -n $want_to_test ]] || return 0
  local sha
  sha=$(git -C "$main" rev-parse --short "$(landed_sha)")
  post_notice "landed $branch in $trunk as $sha: sync at your next wave boundary (${prd_cmd} sync), not mid-wave" &&
    echo "notice posted: $topic landed as $sha (six hours)" ||
    echo "warning: couldn't post the landing notice (ignored)" >&2
  return 0
}
# post_notice TEXT → TEXT on the notice board for six hours, from the landing's session.
post_notice() {
  RISA_NOTICES_DIR=${RISA_NOTICES_DIR:-$loops/.notices} node "$(dirname "$0")/../attention/notice.ts" notice \
    --session "$(landing_session)" --topic "$topic" --for 360 "$1" >/dev/null 2>&1
}
# install_main → main_install (lib.sh) after a landing; when it couldn't install,
# a notice for the dev keeper. Never fails the landing.
install_main() {
  main_install "$landed_at" "$changed" && return 0
  post_notice "dependencies changed in $topic's landing; the main checkout needs its install by hand: $install_why" &&
    echo "notice posted for the dev keeper: the main checkout's install" ||
    echo "warning: couldn't post the install notice (ignored)" >&2
  return 0
}
# restart_services → after a landing, the restart of this machine's services that
# opt in (restartOnLand; jobs/service-landed.ts request): asked for when the main
# checkout is on the trunk and holds the landed commit (main_install's test), else
# a notice naming why, posted only when some service opts in. Never fails the
# landing; a resume asks again, and the later request replaces the first.
restart_services() {
  local sha=$landed_at off="" root_from notify
  [[ -n $sha ]] || { echo "warning: no landed commit to restart services on (ignored)" >&2; return 0; }
  if [[ $head_ref != "refs/heads/$trunk" ]]; then
    off="isn't on $trunk"
  elif [[ $sha != "$head_at" ]] && ! git -C "$main" merge-base --is-ancestor "$sha" HEAD 2>/dev/null; then
    off="isn't at the landed tip ${sha:0:7}"
  fi
  # Commands for the waiter, which runs them long after this landing: one prints the release to
  # restart from, one posts the notice piped to it.
  printf -v root_from 'node %q %q' "$land_here/../fleet/service-root.ts" "$main"
  printf -v notify 'env -u RISA_SESSION node %q notice "$(cat)" --for 360' "${land_here%/*}/attention/notice.ts"
  RISA_NOTICES_DIR=${RISA_NOTICES_DIR:-$loops/.notices} node "$land_here/../jobs/service-landed.ts" request \
    --main "$main" --sha "$sha" --root-from "$root_from" --notify "$notify" ${off:+--skip "the main checkout $off"} 2>&1 ||
    echo "warning: couldn't ask for the services' restart (ignored)" >&2
  return 0
}
# skeptic_report → before the merge: the topic's Codex declines join the verdicts,
# printed for the run-through report (a Markdown-only landing has no to-test file).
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
# code_gate → a topic wave lands only on its code review for the tip (landing/land-skeptic.ts
# code): a go or override passes (an override's line joins the report's verdicts);
# else --by-user passes, noted; with the row unread a clean Codex verdict passes too;
# else it refuses, cause code-review. Read afresh on every call, never cached by tip:
# skeptic_report's call at the pre-merge point sees a sync's new tip, and a blockers
# recorded for the same tip while the landing waited in the queue or CI (RISA-2247).
# A report line is added once, however many calls pass. Once called, land_sync calls
# it again on the synced tip (code_gate_read).
code_gate_read=""
code_gate() {
  code_gate_read=1
  code_gated || return 0
  local tip out rc=0 unread=""
  tip=$(git -C "$main" rev-parse "$branch")
  [[ $code_row != unread ]] || unread="the PRD row couldn't be read ($code_row_why)"
  out=$(node "$land_here/land-skeptic.ts" code --dir "$skeptic_dir" --topic "$topic" --tip "$tip" \
    --trunk "$drift_ref" --repo "$main" --docs "$docs_re") || rc=$?
  if ((rc == 0)); then
    [[ -z $unread ]] || out+="; $unread"
    echo "$out"
    [[ $out != "code review: override "* || $verdict_lines == *"- $out"$'\n'* ]] || verdict_lines+="- $out"$'\n'
    return 0
  fi
  ((rc == 1)) || { refuse_cause=code-review; die "the code gate couldn't be read (landing/land-skeptic.ts code exited $rc: ${out:-no output}); not a no-go: rerun once it reads"; }
  if [[ -n $unread && ${state:-} == clean && ${head:-} == "$tip" ]]; then
    echo "code review: none for ${tip:0:7}; landing on Codex's clean verdict: $unread"
    return 0
  fi
  if [[ -n $byuser ]]; then
    local noted="- code review: none for ${tip:0:7}, landed on the user's word (--by-user)"$'\n'
    [[ $verdict_lines == *"$noted"* ]] || verdict_lines+=$noted
    echo "code review: none for ${tip:0:7}: landing on the user's word (--by-user)"
    return 0
  fi
  [[ -z $unread ]] || out+=" (${unread}: a clean Codex verdict on the tip would pass it too)"
  refuse_cause=code-review
  die "$out"
}
# code_topic → the topic a code review of this branch is recorded under: a hotfix's
# worktree name (hotfix-<name>, commands/here.ts topicOf's answer there), else the topic (RISA-2329).
code_topic() {
  [[ $branch == "$hotfix_prefix"* ]] && echo "hotfix-${topic//\//-}" || echo "$topic"
}
# mark_landed → the next landing's declines (and a hotfix's code rounds) start after
# this one. Never fails it.
mark_landed() {
  local t
  for t in "$topic" $([[ $(code_topic) == "$topic" ]] || code_topic); do
    node "$(dirname "$0")/land-skeptic.ts" landed --dir "$skeptic_dir" --topic "$t" 2>/dev/null ||
      echo "warning: couldn't mark the landing in the skeptic store (ignored)" >&2
  done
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
# drop_quarantine amend|commit → the quarantine lines naming the items this landing
# closes ($closing) leave the main checkout's trunk (RISA-1416; landing/land-quarantine.ts,
# the list read as tidy reads it): `amend` folds them into the local merge commit
# just made, `commit` (the PR path, after dev-sync) is a trunk commit of the list
# alone, pushed (never forced; a refused push leaves it for the next push of the
# trunk). A list with hand edits in the main checkout stays as it is. Never fails
# the landing.
drop_quarantine() {
  local list removed
  list=$(config_get paths.quarantine 2>/dev/null || true)
  [[ -n $list && -n $closing && -e $main/$list ]] || return 0
  if ! git -C "$main" diff --quiet HEAD -- "$list" 2>/dev/null; then
    echo "warning: $list has uncommitted edits in $main: its lines for $closing stay (remove them by hand)" >&2
    return 0
  fi
  removed=$(node "$(dirname "$0")/land-quarantine.ts" "$main/$list" "$closing") || {
    echo "warning: couldn't read $list for the lines of $closing (ignored)" >&2
    return 0
  }
  [[ -n $removed ]] || return 0
  if [[ $1 == amend ]]; then
    git -C "$main" add -- "$list" && git -C "$main" commit -q --amend --no-edit --no-verify ||
      { echo "warning: couldn't add the quarantine's change to the merge commit; $list is left changed in $main" >&2; return 0; }
  else
    git -C "$main" add -- "$list" &&
      git -C "$main" commit -q --no-verify -m "chore(${topic//\//-}): drop the quarantine lines of ${closing//,/, } (landed)" -- "$list" ||
      { echo "warning: couldn't commit the quarantine's change; $list is left changed in $main" >&2; return 0; }
    git -C "$main" push --quiet origin "refs/heads/$trunk:refs/heads/$trunk" 2>/dev/null ||
      echo "warning: couldn't push $trunk's quarantine commit to origin: it goes with the next push" >&2
  fi
  echo "dropped from $list, its items landed:"
  sed 's/^/  /' <<< "$removed"
}
# quarantine_owed → whether the main checkout's quarantine list has lines naming the
# items this landing closes (landing/land-quarantine.ts on a copy: nothing changes).
quarantine_owed() {
  local list tmp out=""
  list=$(config_get paths.quarantine 2>/dev/null || true)
  [[ -n $list && -n $closing && -e $main/$list ]] || return 1
  tmp=$(mktemp "${TMPDIR:-/tmp}/risa-land-quarantine.XXXXXX")
  cp "$main/$list" "$tmp" && out=$(node "$(dirname "$0")/land-quarantine.ts" "$tmp" "$closing" 2>/dev/null) || out=""
  rm -f "$tmp"
  [[ -n $out ]]
}
# quarantine_commit WHY → the PR path's quarantine commit: dev-sync (the local trunk up
# to GitHub's merge), then drop_quarantine commit under the backlog lock; once made,
# `quarantined` in the journal, so the dev-sync step doesn't make it twice. Returns 1,
# nothing recorded, when dev-sync stopped.
quarantine_commit() {
  (dev_sync "$1") || return 1
  (with_backlog_lock drop_quarantine commit) || echo "warning: the quarantine's lines for $closing stay (ignored)" >&2
  quarantined=1
  journal_note quarantined=1
}
# quarantine_at_head → in the landing queue, a PR landing's quarantine commit, owed,
# right after its merge and before it leaves (RISA-1578): the next head's gate never
# sees the trunk move under it. dev-sync stopped: the dev-sync step tries again.
quarantine_at_head() {
  [[ -n $queue_id ]] && quarantine_owed || return 0
  kill_seam quarantine
  quarantine_commit "$branch at the landing queue's head" ||
    echo "warning: dev-sync stopped at the landing queue's head: the quarantine commit waits for the dev-sync step" >&2
}
# quarantine_resume → a resume at dev-sync that still owes the quarantine commit (no
# `quarantined` in the journal), with the queue live: enters the queue as an ordinary
# entry, takes its go (`commit`), makes the commit at the head and leaves. Not live, or
# nothing owed: nothing (the dev-sync step commits, as today).
quarantine_resume() {
  quarantine_owed || return 0
  read_queue_live
  [[ -n $queue_live ]] || return 0
  echo "the quarantine commit for $closing is still owed: into the landing queue for it"
  queue_join
  until queue_commit; do
    echo "$queue_back: back to the landing queue"
    queue_back=""
    queue_join
  done
  quarantine_commit "$branch at the landing queue's head" || true
  queue_leave
}
# mark_hotfix_items → after a hotfix/ landing, each in-progress item its commit subjects
# name lands with the commit naming it, its owner cleared (backlog hotfix-landed,
# RISA-1744): the item may be another topic's, which no sweep of this branch reaches.
# Never fails the landing; a resume runs it again.
mark_hotfix_items() {
  [[ $branch == "$hotfix_prefix"* ]] || return 0
  local out
  if out=$(cd "$main" && backlog_run hotfix-landed "$branch" "${tip:-$branch}" 2>&1); then
    out=${out##*$'\n'}
    [[ $out == "landed: none" ]] || echo "Hotfix items $out"
  else
    echo "warning: couldn't mark the items $branch names landed (${out##*$'\n'}): \`$(tool_command backlog) hotfix-landed $branch ${tip:-$branch}\`" >&2
  fi
}
# mark_topic_done → after a prd/ landing, the topic's done flag when this was its
# last landing (B-431): its plan (the landed tip's) has no slice left, its row
# isn't standing or done already, and every one of its items is landed. So a
# 'landed' commit written after the land can't leave the row planned for the
# dispatcher to start again. Never fails the landing; a resume runs it again.
mark_topic_done() {
  [[ $branch == "$prd_prefix"* ]] || return 0
  local plan left rows flags items
  plan=$(plan_text plan "${tip:-$branch}") || return 0
  left=$(node "$(dirname "$0")/landed.ts" slices-left /dev/stdin <<< "$plan") || return 0
  [[ -z $left ]] || return 0
  rows=$(cd "$main" && backlog_run prd list --json 2>/dev/null) || return 0
  flags=$(node "$(dirname "$0")/landed.ts" done-flags "$topic" <<< "$rows") || return 0
  if ! items=$(cd "$main" && backlog_run list --all --prd "$topic" --json 2>/dev/null |
    node "$(dirname "$0")/landed.ts" items-left 2>/dev/null); then
    echo "Not marking $topic done: no slice is left, but ${items:-its items (unreadable)} aren't landed"
    return 0
  fi
  if (cd "$main" && backlog_run prd set "$topic" "flags=$flags" >/dev/null); then
    echo "Marked $topic done in the PRD registry (its last landing: no slice left, every item landed)"
    announce_checkpoints
  else
    echo "warning: couldn't mark $topic done ($(tool_command backlog) prd set $topic flags=$flags)" >&2
  fi
}
# announce_checkpoints → once mark_topic_done marked $topic done (once per topic, so
# once per row): the held follow-on rows after it now due their checkpoint
# (scheduling/checkpoint-due.ts, on the backlog's config as backlog_run reads it), echoed and
# messaged to this project's backlog session. Never fails the landing.
announce_checkpoints() {
  local lines
  lines=$(
    # shellcheck source=backlog-config.sh
    source "$loops_lib_dir/backlog-config.sh"
    backlog_config "$loops_lib_dir/.." || exit 2
    cd "$main" && node "$loops_lib_dir/scheduling/checkpoint-due.ts" --followed "$topic" 2>/dev/null
  ) || return 0
  [[ -n $lines ]] || return 0
  echo "$lines"
  node "$loops_lib_dir/commands/message-front.ts" message "$project_name" "$lines" --main "$main" >/dev/null 2>&1 ||
    echo "warning: couldn't message the backlog session the checkpoints due above" >&2
  return 0
}
# next_steps → what the main checkout needs after the landing.
next_steps() {
  # Already after the landing: the hook's notes (shared with landing/ready.sh's report) drop their "after landing".
  landing_hook notes <<< "$changed" | sed 's/ after landing$//; s/^/  /'
  # The landing pushed it (push_local_landing): a push by hand only when origin refused
  # it twice (local_only).
  [[ $path == local && -n $local_only ]] && echo "  publish it with: git -C $main push origin $trunk"
  [[ -z $local_only ]] || echo "  $local_only"
  if [[ $branch == "$prd_prefix"* ]]; then echo "  when the whole PRD is done: ${prd_cmd} rm $name"; else echo "  then: ${prd_cmd} rm $name"; fi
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
# step_idle STEP → whether STEP has nothing to do on this landing (each step's own
# guard: no to-test file, no notice, no flakes, no splits outside prd/ and hotfix/).
step_idle() {
  case $1 in
    to-test) [[ -z $want_to_test || (-z $to_test_file && -z $to_test_stem) ]] ;;
    notice) [[ -z $want_to_test ]] ;;
    flakes) [[ $gate_flakes != 1 ]] ;;
    splits) [[ $branch != "$prd_prefix"* && $branch != "$hotfix_prefix"* ]] ;;
    *) return 1 ;;
  esac
}
# finish_from STEP → the steps after the merge, from STEP on, each recorded
# first; then the journal goes. Steps with nothing to do (step_idle) in a row share
# their first one's record, so a resume runs only those again (RISA-3465).
# Exits: 0, or 5 when the flakes weren't all filed.
finish_from() {
  local steps s go="" retry idle_recorded=""
  steps="mark to-test notice flakes splits"
  [[ $path != pr ]] || steps="mark to-test notice dev-sync flakes splits"
  filed=0
  for s in $steps; do
    [[ -n $go || $s == "$1" ]] || continue
    go=1
    if ! step_idle "$s"; then
      journal_step "$s"
      idle_recorded=""
    elif [[ -z $idle_recorded ]]; then
      journal_step "$s"
      idle_recorded=1
    else
      kill_seam "$s"
      journal_at=$s
    fi
    case $s in
      mark) mark_landed ;;
      to-test) place_to_test ;;
      notice)
        # Its step ran before a cut-off: a resume doesn't post it twice.
        if [[ -n $noticed ]]; then echo "notice: its step ran before the cut-off"; else post_landed && { [[ -z $want_to_test ]] || journal_note noticed=1; } || true; fi
        ;;
      dev-sync)
        retry=$(flake_retry)
        # A resume that still owes the quarantine commit makes it in the landing queue.
        [[ -z $resume || -n $quarantined ]] || quarantine_resume
        (dev_sync "$branch") || {
          refuse_cause=queue
          die "PR #$number is merged on GitHub, but dev-sync stopped: fix what it says, then \`${prd_cmd} land --resume $branch\` (it syncs dev${retry:+, then files the flakes: \`$retry\`})"
        }
        # The closed items' quarantine lines: GitHub made the merge commit, so a trunk
        # commit of its own; made already at the queue's head (quarantined), not again.
        [[ -n $quarantined ]] ||
          (with_backlog_lock drop_quarantine commit) || echo "warning: the quarantine's lines for $closing stay (ignored)" >&2
        ;;
      flakes) file_flakes || filed=$? ;;
      splits)
        # Its step ran before a cut-off: a resume doesn't file twice.
        if [[ -n $split_filed ]]; then echo "splits: its step ran before the cut-off"; else file_splits && { step_idle splits || journal_note splitsFiled=1; }; fi
        ;;
    esac
  done
  [[ -n $go ]] || { refuse_cause=resume; die "no step $1 to finish from on the $path path"; }
  mark_hotfix_items
  mark_topic_done
  # A landing that changes dependencies brings the main checkout's install up to
  # date when that's safe, else posts a notice (install_main; B-432).
  landed_facts
  install_main
  # Services that opt in restart on the landed code (restart_services; RISA-1298).
  restart_services
  journal_drop || exit 3
  next_steps
  exit "$filed"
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
  [[ $branch != "$plan_prefix"* || -n ${plan_idle:-} ]] || plan_finish --branch "$branch"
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
  drop_quarantine amend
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
# Origin's repository, asked once here: gh_repo keeps it in _gh_repo, which every $(…) and
# script below inherits; asked first inside one, each asks again (RISA-3652). A failure
# stays quiet: the call that needs it asks again and refuses as it did.
gh_repo >/dev/null 2>&1 || true
number=$(pr_for "$branch") || { refuse_cause=gh; die "gh couldn't list $branch's PRs (gh auth status?)"; }
# No open PR: land opens it with landing/pr.sh (RISA-1517), which pushes the trunk and the
# branch and prints the PR's URL; land has judged the drift already. When landing/pr.sh
# fails, or there is still none, it stops as before.
if [[ -z $number ]]; then
  echo "no open PR from $branch into $trunk: opening it (${prd_cmd} pr $what)"
  pr_args=(-m "$msg")
  [[ -z $tier ]] || pr_args+=(--tier "$tier")
  [[ -z $why ]] || pr_args+=(--why "$why")
  if _gh_repo=${_gh_repo:-} bash "$land_here/pr.sh" "$branch" "${pr_args[@]}"; then
    number=$(pr_for "$branch") || { refuse_cause=gh; die "gh couldn't list $branch's PRs (gh auth status?)"; }
  else
    echo "pr.sh couldn't open the PR (above)" >&2
  fi
fi
[[ -n $number ]] || { refuse_cause=gh; die "no open PR from $branch into $trunk: open it with \`${prd_cmd} pr $what\`"; }
# pr_read_head POLL WHAT → head, state, url and line (Codex's verdict in a line) from PR
# #number, in one codex-review.ts run a read (RISA-4678), never kept for the next (dying with
# WHAT, cause gh, when gh can't read it). Just after a push (land_sync's, or the head push
# below), GitHub may still name the old head for a moment: with POLL set it reads
# again, up to 5 more times RISA_LAND_HEAD_SLEEP seconds apart (2; the tests' 0),
# until the head is the tip (RISA-1530, RISA-1612).
pr_read_head() {
  local tries=0 raw fields
  while :; do
    raw=$(pr_state "$number") || { refuse_cause=gh; die "$2"; }
    # A failed run stops the landing here (set -e), and so does one that printed no verdict.
    fields=$(node "$(dirname "$0")/codex-review.ts" --repo="$main" --trunk="$drift_ref" --docs="$docs_re" --fields <<< "$raw")
    [[ $fields == *$'\n'*$'\n'*$'\n'?* ]] || { refuse_cause=codex; die "codex-review.ts printed no verdict on PR #$number: nothing landed"; }
    { read -r head; read -r state; read -r url; } <<< "$fields"
    line=${fields#*$'\n'*$'\n'*$'\n'} # the rest: a git error in it can span lines
    [[ $head != "$tip" && -n $1 && $tries -lt 5 ]] || break
    tries=$((tries + 1))
    sleep "${RISA_LAND_HEAD_SLEEP:-2}"
  done
}
# pr_ready → the PR's checks on the branch's local tip: its head (pushed under
# --no-review), Codex's verdict, and the merge pinned to that tip. Run again after
# land_sync moves the tip (pr_read).
pr_ready() {
  local poll=""
  tip=$(git -C "$main" rev-parse "$branch")
  ((land_syncs == 0)) || poll=1
  pr_read_head "$poll" "gh couldn't read PR #$number"
  # A stale PR head: land pushes the tip (never forced) and reads the PR again. Under
  # --no-review there's no Codex verdict to protect, nor where none is needed (no_codex: the
  # PR's type is off, or an unread row's branch, which its code review can land); else
  # (stale_pushed, RISA-3669) Codex is asked about the pushed tip below (rereview_synced),
  # as after a sync. A failed push refuses.
  local no_codex="" topic_wave="" no_row=""
  codex_off=""
  if code_gated; then
    [[ $code_row == unread ]] || topic_wave=1
    [[ -n $topic_wave ]] || no_row=1 no_codex="its code review names the local tip"
  fi
  codex_asked || {
    no_codex="its code review names the local tip"
    codex_off="no Codex review: turned off by $codex_why"
  }
  stale_pushed=""
  if [[ $head != "$tip" ]]; then
    [[ -n $noreview$no_codex ]] || stale_pushed=1
    git -C "$main" push --quiet origin "refs/heads/$branch:refs/heads/$branch" || {
      local next="if origin's copy has moved, find out why first"
      [[ -z $stale_pushed ]] ||
        next+=", then push it (\`${prd_cmd} pr $what\`), let Codex review it (\`${prd_cmd} review $what --wait\`) and land"
      refuse_cause=stale-head
      die "PR #$number's head is ${head:0:7}, not $branch's local tip ${tip:0:7}, and the push failed (it is never forced: $next)"
    }
    if [[ -n $stale_pushed ]]; then
      echo "PR #$number's head was ${head:0:7}: land pushed $branch's local tip ${tip:0:7} to it, for Codex to review"
    else
      head_pushed="PR #$number's head was ${head:0:7}: land pushed $branch's local tip ${tip:0:7} to it (${no_codex:---no-review})"
      echo "$head_pushed"
    fi
    pr_read_head 1 "gh couldn't read PR #$number after the push"
    [[ $head == "$tip" ]] || refuse_cause=stale-head
    [[ $head == "$tip" ]] ||
      die "PR #$number's head is ${head:0:7} after the push, not $branch's local tip ${tip:0:7}: nothing landed; run land again"
  fi
  # A topic wave's code review is read first: with none, it refuses here, naming the round,
  # with no wait for Codex.
  [[ -z $topic_wave || $state == clean ]] || code_gate
  # A clean verdict that only land's own sync staled (RISA-2245), or a verdict on the
  # stale head land just pushed over (RISA-3669): ask Codex again and wait here, the
  # queue's place held, rather than refuse and rejoin at the back. A review still running
  # on the head (or none taken up yet: waiting) is waited for the same way, unasked
  # (RISA-3763). Never under --no-review, with no_codex, or on a Markdown-only prd/ diff.
  if [[ ($state == stale || $state == waiting) && -z $noreview$no_codex ]] &&
    ! { [[ $branch == "$prd_prefix"* ]] && docs_only "$drift_ref" "$branch"; }; then
    if [[ $state == waiting ]]; then
      rereview_synced running
    elif [[ -n $stale_pushed || (-n ${sync_reread:-} && ${verdict_before:-} == clean) ]]; then
      rereview_synced
    fi
  fi
  verdict_before=$state
  if [[ $state != clean && $branch == "$prd_prefix"* ]] && docs_only "$drift_ref" "$branch"; then
    echo "$line: no Codex verdict needed, the diff against $drift_ref is Markdown only (PR #$number is open with the local tip as its head)"
  elif [[ -n $topic_wave && -n $codex_off ]]; then
    echo "codex: not asked (turned off by $codex_why; its code review gates it)"
  elif [[ -n $codex_off && -z $no_row && $state != clean ]]; then
    credits_gate "Codex's review is turned off by $codex_why"
  elif [[ -n $topic_wave ]] && codex_cannot; then
    echo "$line: landing on its code review alone"
  elif [[ -n $no_codex && $state != clean ]]; then
    echo "$line: not gating on its own (the PRD row couldn't be read: a code go for the tip or a clean verdict lands it)"
  elif [[ $state != clean ]]; then
    [[ -n $noreview ]] || refuse_cause=codex
    [[ -n $noreview ]] ||
      die "Codex's verdict on PR #$number isn't clean ($line): \`${prd_cmd} review $what\`; --no-review needs a skeptic's go (--skeptic <id>) or --by-user"
    # A re-read after land_sync: the user's word holds and is noted once; a
    # skeptic's go names a tip, and carries to the synced one over plain trunk
    # merges and docs (land-skeptic.ts landCarriedGo; RISA-2534).
    if [[ $state == out-of-credits ]]; then
      credits_gate "Codex is out of credits"
    elif [[ -z ${pr_read:-} || -z $byuser ]]; then
      # A code go stands in only while Codex is out of credits on the tip: the refusal
      # names Codex's state, a review running again apart (RISA-2656).
      authorize no-review "$tip" "Codex isn't out of credits on ${tip:0:7} ($line), so a code skeptic's go doesn't stand in"
    fi
    echo "$line: merging without a clean review (--no-review)"
  else
    codex_off=""
    echo "$line"
  fi
  repo=$(gh_repo) || { refuse_cause=gh; die "gh couldn't name origin's repository"; }
  merge=(host_cli gh pr merge "$number" -R "$repo" --merge --subject "$msg" --match-head-commit "$tip" --delete-branch)
  pr_read=1
}
# codex_cannot → succeeds when no Codex review of the head is coming: out of credits, or
# the repo has no environment at Codex.
codex_cannot() { [[ $state == out-of-credits || $state == no-environment ]]; }
# credits_gate WHY → Codex out of credits under --no-review, or turned off for the PR's type
# (RISA-4567), on a standing row's branch or a hotfix/ one (RISA-2329; WHY says which):
# the code skeptic's review of the tip stands in for Codex, as a topic wave's does (landing/land-skeptic.ts credits): a go or override passes, noted once
# (a code id given by --skeptic decides: one for another tip refuses, naming it; RISA-2656); else
# the user's word (--by-user); else it refuses, cause code-review, naming the review to
# run. Read on every pr_ready, so a sync's new tip needs its own go (or a carried one).
# A hotfix's review is its worktree's topic (code_topic), as `skeptic record` there names it.
credits_gate() {
  local because=$1 out rc=0 noted id ids=()
  for id in $skeptics; do ids+=(--id "$id"); done
  out=$(node "$land_here/land-skeptic.ts" credits --dir "$skeptic_dir" --topic "$(code_topic)" --tip "$tip" \
    --trunk "$drift_ref" --repo "$main" --docs "$docs_re" "${ids[@]}") || rc=$?
  if ((rc == 0)); then
    noted="- ${noreview:+\`--no-review\`: }$because; $out"$'\n'
    [[ $verdict_lines == *"$noted"* ]] || verdict_lines+=$noted
    echo "$out"
    return 0
  fi
  ((rc == 1)) || { refuse_cause=code-review; die "the code gate couldn't be read (landing/land-skeptic.ts code exited $rc: ${out:-no output}); not a no-go: rerun once it reads"; }
  if [[ -n $byuser ]]; then
    noted="- ${noreview:+\`--no-review\`: }$because and no code review is recorded for ${tip:0:7}: landed on the user's word (--by-user)"$'\n'
    [[ $verdict_lines == *"$noted"* ]] || verdict_lines+=$noted
    echo "code review: none for ${tip:0:7}: landing on the user's word (--by-user)"
    return 0
  fi
  local said="a topic wave lands on a go for its tip"
  local instead="$because, so $branch lands on the code skeptic's go for its tip instead"
  refuse_cause=code-review
  die "${out/"$said"/$instead}"
}
# rereview_synced → the review `review --again --wait` makes (landing/review.sh), of the synced
# head (or the tip land pushed over a stale head, stale_pushed), waited for inside this
# landing (up to RISA_LAND_REVIEW_WAIT minutes, 20), so the queue's holder keeps its
# place; then the PR read again. A finding, a timeout or out of credits refuses, naming
# this step. With `running` (a waiting verdict: Codex is on the head, or hasn't taken it
# up yet) it only waits, `review --wait` with no --again: a second `@codex review` is noise,
# and review.sh's own take-up limit ends a wait for a review that never starts (RISA-3763).
rereview_synced() {
  local rc=0 wait=${RISA_LAND_REVIEW_WAIT:-20} why after="its sync" again=(--again)
  [[ -z $stale_pushed ]] || after="its push"
  if [[ ${1:-} == running ]]; then
    again=()
    echo "$line: Codex is still reviewing ${tip:0:7}, so land waits (up to $wait min) in its place"
  elif [[ -n $stale_pushed ]]; then
    echo "$line: land pushed the local tip over a stale PR head, so it asks Codex to review ${tip:0:7} and waits (up to $wait min) in its place"
  else
    echo "$line: land's sync staled a clean verdict, so it asks Codex to review ${tip:0:7} and waits (up to $wait min) in its place"
  fi
  _gh_repo=${_gh_repo:-} bash "$land_here/review.sh" "$branch" ${again[@]+"${again[@]}"} --wait "$wait" || rc=$?
  pr_read_head 1 "gh couldn't read PR #$number after Codex's review"
  [[ $head == "$tip" ]] || refuse_cause=stale-head
  [[ $head == "$tip" ]] ||
    die "PR #$number's head moved to ${head:0:7} while Codex reviewed $branch's tip ${tip:0:7}: nothing landed; find out why, then land again"
  [[ $state != clean ]] || return 0
  # No review is coming: a topic wave's code review lands it (pr_ready), a fix topic's builder's too.
  if [[ $code_row == topic || $code_row == builder ]] && codex_cannot; then return 0; fi
  case $rc in
    1) why="Codex found findings on it" ;;
    4) why="Codex is out of credits" ;;
    75) why="no review of it within $wait min" ;;
    *) why="review.sh exited $rc" ;;
  esac
  local step="the re-review land asked for after $after"
  [[ ${1:-} != running ]] || step="Codex's review of ${tip:0:7}, after waiting for Codex's running review,"
  refuse_cause=codex
  die "$step isn't clean ($why; $line): nothing landed; \`${prd_cmd} review $what\`, then land again"
}
pr_ready
code_gate
queue_enter
gate_to_commit
[[ -z $unsynced_line ]] || merge+=(--body "$unsynced_line")
skeptic_report
if [[ ${RISA_PR_THROWAWAY:-} == 1 ]]; then
  echo "RISA_PR_THROWAWAY: every refusal passed; stopping before the merge. It would push $trunk, then run:"
  [[ -z $unsynced_report ]] || echo "$unsynced_report"
  printf ' %q' "${merge[@]:1}"; echo # the gh command, without host_cli
  exit 0
fi

journal_start push
hub_held
land_push_trunk
# merge_pr → the merge ("${merge[@]}"), tried again on a transient GitHub error up
# to merge_tries in all; after each such error the PR's state is read first, and a
# MERGED one counts as merged (a 502 can land the merge). False on any other error,
# or when the tries run out.
merge_tries=3
merge_pr() {
  local try=1 f err prs
  f=$(mktemp "${TMPDIR:-/tmp}/risa-land-merge.XXXXXX")
  while :; do
    "${merge[@]}" 2>"$f" && { rm -f "$f"; return 0; }
    err=$(<"$f")
    [[ -z $err ]] || printf '%s\n' "$err" >&2
    gh_transient "$err" || { rm -f "$f"; return 1; }
    /bin/sleep "${RISA_LAND_MERGE_SLEEP:-$((2 * try))}"
    prs=$(host_cli gh pr view "$number" -R "$repo" --json state -q .state 2>/dev/null) || prs=""
    if [[ $prs == MERGED ]]; then
      echo "PR #$number merged despite GitHub's error"
      rm -f "$f"
      return 0
    fi
    ((try < merge_tries)) || { rm -f "$f"; return 1; }
    try=$((try + 1))
    echo "a transient GitHub error on the merge: trying again ($try/$merge_tries)" >&2
  done
}
journal_step merge
hub_held
merge_pr || {
  refuse_cause=gh
  die "gh couldn't merge PR #$number ($url): see the PR, then \`${prd_cmd} land --resume $branch\` (it finishes the landing if the merge went in, else undoes it)"
}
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
