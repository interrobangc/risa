// Tidy's facts about the work: the worktrees and what runs in them, the branches, CI's refs, and the sessions'
// temp folders.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { oursIn } from "../providers/door.ts";
import {
  isHeadless,
  liveState,
  passProbe,
  readPending,
  readRecords,
  readRecordStrict,
  recordChangedAt,
  recordLive,
  sessionsDirFor,
  sessionsDirOf,
  type SessionRecord,
} from "../sessions/door.ts";
import { ciOutstanding } from "../testing/door.ts";
import { type collectFacts, parentOf } from "./inventory-facts.ts";
import { type CwdsRead, unreadName } from "../shared/processes.ts";
import { isSessionName } from "../shared/session-name.ts";
import { type TidyBranch, sliceHeld, tidyLimits } from "../build/door.ts";
import { branchKinds } from "../config/config.ts";
import { gh as hostGh } from "../config/host.ts";
import { machineRepos } from "../fleet/door.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { kindOfName, nameOf, topicOfName } from "../roles/door.ts";
import { run, git, lines, messageOf, type Probe } from "./tidy-read.ts";

const { describeRun, isTopicRun, outstandingRuns } = await ciOutstanding();

const { SESSION_TMP_SECS, TMP_FOLDER_ENTRIES, TMP_WALK_ENTRIES } = tidyLimits();

const HERE = dirname(fileURLToPath(import.meta.url));

const tipOf = (main: string, ref: string) => git(main, ["rev-parse", "--verify", "--quiet", ref]).out;

/**
 * The working directory of every process, by pid, from `lsof -d cwd -Fn`'s
 * result R (spawnSync's), or null when the inspection failed: lsof missing or
 * killed, an exit other than 0 or 1, or exit 1 with nothing printed but an
 * error. A null means "unknown", never "nothing running".
 */
export function processCwds(r: { error?: Error; status: number | null; stdout?: string; stderr?: string }) {
  const stdout = (r.stdout ?? "").trim();
  // lsof exits 1 both when some processes can't be read (what it printed still
  // counts) and when it finds nothing (none, if it said nothing else).
  if (
    r.error ||
    (r.status !== 0 && r.status !== 1) ||
    (r.status === 1 && !stdout && `${r.stderr ?? ""}`.trim())
  )
    return null;
  const out: { pid: number; cwd: string }[] = [];
  let pid = 0;
  for (const l of lines(stdout)) {
    if (l.startsWith("p")) pid = Number(l.slice(1));
    else if (l.startsWith("n") && pid && pid !== process.pid && !unreadName(l.slice(1)))
      out.push({ pid, cwd: l.slice(1) });
  }
  return out;
}

