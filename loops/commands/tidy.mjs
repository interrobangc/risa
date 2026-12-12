// The cleanup sorter behind `tidy`: the one place that decides what a
// leftover is and whether it may go without asking. Pure: a facts object in
// (tidy-cli.mjs collects one), three lists out.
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
//           sets one for all), never a lost one whose command still runs: their
//           record, log and result file;
//         - ended session records whose worktree is gone;
//         - a headless session record with no `ended` that the daemon no longer runs
//           (liveState dead: its pid gone and no daemon row naming a running pid on a
//           fresh read, never an unknown read), untouched past DEAD_RECORD_SECS: `ended`
//           set through sessions.mjs writeRecord, only while its pid is the one read and
//           a second liveState still finds it dead (RISA-3360);
//         - ci/ refs on origin older than a day with no run going
//           (git push --delete, only while still at the same commit);
//         - quarantine entries whose backlog item is done;
//         - finished backlog items: dropped ones always, others once their
//           topic has no prd/ worktree (backlog archive <ids>);
//         - a session's temp folder under ~/.risa/tmp (RISA_TMP_ROOT) whose name no
//           live or rotating session on the machine holds and whose tree's newest
//           mtime is over a day old (loose files and symlinks stay);
//         - a moved asks folder's sent ask files (asks/asks-import.ts clearableAsks:
//           marked moved over a day ago, no stray waiting), one finding for the
//           folder; `--yes` deletes those the hub holds (clearSentAsks), never
//           archive/, the outage queue or the mark;
//         - a release folder (v<major>.<minor>.<patch> in the releases folder) that
//           nothing uses: not in the keep set (the risa link, a configured project's
//           worktree's pin, the watchdog job, a live session's release, a process's
//           folder or command line), not among the newest RELEASE_KEEP by version, and
//           clean; a worktree goes with `git worktree remove --force` in its owning
//           clone, a clone's folder is deleted. With the keep set unknown, none goes.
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
//         - each sent ask file of a moved asks folder written after it was sent:
//           look for it in `risa asks`, file it again if missing, then delete it.
//   kept  a safe candidate held back, with why: a dirty worktree, one with
//         something running, a plan worktree with a live session, a detached
//         plan checkout whose plans aren't saved (or can't be read), a ticket
//         just taken, finished items or a done registry row of a topic with a
//         prd/ worktree (or with the worktrees unreadable), a release
//         in use or unclean, every release while the keep set is unknown.
//
// Never, whatever the facts: a dirty worktree, any build or Vite cache (unlike
// `reclaim --yes`), the main checkout, an unmerged branch, a session itself.

import { branchKinds, toolCmd } from "../config/config.mjs";

/** Tickets younger than this are left alone: their holder may still be writing its pid. */
export const TICKET_GRACE_SECS = 60;
/** Browser-hang logs older than this go. */
export const HANG_LOG_DAYS = 7;
/** A loose file at the top of .loops/ unmodified this many days or more is removed. */
export const LOOSE_FILE_DAYS = 7;
/** A ci/ ref with no run going may go once it's this old. */
export const CI_REF_SECS = 86400;
/** A session's temp folder may go once nothing in it changed for this long. */
export const SESSION_TMP_SECS = 86400;
/**
 * A dead headless record is marked ended only once neither it nor its start changed for this
 * long: a session just started may not have its daemon row yet (RISA-3360).
 */
export const DEAD_RECORD_SECS = 3600;
/** The newest releases by version, always kept. */
export const RELEASE_KEEP = 8;
/** The release folders' names: nothing Risa makes is named otherwise. */
export const RELEASE_NAME = /^v\d+\.\d+\.\d+$/;
/** Item statuses `backlog archive` moves out. */
export const ARCHIVABLE = ["landed", "staging", "live", "dropped"];
/** The long-lived branches tidy never lists: the trunk and the protected ones (dev, main, staging here). */
export const protectedBranches = () => branchKinds().kept;

