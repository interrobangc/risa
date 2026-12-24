#!/usr/bin/env node
// tidy [--yes] [--json]: collects the facts tidy.ts sorts, prints the
// safe and ask lists, and with --yes removes the safe ones and files the ask
// list as one report in the asks queue.
//
//   --json   the lists as JSON ({ safe, ask, kept }); nothing changes
//   --facts  the raw facts as JSON
//   --tabs   Risa's ended iTerm2 tabs instead (sessions/tabs.ts): listed; closed
//            only with --close
//   --yes    remove the safe ones (rm.sh, the testDb hook's drop-db, git fetch
//            --prune, the stackLeftovers hook's remove, deleting tickets, logs and ended records,
//            `ended` on a dead headless record (markEnded: only while its pid is the one read
//            and a second liveState still finds it dead),
//            an old ended job's record, log, exit and folder (`<id>.json`, `.log`,
//            `.exit`, `.d` in the jobs dir), backlog archive for finished items, a moved
//            asks folder's sent ask files the hub holds (attention/asks-import.ts clearSentAsks: a
//            running move or a hub that can't be read leaves them, not a failure); a dead
//            lease only through queueing's dropStale, which keeps one retaken since; an
//            unused release: removeRelease; a loose .loops/ file a week untouched), then
//            file the ask list with `ask --report --unless-same` (none when it's empty;
//            none while this machine's newest standing tidy report has the same text)
//
// Reading runs git, the hooks' read-only forms (stackEngine status, stackReady,
// testDb facts and orphans, stackLeftovers), `lsof` (processes' working
// directories and listening ports), `ps` and the backlog's
// `list --json` and the registry's; it writes nothing. The main checkout is
// the repo this file is in. Env: TRUNK (the configured trunk), RISA_SESSIONS_DIR,
// RISA_TMP_ROOT (the sessions' temp folders' root, else ~/.risa/tmp; collectSessionTmp),
// RISA_ASKS_DIR, RISA_LEASE_ROOT, RISA_JOBS_DIR (jobs/reader.ts), RISA_JOB_KEEP_DAYS
// (an ended job older than its state's keep is safe: done 1 day; failed, stopped
// and lost 3; this sets one for all; jobs/prune.ts). The landed topics come from landing's door
// (landedTopics, landedWithCode), the live claudes from `ps` and
// each process's cwd (the providers' sessionPids), the dispatcher from its lock; under
// `inbox.planning`, the branches whose tree still carries plans/ files
// (collectPlanningLeaks). The asks folder (RISA_ASKS_DIR, else the main checkout's
// .loops/.asks) is sorted by clearableAsks, which reads no hub. The release folders
// (RISA_RELEASES_DIR, else ~/.risa/releases) and what keeps them come from
// collectReleases.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { oursIn, sessionPids } from "../providers/door.ts";
import { isMain } from "../shared/is-main.mjs";
import {
  dropRecord,
  isHeadless,
  liveState,
  passProbe,
  readPending,
  readRecord,
  readRecords,
  readRecordStrict,
  recordChangedAt,
  recordLive,
  sessionsDirFor,
  sessionsDirOf,
  sweepMain,
  writeRecord,
} from "../sessions/door.ts";
import { ciOutstanding, ciQuarantine } from "../testing/door.ts";
import { collectFacts, parentOf } from "./inventory-facts.ts";
import { landedTopics, landedWithCode } from "../landing/door.ts";
import { type CwdsRead, cwdsOf, processTable, unreadName } from "../shared/processes.ts";
import { isSessionName } from "../shared/session-name.ts";
import {
  type Finding,
  type TidyBranch,
  type TidyLoose,
  type TidyRelease,
  type TidyReleases,
  formatTidy,
  newestReleases,
  reportText,
  tidy,
  tidyLimits,
} from "../build/door.ts";
import type { SessionRecord } from "../sessions/door.ts";
import { factList, runHook } from "../config/hooks.ts";
import { branchKinds, configIn, loadConfig, planningStore, toolCmd } from "../config/config.ts";
import { gh as hostGh } from "../config/host.ts";
import { isFinished } from "../../backlog/door.ts";
import { oldJobs } from "../jobs/door.ts";
import { dropStale } from "../queueing/door.ts";
import { ageOf } from "../shared/age.ts";
import { namedJobs } from "../dispatch/lander-store.ts";
import { clearSentAsks, clearableAsks } from "../attention/asks-import.ts";
import { binLink, jobLabel, jobToolOf, machineRepos, releasesDir, where } from "../fleet/door.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { pinIn } from "../config/project-pin.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { kindOfName, topicOfName } from "../roles/door.ts";
import { asksDirOf } from "../attention/door.ts";

const { describeRun, isTopicRun, outstandingRuns } = await ciOutstanding();
const { quarantineLines } = await ciQuarantine();

const { LOOSE_FILE_DAYS, RELEASE_NAME, SESSION_TMP_SECS, TMP_FOLDER_ENTRIES, TMP_WALK_ENTRIES } =
  tidyLimits();
const HERE = dirname(fileURLToPath(import.meta.url));

const run = (cmd: string, args: string[], opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
};
const git = (cwd: string, args: string[]) => run("git", ["--no-optional-locks", "-C", cwd, ...args]);
const lines = (s: string) => s.split("\n").filter(Boolean);
/** liveState's probe: one ps per pid by default, passProbe's one ps for a pass. */
type Probe = ReturnType<typeof passProbe>;
const tipOf = (main: string, ref: string) => git(main, ["rev-parse", "--verify", "--quiet", ref]).out;
const ageSecs = (p: string, now: number) => {
  try {
    return Math.max(0, Math.round((now - statSync(p).mtimeMs) / 1000));
  } catch {
    return null;
  }
};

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
 * The quarantine entries on dev whose item is finished or archived. Anything
 * unreadable lists nothing, so tidy never removes an entry on a guess.
 */