/** Why a worktree counts as busy when processCwds' result R is null. */
export const unknownProcesses = (r: {
  error?: Error;
  status: number | null;
  signal?: string | null;
  stderr?: string;
}) =>
  `its processes are unknown (${
    r.error
      ? `lsof couldn't run: ${r.error.message}`
      : r.status === null
        ? `lsof was killed (${r.signal ?? "signal"})`
        : `lsof failed, exit ${r.status}${`${r.stderr ?? ""}`.trim() ? `: ${`${r.stderr}`.trim().split("\n")[0]}` : ""}`
  })`;

/** The state of TOPIC's plan copy in DIR (`plans status`'s first line), null when unread. */
function planStatus(main: string, env: NodeJS.ProcessEnv, topic: string, dir: string) {
  const backlog = join(HERE, "backlog-front.ts");
  if (!existsSync(backlog)) return null;
  const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, backlog, "plans", "status", topic, "--dir", dir], {
    cwd: main,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const first = (r.stdout ?? "").split("\n")[0].trim();
  // A new store topic with no files yet has nothing to lose: saved (RISA-3821).
  if (r.status === 0 && first.startsWith("new store topic")) return "saved";
  return (r.status === 0 && first === "saved") || (r.status === 1 && first.startsWith("unsaved:"))
    ? first
    : null;
}

/** Marks each merged slice of WORKTREES that must stay: until its wave lands and no run of its topic is out. */
function holdMerged(
  worktrees: { branch: string; merged: boolean; level: boolean }[],
  outstanding: () => ReturnType<typeof outstandingRuns>,
) {
  const merged = worktrees.filter((w) => w.merged && branchKinds().sliceOf(w.branch));
  const runs = merged.length ? outstanding() : [];
  for (const w of merged) {
    const topic = branchKinds().sliceOf(w.branch)?.topic ?? "";
    const ours = runs && runs.filter((r) => isTopicRun(r.name, topic)).map(describeRun);
    const held = sliceHeld({ runs: ours, landed: w.level });
    if (held) Object.assign(w, { held });
  }
}

/**
 * The worktrees' facts, the step of collectTidyFacts that reads lsof's result R
 * (spawnSync's): each worktree's branch state, what keeps it busy (a process
 * working in it, unknown when the inspection failed; its dev server; a lease)
 * and, for a merged slice, what holds it (its topic's OUTSTANDING runs, its
 * wave). BASE is collectFacts' for MAIN. CLAUDES: claudes R left out, with the
 * folder a second read gave; one still unread (null) may work in any worktree, so
 * each is busy (RISA-4588). Also the processes' cwds (null when the inspection
 * failed, or a claude's is unread).
 */
export function worktreeFacts({
  main,
  base,
  env = process.env,
  lsof,
  claudes = new Map(),
  outstanding = () =>
    outstandingRuns({
      git: (args) => git(main, args),
      gh: (args) => hostGh(args, { cwd: main, timeout: 15_000 }),
    }),
}: {
  main: string;
  base: ReturnType<typeof collectFacts>;
  env?: NodeJS.ProcessEnv;
  lsof: Parameters<typeof processCwds>[0];
  claudes?: ReturnType<CwdsRead>;
  outstanding?: () => ReturnType<typeof outstandingRuns>;
}) {
  const trunk = env.TRUNK || branchKinds().trunk;
  const loops = join(main, ".loops");
  // Tips that landed: a merged (non-first) parent of a merge commit on the trunk.
  const landedTips = new Set(
    lines(git(main, ["log", "--merges", "--format=%P", "-n", "5000", trunk]).out).flatMap((l) =>
      l.split(" ").slice(1),
    ),
  );
  const inTrunk = (ref: string) => git(main, ["merge-base", "--is-ancestor", ref, trunk]).ok;

  // An inspection that failed keeps every worktree as busy: unknown, not idle.
  const swept = processCwds(lsof);
  const unread = [...claudes].filter(([, cwd]) => cwd === null).map(([pid]) => pid);
  const more = [...claudes].flatMap(([pid, cwd]) => (cwd === null ? [] : [{ pid, cwd }]));
  const cwds = swept && !unread.length ? [...swept, ...more] : null;
  const unknown = !swept
    ? unknownProcesses(lsof)
    : unread.length
      ? `its processes are unknown (the folder of a live claude can't be read: pid ${unread.join(", ")})`
      : undefined;
  const leases = (base.locks ?? []).filter((l) => l.kind === "lease" && l.alive);
  const worktrees = base.worktrees.map((w) => {
    const dir = join(loops, w.name);
    const t = w.branch ? tipOf(main, w.branch) : "";
    const proc = cwds?.find((c) => c.cwd === dir || c.cwd.startsWith(`${dir}/`));
    const lease = leases.find((l) => l.holder === w.name || l.holder?.startsWith(`${w.name}: `));
    const busy = unknown
      ? unknown
      : proc
        ? `a process is working in it (pid ${proc.pid})`
        : w.serverRunning
          ? "its dev server is running"
          : lease
            ? `it holds a lease (${lease.path})`
            : undefined;
    // A store topic's planner checkout, detached at the trunk (RISA-1280): its plan copy's
    // state (`plans status`'s first line: saved, unsaved: <kinds>; a new store topic with no
    // files yet reads saved), null when unread.
    const plan = w.branch ? null : topicOfName(w.name, "plan");
    return {
      name: w.name,
      branch: w.branch,
      ...(plan ? { detached: true, plans: planStatus(main, env, plan, dir) } : {}),
      merged: !!w.merged,
      landed: !!t && landedTips.has(t),
      level: !!t && inTrunk(t),
      dirty: !!w.dirty,
      ...(busy ? { busy } : {}),
      stack: w.stack,
    };
  });

  holdMerged(worktrees, outstanding);
  return { worktrees, cwds };
}

