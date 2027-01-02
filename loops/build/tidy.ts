// The cleanup sorter behind `tidy`: the one place that decides what a
// leftover is and whether it may go without asking. Pure: a facts object in
// (commands/tidy-sources.ts collects one), three lists out.
//
//   safe  removed by `tidy --yes`, each with how:
//         - a slice worktree merged into its prd/ branch, clean, with nothing
//           running in it (rm.sh);
//         - a plan/<topic> worktree landed in dev and level with it, clean, with
//           no live session and nothing running in it (rm.sh);
//         - a detached plan-<topic> checkout (a store topic's planner), landed or
//           not: clean, its plans saved, with no live or rotating session and
//           nothing running in it (rm.sh);
//         - lease and slot tickets whose holder is gone (older than a minute,
//           so one being taken isn't), removed;
//         - test databases no worktree owns (the testDb hook's orphans; its drop-db);
//         - stale remote-tracking refs (git fetch --prune);
//         - the stack's leftovers no worktree's stack uses (the stackLeftovers
//           hook's volume= lines; its `leftovers remove`);
//         - .loops/.browser-hangs logs older than a week;
//         - ended jobs (done, failed, stopped, lost) whose end is past the keep
//           (done 1 day; failed, stopped and lost 3 days; RISA_JOB_KEEP_DAYS
//           sets one for all), never a lost one whose command still runs or that
//           nobody was told of, nor one a live lander names: their
//           record, log and folder;
//         - ended session records whose worktree is gone, or that have none: a background one that
//           died without an end only once untouched past REVIVABLE_SECS, as it may be brought back;
//         - a headless session record with no `ended` that the daemon no longer runs
//           (liveState dead: its pid gone and no daemon row naming a running pid on a
//           fresh read, never an unknown read), untouched past DEAD_RECORD_SECS: `ended`
//           set through record.ts writeRecord, only while its pid is the one read and
//           a second liveState still finds it dead (RISA-3360);
//         - ci/ refs on origin older than a day with no run going
//           (git push --delete, only while still at the same commit);
//         - quarantine entries whose backlog item is done;
//         - finished backlog items: dropped ones always, others once their
//           topic has no prd/ worktree (backlog archive <ids>);
//         - a session's temp folder under ~/.risa/tmp (RISA_TMP_ROOT) whose name no
//           live or rotating session on the machine holds and whose tree's newest
//           mtime is over a day old (loose files and symlinks stay); a folder past the
//           walk's bounds (TMP_FOLDER_ENTRIES, TMP_WALK_ENTRIES) aged by its top level, and
//           read whole by --yes before it goes;
//         - a moved asks folder's sent ask files (attention/asks-import.ts clearableAsks:
//           marked moved over a day ago, no stray waiting), one finding for the
//           folder; `--yes` deletes those the hub holds (clearSentAsks), never
//           archive/, the outage queue or the mark;
//         - a release folder (v<major>.<minor>.<patch> in the releases folder) that
//           nothing uses: not in the keep set (the risa link, a configured project's
//           worktree's pin, the watchdog job, a live session's release, a process's
//           folder or command line), not among the newest RELEASE_KEEP by version, and
//           clean; a worktree goes with `git worktree remove --force` in its owning
//           clone, a clone's folder is deleted. With the keep set unknown, none goes.
//         - the pictures of phone chat's messages: a message's folder in ~/.risa/pictures 7
//           days after its last write, a half-written file there after an hour (messaging's
//           stalePictures, judged again as they go), and those on the hub with no waiting
//           message (console.sweep); never one that still waits;
//         - the files agents sent the user: in ~/.risa/sent-files a copy 14 days after it was
//           written, what is said of it after 30, a half-written file after an hour (messaging's
//           staleStaged, judged again as they go), and the hub's copies past 14 days
//           (files.expire); never one that still waits for the hub;
//         - a preview made for the user (`risa preview`) 14 days ago or more, and a copy of
//           one cut short over a day ago (preview's stalePreviews, judged again as they go);
//         - a local slice/ branch with no worktree whose tip is in the trunk
//           (`git branch -d` in the main checkout; a refusal keeps it, as an ask).
//         - PRD registry rows flagged done whose topic has no prd/ worktree, one
//           finding for them all (`prd archive`, one backlog commit).
//   ask   reported only (one `ask --report`):
//         - a live session whose worktree is gone or whose branch landed in dev
//           (it looks finished: ask it, then the user closes it);
//         - a local branch with no worktree: merged ones are named for
//           deletion (a slice/ one merged only into its prd/ branch waits for
//           its wave to land), unmerged ones are never deleted;
//         - PRD registry rows that look done (not on hold, standing, running or
//           draft: a draft is being planned, never finished);
//         - a landed topic (landedTopics, or landedWithCode: code past its
//           landing) with a worktree or a row not done while no dispatcher
//           runs: `finish <topic>` is the fix; never a standing topic;
//         - a topic with more than one live claude across its worktrees (the
//           pids and where each works);
//         - under inbox.planning, a local or origin/ branch whose tree still
//           carries planning files under plans/ (pushing it leaks them): its
//           delete command, never run by tidy;
//         - an iOS simulator up for over an hour that booted before every session now
//           running on the machine began, or one up for over a day: never shut down by tidy;
//         - each sent ask file of a moved asks folder written after it was sent:
//           look for it in `risa asks`, file it again if missing, then delete it.
//   kept  a safe candidate held back, with why: a dirty worktree, one with
//         something running, a plan worktree with a live session, a detached
//         plan checkout whose plans aren't saved (or can't be read), a ticket
//         just taken, finished items or a done registry row of a topic with a
//         prd/ worktree (or with the worktrees unreadable), a release
//         in use or unclean, every release while the keep set is unknown, pictures,
//         sent files or previews that couldn't be read.
//
// Never, whatever the facts: a dirty worktree, any build or Vite cache (unlike
// `reclaim --yes`), the main checkout, an unmerged branch, a session itself.
import { none, type Lists, type TidyFacts } from "./tidy-facts.ts";
import * as machine from "./tidy-machine.ts";
import * as rows from "./tidy-rows.ts";
import * as work from "./tidy-work.ts";

/** Each subject, in the order its findings are listed. */
const SUBJECTS: ((facts: TidyFacts) => Lists)[] = [
  work.worktrees,
  work.sessions,
  work.branches,
  work.remotes,
  work.ciRefs,
  rows.quarantine,
  machine.locks,
  machine.testDatabases,
  machine.volumes,
  machine.hangLogs,
  machine.looseFiles,
  rows.jobs,
  rows.finishedItems,
  rows.doneRows,
  rows.rowsLookingDone,
  rows.landed,
  work.straySessions,
  rows.planningLeaks,
  work.sessionFolders,
  rows.sentAsks,
  machine.releases,
  machine.pictures,
  machine.sentFiles,
  machine.previews,
  (facts) => machine.simulators(facts),
];

export function tidy(facts: TidyFacts): Lists {
  const all = none();
  for (const subject of SUBJECTS) {
    const found = subject(facts);
    for (const list of ["safe", "ask", "kept"] as const) all[list].push(...found[list]);
  }
  return all;
}