export function collectQuarantineDone(
  main: string,
  items: { id: string; status: string }[] | null | undefined = undefined,
) {
  const list = loadConfig().config.paths.quarantine;
  if (!list) return [];
  const text = git(main, ["show", `HEAD:${list}`]);
  // The caller's `list --all --json`, when it has one: the backlog read once a list (RISA-4038).
  const all = (() => {
    if (items !== undefined) return items;
    const listed = run(
      process.execPath,
      [...TS_HOOK_ARGS, join(HERE, "backlog-front.ts"), "list", "--all", "--json"],
      {
        cwd: main,
        timeout: 15_000,
      },
    );
    try {
      return listed.ok ? (JSON.parse(listed.out) as { id: string; status: string }[]) : null;
    } catch {
      // fallback: an unreadable list removes no entry, as a failed one doesn't
      return null;
    }
  })();
  if (!text.ok || !all) return [];
  try {
    // `list --all` includes archived items, each with its worked-out status.
    const finished = new Set(
      all.filter((i: { status: string }) => isFinished(i)).map((i: { id: string }) => i.id),
    );
    // The list's lenient reader, which filing's prune and land's drop share.
    return quarantineLines(text.out)
      .filter((entry) => finished.has(entry.item))
      .map(({ file, name, item }) => ({ file, name, item }));
  } catch {
    return [];
  }
}

/**
 * The ended jobs past their state's keep in the jobs dir, each with its files, less those a
 * lander names (jobs/prune.ts oldJobs, which each job tick also prunes).
 */
export function collectOldJobs(main: string, env: Record<string, string | undefined>, now: number) {
  return oldJobs({ env, main }, { keep: namedJobs({ env, cwd: main }), now }).map((j) => ({
    id: j.id,
    state: j.state,
    age: ageOf(j.ageMs),
    paths: j.paths,
  }));
}

/**
 * The branches whose tip's tree still carries planning files under PLANS, the config's paths.plans (RISA-1236):
 * each local branch and each origin/ remote-tracking branch, never TRUNK, a branch in
 * KEPT, origin/HEAD or a ci/ ref. The files there tracked on TRUNK's tip (or
 * origin/TRUNK's, without a local one) are kept by design and don't count. Under
 * `inbox.planning` the planning files live in the store: a branch made before the move
 * still has them, and pushing it leaks them.
 */
export function collectPlanningLeaks(
  main: string,
  trunk: string,
  kept: string[] = [],
  plans = "plans",
): { ref: string; remote: boolean; files: string[] }[] {
  const trunkRef = git(main, ["rev-parse", "--verify", "--quiet", trunk]).ok ? trunk : `origin/${trunk}`;
  const skip = (name: string) =>
    name === trunk || kept.includes(name) || name === "HEAD" || name.startsWith("ci/");
  const refs = [
    ...lines(git(main, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).out)
      .filter((b) => !skip(b))
      .map((ref) => ({ ref, remote: false })),
    ...lines(git(main, ["for-each-ref", "--format=%(refname)", "refs/remotes/origin"]).out)
      .map((r) => r.slice("refs/remotes/".length))
      .filter((r) => !skip(r.slice("origin/".length)))
      .map((ref) => ({ ref, remote: true })),
  ];
  const plansOf = plansReader(main, [trunkRef, ...refs.map((r) => r.ref)], plans);
  const byDesign = new Set(plansOf(trunkRef));
  return refs.flatMap(({ ref, remote }) => {
    const files = plansOf(ref).filter((f) => !byDesign.has(f));
    return files.length ? [{ ref, remote, files }] : [];
  });
}

/**
 * The files under PLANS of each of REFS, as `git ls-tree -r --name-only <ref> -- <plans>/` lists
 * them, from one `cat-file` naming each ref's tree there and one ls-tree per distinct tree
 * (RISA-4038: a ls-tree a branch, ~160 on a busy checkout). When that cat-file fails, each
 * ref is listed alone.
 */
