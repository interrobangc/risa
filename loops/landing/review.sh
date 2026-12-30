#!/usr/bin/env bash
# Codex's review of a branch's open PR into dev: the verdict on its current
# head (landing/codex-review.ts) and the open findings. A clean verdict carries over
# a dev merge that leaves the PR's diff alone (the three rules there), and
# commits after it that change only Markdown (landing-lib.sh's docs_re, as land.sh),
# even while Codex reviews the new head, so a sync needs no new wait; --again
# asks for a review of the head (--again --wait waits for that one), and --wait on a stale
# verdict that doesn't carry asks once per head by itself (Codex reviews a PR's
# first push by itself, a later push only when asked).
#
#   review.sh <topic|branch> [--json] [--wait [min]] [--again] [--reply <threadId> <text>]… [--resolve <threadId>]…
#
#   (no option)        print the verdict and the findings (priority, file:line,
#                      title, thread link and id)
#   --json             print the verdict as JSON instead
#   --again            comment "@codex review" on the PR first (Codex reviews
#                      a later push only when asked). Alone it only asks: the
#                      last verdict is no answer to it, so it says so and exits 2
#                      (--json: that verdict with state "waiting"). With
#                      --wait, it first waits (up to 5 min, REVIEW_TAKE_UP
#                      seconds) for Codex to take it up, and exits 75 if it never
#                      does, then waits for the answer
#   --reply <id> <text>  reply on a thread first (before any --resolve, so
#                      --reply X "why" --resolve X answers and closes it in one
#                      call); repeatable. A call with a --reply or --resolve
#                      still prints the verdict, then exits 0 once its acts
#                      succeed (3 when one fails), unless it also has --wait or
#                      --again, so && chains of them run through
#   --resolve <id>     resolve a thread first: a fixed finding (Codex leaves its
#                      threads open, outdated) or a declined one (reply on the
#                      thread with the reason first); repeatable, and exits as
#                      --reply does
#   --wait [min]       poll every 60 s (RISA_REVIEW_POLL) until Codex has
#                      answered on the head (clean, carried or not, or findings), for up to min
#                      minutes (default 20); a waiting verdict keeps it waiting,
#                      a stale one (not carried) first asks again once per head, as
#                      --again (exit 75 if Codex never takes it up); one already asked
#                      (pr's ask) is given that time first, with no second ask; out of
#                      credits or no environment ends it at once (no review is
#                      coming). Codex answering with an error of its own ("Something
#                      went wrong") is asked once more; a second one ends it, exit 75
#                      (RISA-5012). Run it in the background.
#
# With --json, stdout carries only the verdict; progress lines go to stderr.
# A topic means prd/<topic>; prd/, hotfix/ and other branches are taken as given.
# Each answer on a head goes to the run log once (landing/run-log.ts), for prd metrics.
# Out of credits files the user one report per outage, and a real review after
# it one more (landing/codex-credits.ts: the mark in .loops/.codex-credits.json).
# Exit status: 0 clean, 1 findings, 2 waiting or stale (and --again without
# --wait, which only asks), 4 out of credits (Codex
# answered with its usage-limit comment, or its review is turned off for this fix topic
# or hotfix by `codexReview`), 5 no environment (Codex answered that
# the repo has no environment at Codex: not a review, so no run-log answer nor
# credits mark, RISA-2279), 75 when --wait times out, 3 for
# too long to read whole (landing/codex-review.ts's too-long: never clean) or
# anything else (no open PR, gh failing, a bad argument). A call with a --reply
# or --resolve and neither --wait nor --again exits 0 once its acts succeed,
# whatever the verdict: the acts are what it asked for (RISA-1996).
set -euo pipefail
# shellcheck source=shared/lib.sh
source "$(dirname "$0")/../shared/lib.sh"
# shellcheck source=landing-lib.sh
source "$(dirname "$0")/landing-lib.sh"
# shellcheck source=codex-type.sh
source "$(dirname "$0")/codex-type.sh"
use_node || true

fail() { echo "$*" >&2; exit 3; }
# say LINE… → a progress line: stdout, or stderr with --json (stdout is the verdict).
say() { if ((json)); then echo "$*" >&2; else echo "$*"; fi; }