/**
 * The local branches: each one's parent, whether it is checked out (CHECKEDOUT)
 * and merged into its parent, and for a slice/ branch whether its tip is in the
 * configured trunk (TRUNK, else KINDS' trunk; a failed reading is "not in").
 */
export function collectBranches({
  main,
  env = process.env,
  checkedOut,
  kinds = branchKinds(),
}: {
  main: string;
  env?: NodeJS.ProcessEnv;
  checkedOut: Set<string>;
  kinds?: ReturnType<typeof branchKinds>;
}): TidyBranch[] {
  const trunk = env.TRUNK || kinds.trunk;
  return lines(git(main, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).out).map((name) => {
    let parent = parentOf(name, trunk);
    if (!tipOf(main, parent)) parent = trunk;
    return {
      name,
      worktree: checkedOut.has(name),
      parent,
      merged: git(main, ["merge-base", "--is-ancestor", name, parent]).ok,
      // Only slice/ branches can go; a failed reading is "not in", so it stays.
      ...(kinds.sliceOf(name) ? { inTrunk: git(main, ["merge-base", "--is-ancestor", name, trunk]).ok } : {}),
    };
  });
}

/**
 * The ci/ refs on origin, each with its age and whether a run is going. Age is
 * since its newest run, else its commit if we have it, else unknown (never
 * removed). An unreachable GitHub lists nothing.
 */