function plansReader(main: string, refs: string[], plans: string) {
  const alone = (ref: string) =>
    lines(git(main, ["ls-tree", "-r", "--name-only", ref, "--", `${plans}/`]).out);
  const r = spawnSync(
    "git",
    ["--no-optional-locks", "-C", main, "cat-file", "--batch-check=%(objectname) %(objecttype)"],
    {
      input: refs.map((ref) => `${ref}:${plans}\n`).join(""),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const rows = (r.stdout ?? "").split("\n").slice(0, refs.length);
  if (r.status !== 0 || rows.length !== refs.length) return alone;
  const treeOf = new Map(
    refs.map((ref, i) => {
      const [oid, type] = rows[i].split(" ");
      return [ref, type === "tree" ? oid : null];
    }),
  );
  const files: Map<string, string[]> = new Map();
  return (ref: string) => {
    if (!treeOf.has(ref)) return alone(ref);
    const tree = treeOf.get(ref);
    if (!tree) return [];
    if (!files.has(tree))
      files.set(
        tree,
        lines(git(main, ["ls-tree", "-r", "--name-only", tree]).out).map((f) => `${plans}/${f}`),
      );
    return files.get(tree) as string[];
  };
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
  const backlog = join(HERE, "backlog-front.ts");
  const planStatus = (topic: string, dir: string) => {
    if (!existsSync(backlog)) return null;
    const r = spawnSync(
      process.execPath,
      [...TS_HOOK_ARGS, backlog, "plans", "status", topic, "--dir", dir],
      {
        cwd: main,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const first = (r.stdout ?? "").split("\n")[0].trim();
    // A new store topic with no files yet has nothing to lose: saved (RISA-3821).
    if (r.status === 0 && first.startsWith("new store topic")) return "saved";
    return (r.status === 0 && first === "saved") || (r.status === 1 && first.startsWith("unsaved:"))
      ? first
      : null;
  };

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
      ...(plan ? { detached: true, plans: planStatus(plan, dir) } : {}),
      merged: !!w.merged,
      landed: !!t && landedTips.has(t),
      level: !!t && inTrunk(t),
      dirty: !!w.dirty,
      ...(busy ? { busy } : {}),
      stack: w.stack,
    };
  });

  // A merged slice stays until its wave lands and no run of its topic is out.
  const merged = worktrees.filter((w) => w.merged && branchKinds().sliceOf(w.branch));
  const runs = merged.length ? outstanding() : [];
  for (const w of merged) {
    const topic = branchKinds().sliceOf(w.branch)?.topic ?? "";
    const out = runs?.filter((r) => isTopicRun(r.name, topic)) ?? [];
    const held =
      runs === null
        ? "GitHub can't be read, so its wave's run is unknown"
        : out.length
          ? `its topic's run has no verdict: ${out.map(describeRun).join(", ")}`
          : w.level
            ? undefined
            : "its wave hasn't landed";
    if (held) Object.assign(w, { held });
  }
  return { worktrees, cwds };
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
    return { root, dirs };
  }
  let where: ReturnType<typeof sessionRecordDirs> | undefined;
  let spent = 0;
  for (const name of names) {
    const path = join(root, name);
    try {
      if (!lstatSync(path).isDirectory()) continue;
    } catch {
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

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Whether PATH exists, a dangling link included. */
const lexists = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * One release folder's facts: worktree or clone, its owning clone, whether it is clean.
 * STAYS: it stays whatever its state (the newest, in use, or the keep set unknown), so no
 * git reads it (RISA-4038: a status a release, ~30 on a machine).
 */
function releaseFolder(name: string, path: string, stays = false) {
  const f: TidyRelease = { name, path, worktree: false, clean: false };
  try {
    f.worktree = !lstatSync(join(path, ".git")).isDirectory();
  } catch {
    // A removal stopped part-way can leave the folder without its .git.
    return { ...f, unclean: "it has no .git, so its state can't be read" };
  }
  if (stays) return { ...f, unclean: "not read: it stays" };
  if (f.worktree) {
    const common = git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (!common.ok || !common.out) return { ...f, unclean: "its owning clone can't be read" };
    f.owner = basename(common.out) === ".git" ? dirname(common.out) : common.out;
  }
  const status = git(path, ["status", "--porcelain"]);
  if (!status.ok) return { ...f, unclean: "its git status can't be read" };
  if (status.out) return { ...f, unclean: "it has uncommitted changes" };
  return { ...f, clean: true };
}

/**
 * The keep set: the release folders (by name) something on the machine uses, each
 * with why; `unknown` when any reading failed, so none is removed. DIR: the releases
 * folder; MAIN: this project's main checkout; CWDS: processCwds' reading (null: failed);
 * PROCS: processTable's (null: failed).
 */
function releaseKeep({
  main,
  env,
  now,
  dir,
  cwds,
  procs,
  probe,
}: {
  main: string;
  env: Record<string, string | undefined>;
  now: number;
  dir: string;
  cwds: { pid: number; cwd: string }[] | null;
  procs: Map<number, { ppid: number; args: string }> | null;
  probe?: Probe;
}): { keep: { name: string; why: string }[]; unknown?: string } {
  const keep: { name: string; why: string }[] = [];
  const fail = (unknown: string) => ({ keep, unknown });
  const add = (name: string | null, why: string) => {
    if (name) keep.push({ name: `v${name.replace(/^v/, "")}`, why });
  };
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {
    // The folder was read just before; its own path still matches.
  }
  const prefixes = [...new Set([dir, real])];
  /** The release folder PATH is inside, by name, or null. */
  const inDir = (path: string) => {
    for (const d of prefixes)
      if (path.startsWith(`${d}/`)) {
        const name = path.slice(d.length + 1).split("/")[0];
        return RELEASE_NAME.test(name) ? name : null;
      }
    return null;
  };

  // The risa link: a dangling one still names where it points.
  const link = binLink(env as NodeJS.ProcessEnv);
  if (link && lexists(link)) {
    let to;
    try {
      to = realpathSync(link);
    } catch {
      try {
        to = resolve(dirname(link), readlinkSync(link));
      } catch (e) {
        return fail(`the risa link ${link} can't be read (${messageOf(e)})`);
      }
    }
    add(inDir(to), `the risa link ${link} runs it`);
  }

  // The installed watchdog job: no host or no job file is no job. A config that doesn't load is neither:
  // read as no job, the release it runs would go.
  try {
    jobLabel();
  } catch (e) {
    return fail(`the watchdog job's name can't be read (${messageOf(e)})`);
  }
  const job = (() => {
    try {
      return where(env as NodeJS.ProcessEnv);
    } catch {
      return null;
    }
  })();
  if (job) {
    let text = null;
    try {
      text = readFileSync(job.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        return fail(`the watchdog job ${job.file} can't be read (${messageOf(e)})`);
    }
    const tool = text ? jobToolOf(job.kind, text) : null;
    if (tool) add(inDir(tool), `the watchdog job runs it`);
  }

  // Every worktree's pin of each configured project (a lane branched before a bump
  // keeps its older release); the releases' own worktrees skipped.
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    return fail(`the machine config can't be read (${messageOf(e)})`);
  }
  const repos = [...new Set([main, ...(machine?.repos ?? []).map((r) => r.path)].filter(Boolean))];
  for (const repo of repos) {
    if (!existsSync(repo)) continue;
    const listed = git(repo, ["worktree", "list", "--porcelain"]);
    if (!listed.ok) return fail(`${repo}'s worktrees can't be listed`);
    for (const l of lines(listed.out)) {
      if (!l.startsWith("worktree ")) continue;
      const wt = l.slice("worktree ".length);
      if (inDir(wt) || !existsSync(wt)) continue;
      let pin;
      try {
        if (inDir(realpathSync(wt))) continue;
        const file = configIn(wt);
        pin = file ? pinIn(file) : null;
      } catch (e) {
        return fail(`${wt}'s pin can't be read (${messageOf(e)})`);
      }
      if (pin) add(pin, `${wt} pins it`);
    }
  }

  // Each live session's release, from its record.
  const recordDirs = new Set([sessionsDirFor(main, env), ...repos.map(sessionsDirOf)]);
  for (const d of recordDirs) {
    let records;
    try {
      records = readRecords(d);
    } catch (e) {
      return fail(`the session records in ${d} can't be read (${messageOf(e)})`);
    }
    for (const { name, record } of records) {
      if (!recordLive(record, { now, ...(probe ? { probe } : {}) })) continue;
      if (!record.release) return fail(`the live session ${name} records no release`);
      add(String(record.release), `the live session ${name} started from it`);
    }
  }

  // The processes: each one's working folder, and the folders its command line names.
  if (!cwds) return fail("the processes' working folders can't be read (lsof failed or left a claude out)");
  for (const c of cwds) add(inDir(c.cwd), `pid ${c.pid} works in it`);
  if (!procs) return fail("the process list can't be read (ps failed)");
  const escaped = (d: string) => d.replace(/[.*+?^$|()[\]{}\\]/g, "\\$&");
  const named = prefixes.map((d) => new RegExp(`${escaped(d)}/(v\\d+\\.\\d+\\.\\d+)(?=/|\\s|$)`, "g"));
  for (const [pid, p] of procs)
    for (const re of named) for (const m of p.args.matchAll(re)) add(m[1], `pid ${pid} runs it`);
  return { keep };
}

/**
 * The release folders (v<major>.<minor>.<patch> in releasesDir; other names skipped)
 * with their facts, and the keep set (releaseKeep). Undefined when there's no releases
 * folder, and under Vitest without RISA_RELEASES_DIR: a test never reads the machine's.
 */
export function collectReleases({
  main,
  env = process.env,
  now = Date.now(),
  cwds,
  procs,
  probe = undefined,
}: {
  main: string;
  env?: Record<string, string | undefined>;
  now?: number;
  cwds: { pid: number; cwd: string }[] | null;
  procs: Map<number, { ppid: number; args: string }> | null;
  probe?: Probe;
}): TidyReleases | undefined {
  if (env.VITEST && !env.RISA_RELEASES_DIR) return undefined;
  const dir = releasesDir(env);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  const found = names.sort().filter((name) => {
    try {
      return RELEASE_NAME.test(name) && lstatSync(join(dir, name)).isDirectory();
    } catch {
      // fallback: a folder gone since the listing is no release
      return false;
    }
  });
  if (!found.length) return { dir, folders: [], keep: [] };
  // The keep set first: a folder that stays whatever its state isn't read (tidy.ts releaseFindings).
  const kept = releaseKeep({ main, env, now, dir, cwds, procs, probe });
  const newest = newestReleases(found);
  const inUse = new Set(kept.keep.map((k) => k.name));
  const folders = found.map((name) =>
    releaseFolder(name, join(dir, name), !!kept.unknown || newest.has(name) || inUse.has(name)),
  );
  return { dir, folders, ...kept };
}

/**
 * Removes the release folder F.path: a worktree (F.owner its clone) with `git worktree
 * remove --force` then `git worktree prune`, both in the owning clone; a clone's folder
 * deleted. "removed", "gone" (already gone, or gone after a failed removal: another
 * tidy raced it), or "failed". GIT runs git in a folder (injectable for tests).
 */
export function removeRelease(
  f: { path?: string; owner?: string },
  {
    git: gitIn = (cwd: string, args: string[]) =>
      spawnSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "inherit", "inherit"] }).status === 0,
  } = {},
) {
  const path = f.path ?? "";
  const there = () => lexists(path);
  if (!path) return "failed";
  if (!there()) {
    if (f.owner && existsSync(f.owner)) gitIn(f.owner, ["worktree", "prune"]);
    return "gone";
  }
  let ok = false;
  if (f.owner) {
    ok = gitIn(f.owner, ["worktree", "remove", "--force", path]);
    if (existsSync(f.owner)) gitIn(f.owner, ["worktree", "prune"]);
  } else
    try {
      rmSync(path, { recursive: true, force: true });
      ok = true;
    } catch (e) {
      console.error(String(e));
    }
  if (ok && !there()) return "removed";
  return there() ? "failed" : "gone";
}

