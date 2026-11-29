# Plan: fixes-bug-urgent

> Risa's standing fix topic for urgent bugs (wrong behaviour or data that can't wait for `fixes-bug`). No PRD: this plan is the whole spec. One slice per backlog item, appended at each wave boundary; every slice reads [`plans/fixes-rules.md`](fixes-rules.md).

## Status

**From the user:**

- 2026-11-28 (relayed by the backlog session), on moving RISA-1032 into fixes-bug-urgent: "Move it in"

**Landing mode:** run everything through (started run-through; land each green wave without asking, ask only real questions).

| Slice | Wave | Item      | Model | State  | Merge into `prd/fixes-bug-urgent` |
| ----- | ---- | --------- | ----- | ------ | --------------------------------- |
| 10    | 4    | RISA-1150 | opus  | merged | 9dac0cf                           |

**Wave 4** (2026-11-29): slice 10 (RISA-1150, urgent for Caretook: blocks every Caretook landing; they want word when it's tagged). Hot: loops/prompt-render. Slice 10 handed off f14e1c2 (quick check green), merged 9dac0cf; synced main (3b47f8e). Tier none: `pnpm test` on the synced tip: 5 load timeouts (recover-down, recover-unattended, stack; load ~24), all 53 green on rerun at load 6. Slice worktree removed. Next: PR, Codex review, land. Note for Caretook: regenerate their golden once (`project-check.mjs --write-golden`) after moving to the release with this fix.

**Wave 3 landed** 2026-11-28 in main as 768e134 through PR #71: slices 7 (RISA-1052, merge 1519884), 8 (RISA-1126, 7f5e323), 9 (RISA-1032, 61a2363), all opus. Tooling only, tier none; Codex clean on bcf4362 (carried to d4b787f). Gate: `pnpm test`, then `risa check` after a forced sync (v0.2.7's bump); load-sensitive tooling failures (timeouts, RISA-1138's bound test) all green on rerun. RISA-1137 moved to usage-aware-drain (backlog session's call). No docs fold: the one stale line, `loops/rotate.mjs:19-20` ("another fixes topic running"), is usage-aware-drain's hot prefix, noted on RISA-1032. Report filed; to-test/2026-11-28-2322-fixes-bug-urgent.md; slice worktrees removed; backlog session told (it holds a lane for RISA-1032's release).

**Wave 2 landed** 2026-11-28 in main as 204d649 through PR #26: slices 4 (RISA-1037, merge 7db3bce), 5 (RISA-1042, 42321be), 6 (RISA-1038, 3fa8ed4), all opus. Tooling only, tier none. Gate: full `risa check` green on 3d70a5e (2518 tests). Codex: one P2 (CDPATH order in `session.sh`), tracked as RISA-1052, thread replied and resolved; clean on e4db35c. Docs fold (waves 1 and 2) went into `prd.sh`'s `wait` and `dispatch` help: the role docs' budgets have no room, and machinery.md lacks the sections other docs cite (RISA-1051, fixes-nit). Report filed; to-test/2026-11-28-0915-fixes-bug-urgent.md; slice worktrees removed.

**Wave 1 landed** 2026-11-28 in main as 232b823 through PR #25 (RISA-1030, RISA-1033, RISA-1034).

**For the next session:** `risa backlog ingest`, `list`; write one slice per waiting item from slice 10 (`risa status-trim fixes-bug-urgent --next`), checking `risa backlog prd list` for hot-file overlap; none waiting means close out (`risa rm fixes-bug-urgent`).

**Notes for any session:**

- Write `Blocked by: none` plainly: any other text there makes the slice prompt drop its fields.
- After a `sed` on the Status table, run `pnpm exec prettier --write` on the plan: a misaligned table fails every slice check's first step.
- The slice prompt's prettier line fails on `.sh` files (no parser): a later tooling fix.
- **`risa check` takes no label for a full run** (`--quick "<why>"` only).
- **Under load (~16–27)** slice and full checks time out in the tooling tests. Rerun just the failed files through the check lease once the load drops.
- RISA-1030's keep-alive (launchd or a watchdog) stays with self-recovery-3.
- **Commit no Status after asking Codex** before landing: it costs a re-review round.

## How to run this plan

- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing (plans/fixes-rules.md).
- **Hot files:** a fix touching a running topic's hot files (`risa backlog prd list`) waits for a later wave.

## Slice 1: `risa status` flags a dispatcher that died

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/status-extra.test.mjs

**Build (RISA-1030, the status part):** `dispatcherPart` in `loops/status-extra.mjs` prints `stopped: start it …` whenever the lock's pid isn't alive, so a dispatcher that died (its lock file still naming a gone pid, its state still ticking until then) reads the same as one stopped on purpose. Caretook's died after a normal tick and no one saw it for hours. When the lock file names a pid that is gone, print it as dead instead: `DISPATCHER: dead (pid <n> gone; last tick <age> ago, no clean stop): restart it with risa dispatch --restart`, keeping the log line and last tick as now. A missing lock file stays `stopped`. Read the lock's raw pid in `status-extra.mjs` (don't change `lockHolder` or anything in `loops/dispatch*`: another running topic's hot files). If the dispatcher already removes its lock on a clean stop, say so in the hand-off; if it doesn't, say that too (RISA-1037 adds a stop mark later) and flag dead only when the last tick is older than two tick intervals or the state has no stop record.

**Acceptance criteria:**

- Unit test (`loops/status-extra.test.mjs`): a lock file naming a dead pid with a recent-then-stale tick prints `dead (pid …`; no lock file prints `stopped`; a live pid prints `running` as now.

## Slice 2: An orchestrator never ends its turn on a check nothing will wake it from

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/lease.test.mjs

**Build (RISA-1034):** Caretook's prd-sync-safety-3 ended its turn waiting on a browser check whose background wait had already ended, so nothing woke it for hours. Two guards:

1. **The prompt** (`loops/prompts/orchestrator.sh`; regenerate the sample project's prompt golden file to match): beside the `wait check` line, say that before ending a turn on a check (or browser check) there must be a background wait still running for it (`risa wait check|browser` in the background, restarted each time it exits 75), and that a wait that returned means read the check's result now, not later.
2. **The wrapper:** `risa wait check|browser` (the `wait` path in `loops/lease.sh`, or its node helper) prints the check's last result when it returns because the check is gone (the outcome and log line the check wrapper records, or the browser check's), so the waking turn has something to act on; if no result was recorded since the wait began, it says so in one line (`the check ended with no result recorded: rerun it`) and exits non-zero (not 75).

Don't touch the `prd` dispatcher script, the role docs or the dispatcher's modules (a running topic's hot files): the orchestrator folds a docs note in at landing. Over 12 files, stop and say so.

**Acceptance criteria:**

- Unit test (`loops/lease.test.mjs`): a wait on a worktree whose check finished prints its result and exits 0; one whose check vanished with no result prints the one line and exits non-zero.
- The prompt golden test passes with the new prompt line.

## Slice 3: The stuck watch counts a session sitting on an unanswered notification

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-stuck.test.mjs

**Build (RISA-1033):** Caretook's prd-fixes-bug got its CI task notification at 09:18Z and never took another turn. It sat 3h40m with its processes alive, and it took a turn at once when a SendMessage nudged it. The stuck watch (`stallOf` in `loops/dispatch-stuck.mjs`) didn't count it as stalled. First find out why, from the heartbeat and session facts the tick gathers: perhaps a background task that had already finished still read as running, or the watch couldn't see that notification at all. Then make the watch flag a session whose newest event is a delivered notification (a task notification, or a cross-session message) with no turn after it for 10 minutes (`RISA_STUCK_NOTIFIED_MIN`). That is a new stall kind, `notified`. Where the tick gathers facts (`loops/dispatch.mjs`), add only what the new kind needs: the time of the newest such notification, read from the session's transcript or heartbeat. Keep that edit small and local: self-recovery-2's PR #23 changes the same file elsewhere. A `notified` stall should nudge before it asks anything. If Risa already has a way to send a session a nudge (a session request, a cross-session message), the tick sends one, once per stall, and records it. Only if the session is still quiet after the usual limit does the existing question follow. If there is no such way, it raises the existing question at once, worded for this case. Say in the hand-off which of the two you built. Several sessions stalled together still make one report and no question.

**Acceptance criteria:**

- Unit test (a new `loops/dispatch-stuck.test.mjs`): a session whose newest event is a notification 11 minutes old with no turn since is `notified`; one that took a turn after the notification isn't; the nudge (or the question) happens once per stall; two sessions notified together give one report.

## Slice 4: The dispatcher logs why it exits

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-restart.test.mjs

**Build (RISA-1037):** Caretook's dispatcher was gone hours after a normal tick, with no error in its log and its state still naming the dead pid. Every way `loops/dispatch.mjs` can exit (a signal it can catch, an uncaught exception or rejection, a lost lock, a clean stop, `--restart`'s re-exec) writes one line to the dispatch log saying why, with the error's first line, and marks the state stopped (`stoppedAt`, `why`). A clean stop removes the lock as now. Afterwards a gone pid with no stop mark means a crash or a SIGKILL. Then teach the status flag from slice 1 (`loops/status-extra.mjs`) to read the stop mark: a mark means `stopped (<why>, <age> ago)`, no mark means `dead`.

**Acceptance criteria:**

- Unit test (`loops/dispatch-restart.test.mjs`): a dispatcher child sent SIGTERM, and one that throws, each leave a log line and a stop mark; status reads `stopped (…)` with a mark and `dead` without one.

## Slice 5: `risa wait browser` reads the whole suite's results

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/lease.test.mjs

**Build (RISA-1042):** `risa wait browser` (`lease_wait` and `lease_results` in `loops/lease.sh`) reads the run log only from the offset where the wait began. `loops/browser.sh` holds one lease for the whole suite and logs each check separately, so a waiter started, or restarted after exit 75, mid-suite misses the earlier checks: an early failing check followed by a passing one prints only the pass and exits 0. Take the results since the suite's lease was taken (the lease's own start, recorded where the lease is held), not since the wait began, falling back to the wait's start only when no lease start is known. Check waits (one line per run, at its end) keep working as now. Don't touch `loops/prd.sh`, `loops/docs/` or `loops/dispatch*` (a running topic's hot files).

**Acceptance criteria:**

- Unit test (`loops/lease.test.mjs`): a browser wait started after a suite's first (failing) check was logged, with a passing check logged after, prints both and exits non-zero; a check wait still prints its one result and exits 0.

## Slice 6: The inbox session finds its own project

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/session.test.mjs

**Build (RISA-1038):** `prd.sh inbox` opens the inbox session in its own directory (`$RISA_INBOX_DIR`, default `~/.risa/inbox`, outside any repo). `loops/session.sh` sources `loops/lib.sh`, whose `find_repo` from that `$PWD` gets no machine entry, so the main checkout comes from `git -C $loops_lib_dir`: the release worktree, Risa's own checkout. `host.mjs claude-session` then reads Risa's machine entry, so the session misses the project's `claudeConfigDir` (it starts on Claude Code's default account) and its session record goes under Risa's `.loops/.sessions` (the project's `risa status` reads it ended while it's live, and the keep-alive may reopen a live inbox). Reproduce it first in a test (a throwaway project repo and machine config in the OS temp dir, a session run from a directory outside any repo). Fix: `prd.sh inbox` passes the project's main checkout through (`RISA_MAIN`), and `session.sh` (or `find_repo`) prefers it when `$PWD` is outside a repo. Keep the `prd.sh` edit to that one pass-through.