what="" json=0 wait="" again=0 resolve=() reply=()
while (($#)); do
  case $1 in
    --json) json=1 ;;
    --again) again=1 ;;
    --reply)
      [[ -n ${2:-} && $2 != -* ]] || fail "--reply needs a thread id and a text"
      [[ -n ${3:-} && $3 != -* ]] || fail "--reply $2 needs a text (not starting with -)"
      reply+=("$2" "$3")
      shift 2
      ;;
    --resolve) [[ -n ${2:-} && $2 != -* ]] || fail "--resolve needs a thread id"; resolve+=("$2"); shift ;;
    --wait)
      wait=20
      if [[ ${2:-} =~ ^[0-9]+$ ]]; then wait=$2; shift; fi
      ((wait > 0)) || fail "--wait takes whole minutes over 0"
      ;;
    -*) fail "review: unknown option $1 (--json, --wait [min], --again, --reply <threadId> <text>, --resolve <threadId>)" ;;
    *) [[ -z $what ]] || fail "review: one branch or topic"; what=$1 ;;
  esac
  shift
done
[[ -n $what ]] || what=$(topic_of "$(here_name)")
[[ -n $what ]] || fail "which branch? (${prd_cmd} review <topic|branch>)"
branch=$(pr_branch "$what")
# ref: what git reads of it (landing-lib.sh).
ref=$(landing_ref "$branch" apart) || fail "no landing's worktree at $RISA_LANDING_TREE"
export -n RISA_LANDING_TREE

# The repo's name once, in this shell: gh_repo's cache set in a $(…) is lost, a host start per read.
_gh_repo=$(gh_repo) || fail "gh couldn't read the repo's name (gh auth status?)"
number=$(pr_for "$branch") || fail "gh couldn't list $branch's PRs (gh auth status?)"
[[ -n $number ]] || fail "no open PR from $branch into $trunk (${prd_cmd} pr ${branch#"$prd_prefix"})"