/**
 * The facts tidy() sorts, for the main checkout MAIN. BASE: collectFacts' for
 * MAIN, when the caller already has it.
 */
export function collectTidyFacts({
  main = "",
  env = process.env,
  now = Date.now(),
  lsof = spawnSync("lsof", ["-nP", "-d", "cwd", "-Fn"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env,
    // A read past it is killed, so unknown: every worktree stays (RISA-3804).
    timeout: 30_000,
    killSignal: "SIGKILL",
  }),
  outstanding = undefined,
  base = collectFacts({ main, env, now }),
  table = undefined,
  readCwds = cwdsOf,
}: {
  main?: string;
  env?: NodeJS.ProcessEnv;
  now?: number;
  lsof?: Parameters<typeof processCwds>[0];
  outstanding?: () => ReturnType<typeof outstandingRuns>;
  base?: ReturnType<typeof collectFacts>;
  table?: Map<number, { ppid: number; args: string }>;
  readCwds?: CwdsRead;
} = {}) {
  const loops = join(main, ".loops");
  let procs: Map<number, { ppid: number; args: string }> | null = table ?? null;
  if (!procs)
    try {
      procs = processTable();
    } catch {
      procs = null;
    }
  // The claudes' folders: from the lsof sweep above, then one more read for those it left out
  // (one started since, one it couldn't read, or all of them when it failed).
  const folders: Map<number, string | null> = new Map(processCwds(lsof)?.map((c) => [c.pid, c.cwd]));
  const missed = procs ? sessionPids(procs, env).filter((pid) => !folders.has(pid)) : [];
  const claudeCwds = missed.length ? readCwds(missed) : new Map<number, string | null>();
  for (const [pid, cwd] of claudeCwds) folders.set(pid, cwd);
  const { worktrees, cwds } = worktreeFacts({ main, base, env, lsof, claudes: claudeCwds, outstanding });
  const byName = new Map(worktrees.map((w) => [w.name, w]));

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
  const sessions = records.map(({ name, record }: ReturnType<typeof readRecords>[number]) => {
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
      worktreeless: record.kind === "backlog" || record.kind === "recovery",
      worktreeExists: worktree ? existsSync(join(loops, worktree)) : undefined,
      ...(w ? { branch: w.branch, landed: w.landed } : {}),
    };
  });

  const listedWorktrees = git(main, ["worktree", "list", "--porcelain"]);
  const checkedOut = new Set(
    lines(listedWorktrees.out)
      .filter((l) => l.startsWith("branch refs/heads/"))
      .map((l) => l.slice("branch refs/heads/".length)),
  );
  // Unreadable is null, never "no PRD is running": their finished items stay.
  const prdWorktrees = listedWorktrees.ok
    ? [...checkedOut].flatMap((b) => branchKinds().nameOf(b, "prd") ?? [])
    : null;
  const branches = collectBranches({ main, env, checkedOut });

  const remotes = lines(git(main, ["remote"]).out);
  const staleRemotes = remotes.includes("origin")
    ? lines(git(main, ["remote", "prune", "--dry-run", "origin"]).out)
        .map((l) => /\[would prune\]\s+(\S+)/.exec(l)?.[1])
        .filter((r): r is string => !!r)
    : [];

  const ciRefs = remotes.includes("origin") ? collectCiRefs(main, now) : [];

  const locks = (base.locks ?? [])
    .filter((l) => ["slot", "lease"].includes(l.kind))
    .map((l) => ({
      kind: l.kind,
      path: l.path,
      alive: l.alive,
      holder: l.holder,
      pid: l.pid ?? null,
      ageSecs: ageSecs(l.path, now),
    }));

  // The hooks decide what's left over: test databases no worktree owns (by name
  // alone, B-440), and the stack's data no worktree's stack uses.
  const names = worktrees.map((w) => w.name);
  const testDbOrphans = factList("orphan", runHook("testDb", ["orphans", ...names], { env }).out);
  // Only when every stack is known: a failed stackReady could drop a stack in
  // use from the projects, and a failed listing may be partial.
  const projects = worktrees.flatMap((w) => (w.stack ? [w.stack] : []));
  const unknownStacks = base.worktrees.filter((w) => w.stackFailed).map((w) => w.name);
  const left = unknownStacks.length ? null : runHook("stackLeftovers", projects, { env });
  const volumesSkipped = unknownStacks.length
    ? `the stackReady hook failed for ${unknownStacks.join(", ")}, so which stacks are in use is unknown`
    : left && !left.ok && left.status !== 127
      ? `the stackLeftovers hook failed${left.err ? ` (${left.err.split("\n")[0]})` : ""}`
      : undefined;
  const volumes = (left?.ok ? factList("volume", left.out) : []).map((l) => {
    const [name, , ...why] = l.split(" ");
    return { name, why: why.join(" ") };
  });

  const hangs = join(loops, ".browser-hangs");
  const hangLogs = existsSync(hangs)
    ? readdirSync(hangs)
        .filter((f: string) => f.endsWith(".log"))
        .map((f: string) => ({ path: join(hangs, f), ageSecs: ageSecs(join(hangs, f), now) ?? 0 }))
    : [];

  const looseFiles = collectLooseFiles(loops, listedWorktrees, now);

  const backlog = join(HERE, "backlog-front.ts");
  const json = (args: string[]) => {
    if (!existsSync(backlog)) return null;
    const r = run(process.execPath, [...TS_HOOK_ARGS, backlog, ...args], { cwd: main, env });
    try {
      return r.ok ? JSON.parse(r.out) : null;
    } catch {
      return null;
    }
  };

  const allItems = json(["list", "--all", "--json"]);
  const registry:
    { topic: string; flags: string[]; state: string; waiting: number; notes?: string }[] | null = json([
    "prd",
    "list",
    "--json",
  ]);

  // Landed topics with leftovers: every topic the registry or a prd/ worktree names.
  const kinds = branchKinds();
  const prdWorktree = (topic: string) =>
    worktrees.find((w) => w.branch === kinds.branch("prd", topic))?.name ?? null;
  const topics = [...new Set([...(registry ?? []).map((r) => r.topic), ...(prdWorktrees ?? [])])];
  // The configured trunk, as dispatch/finish-facts.ts reads it.
  const landTrunk = env.TRUNK || kinds.trunk;
  const plain = landedTopics(main, topics, landTrunk, { rows: registry });
  const code = landedWithCode(
    main,
    topics.filter((t) => !plain[t]),
    landTrunk,
  );
  const landed = topics
    .filter((t) => plain[t] || code[t])
    .map((topic) => {
      const row = registry?.find((r) => r.topic === topic);
      return {
        topic,
        code: !plain[topic],
        standing: !!row?.flags.includes("standing"),
        worktree: prdWorktree(topic),
        rowDone: row ? row.flags.includes("done") : null,
      };
    });

  // Branches still carrying planning files, only when they belong in the store.
  const { config } = loadConfig();
  const planning = !!planningStore(config);
  const planningLeaks = planning ? collectPlanningLeaks(main, landTrunk, kinds.kept, config.paths.plans) : [];

  // Live claudes in each topic's prd/ and slice worktrees.
  const claudes: { topic: string; pid: number; worktree: string }[] = [];
  const releases = collectReleases({ main, env, now, cwds, procs, probe });
  if (procs) {
    const reals: Map<string, string> = new Map();
    const realOf = (p: string) => {
      if (!reals.has(p))
        try {
          reals.set(p, realpathSync(p));
        } catch {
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
        continue;
      }
      for (const pid of oursIn(dir, { table: procs, env, read: folderOf }).live)
        claudes.push({ topic, pid, worktree: w.name });
    }
  }

  // A moved asks folder's sent files; an unreadable folder or mark gives none.
  const asksDir = asksDirOf(main, env);
  let sentAsks: { dir: string; go: string[]; kept: string[]; age: string } | undefined;
  try {
    const { at, go, kept } = clearableAsks(asksDir, { now });
    if (at) sentAsks = { dir: asksDir, go, kept, age: ageOf(now - Date.parse(at)) };
  } catch {
    sentAsks = undefined;
  }

  return {
    worktrees,
    sessions,
    branches,
    staleRemotes,
    ciRefs,
    quarantineDone: collectQuarantineDone(main, allItems),
    locks,
    testDbOrphans,
    volumes,
    ...(volumesSkipped ? { volumesSkipped } : {}),
    hangLogs,
    looseFiles,
    jobs: collectOldJobs(main, env, now),
    // --all: a plain list leaves out live and dropped items, which are what gets archived.
    items: allItems && allItems.filter((i: { archived?: boolean }) => !i.archived),
    prdWorktrees,
    registry,
    landed,
    dispatcherRunning: !!base.dispatcher?.running,
    claudes,
    planning,
    planningLeaks,
    ...(sentAsks ? { sentAsks } : {}),
    sessionTmp: collectSessionTmp({ main, env, now, probe, pass }),
    ...(releases ? { releases } : {}),
  };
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