/**
 * @typedef {object} TidyWorktree
 * @property {string} name              its directory in .loops
 * @property {string} branch          "" for a detached checkout
 * @property {boolean} [detached]       a store topic's planner checkout (plan-<topic>), detached at the trunk
 * @property {string|null} [plans]      a detached one's `plans status`: saved, unsaved: <kinds>; null when unread
 * @property {boolean} [merged]         a slice whose tip is merged into its prd/ branch
 * @property {boolean} [landed]         its tip is a merged parent of a merge commit in dev
 * @property {string} [held]             a merged slice its wave still needs, and why
 * @property {boolean} [level]          its tip is in dev (nothing dev lacks)
 * @property {boolean} [dirty]
 * @property {string} [busy]            what is running in it (a process, a server, a lease), if anything
 *
 * @typedef {object} TidySession
 * @property {string} name              prd-<topic>, plan-<topic>, hotfix-<name>, backlog, recover
 * @property {boolean} live
 * @property {boolean} [rotating]
 * @property {string|null} [worktree]   the worktree it belongs to, null when unknown
 * @property {boolean} [worktreeless]  a backlog or recovery session: it runs in the main checkout
 * @property {boolean} [worktreeExists]
 * @property {string} [branch]          its worktree's branch, when that exists
 * @property {boolean} [landed]         that branch's tip landed in dev
 * @property {string} [path]            its record file
 * @property {boolean} [headless]       a headless session's record (sessions.mjs isHeadless)
 * @property {boolean} [ended]          the record has `ended`
 * @property {"live"|"dead"|"unknown"} [state]   liveState's verdict
 * @property {number} [pid]             the record's pid
 * @property {number|null} [ageSecs]    since its record file or its start last changed, the newer; null when unreadable
 *
 * @typedef {object} TidyBranch
 * @property {string} name
 * @property {boolean} worktree         checked out in some worktree
 * @property {string} parent            the branch it merges into
 * @property {boolean} merged           merged into its parent
 * @property {boolean} [inTrunk]        a slice/ branch whose tip is in the configured trunk
 *
 * @typedef {object} TidyLock
 * @property {"slot"|"lease"|string} kind
 * @property {string} path
 * @property {boolean} alive
 * @property {string} [holder]
 * @property {number|null} [pid]
 * @property {number|null} [ageSecs]
 *
 * @typedef {object} TidyRelease
 * @property {string} name              its folder's name, v<major>.<minor>.<patch>
 * @property {string} path
 * @property {boolean} worktree         a worktree (its .git a file), else a clone
 * @property {string} [owner]           a worktree's owning clone
 * @property {boolean} clean            its git status is empty
 * @property {string} [unclean]         why it isn't clean (changes, no .git, a status that can't be read)
 *
 * @typedef {object} TidyReleases
 * @property {string} dir               the releases folder
 * @property {TidyRelease[]} folders
 * @property {{ name: string, why: string }[]} keep   the folders in use, each with why
 * @property {string} [unknown]         why the keep set is unknown: every release stays
 *
 * @typedef {object} TidyLoose
 * @property {string} name              its name in .loops/
 * @property {string} path
 * @property {boolean} dir              a folder, else a file
 * @property {number|null} [ageSecs]    a file's time since its last change; null when unreadable
 * @property {boolean|null} [worktree]  a folder that is a registered worktree; null when unreadable
 *
 * @typedef {object} TidyFacts
 * @property {TidyWorktree[]} [worktrees]
 * @property {TidySession[]} [sessions]
 * @property {TidyBranch[]} [branches]
 * @property {string[]} [staleRemotes]   remote-tracking refs `git fetch --prune` would drop
 * @property {{ file: string, name: string, item: string }[]} [quarantineDone]   quarantine entries whose item is done
 * @property {{ ref: string, sha: string, ageSecs: number | null, running: boolean }[]} [ciRefs]   ci/ refs on origin; a null age is unknown
 * @property {TidyLock[]} [locks]
 * @property {string[]} [testDbOrphans]   test databases no worktree owns (the testDb hook's orphans)
 * @property {{ name: string, why: string }[]} [volumes]   the stack's leftovers no worktree's stack uses (the stackLeftovers hook)
 * @property {string} [volumesSkipped]   why the leftovers weren't read (a stack hook failed)
 * @property {{ path: string, ageSecs: number }[]} [hangLogs]
 * @property {TidyLoose[]} [looseFiles]   the top level of the main checkout's .loops/, dot-named entries left out
 * @property {{ id: string, state: string, age: string, paths: string[] }[]} [jobs]   ended jobs past the keep, each with its files
 * @property {{ id: string, title?: string, status: string, prd?: string }[] | null} [items]   backlog items, archived ones left out
 * @property {string[] | null} [prdWorktrees]   topics with a prd/ worktree; null when unreadable (a topic's finished items stay)
 * @property {{ topic: string, flags: string[], state: string, waiting: number, notes?: string }[] | null} [registry]
 * @property {{ topic: string, code?: boolean, standing?: boolean, worktree?: string | null, rowDone?: boolean | null }[]} [landed]
 *   landed topics: in landedTopics, or landedWithCode (code: true); rowDone null when it has no row
 * @property {boolean} [dispatcherRunning]   the dispatcher's lock names a live pid
 * @property {{ topic: string, pid: number, worktree: string }[]} [claudes]   live claudes in a topic's worktrees
 * @property {boolean} [planning]   the config sets inbox.planning: planning files live in the store
 * @property {{ ref: string, remote: boolean, files: string[] }[]} [planningLeaks]
 *   branches whose tree carries plans/ files the trunk doesn't track (origin/<b> when remote)
 * @property {{ dir: string, go: string[], kept: string[], age: string }} [sentAsks]
 *   the asks folder's sent ask files (clearableAsks): ids that may go, ids written after
 *   their send, and the time since the move
 * @property {{ root: string, dirs: { name: string, path: string, ageSecs: number, live?: boolean }[], skipped?: string }} [sessionTmp]
 *   the sessions' temp folders unchanged past SESSION_TMP_SECS (tidy-cli.mjs collectSessionTmp);
 *   skipped: why liveness wasn't read
 * @property {TidyReleases} [releases]   the release folders and what uses them (tidy-cli.mjs collectReleases)
 *
 * @typedef {{ kind: string, target: string, why: string, how?: string, path?: string, paths?: string[], sha?: string, ids?: string[], kept?: string[], owner?: string, pid?: number }} Finding
 */