export function collectCiRefs(
  main: string,
  now: number,
  gh = (args: string[]) => hostGh(args, { cwd: main, timeout: 15_000 }),
) {
  const listed = run("git", ["-C", main, "ls-remote", "origin", "refs/heads/ci/*"], { timeout: 15_000 });
  if (!listed.ok) return [];
  return lines(listed.out).flatMap((l) => {
    const [sha, full = ""] = l.split(/\s+/);
    const ref = full.replace(/^refs\/heads\//, "");
    const r = gh(["run", "list", "--branch", ref, "--limit", "5", "--json", "status,createdAt"]);
    if (!r.ok) return [];
    let runs: { status: string; createdAt: string }[];
    try {
      runs = JSON.parse(r.out || "[]");
    } catch {
      // fallback: a ref whose runs are unknown isn't listed
      return [];
    }
    const newest = Math.max(0, ...runs.map((x) => Date.parse(x.createdAt) || 0));
    const committed = Number(git(main, ["log", "-1", "--format=%ct", sha]).out) * 1000;
    const since = newest || committed;
    return [
      {
        ref,
        sha,
        ageSecs: since ? Math.max(0, Math.round((now - since) / 1000)) : null,
        running: runs.some((x) => x.status !== "completed"),
      },
    ];
  });
}

/**
 * The newest lstat mtime (ms) anywhere in PATH's tree, PATH included; a symlink counts
 * as itself and is never followed. Null when any of it can't be read. AFTER: stop at the
 * first mtime past it, which is returned (the tree is newer than AFTER, how much newer
 * unread). LEFT: the entries the walk may still read, each lstat taking one; undefined
 * once they run out (RISA-4038).
 */
export function newestMtime(
  path: string,
  { after = Infinity, left }: { after?: number; left?: { entries: number } } = {},
): number | null | undefined {
  if (left && left.entries-- <= 0) return undefined;
  try {
    const st = lstatSync(path);
    let newest = st.mtimeMs;
    if (newest > after) return newest;
    if (st.isDirectory())
      for (const name of readdirSync(path)) {
        const n = newestMtime(join(path, name), { after, left });
        if (n == null) return n;
        newest = Math.max(newest, n);
        if (newest > after) return newest;
      }
    return newest;
  } catch {
    // fallback: a tree not read whole has no age
    return null;
  }
}

/** The first entries of a folder's top level that topMtime reads. */
const TOP_ENTRIES = 200;

/**
 * PATH's own mtime and its first TOP_ENTRIES top-level entries' (lstat, never followed), the
 * newest: a big folder's cheap age (RISA-4038). Null when PATH can't be read.
 */
export function topMtime(path: string) {
  try {
    let newest = lstatSync(path).mtimeMs;
    for (const name of readdirSync(path).slice(0, TOP_ENTRIES))
      newest = Math.max(newest, lstatSync(join(path, name)).mtimeMs);
    return newest;
  } catch {
    // fallback: unreadable is unaged, so the folder isn't listed
    return null;
  }
}

/**
 * The sessions' temp folders (session.sh: <root>/<name>, the root RISA_TMP_ROOT else
 * ~/.risa/tmp, RISA-2538): each folder (never a loose file or a symlink) whose newest
 * mtime in its tree is past SESSION_TMP_SECS, with whether a live or rotating session
 * of its name runs in any repo on the machine (names aren't project-qualified: risa's
 * and caretook's backlog share one). The machine's repos come from its config
 * (fleet/link-check.ts machineRepos) with MAIN's records (RISA_SESSIONS_DIR else MAIN's
 * .loops/.sessions); none, or a records folder that can't be read, gives `skipped`. A held
 * name's folder is never walked. A walk reads at most FOLDER entries of one folder and BOUND
 * in all (RISA-4038); a folder past either is aged by its top level alone (topMtime), marked
 * `shallow`, and the walk goes on: a folder too big to read never stops the ones after it,
 * and `--yes` reads a shallow one whole before removing it. PROBE: liveState's, for the
 * records read.
 */
export function collectSessionTmp({
  main,
  env = process.env,
  now = Date.now(),
  probe = undefined,
  pass = undefined,
  bound = TMP_WALK_ENTRIES,
  folder = TMP_FOLDER_ENTRIES,
}: {
  main: string;
  env?: Record<string, string | undefined>;
  now?: number;
  probe?: Probe;
  /** the records already read this list, by folder then name (readRecords: their daemon read is shared) */
  pass?: Map<string, Map<string, SessionRecord>>;
  bound?: number;
  folder?: number;
}) {
  const root = env.RISA_TMP_ROOT || join(env.HOME || homedir(), ".risa", "tmp");
  const dirs: { name: string; path: string; ageSecs: number; live?: boolean; shallow?: boolean }[] = [];
  let names;
  try {
    names = readdirSync(root);
  } catch {
    // fallback: no temp folders
    return { root, dirs };
  }
  let where: ReturnType<typeof sessionRecordDirs> | undefined;
  let spent = 0;
  for (const name of names) {
    const path = join(root, name);
    try {
      if (!lstatSync(path).isDirectory()) continue;
    } catch {
      // fallback: gone since the listing
      continue;
    }
    where ??= sessionRecordDirs({ main, env });
    // A held name's folder is never listed, so never walked.
    if (
      !("skipped" in where) &&
      where.dirs.some((rd) => nameHeldIn(rd, name, now, probe, pass?.get(rd)?.get(name)))
    )
      continue;
    const allotted = Math.max(0, Math.min(folder, bound - spent));
    const left = { entries: allotted };
    let newest = newestMtime(path, { after: now - SESSION_TMP_SECS * 1000, left });
    spent += allotted - Math.max(0, left.entries);
    const shallow = newest === undefined;
    if (shallow) newest = topMtime(path);
    if (newest == null) continue;
    const ageSecs = Math.floor((now - newest) / 1000);
    if (ageSecs > SESSION_TMP_SECS)
      dirs.push({
        name,
        path,
        ageSecs,
        ...("skipped" in where ? {} : { live: false }),
        ...(shallow ? { shallow } : {}),
      });
  }
  if (where && "skipped" in where && dirs.length) return { root, dirs, skipped: where.skipped };
  return { root, dirs };
}

/**
 * The record folders a session name can be held in (RISA_SESSIONS_DIR else MAIN's
 * .loops/.sessions, and each machine repo's), each read once to know it can be; a config
 * naming no repos, or a folder that can't be read, gives `skipped` instead.
 */
function sessionRecordDirs({
  main,
  env,
}: {
  main: string;
  env: Record<string, string | undefined>;
}): { dirs: string[] } | { skipped: string } {
  const repos = machineRepos(env);
  if (!repos.length)
    return { skipped: "the machine config names no repos, so which sessions are live is unknown" };
  const dirs = [...new Set([sessionsDirFor(main, env), ...repos.map(sessionsDirOf)])];
  for (const d of dirs)
    try {
      readdirSync(d);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        return { skipped: `${d} can't be read (${messageOf(e)})` };
    }
  return { dirs };
}

/** Whether NAME is held in the record folder DIR: a start claim, a rotating or live record, or a record that can't be read. */
function nameHeldIn(dir: string, name: string, now: number, probe?: Probe, read?: SessionRecord) {
  if (!isSessionName(name)) return false;
  if (readPending(dir, name)) return true;
  let record;
  try {
    record = readRecordStrict(dir, name);
  } catch {
    // fallback: a corrupt or half-written record may be a live session's, so it holds the name (RISA-2553)
    return true;
  }
  // The pass's copy when unchanged: its daemon read serves the pass, not one a record (RISA-4038).
  if (record && read && JSON.stringify(read) === JSON.stringify(record)) record = read;
  return !!record && !!(record.rotating || recordLive(record, { now, ...(probe ? { probe } : {}) }));
}

/**
 * Whether a session holds NAME anywhere on the machine (RISA-2551, RISA-2553): true for a
 * start claim (`<name>.pending`), a rotating or live record, or a `<name>.json` that can't
 * be parsed; null when a records folder can't be read or the config names no repos. Asked
 * again just before a session's temp folder is removed: a reopen claims the name before
 * session.sh's tmp step and drops the claim only once its record is written.
 */
export function sessionNameHeld(
  name: string,
  {
    main,
    env = process.env,
    now = Date.now(),
  }: { main: string; env?: Record<string, string | undefined>; now?: number },
): boolean | null {
  const where = sessionRecordDirs({ main, env });
  if ("skipped" in where) return null;
  return where.dirs.some((d) => nameHeldIn(d, name, now));
}

/** This checkout's session records, and PASS: every record the list reads, this checkout's and each machine repo's. */
export function readSessions(main: string, env: NodeJS.ProcessEnv, now: number) {
  const sessionsDir = sessionsDirFor(main, env);
  const records = readRecords(sessionsDir);
  // Every record the list reads, this checkout's and each machine repo's, read in one pass:
  // one ps (passProbe) and one daemon read serve them all (RISA-4038).
  const pass: Map<string, Map<string, SessionRecord>> = new Map([
    [sessionsDir, new Map(records.map((r) => [r.name, r.record]))],
  ]);
  for (const r of machineRepos(env)) {
    const d = sessionsDirOf(r);
    if (!pass.has(d))
      try {
        pass.set(d, new Map(readRecords(d).map((x) => [x.name, x.record])));
      } catch {
        // fallback: an unreadable folder is releaseKeep's to name; its records are read alone
      }
  }
  const probe = passProbe(
    [...pass.values()].flatMap((m) => [...m.values()].map((record) => ({ record }))),
    now,
  );
  return { sessionsDir, records, pass, probe };
}

/** When NAME's record in DIR was last written (ms), or null. */
const changedAt = (dir: string, name: string) => {
  try {
    return recordChangedAt(dir, name);
  } catch {
    // fallback: the record went since its read
    return null;
  }
};

/** Each session record's facts, WORKTREES the worktrees' own. */
export function sessionFacts(
  { sessionsDir, records, probe }: ReturnType<typeof readSessions>,
  worktrees: { name: string; branch: string; landed: boolean }[],
  { loops, now }: { loops: string; now: number },
) {
  const byName = new Map(worktrees.map((w) => [w.name, w]));
  return records.map(({ name, record }: ReturnType<typeof readRecords>[number]) => {
    // An orchestrator's worktree is its topic's, a planner's and a hotfix's their session's name.
    const kind = kindOfName(name);
    const worktree =
      kind === "prd" ? topicOfName(name, kind) : kind === "plan" || kind === "hotfix" ? name : null;
    const w = worktree ? byName.get(worktree) : undefined;
    const state = liveState(record, { now, probe }).state;
    const mtime = changedAt(sessionsDir, name);
    const startedMs = Date.parse(record.started ?? "");
    const changed = Math.max(mtime ?? NaN, Number.isNaN(startedMs) ? -Infinity : startedMs);
    return {
      name,
      // An unknown read is never taken for a dead session (recordLive).
      live: state !== "dead",
      state,
      headless: isHeadless(record),
      ended: !!record.ended,
      ...(record.pid ? { pid: record.pid } : {}),
      ageSecs: mtime === null ? null : Math.floor((now - changed) / 1000),
      rotating: !!record.rotating,
      worktree,
      // One with `lastUp` is a session the dispatcher keeps: it says where its next outage begins, so it stays.
      // A researcher's from before they had names of their own stays too: mail to it goes by that (RISA-5749).
      worktreeless:
        (record.kind === "backlog" &&
          !record.lastUp &&
          !(
            record.role === "researcher" && name === nameOf("backlog", topicOfName(name, "backlog") ?? "")
          )) ||
        record.kind === "recovery",
      worktreeExists: worktree ? existsSync(join(loops, worktree)) : undefined,
      ...(w ? { branch: w.branch, landed: w.landed } : {}),
    };
  });
}

/** The live claudes in each topic's prd/ and slice worktrees: FOLDERS, each one's working folder. */
export function liveClaudes(
  worktrees: { name: string; branch: string }[],
  {
    loops,
    env,
    procs,
    folders,
  }: {
    loops: string;
    env: NodeJS.ProcessEnv;
    procs: Map<number, { ppid: number; args: string }>;
    folders: Map<number, string | null>;
  },
) {
  const kinds = branchKinds();
  const claudes: { topic: string; pid: number; worktree: string }[] = [];
  const reals: Map<string, string> = new Map();
  const realOf = (p: string) => {
    if (!reals.has(p))
      try {
        reals.set(p, realpathSync(p));
      } catch {
        // fallback: a folder gone since is known by its own path
        reals.set(p, p);
      }
    return reals.get(p) as string;
  };
  const cwdFor = (pid: number) => {
    const c = folders.get(pid);
    return c ? realOf(c) : null;
  };
  const folderOf: CwdsRead = (pids) => new Map(pids.map((pid) => [pid, cwdFor(pid)]));
  for (const w of worktrees) {
    const topic = kinds.nameOf(w.branch, "prd") ?? kinds.sliceOf(w.branch)?.topic;
    if (!topic) continue;
    let dir = join(loops, w.name);
    try {
      dir = realpathSync(dir);
    } catch {
      // fallback: a worktree gone since the list has no claude in it
      continue;
    }
    for (const pid of oursIn(dir, { table: procs, env, read: folderOf }).live)
      claudes.push({ topic, pid, worktree: w.name });
  }
  return claudes;
}

/** Origin's refs: the tracking refs it no longer has, and CI's. */
export function remoteRefs(main: string, now: number) {
  const remotes = lines(git(main, ["remote"]).out);
  const staleRemotes = remotes.includes("origin")
    ? lines(git(main, ["remote", "prune", "--dry-run", "origin"]).out)
        .map((l) => /\[would prune\]\s+(\S+)/.exec(l)?.[1])
        .filter((r): r is string => !!r)
    : [];

  const ciRefs = remotes.includes("origin") ? collectCiRefs(main, now) : [];
  return { staleRemotes, ciRefs };
}