/** PATH's own modification time (a symlink's, not its target's); null when unreadable. */
const mtimeOf = (path: string) => {
  try {
    return lstatSync(path).mtimeMs;
  } catch {
    return null;
  }
};

/** A directory entry as `readdirSync` gives it `withFileTypes`. */
type Entry = { name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean };

/**
 * The top level of LOOPS (the main checkout's .loops/), dot-named entries left
 * out: each file (a symlink counts as one) with its age, each folder with whether
 * `git worktree list --porcelain` (LISTED, git()'s result) registers it; a failed
 * listing makes it null (unknown, so kept). Sockets and the like are left out.
 */
export function collectLooseFiles(
  loops: string,
  listed: { ok: boolean; out: string },
  now: number,
): TidyLoose[] {
  const entries = (() => {
    try {
      return readdirSync(loops, { withFileTypes: true });
    } catch {
      return [];
    }
  })();
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const registered = listed.ok
    ? new Set(
        lines(listed.out)
          .filter((l) => l.startsWith("worktree "))
          .map((l) => real(l.slice("worktree ".length))),
      )
    : null;
  return entries.flatMap((e: Entry) => {
    if (e.name.startsWith(".")) return [];
    const path = join(loops, e.name);
    if (e.isDirectory())
      return [{ name: e.name, path, dir: true, worktree: registered && registered.has(real(path)) }];
    if (!e.isFile() && !e.isSymbolicLink()) return [];
    const mtime = mtimeOf(path);
    return [
      {
        name: e.name,
        path,
        dir: false,
        ageSecs: mtime === null ? null : Math.max(0, Math.round((now - mtime) / 1000)),
      },
    ];
  });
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
 * Removes the machine-wide lease at PATH (<root>/<kind>/<N>) through queueing's dropStale, which
 * reads its holder again, so a lease taken again since tidy's snapshot stays. "removed" when it's
 * gone, "kept" when it's still there (its holder runs, a live taker that joined it has it now, or
 * another is taking it over), "failed" when it couldn't be.
 */