**Acceptance criteria:**

- Unit test (`loops/session.test.mjs`, new if none): a session started from a directory outside any repo with `RISA_MAIN` naming a project resolves that project's main, its `claudeConfigDir`, and writes its record under that project's `.loops/.sessions`; without `RISA_MAIN` inside a repo, it resolves as now.

## Slice 7: `session.sh` unsets CDPATH before it finds its own directory

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/session.test.mjs

**Build (RISA-1052):** `loops/session.sh` resolves its own directory (`bin=$(cd "$(dirname "$0")" && pwd)`) before it sources `loops/lib.sh`, whose `unset CDPATH` then comes too late: with `CDPATH` set and a relative `$0`, `cd` prints the matched path, `bin` gets it twice and `source "$bin/lib.sh"` fails. Unset `CDPATH` at the top of `session.sh`, before that line (or resolve with `cd -- … >/dev/null`), and keep the rest as it is. Look for the same pattern in the other entry scripts that resolve their directory before sourcing `lib.sh` (`grep -n 'cd "$(dirname "$0")"' loops/*.sh bin/risa`) and fix those the same way, saying which in the hand-off; none of them in `loops/prd.sh` (a running topic's hot file): name it in the hand-off instead.

**Acceptance criteria:**

- Unit test (`loops/session.test.mjs`): running `session.sh` by a relative path with `CDPATH` set to a directory that also holds a `loops/` gets past sourcing `lib.sh` (it reaches its usage line or its first real step) instead of failing on `lib.sh`.

## Slice 8: A local message goes only to a peer whose backlog runs on this machine

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/message.test.mjs

**Build (RISA-1126):** Caretook's backlog ran `risa message risa "…"` and got `sent m1 to risa (this machine)`, but no Risa backlog session ever saw it. `routeFor` in `loops/message.mjs` routes locally whenever the target is a machine-config peer with no `inbox` key, so it wrote the mailbox of a Risa checkout on Caretook's machine, which no backlog session reads (Risa's backlog runs on another machine). A rotation loses nothing: the mailbox is per project, and an undone message stays listed. Fix the route: local only when the peer's backlog runs on this machine: its homes entry names this machine, or, with no homes entry, its main checkout shows a backlog session (a backlog session record under its `.loops/.sessions`, live or ended, the session records' own reader; add that fact in `gather`, keeping `routeFor` pure). Otherwise the store when the project is known there, else refused with the reason (`<project>'s backlog doesn't run on this machine and there is no inbox store …`, naming the inbox key command as now). A peer whose home is elsewhere goes through the store even when it has a checkout here. Keep the send line as now for a local route. `release/ship.mjs`'s notify reads `gather` too: keep it working and its tests green.

**Acceptance criteria:**

- Unit test (`loops/message.test.mjs`): `routeFor` sends a peer with no inbox key and no homes entry locally when its checkout has a backlog session record, refuses it (with the reason) when it has none and there is no store, and sends it through the store when there is one; a peer whose home is another machine goes through the store though it has a checkout here; a peer whose home is this machine stays local.

## Slice 9: Two fixes topics may run at once when their hot files don't overlap

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/dispatch-pick.test.mjs

**Build (RISA-1032):** `startBlock` in `loops/dispatch-pick.mjs` refuses any standing topic while another standing one runs (`another fixes topic (…) is running`), so where one fixes topic keeps refilling, the others rarely or never get a lane. The user chose (2026-11-28) to let two run at once: drop that rule, so a standing topic is held only by the rules every topic has (a free slot, `alone`, hot files shared with a running topic, an open question, the waits). Keep the lane cap (`caps.prds`) and the `fixesMin` preference as they are. Edit only `startBlock` and the lines that compute `fixesRunning` (remove it if nothing else reads it), plus `loops/dispatch-pick.test.mjs`; `loops/dispatch*` is a running topic's hot prefix, and that topic doesn't touch this file: change nothing else under it. Say in the hand-off which docs line names the old rule (`grep -rn "another fixes topic" loops docs`) for the orchestrator to fold at landing.

**Acceptance criteria:**

- Unit test (`loops/dispatch-pick.test.mjs`): a planned standing topic starts while another standing topic runs when a slot is free and their hot files don't overlap; it's still blocked when their hot files overlap, when no slot is free, or when a running topic runs alone.

## Slice 10: The prompt golden renders the same on every machine

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/prompt-render.test.mjs

**Build (RISA-1150):** `renderPrompts` in `loops/prompt-render.mjs` passes the caller's `HOME` to the shells, so a case that reads `~/.risa` (the inbox case: the machine config's repos and the inbox store clones) renders this machine's projects. Caretook wrote its golden on a machine with a store and CI (no `~/.risa`) renders `inbox (exit 1) … no inbox store: no repo in the machine config has an inbox group`, so `project-check.mjs` fails every Caretook landing. Make the render hermetic: the shells get a `HOME` inside the render's temp root (and no `RISA_INBOX_STORE` or other machine path from the caller unless `env` passes one, as `prompt-golden.test.mjs`'s inbox fixture does), so the same config renders the same text on any machine. Reproduce it first in a test (a config like Caretook's, rendered with `HOME` naming a dir whose `.risa/machine.json` lists a repo with an inbox group and with `HOME` naming an empty dir: today they differ). Keep the sample project's golden (`loops/sample-project/prompt-golden.txt`, a running topic's hot file) byte for byte unchanged; if it must change, only its inbox region, and say why in the hand-off. Edit only `loops/prompt-render.mjs` and its test (new if none); `project-check.mjs` only if it needs a line.

**Acceptance criteria:**

- Unit test (`loops/prompt-render.test.mjs`): the inbox case renders identically with `HOME` naming a machine config that lists an inbox-store repo and with `HOME` naming an empty dir; an `env` passed in (`RISA_INBOX_STORE`) still reaches the shells; `prompt-golden.test.mjs` stays green with the sample golden unchanged.