# Replies first: a declined finding gets its reason before its thread closes.
for ((i = 0; i < ${#reply[@]}; i += 2)); do
  id=${reply[i]}
  # shellcheck disable=SC2016
  host_cli gh api graphql -f id="$id" -f body="${reply[i + 1]}" \
    -f query='mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { id } } }' \
    >/dev/null || fail "couldn't reply on thread $id"
  say "replied $id"
done
for id in ${resolve[@]+"${resolve[@]}"}; do
  # shellcheck disable=SC2016
  out=$(host_cli gh api graphql -f id="$id" -f query='mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }' \
    -q '.data.resolveReviewThread.thread | "resolved \(.id)"') || fail "couldn't resolve thread $id"
  say "$out"
done
# pr_head → the PR's head commit (headRefOid) as GitHub has it, or nothing.
pr_head() {
  local raw
  raw=$(pr_state "$number") || return 1
  node -e 'const j = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const pr = j?.data?.repository?.pullRequest ?? j?.repository?.pullRequest ?? j;
    process.stdout.write(String(pr?.headRefOid ?? ""))' <<< "$raw"
}
# not_asked WHY [change] → says that WHY turned Codex's review off, and ends the run: there is none to wait
# for. A topic wave's own code review gates it: exit 0, "not-needed". A fix topic or a hotfix lands on
# the code skeptic's go instead: where its type is off, as when Codex is out of credits, that state's exit 4,
# "off"; where what the change is turned it off, exit 0 too, as land asks for that go itself with no --no-review
# (and the lander reads exit 4 as credits run out, and reviews every slice again).
codex_die=fail topic=$(branch_name "$branch")
not_asked() {
  local off=off rc=4 next="have a skeptic's run review the tip (its brief: prompt skeptic code; its run: skeptic run --kind code) and record its go (skeptic record --kind code): land takes it in Codex's place"
  if [[ $branch == "$prd_prefix"* ]]; then
    code_row_read
    [[ $code_row == standing ]] || off=not-needed rc=0 next="land gates it on its code review"
  fi
  [[ ${2:-} != change ]] || off=not-needed rc=0
  say "codex: not asked on PR #$number, turned off by $1; $next"
  ((!json)) || printf '{"state":"%s","number":%s}\n' "$off" "$number"
  exit "$rc"
}
# What the change is decides which reviews it is owed (landing-lib.sh, review_need, the rule pr and land
# take: RISA-4124, RISA-5778, RISA-5872). It reads local refs, so only when the PR's head is the local tip
# (another machine may have pushed code), asked again at each look of a wait: GitHub can name the head
# before a push for a moment; never on --again, an explicit ask for a review.
owed="" owed_at="" judged=""
# owed_by SHA → owed, SHA's answer of review_need, read once a commit.
owed_by() {
  [[ $1 != "$owed_at" ]] || return 0
  owed=$(review_need "$trunk" "$1")
  owed_at=$1
}
# done_unasked HEAD → ends the run where HEAD, the PR's, is the local tip and Codex isn't owed a look at it:
# asked at each look of a wait, as a push during it can take the code back out. A head
# is judged once, and by its own commit, never by what the branch has moved on to since. A call that
# replied or resolved still prints the verdict, but on a change owed no review at all.
done_unasked() {
  ((!again)) && [[ $1 != "$judged" ]] || return 0
  [[ $1 == "$(git -C "$main" rev-parse "$ref")" ]] || return 0
  judged=$1
  owed_by "$1"
  if [[ $owed == none ]]; then
    say "PR #$number needs no Codex review: $branch's diff against $trunk is only ordinary docs or a move of the Risa pin, which land lands without a review"
    ((!json)) || printf '{"state":"not-needed","number":%s}\n' "$number"
    exit 0
  fi
  [[ $owed == code\ * ]] && ((${#reply[@]} + ${#resolve[@]} == 0)) || return 0
  not_asked "${owed#code }" change
}
if ((!again)); then
  owed_by "$(git -C "$main" rev-parse "$ref")"
  [[ $owed == codex ]] || done_unasked "$(pr_head)"
fi
# Nor for a PR type the config's `codexReview` turns off (RISA-4567; codex-type.sh): only --again, an
# explicit ask, reads on.
if ((!again && ${#reply[@]} + ${#resolve[@]} == 0)) && ! codex_asked; then not_asked "$codex_why"; fi
# read_fields → the verdict's ($v) fields this script reads, one node start for all
# of them (a start per field made a run a dozen node starts, RISA-4498): state,
# headSha, summaryAt, carriedFrom, url, askedAt, erroredAt and the findings' count (nfind).
read_fields() {
  local out
  out=$(node -e 'const v = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const f = ["state", "headSha", "summaryAt", "carriedFrom", "url", "askedAt", "erroredAt"].map((k) => String(v[k] ?? "").replace(/\n/g, " "));
    process.stdout.write([...f, String((v.findings ?? []).length)].join("\n") + "\n")' <<< "$v")
  { IFS= read -r state; IFS= read -r f_headSha; IFS= read -r f_summaryAt; IFS= read -r f_carriedFrom
    IFS= read -r f_url; IFS= read -r f_askedAt; IFS= read -r f_erroredAt; IFS= read -r nfind; } <<< "$out"
}
# field NAME → that field of the verdict read last (read_fields), or nothing.
field() {
  case $1 in
    state) echo "$state" ;; headSha) echo "$f_headSha" ;; summaryAt) echo "$f_summaryAt" ;;
    carriedFrom) echo "$f_carriedFrom" ;; url) echo "$f_url" ;; askedAt) echo "$f_askedAt" ;;
    erroredAt) echo "$f_erroredAt" ;;
  esac
}

# codex_verdict [--line|--text] → the verdict on the PR's state (stdin). A clean one
# carries over dev merges and docs-only commits (docs_re), unless --again asked
# for a review of this head.
codex_verdict() {
  if ((again)); then node "$(dirname "$0")/codex-review.ts" "$@"; return; fi
  node "$(dirname "$0")/codex-review.ts" --repo="$main" --trunk="$trunk" --docs="$docs_re" "$@"
}

# verdict → sets raw (the PR's state), v (the verdict's JSON) and state.
verdict() {
  raw=$(pr_state "$number") || fail "gh couldn't read PR #$number"
  v=$(codex_verdict <<< "$raw")
  read_fields
}

# ask_again → comment "@codex review" on the PR.
ask_again() {
  host_cli gh pr comment -R "$(gh_repo)" "$number" --body "@codex review" >/dev/null || fail "couldn't comment on PR #$number"
}
take_up=${REVIEW_TAKE_UP:-300}

if ((again)); then
  [[ -n $wait ]] && { verdict; before=$(field summaryAt); }
  ask_again
  if [[ -z $wait ]]; then
    # Codex hasn't seen the ask yet: the last verdict (clean, say) is no answer to
    # it, so it isn't reported as one nor logged (RISA-2072). --json still prints
    # it, as waiting, for a script that reads stdout.
    say "asked Codex to review PR #$number again; its answer is not in yet: run review --wait"
    if ((json)); then
      verdict
      node -e 'const v = JSON.parse(require("fs").readFileSync(0, "utf8")); process.stdout.write(JSON.stringify({ ...v, state: "waiting" }) + "\n")' <<< "$v"
    fi
    exit 2
  fi
  say "asked Codex to review PR #$number again"
  if [[ -n $wait ]]; then
    # Until Codex takes it up, the last verdict still stands: wait for its
    # summary to change (it turns "running" within seconds). If it never does,
    # the old verdict isn't an answer: time out.
    taken=$(($(date +%s) + take_up))
    while verdict && [[ $(field summaryAt) == "$before" ]]; do
      if (($(date +%s) >= taken)); then
        echo "Codex didn't take up the re-review of PR #$number within ${take_up}s (its summary never changed)" >&2
        exit 75
      fi
      sleep 10
    done
  fi
fi

verdict
if [[ -n $wait ]]; then
  poll=${RISA_REVIEW_POLL:-60}
  deadline=$(($(date +%s) + wait * 60))
  # The head asked about (--again's, the wait's own ask, or one already on the PR), and
  # whether that ask is another's, which Codex may have missed.
  asked="" others=0 errors=0
  ((!again)) || asked=$(field headSha)
  done_unasked "$(field headSha)"
  while [[ $state == waiting || $state == stale ]]; do
    # Codex reviews a PR's first push by itself, but a later one only when
    # asked (RISA-1766): a stale verdict that doesn't carry (no review under
    # way, so not waiting) asks again once per head, as --again does, and waits
    # for that review; a push during the wait asks once more for the new head.
    # A waiting one waits as it is. An ask Codex hasn't answered yet (pr's, seconds ago)
    # is this head's: a second starts a second review, and Codex can then leave its
    # summary at running for good (RISA-4718). Only if it isn't taken up does this ask.
    if [[ -n $(field erroredAt) ]]; then
      if ((errors)); then
        echo "Codex answered the review of PR #$number with an error of its own twice (last $(field erroredAt)): no review of the head is coming" >&2
        exit 75
      fi
      errors=1 before=$(field summaryAt) asked=$(field headSha) others=0
      ask_again
      taken=$(($(date +%s) + take_up))
      say "Codex answered with an error of its own ($(field erroredAt)): asked it to review PR #$number once more"
    elif [[ $state == stale && $(field headSha) != "$asked" && -n $(field askedAt) ]]; then
      before=$(field summaryAt) asked=$(field headSha) others=1
      taken=$(($(date +%s) + take_up))
      say "Codex was already asked to review PR #$number ($(field askedAt)): waiting for it to take that up"
    elif [[ $state == stale ]] && { [[ $(field headSha) != "$asked" ]] ||
      { ((others)) && [[ $(field summaryAt) == "$before" ]] && (($(date +%s) >= taken)); }; }; then
      before=$(field summaryAt)
      ask_again
      asked=$(field headSha) others=0
      taken=$(($(date +%s) + take_up))
      say "no review of the head under way and the last verdict doesn't carry: asked Codex to review PR #$number again"
    elif [[ $state == stale && -n ${taken:-} ]] && [[ $(field summaryAt) == "$before" ]] && (($(date +%s) >= taken)); then
      echo "Codex didn't take up the re-review of PR #$number within ${take_up}s (its summary never changed)" >&2
      exit 75
    fi
    if (($(date +%s) + poll > deadline)); then
      codex_verdict --line <<< "$raw" >&2
      echo "no review of the head within $wait min$([[ $state == stale ]] && echo " (stale though asked again)")" >&2
      exit 75
    fi
    sleep "$poll"
    verdict
    done_unasked "$(field headSha)"
  done
fi

# The run log (landing/run-log.ts): Codex's answer on this head, once per PR and head
# however often it's polled (an out-of-credits answer apart). Never fails.
case $state in
  clean | findings | out-of-credits)
    answer=review
    [[ $state != out-of-credits ]] || answer=out-of-credits
    run_log --once pr,head,answer codex "pr:=$number" "head=$(field headSha)" "branch=$branch" "answer=$answer" \
      "state=$state" "findings:=${nfind:-0}" "carried=$(field carriedFrom)"
    # The user hears once per outage (landing/codex-credits.ts): out of credits sets
    # the machine's mark, a real review clears it. Never fails the review.
    node "$(dirname "$0")/codex-credits.ts" --mark "$loops/.codex-credits.json" \
      --asks "${RISA_ASKS_DIR:-$loops/.asks}" --loops "$loops" \
      --cmd "$prd_cmd" --branch "$branch" --pr "$number" <<< "$v" || true
    ;;
esac

if ((json)); then
  echo "$v"
else
  echo "PR #$number $(field url)"
  codex_verdict --text <<< "$raw"
fi
# An acting call (--reply, --resolve) without --wait or --again is about its
# acts, done by now (a failed one exited 3): 0, so && chains run through. With
# --again alone it exited 2 above, once it asked; with --wait, the answer's status.
acted=$((${#reply[@]} + ${#resolve[@]}))
if ((acted > 0 && !again)) && [[ -z $wait ]]; then exit 0; fi
case $state in clean) exit 0 ;; findings) exit 1 ;; out-of-credits) exit 4 ;; no-environment) exit 5 ;; too-long) exit 3 ;; *) exit 2 ;; esac