export function removeLease(path: string) {
  try {
    return dropStale(path) === "removed" ? "removed" : "kept";
  } catch (e) {
    console.error(`tidy: letting go of the lease ${path} failed: ${(e as Error).message}`);
    return "failed";
  }
}

/**
 * Deletes the local branch NAME in the main checkout with `git branch -d`:
 * "removed", "gone" when it was already deleted (another tidy raced it), or
 * "refused" when -d kept it (not merged where git looks), stderr with why.
 */
export function deleteBranch(main: string, name: string) {
  const exists = () => git(main, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]).ok;
  if (!exists()) return { result: "gone", err: "" };
  const r = spawnSync("git", ["-C", main, "branch", "-d", name], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.status === 0) return { result: "removed", err: "" };
  return exists() ? { result: "refused", err: (r.stderr ?? "").trim() } : { result: "gone", err: "" };
}

/**
 * Removes the safe findings; returns how many failed. A branch `git branch -d`
 * refuses is kept and added to ASK, without failing.
 */
export function act(
  safe: ReturnType<typeof tidy>["safe"],
  main: string,
  ask: ReturnType<typeof tidy>["ask"] = [],
  env: Record<string, string | undefined> = process.env,
) {
  let failed = 0;
  let pruned = false;
  let unquarantined = false;
  const step = (label: string, fn: () => boolean, done = "removed") => {
    let ok = false;
    try {
      ok = fn();
    } catch (e) {
      console.error(String(e));
    }
    if (ok) console.log(`${done} ${label}`);
    else {
      console.error(`couldn't remove ${label} (see above)`);
      failed++;
    }
  };
  const sh = (args: string[]) =>
    spawnSync(args[0], args.slice(1), { cwd: main, stdio: ["ignore", "inherit", "inherit"] }).status === 0;
  const hook = (name: string, args: string[]) => {
    const r = runHook(name, args);
    if (r.out) console.log(r.out);
    if (r.err) console.error(r.err);
    return r.ok;
  };
  // The sessions' temp folders last: reading and deleting a big one takes long, and all else was judged by the
  // list just made (RISA-4746).
  const isTmp = (f: Finding) => f.kind === "session-tmp";
  for (const f of [...safe.filter((f) => !isTmp(f)), ...safe.filter(isTmp)]) {
    const label = `${f.kind} ${f.target}`;
    switch (f.kind) {
      case "worktree":
        step(label, () => sh(["bash", join(HERE, "rm.sh"), f.target]));
        break;
      case "test-db":
        step(label, () => hook("testDb", ["drop-db", f.target]));
        break;
      case "remote":
        if (!pruned) {
          pruned = true;
          step("stale remote-tracking refs (git fetch --prune)", () =>
            sh(["git", "-C", main, "fetch", "--prune", "--quiet", "origin"]),
          );
        }
        break;
      case "ci-ref":
        // Only while it's still at the commit we saw: a newer request's push stays.
        step(label, () =>
          sh([
            "git",
            "-C",
            main,
            "push",
            `--force-with-lease=refs/heads/${f.target}:${f.sha ?? ""}`,
            "origin",
            `:refs/heads/${f.target}`,
          ]),
        );
        break;
      case "quarantine":
        // One write removes every finished entry; the others are then already gone.
        if (!unquarantined) {
          unquarantined = true;
          step(
            "quarantine entries whose item is done",
            () =>
              spawnSync(process.execPath, [...TS_HOOK_ARGS, join(HERE, "backlog-front.ts"), "ci-file"], {
                cwd: main,
                input: '{"findings":[]}',
                stdio: ["pipe", "ignore", "inherit"],
              }).status === 0,
          );
        }
        break;
      case "archive":
        // One backlog commit, and only the ids sorted as safe.
        step(
          f.target,
          () =>
            // No ids would mean "everything finished", which isn't what was sorted.
            !!f.ids?.length &&
            spawnSync(
              process.execPath,
              [...TS_HOOK_ARGS, join(HERE, "backlog-front.ts"), "archive", ...f.ids],
              {
                cwd: main,
                stdio: ["ignore", "inherit", "inherit"],
              },
            ).status === 0,
          "archived",
        );
        break;
      case "registry-archive":
        // One backlog commit; prd archive itself keeps a row whose prd/ worktree is back.
        step(
          f.target,
          () =>
            spawnSync(process.execPath, [...TS_HOOK_ARGS, join(HERE, "backlog-front.ts"), "prd", "archive"], {
              cwd: main,
              stdio: ["ignore", "inherit", "inherit"],
            }).status === 0,
          "archived",
        );
        break;
      case "volume":
        step(label, () => hook("stackLeftovers", ["remove", "volume", f.target]));
        break;
      case "lease": {
        // Through queueing's dropStale, never from the snapshot: a lease retaken
        // since it was read is live again and stays (B-442).
        const r = removeLease(f.target);
        if (r === "kept")
          console.log(`kept ${label}: its holder is running again, or another taker is taking it over`);
        else step(label, () => r === "removed");
        break;
      }
      case "job":
        // The log and result first: a failure leaves the record, its handle.
        step(label, () => {
          for (const p of f.paths ?? []) rmSync(p, { recursive: true, force: true });
          return true;
        });
        break;
      case "asks": {
        // A running move or a hub that can't be read: the next run; neither fails.
        let r: ReturnType<typeof clearSentAsks>;
        try {
          r = clearSentAsks(f.target);
        } catch (e) {
          console.error(String(e));
          console.error(`couldn't remove ${label} (see above)`);
          failed++;
          break;
        }
        if (r.moving) console.log(`${label}: a move is running: left for the next run`);
        else if (r.hub) console.log(`${label}: the hub can't be read: left for the next run`);
        else {
          console.log(`removed ${label} (${r.deleted} sent ask file${r.deleted === 1 ? "" : "s"})`);
          const before = new Set(f.kept ?? []);
          for (const id of r.kept)
            if (!before.has(id)) console.log(`kept ${join(f.target, `${id}.json`)}: the hub doesn't hold it`);
        }
        break;
      }
      case "release": {
        // Gone already, or by a racing removal (another project's tidy): done.
        const r = removeRelease(f);
        if (r === "gone") console.log(`removed ${label} (already gone)`);
        else step(label, () => r === "removed");
        break;
      }
      case "branch": {
        const r = deleteBranch(main, f.target);
        if (r.result === "removed") console.log(`removed ${label}`);
        else if (r.result === "gone") console.log(`removed ${label} (already gone)`);
        else {
          console.log(`kept ${label}: git branch -d refused it, so it is asked about`);
          ask.push({
            kind: "branch",
            target: f.target,
            why: `no worktree, its tip is in the trunk, but git branch -d refused it${r.err ? ` (${r.err.split("\n")[0]})` : ""}`,
          });
        }
        break;
      }
      case "session-tmp":
        // Written to since it was read: a session took the name again; it stays.
        if (
          (newestMtime(f.path ?? "", { after: Date.now() - SESSION_TMP_SECS * 1000 }) ?? 0) >
          Date.now() - SESSION_TMP_SECS * 1000
        )
          console.log(`kept ${label}: written to since it was read`);
        // Asked again: a reopen's claim or record doesn't change the folder's mtime.
        else if (sessionNameHeld(f.target, { main, env }) !== false)
          console.log(`kept ${label}: a session holds the name again`);
        else
          step(label, () => {
            if (!f.path) return false;
            // Out of the way first: a session that takes the name meanwhile makes a folder this doesn't delete.
            const aside = join(dirname(f.path), `.tidy-${process.pid}-${f.target}`);
            renameSync(f.path, aside);
            rmSync(aside, { recursive: true, force: true });
            return true;
          });
        break;
      case "loose": {
        // Written to since it was read: in use again, it stays; gone already is done.
        const mtime = mtimeOf(f.path ?? f.target);
        if (mtime === null) console.log(`removed ${label} (already gone)`);
        else if (mtime > Date.now() - LOOSE_FILE_DAYS * 86400_000)
          console.log(`kept ${label}: written to since it was read`);
        else
          step(label, () => {
            rmSync(f.path ?? f.target, { force: true });
            return true;
          });
        break;
      }
      case "ended":
        markEnded(sessionsDirFor(main, env), f, label, step);
        break;
      case "record":
        step(label, () => {
          dropRecord(sessionsDirFor(main, env), f.target);
          return true;
        });
        break;
      case "hang-log":
      case "slot":
        step(label, () => {
          rmSync(f.path ?? f.target, { recursive: true, force: true });
          return true;
        });
        break;
      default:
        console.error(`tidy: no way to remove ${label}`);
        failed++;
    }
  }
  return failed;
}

