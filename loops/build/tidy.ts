// The cleanup sorter behind `tidy`: the one place that decides what a
// leftover is and whether it may go without asking. Pure: a facts object in
// (tidy-cli.ts collects one), three lists out.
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
//         - ended session records whose worktree is gone;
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

import { branchKinds, toolCmd } from "../config/config.ts";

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
 * The most entries one list reads across the sessions' temp folders (RISA-4038): proving a
 * folder old reads its whole tree, and a machine's ~/.risa/tmp held near a million entries.
 */
export const TMP_WALK_ENTRIES = 50_000;
/** The most entries one list reads of a single temp folder: past it, its top level ages it. */
export const TMP_FOLDER_ENTRIES = 5_000;
/**
 * A dead headless record is marked ended only once neither it nor its start changed for this
 * long: a session just started may not have its daemon row yet (RISA-3360).
 */
export const DEAD_RECORD_SECS = 3600;
/** The newest releases by version, always kept. */
export const RELEASE_KEEP = 8;
/** The release folders' names: nothing Risa makes is named otherwise. */
export const RELEASE_NAME = /^v\d+\.\d+\.\d+$/;
/** What the collector reads by, for a caller past the door. */
export const tidyLimits = () => ({
  LOOSE_FILE_DAYS,
  RELEASE_NAME,
  SESSION_TMP_SECS,
  TMP_FOLDER_ENTRIES,
  TMP_WALK_ENTRIES,
});
/** Item statuses `backlog archive` moves out. */
export const ARCHIVABLE = ["landed", "staging", "live", "dropped"];
/** The long-lived branches tidy never lists: the trunk and the protected ones (dev, main, staging here). */
export const protectedBranches = () => branchKinds().kept;

export interface TidyWorktree {
  /** its directory in .loops */
  name: string;
  /** "" for a detached checkout */
  branch: string;
  /** a store topic's planner checkout (plan-<topic>), detached at the trunk */
  detached?: boolean;
  /** a detached one's `plans status`: saved, unsaved: <kinds>; null when unread */
  plans?: string | null;
  /** a slice whose tip is merged into its prd/ branch */
  merged?: boolean;
  /** its tip is a merged parent of a merge commit in dev */
  landed?: boolean;
  /** a merged slice its wave still needs, and why */
  held?: string;
  /** its tip is in dev (nothing dev lacks) */
  level?: boolean;
  dirty?: boolean;
  /** what is running in it (a process, a server, a lease), if anything */
  busy?: string;
}

export interface TidySession {
  /** prd-<topic>, plan-<topic>, hotfix-<name>, backlog, recover */
  name: string;
  live: boolean;
  rotating?: boolean;
  /** the worktree it belongs to, null when unknown */
  worktree?: string | null;
  /** a backlog or recovery session: it runs in the main checkout */
  worktreeless?: boolean;
  worktreeExists?: boolean;
  /** its worktree's branch, when that exists */
  branch?: string;
  /** that branch's tip landed in dev */
  landed?: boolean;
  /** a headless session's record (record.ts isHeadless) */
  headless?: boolean;
  /** the record has `ended` */
  ended?: boolean;
  /** liveState's verdict */
  state?: "live" | "dead" | "unknown";
  /** the record's pid */
  pid?: number;
  /** since its record file or its start last changed, the newer; null when unreadable */
  ageSecs?: number | null;
}

export interface TidyBranch {
  name: string;
  /** checked out in some worktree */
  worktree: boolean;
  /** the branch it merges into */
  parent: string;
  /** merged into its parent */
  merged: boolean;
  /** a slice/ branch whose tip is in the configured trunk */
  inTrunk?: boolean;
}

export interface TidyLock {
  kind: "slot" | "lease" | string;
  path: string;
  alive: boolean;
  holder?: string;
  pid?: number | null;
  ageSecs?: number | null;
}

export interface TidyRelease {
  /** its folder's name, v<major>.<minor>.<patch> */
  name: string;
  path: string;
  /** a worktree (its .git a file), else a clone */
  worktree: boolean;
  /** a worktree's owning clone */
  owner?: string;
  /** its git status is empty */
  clean: boolean;
  /** why it isn't clean (changes, no .git, a status that can't be read) */
  unclean?: string;
}

export interface TidyReleases {
  /** the releases folder */
  dir: string;
  folders: TidyRelease[];
  /** the folders in use, each with why */
  keep: { name: string; why: string }[];
  /** why the keep set is unknown: every release stays */
  unknown?: string;
}

export interface TidyLoose {
  /** its name in .loops/ */
  name: string;
  path: string;
  /** a folder, else a file */
  dir: boolean;
  /** a file's time since its last change; null when unreadable */
  ageSecs?: number | null;
  /** a folder that is a registered worktree; null when unreadable */
  worktree?: boolean | null;
}