/**
 * @param {TidyFacts} facts
 * @returns {{ safe: Finding[], ask: Finding[], kept: Finding[] }}
 */
export function tidy(facts) {
  /** @type {Finding[]} */ const safe = [];
  /** @type {Finding[]} */ const ask = [];
  /** @type {Finding[]} */ const kept = [];
  const sessions = facts.sessions ?? [];
  const liveSession = new Map(sessions.filter((s) => s.live || s.rotating).map((s) => [s.worktree, s]));

  for (const w of facts.worktrees ?? []) {
    const detached = !!w.detached && !w.branch;
    const slice = !detached && branchKinds().sliceOf(w.branch) && w.merged;
    const plan = detached || (branchKinds().is(w.branch, "plan") && w.landed && w.level);
    if (!slice && !plan) continue;
    const what = slice
      ? `${w.branch} is merged into ${branchKinds().parentOf(w.branch)}`
      : detached
        ? "a detached plan checkout"
        : `${w.branch} landed in dev and is level with it`;
    const s = liveSession.get(w.name);
    if (w.dirty)
      kept.push({ kind: "worktree", target: w.name, why: `${what}, but it has uncommitted changes` });
    else if (w.busy) kept.push({ kind: "worktree", target: w.name, why: `${what}, but ${w.busy}` });
    else if (slice && w.held) kept.push({ kind: "worktree", target: w.name, why: `${what}, but ${w.held}` });
    else if (plan && s)
      kept.push({
        kind: "worktree",
        target: w.name,
        why: `${what}, but its session ${s.name} is ${s.live ? "live" : "rotating"}`,
      });
    else if (detached && w.plans !== "saved")
      kept.push({
        kind: "worktree",
        target: w.name,
        why: `${what}, but ${w.plans ? `its plans are ${w.plans}` : "its plans' state can't be read"}`,
      });
    else safe.push({ kind: "worktree", target: w.name, why: what, how: `${toolCmd.prd} rm ${w.name}` });
  }

  for (const s of sessions) {
    const gone = s.worktree != null && s.worktreeExists === false;
    if (s.live) {
      if (gone)
        ask.push({
          kind: "session",
          target: s.name,
          why: `live, but its worktree ${s.worktree} is gone: looks finished (ask it, then close it)`,
        });
      else if (s.landed)
        ask.push({
          kind: "session",
          target: s.name,
          why: `live, but its branch ${s.branch} is in dev: looks finished (ask it, then close it)`,
        });
    } else if (gone && !s.rotating)
      safe.push({
        kind: "record",
        target: s.name,
        why: `ended, and its worktree ${s.worktree} is gone`,
        how: "delete the record",
        ...(s.path ? { path: s.path } : {}),
      });
    else if (s.worktreeless && !s.rotating)
      safe.push({
        kind: "record",
        target: s.name,
        why: "ended, and it has no worktree",
        how: "delete the record",
        ...(s.path ? { path: s.path } : {}),
      });
    else if (
      s.headless &&
      !s.ended &&
      !s.rotating &&
      s.state === "dead" &&
      s.pid &&
      s.ageSecs != null &&
      s.ageSecs > DEAD_RECORD_SECS
    )
      safe.push({
        kind: "ended",
        target: s.name,
        why: `headless, pid ${s.pid} gone and no daemon row runs it, unchanged for ${Math.floor(s.ageSecs / 3600)} hours`,
        how: "mark it ended",
        pid: s.pid,
        ...(s.path ? { path: s.path } : {}),
      });
  }

  for (const b of facts.branches ?? []) {
    if (b.worktree || protectedBranches().includes(b.name)) continue;
    // Landed: its wave is in the trunk, so nothing holds it for a fix.
    if (b.inTrunk && branchKinds().sliceOf(b.name)) {
      safe.push({
        kind: "branch",
        target: b.name,
        why: "no worktree, its tip is in the trunk",
        how: `git branch -d ${b.name}`,
      });
      continue;
    }
    ask.push(
      b.merged
        ? {
            kind: "branch",
            target: b.name,
            why: `no worktree, merged into ${b.parent}: can be deleted (git branch -d ${b.name})`,
          }
        : {
            kind: "branch",
            target: b.name,
            why: `no worktree, not merged into ${b.parent}: kept, never deleted`,
          },
    );
  }

  for (const r of facts.staleRemotes ?? [])
    safe.push({ kind: "remote", target: r, why: "gone from the remote", how: "git fetch --prune" });

  for (const c of facts.ciRefs ?? []) {
    if (c.running || c.ageSecs === null || c.ageSecs <= CI_REF_SECS) continue;
    safe.push({
      kind: "ci-ref",
      target: c.ref,
      why: `${Math.floor(c.ageSecs / 3600)} hours old, no run going`,
      how: "git push --delete",
      sha: c.sha,
    });
  }

  for (const q of facts.quarantineDone ?? [])
    safe.push({
      kind: "quarantine",
      target: `${q.file}: ${q.name}`,
      why: `its item ${q.item} is done`,
      how: `${toolCmd.backlog} ci-file`,
    });

  for (const l of facts.locks ?? []) {
    if (!["slot", "lease"].includes(l.kind) || l.alive) continue;
    const who = l.holder ? `${l.kind} ${l.holder}` : l.kind;
    const why = l.kind === "slot" ? "its worktree is gone" : `pid ${l.pid ?? "?"} is gone`;
    if ((l.ageSecs ?? 0) < TICKET_GRACE_SECS)
      kept.push({ kind: l.kind, target: l.path, why: `${who}: ${why}, but it was just taken` });
    else safe.push({ kind: l.kind, target: l.path, why: `${who}: ${why}`, how: "remove it" });
  }

  for (const db of facts.testDbOrphans ?? [])
    safe.push({ kind: "test-db", target: db, why: "no worktree owns it", how: `test-db drop-db ${db}` });

  for (const v of facts.volumes ?? [])
    safe.push({ kind: "volume", target: v.name, why: v.why, how: "stack leftovers remove volume" });
  if (facts.volumesSkipped)
    kept.push({
      kind: "volume",
      target: "the stack's leftovers",
      why: `not checked: ${facts.volumesSkipped}`,
    });

  for (const h of facts.hangLogs ?? [])
    if (h.ageSecs > HANG_LOG_DAYS * 86400)
      safe.push({
        kind: "hang-log",
        target: h.path,
        why: `${Math.floor(h.ageSecs / 86400)} days old`,
        how: "delete it",
      });

  // Dot-named entries are live state and worktree folders are checkouts: never listed.
  for (const l of facts.looseFiles ?? []) {
    if (l.name.startsWith(".")) continue;
    if (l.dir) {
      if (l.worktree === null)
        kept.push({ kind: "loose-dir", target: l.path, why: "the registered worktrees can't be read" });
      else if (!l.worktree)
        ask.push({
          kind: "loose-dir",
          target: l.path,
          why: "a folder in .loops/ that isn't a registered worktree: it may hold work",
          how: "look inside, then delete it or move it",
        });
    } else if (l.ageSecs == null) kept.push({ kind: "loose", target: l.path, why: "its age can't be read" });
    else if (l.ageSecs >= LOOSE_FILE_DAYS * 86400)
      safe.push({
        kind: "loose",
        target: l.path,
        why: `a loose file in .loops/, unchanged for ${Math.floor(l.ageSecs / 86400)} days`,
        how: "delete it",
        path: l.path,
      });
  }

  for (const j of facts.jobs ?? [])
    safe.push({
      kind: "job",
      target: j.id,
      why: `${j.state}, ended ${j.age} ago`,
      how: "delete its record, log and result",
      paths: j.paths,
    });

  const countOf = (/** @type {string[]} */ ids) => `${ids.length} item${ids.length === 1 ? "" : "s"}`;
  const someOf = (/** @type {string[]} */ ids) =>
    `${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ", …" : ""}`;
  const running = facts.prdWorktrees === null ? null : new Set(facts.prdWorktrees ?? []);
  /** @type {string[]} */ const archive = [];
  /** @type {Map<string, string[]>} */ const held = new Map();
  for (const i of facts.items ?? []) {
    if (!ARCHIVABLE.includes(i.status)) continue;
    const topic = i.prd ?? "";
    if (i.status !== "dropped" && topic && (running === null || running.has(topic)))
      held.set(topic, [...(held.get(topic) ?? []), i.id]);
    else archive.push(i.id);
  }
  if (archive.length)
    safe.push({
      kind: "archive",
      target: countOf(archive),
      why: `finished, still in the backlog (${someOf(archive)})`,
      how: `${toolCmd.backlog} archive`,
      ids: archive,
    });
  for (const [topic, ids] of held)
    kept.push({
      kind: "archive",
      target: `${topic}: ${countOf(ids)}`,
      why:
        running === null
          ? `finished, but the worktrees can't be read (${someOf(ids)})`
          : `finished, but ${branchKinds().branch("prd", topic)} still has a worktree (${someOf(ids)})`,
    });

  // Done rows with no prd/ worktree: one `prd archive`, which moves every such row
  // in one commit (and keeps archived topics in the others' stored After).
  /** @type {string[]} */ const doneRows = [];
  for (const r of facts.registry ?? []) {
    if (!r.flags.includes("done")) continue;
    if (running && !running.has(r.topic)) doneRows.push(r.topic);
    else
      kept.push({
        kind: "registry-archive",
        target: r.topic,
        why:
          running === null
            ? "flagged done, but the worktrees can't be read"
            : `flagged done, but ${branchKinds().branch("prd", r.topic)} still has a worktree`,
      });
  }
  if (doneRows.length)
    safe.push({
      kind: "registry-archive",
      target: `${doneRows.length} done row${doneRows.length === 1 ? "" : "s"}`,
      why: `flagged done, still in the PRD registry (${doneRows.join(", ")})`,
      how: `${toolCmd.backlog} prd archive`,
      ids: doneRows,
    });

  for (const r of facts.registry ?? []) {
    // done is done; standing never finishes; hold waits on the user; running has a worktree.
    // draft is being planned: never finished-looking, whatever its notes say (RISA-1280).
    if (["done", "standing", "hold", "draft"].some((f) => r.flags.includes(f))) continue;
    if (r.state === "running" || r.state === "draft") continue;
    const saysDone = /\*\*done\b/i.test(r.notes ?? "");
    const allIn = r.state === "planned" && r.waiting === 0;
    if (!saysDone && !allIn) continue;
    ask.push({
      kind: "registry",
      target: r.topic,
      why: `${saysDone ? "its notes say done" : "planned, with no waiting items"}, but it isn't flagged done (${toolCmd.backlog} prd set ${r.topic} flags=${[...r.flags, "done"].join(",")})`,
    });
  }

  if (!facts.dispatcherRunning)
    for (const l of facts.landed ?? []) {
      if (l.standing) continue;
      const left = [
        ...(l.worktree ? [`its worktree ${l.worktree}`] : []),
        ...(l.rowDone === false ? ["its row not done"] : []),
      ];
      if (!left.length) continue;
      ask.push({
        kind: "landed",
        target: l.topic,
        why: `landed${l.code ? ", with code past its landing," : ""} with ${left.join(" and ")}, and no dispatcher is running (${toolCmd.prd} finish ${l.topic})`,
      });
    }

  /** @type {Map<string, { pid: number, worktree: string }[]>} */ const byTopic = new Map();
  for (const c of facts.claudes ?? []) {
    const seen = byTopic.get(c.topic) ?? [];
    if (!seen.some((s) => s.pid === c.pid)) byTopic.set(c.topic, [...seen, c]);
  }
  for (const [topic, cs] of byTopic)
    if (cs.length > 1)
      ask.push({
        kind: "sessions",
        target: topic,
        why: `${cs.length} live claudes across its worktrees (${cs.map((c) => `pid ${c.pid} in ${c.worktree}`).join(", ")}): one is enough, end the others`,
      });

  // Never safe: deleting a branch, a remote one above all, is the user's call.
  if (facts.planning)
    for (const l of facts.planningLeaks ?? []) {
      const n = l.files.length;
      const name = l.remote ? l.ref.replace(/^origin\//, "") : l.ref;
      ask.push({
        kind: "planning-leak",
        target: l.ref,
        why: `its tree carries ${n} planning file${n === 1 ? "" : "s"} (${l.files.slice(0, 3).join(", ")}${n > 3 ? ", …" : ""}): pushing it leaks them`,
        how: l.remote ? `git push origin --delete ${name}` : `git branch -D ${name}`,
      });
    }

  const tmp = facts.sessionTmp;
  if (tmp?.skipped && tmp.dirs.length)
    kept.push({
      kind: "session-tmp",
      target: `${tmp.dirs.length} folder${tmp.dirs.length === 1 ? "" : "s"} in ${tmp.root}`,
      why: `not checked: ${tmp.skipped}`,
    });
  else
    for (const d of tmp?.dirs ?? [])
      if (!d.live && d.ageSecs > SESSION_TMP_SECS)
        safe.push({
          kind: "session-tmp",
          target: d.name,
          why: `no live session of that name; unchanged for ${Math.floor(d.ageSecs / 86400)} days`,
          how: "delete the folder",
          path: d.path,
        });

  const sent = facts.sentAsks;
  if (sent?.go.length)
    safe.push({
      kind: "asks",
      target: sent.dir,
      why: `${sent.go.length} ask file${sent.go.length === 1 ? "" : "s"} sent to the hub, moved ${sent.age} ago`,
      how: "delete them (archive/ stays)",
      kept: sent.kept,
    });
  for (const id of sent?.kept ?? [])
    ask.push({
      kind: "asks",
      target: `${sent?.dir}/${id}.json`,
      why: "written after it was sent",
      how: `look for it in ${toolCmd.prd} asks; if it is not there, file it again with ${toolCmd.prd} ask; then delete the file`,
    });

  releaseFindings(facts.releases, safe, kept);

  return { safe, ask, kept };
}

/**
 * The release rule: with the keep set unknown every release stays; else one not in
 * the keep set, not among the newest RELEASE_KEEP by version and clean is safe.
 * @param {TidyReleases | undefined} r @param {Finding[]} safe @param {Finding[]} kept
 */
function releaseFindings(r, safe, kept) {
  const folders = (r?.folders ?? []).filter((f) => RELEASE_NAME.test(f.name));
  if (!r || !folders.length) return;
  if (r.unknown) {
    kept.push({
      kind: "release",
      target: `${folders.length} release${folders.length === 1 ? "" : "s"} in ${r.dir}`,
      why: `not checked: ${r.unknown}`,
    });
    return;
  }
  const num = (/** @type {string} */ n) => n.slice(1).split(".").map(Number);
  const byVersion = [...folders].sort((a, b) => {
    const [x, y] = [num(a.name), num(b.name)];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  });
  const newest = new Set(byVersion.slice(0, RELEASE_KEEP).map((f) => f.name));
  for (const f of byVersion) {
    if (newest.has(f.name)) continue;
    const uses = r.keep.filter((k) => k.name === f.name).map((k) => k.why);
    if (uses.length) kept.push({ kind: "release", target: f.name, why: `in use: ${uses.join("; ")}` });
    else if (!f.clean)
      kept.push({ kind: "release", target: f.name, why: `unused, but ${f.unclean ?? "it isn't clean"}` });
    else
      safe.push({
        kind: "release",
        target: f.name,
        why: `unused, older than the newest ${RELEASE_KEEP}`,
        how: f.worktree ? "git worktree remove --force, in its clone" : "delete the folder",
        path: f.path,
        ...(f.worktree && f.owner ? { owner: f.owner } : {}),
      });
  }
}

/** The lists as text, for the terminal. */
export function formatTidy(/** @type {ReturnType<typeof tidy>} */ { safe, ask, kept }) {
  const row = (/** @type {Finding} */ f) => `  ${f.kind.padEnd(9)} ${f.target} (${f.why})`;
  const out = [];
  out.push(safe.length ? `Safe to remove (${toolCmd.prd} tidy --yes):` : "Safe to remove: nothing.");
  out.push(...safe.map(row));
  out.push("");
  out.push(ask.length ? "To ask about (reported, never removed by tidy):" : "To ask about: nothing.");
  out.push(...ask.map((f) => (f.how ? `${row(f)}: ${f.how}` : row(f))));
  if (kept.length) out.push("", "Kept:", ...kept.map(row));
  return out.join("\n");
}

/** The ask list as one report's text. */
export function reportText(/** @type {Finding[]} */ ask) {
  return [
    `${toolCmd.prd} tidy: ${ask.length} thing${ask.length === 1 ? "" : "s"} to decide (nothing here was removed):`,
    ...ask.map((f) => `- ${f.kind} ${f.target}: ${f.why}${f.how ? ` (${f.how})` : ""}`),
  ].join("\n");
}