/**
 * Sets `ended` on a dead headless record's file (record.ts writeRecord), only while its pid is
 * the finding's and a second liveState, made now, still finds it dead: a session the daemon
 * resumed since the read stays open, and one that took the name again keeps its record.
 */
function markEnded(
  dir: string,
  f: Finding,
  label: string,
  step: (label: string, fn: () => boolean, done?: string) => void,
) {
  const name = f.target;
  const record = readRecord(dir, name);
  if (!record || record.ended) return console.log(`marked ${label} (already ended)`);
  if (record.pid !== f.pid)
    return console.log(`kept ${label}: its record names another pid since it was read`);
  const state = liveState(record).state;
  if (state !== "dead")
    return console.log(
      `kept ${label}: ${state === "live" ? "it runs again" : "its state can't be read now"}`,
    );
  step(
    label,
    () => !!writeRecord(dir, name, { ended: new Date().toISOString() }, { ifPid: f.pid }),
    "marked ended",
  );
}

function main() {
  const argv = process.argv.slice(2);
  // Risa's ended iTerm2 tabs, a sweep of their own (sessions/tabs.ts, RISA-4128).
  if (argv.includes("--tabs")) process.exit(sweepMain(argv));
  let mode = "text";
  let yes = false;
  for (const a of argv) {
    if (a === "--yes" || a === "-y") yes = true;
    else if (a === "--json") mode = "json";
    else if (a === "--facts") mode = "facts";
    else if (a === "-h" || a === "--help") {
      console.log(
        `${toolCmd.prd} tidy [--yes] [--json]: list leftovers (safe, ask); --yes removes the safe ones\n${toolCmd.prd} tidy --tabs [--close] [--json]: list Risa's ended iTerm2 tabs; --close closes them`,
      );
      return;
    } else {
      console.error(`tidy: unknown argument ${a} (--yes, --json, --tabs)`);
      process.exit(2);
    }
  }
  if (yes && mode !== "text") {
    console.error("tidy: --yes prints text; drop --json");
    process.exit(2);
  }
  const mainDir =
    process.env.RISA_MAIN ||
    execFileSync("git", ["-C", HERE, "worktree", "list", "--porcelain"], { encoding: "utf8" })
      .split("\n")[0]
      .replace(/^worktree /, "");
  const facts = collectTidyFacts({ main: mainDir });
  if (mode === "facts") return console.log(JSON.stringify(facts, null, 2));
  const lists = tidy(facts);
  if (mode === "json") return console.log(JSON.stringify(lists, null, 2));
  console.log(formatTidy(lists));
  if (!yes) {
    if (lists.safe.length) console.log(`\nNothing changed. ${toolCmd.prd} tidy --yes removes the safe ones.`);
    return;
  }
  console.log("");
  const failed = act(lists.safe, mainDir, lists.ask);
  if (lists.ask.length) {
    const r = spawnSync(
      process.execPath,
      [
        join(HERE, "ask-front.ts"),
        "ask",
        "--topic",
        "tidy",
        "--session",
        "tidy",
        "--report",
        reportText(lists.ask),
        "--unless-same",
      ],
      {
        cwd: mainDir,
        stdio: ["ignore", "inherit", "inherit"],
        env: {
          ...process.env,
          RISA_ASKS_DIR: asksDirOf(mainDir),
        },
      },
    );
    if (r.status !== 0) {
      console.error(`tidy: couldn't file the report (${toolCmd.prd} ask --report)`);
      process.exit(1);
    }
  } else console.log("Nothing to ask about: no report filed.");
  // The last line, by which the dispatcher says how its tidy went (dispatch/step-tidy.ts).
  const { length } = lists.safe;
  if (failed) {
    console.error(`tidy: ${failed} not removed, of ${length} safe`);
    process.exit(1);
  }
  console.log(`tidy: went through ${length} safe`);
}

if (isMain(import.meta.url)) main();