export interface TidyFacts {
  worktrees?: TidyWorktree[];
  sessions?: TidySession[];
  branches?: TidyBranch[];
  /** remote-tracking refs `git fetch --prune` would drop */
  staleRemotes?: string[];
  /** quarantine entries whose item is done */
  quarantineDone?: { file: string; name: string; item: string }[];
  /** ci/ refs on origin; a null age is unknown */
  ciRefs?: { ref: string; sha: string; ageSecs: number | null; running: boolean }[];
  locks?: TidyLock[];
  /** test databases no worktree owns (the testDb hook's orphans) */
  testDbOrphans?: string[];
  /** the stack's leftovers no worktree's stack uses (the stackLeftovers hook) */
  volumes?: { name: string; why: string }[];
  /** why the leftovers weren't read (a stack hook failed) */
  volumesSkipped?: string;
  hangLogs?: { path: string; ageSecs: number }[];
  /** the top level of the main checkout's .loops/, dot-named entries left out */
  looseFiles?: TidyLoose[];
  /** ended jobs past the keep, each with its files */
  jobs?: { id: string; state: string; age: string; paths: string[] }[];
  /** backlog items, archived ones left out */
  items?: { id: string; title?: string; status: string; prd?: string }[] | null;
  /** topics with a prd/ worktree; null when unreadable (a topic's finished items stay) */
  prdWorktrees?: string[] | null;
  registry?: { topic: string; flags: string[]; state: string; waiting: number; notes?: string }[] | null;
  /** landed topics: in landedTopics, or landedWithCode (code: true); rowDone null when it has no row */
  landed?: {
    topic: string;
    code?: boolean;
    standing?: boolean;
    worktree?: string | null;
    rowDone?: boolean | null;
  }[];
  /** the dispatcher's lock names a live pid */
  dispatcherRunning?: boolean;
  /** live claudes in a topic's worktrees */
  claudes?: { topic: string; pid: number; worktree: string }[];
  /** the config sets inbox.planning: planning files live in the store */
  planning?: boolean;
  /** branches whose tree carries plans/ files the trunk doesn't track (origin/<b> when remote) */
  planningLeaks?: { ref: string; remote: boolean; files: string[] }[];
  /** the asks folder's sent ask files (clearableAsks): ids that may go, ids written after their send, and the time since the move */
  sentAsks?: { dir: string; go: string[]; kept: string[]; age: string };
  /** the sessions' temp folders unchanged past SESSION_TMP_SECS (tidy-cli.ts collectSessionTmp); skipped: why liveness wasn't read */
  sessionTmp?: {
    root: string;
    /** shallow: past the walk's bounds, aged by its top level alone */
    dirs: { name: string; path: string; ageSecs: number; live?: boolean; shallow?: boolean }[];
    skipped?: string;
  };
  /** the release folders and what uses them (tidy-cli.ts collectReleases) */
  releases?: TidyReleases;
}

export type Finding = {
  kind: string;
  target: string;
  why: string;
  how?: string;
  path?: string;
  paths?: string[];
  sha?: string;
  ids?: string[];
  kept?: string[];
  owner?: string;
  pid?: number;
};

export function tidy(facts: TidyFacts): { safe: Finding[]; ask: Finding[]; kept: Finding[] } {
  const safe: Finding[] = [];
  const ask: Finding[] = [];
  const kept: Finding[] = [];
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
      });
    else if (s.worktreeless && !s.rotating)
      safe.push({
        kind: "record",
        target: s.name,
        why: "ended, and it has no worktree",
        how: "delete the record",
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

  const countOf = (ids: string[]) => `${ids.length} item${ids.length === 1 ? "" : "s"}`;
  const someOf = (ids: string[]) => `${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ", …" : ""}`;
  const running = facts.prdWorktrees === null ? null : new Set(facts.prdWorktrees ?? []);
  const archive: string[] = [];
  const held: Map<string, string[]> = new Map();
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
  const doneRows: string[] = [];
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

  const byTopic: Map<string, { pid: number; worktree: string }[]> = new Map();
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
          why: `no live session of that name; unchanged for ${Math.floor(d.ageSecs / 86400)} days${d.shallow ? " at its top level (too big to read whole: --yes reads it all first)" : ""}`,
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
 */
function releaseFindings(r: TidyReleases | undefined, safe: Finding[], kept: Finding[]) {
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
  const newest = newestReleases(folders.map((f) => f.name));
  for (const f of byVersionOf(folders)) {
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

/** Release folders, newest version first. */
const byVersionOf = <T extends { name: string }>(folders: T[]) => {
  const num = (n: string) => n.slice(1).split(".").map(Number);
  return [...folders].sort((a, b) => {
    const [x, y] = [num(a.name), num(b.name)];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  });
};

/** The newest RELEASE_KEEP of NAMES (release folders' names) by version: always kept. */
export const newestReleases = (names: string[]) =>
  new Set(
    byVersionOf(names.map((name) => ({ name })))
      .slice(0, RELEASE_KEEP)
      .map((f) => f.name),
  );

/** The lists as text, for the terminal. */
export function formatTidy({ safe, ask, kept }: ReturnType<typeof tidy>) {
  const row = (f: Finding) => `  ${f.kind.padEnd(9)} ${f.target} (${f.why})`;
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
export function reportText(ask: Finding[]) {
  return [
    `${toolCmd.prd} tidy: ${ask.length} thing${ask.length === 1 ? "" : "s"} to decide (nothing here was removed):`,
    ...ask.map((f) => `- ${f.kind} ${f.target}: ${f.why}${f.how ? ` (${f.how})` : ""}`),
  ].join("\n");
}
