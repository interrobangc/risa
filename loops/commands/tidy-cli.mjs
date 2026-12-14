#!/usr/bin/env node
// tidy [--yes] [--json]: collects the facts tidy.mjs sorts, prints the
// safe and ask lists, and with --yes removes the safe ones and files the ask
// list as one report in the asks queue.
//
//   --json   the lists as JSON ({ safe, ask, kept }); nothing changes
//   --facts  the raw facts as JSON
//   --yes    remove the safe ones (rm.sh, the testDb hook's drop-db, git fetch
//            --prune, the stackLeftovers hook's remove, deleting tickets, logs and ended records,
//            `ended` on a dead headless record (markEnded: only while its pid is the one read
//            and a second liveState still finds it dead),
//            an old ended job's record, log and result file (`<id>.json`, `.log`,
//            `.result.json`, `.last.md` in the jobs dir), backlog archive for finished items, a moved
//            asks folder's sent ask files the hub holds (asks/asks-import.ts clearSentAsks: a
//            running move or a hub that can't be read leaves them, not a failure); a dead
//            lease only through lease.sh's takeover, which keeps one retaken since; an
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
// RISA_ASKS_DIR, RISA_LEASE_ROOT, RISA_JOBS_DIR (dispatch/job.mjs jobsDir), RISA_JOB_KEEP_DAYS
// (an ended job older than its state's keep is safe: done 1 day; failed, stopped
// and lost 3; this sets one for all; dispatch/job-tick.mjs oldJobs). The landed topics come from landing/landed.mjs and
// landing/finish.ts (landedTopics, landedWithCode), the live claudes from `ps` and
// each process's cwd (sessions.mjs liveIn), the dispatcher from its lock; under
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
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { quarantineLines } from "../../ci/ci-lists.mjs";
import { describeRun, isTopicRun, outstandingRuns } from "../../ci/outstanding.mjs";
import { collectFacts, parentOf } from "./inventory-facts.mjs";
import { landedWithCode } from "../landing/finish.ts";
import { landedTopics } from "../landing/landed.mjs";
import {
  claudeName,
  cwdOf as cwdOfPid,
  isHeadless,
  liveIn,
  liveState,
  processTable,
  isSessionName,
  readPending,
  readRecord,
  readRecordStrict,
  readRecords,
  recordLive,
  writeRecord,
} from "../sessions/sessions.mjs";
import { LOOSE_FILE_DAYS, RELEASE_NAME, SESSION_TMP_SECS, formatTidy, reportText, tidy } from "./tidy.mjs";
import { factList, runHook } from "../config/hooks.mjs";
import { branchKinds, configIn, loadConfig, planningStore, toolCmd } from "../config/config.mjs";
import { gh as hostGh } from "../config/host.mjs";
import { ageOf, jobsDir, runnerAlive } from "../dispatch/job.mjs";
import { oldJobFiles } from "../dispatch/job-tick.mjs";
import { workAlive } from "../dispatch/job-agent.mjs";
import { clearSentAsks, clearableAsks } from "../asks/asks-import.ts";
import { binLink, machineRepos, releasesDir } from "../landing/link-check.mjs";
import { loadMachineConfig } from "../config/machine.mjs";
import { pinIn } from "../landing/pin.mjs";
import { jobToolOf, where } from "../dispatch/autostart.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
};
const git = (/** @type {string} */ cwd, /** @type {string[]} */ args) =>
  run("git", ["--no-optional-locks", "-C", cwd, ...args]);
const lines = (/** @type {string} */ s) => s.split("\n").filter(Boolean);
const tipOf = (/** @type {string} */ main, /** @type {string} */ ref) =>
  git(main, ["rev-parse", "--verify", "--quiet", ref]).out;
const ageSecs = (/** @type {string} */ p, /** @type {number} */ now) => {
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
export function processCwds(
  /** @type {{ error?: Error, status: number | null, stdout?: string, stderr?: string }} */ r,
) {
  const stdout = (r.stdout ?? "").trim();
  // lsof exits 1 both when some processes can't be read (what it printed still
  // counts) and when it finds nothing (none, if it said nothing else).
  if (
    r.error ||
    (r.status !== 0 && r.status !== 1) ||
    (r.status === 1 && !stdout && `${r.stderr ?? ""}`.trim())
  )
    return null;
  /** @type {{ pid: number, cwd: string }[]} */
  const out = [];
  let pid = 0;
  for (const l of lines(stdout)) {
    if (l.startsWith("p")) pid = Number(l.slice(1));
    else if (l.startsWith("n") && pid && pid !== process.pid) out.push({ pid, cwd: l.slice(1) });
  }
  return out;
}

/** Why a worktree counts as busy when processCwds' result R is null. */
export const unknownProcesses = (
  /** @type {{ error?: Error, status: number | null, signal?: string | null, stderr?: string }} */ r,
) =>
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
  /** @type {string} */ main,
  /** @type {number} */ now,
  gh = (/** @type {string[]} */ args) => hostGh(args, { cwd: main, timeout: 15_000 }),
) {
  const listed = run("git", ["-C", main, "ls-remote", "origin", "refs/heads/ci/*"], { timeout: 15_000 });
  if (!listed.ok) return [];
  return lines(listed.out).flatMap((l) => {
    const [sha, full = ""] = l.split(/\s+/);
    const ref = full.replace(/^refs\/heads\//, "");
    const r = gh(["run", "list", "--branch", ref, "--limit", "5", "--json", "status,createdAt"]);
    if (!r.ok) return [];
    /** @type {{ status: string, createdAt: string }[]} */ let runs;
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
export function collectQuarantineDone(/** @type {string} */ main) {
  const list = loadConfig().config.paths.quarantine;
  if (!list) return [];
  const text = git(main, ["show", `HEAD:${list}`]);
  const listed = run(process.execPath, [join(HERE, "../../backlog/backlog.mjs"), "list", "--all", "--json"], {
    cwd: main,
    timeout: 15_000,
  });
  if (!text.ok || !listed.ok) return [];
  try {
    // `list --all` includes archived items, each with its worked-out status.
    const finished = new Set(
      JSON.parse(listed.out)
        .filter((/** @type {{ status: string }} */ i) =>
          ["landed", "staging", "live", "dropped"].includes(i.status),
        )
        .map((/** @type {{ id: string }} */ i) => i.id),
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
 * The ended jobs past their state's keep in the jobs dir, each with its files (dispatch/job-tick.mjs
 * oldJobFiles, which each job tick also prunes); none when the folder can't be found.
 * @param {string} main @param {Record<string, string | undefined>} env @param {number} now
 */
export function collectOldJobs(main, env, now) {
  let dir;
  try {
    dir = jobsDir(env, main);
  } catch {
    return [];
  }
  return oldJobFiles(dir, env, main, now, { alive: runnerAlive, groupAlive: workAlive(env, main) }).map(
    (j) => ({
      id: j.id,
      state: j.state,
      age: ageOf(j.ageMs),
      paths: j.paths,
    }),
  );
}

/**
 * The branches whose tip's tree still carries planning files under plans/ (RISA-1236):
 * each local branch and each origin/ remote-tracking branch, never TRUNK, a branch in
 * KEPT, origin/HEAD or a ci/ ref. The plans/ files tracked on TRUNK's tip (or
 * origin/TRUNK's, without a local one) are kept by design and don't count. Under
 * `inbox.planning` the planning files live in the store: a branch made before the move
 * still has them, and pushing it leaks them.
 * @param {string} main @param {string} trunk @param {string[]} [kept]
 * @returns {{ ref: string, remote: boolean, files: string[] }[]}
 */
export function collectPlanningLeaks(main, trunk, kept = []) {
  const plansOf = (/** @type {string} */ ref) =>
    lines(git(main, ["ls-tree", "-r", "--name-only", ref, "--", "plans/"]).out);
  const trunkRef = git(main, ["rev-parse", "--verify", "--quiet", trunk]).ok ? trunk : `origin/${trunk}`;
  const byDesign = new Set(plansOf(trunkRef));
  const skip = (/** @type {string} */ name) =>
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
  return refs.flatMap(({ ref, remote }) => {
    const files = plansOf(ref).filter((f) => !byDesign.has(f));
    return files.length ? [{ ref, remote, files }] : [];
  });
}

/**
 * The worktrees' facts, the step of collectTidyFacts that reads lsof's result R
 * (spawnSync's): each worktree's branch state, what keeps it busy (a process
 * working in it, unknown when the inspection failed; its dev server; a lease)
 * and, for a merged slice, what holds it (its topic's OUTSTANDING runs, its
 * wave). BASE is collectFacts' for MAIN. Also the processes' cwds (null when
 * the inspection failed).
 * @param {{
 *   main: string,
 *   base: ReturnType<typeof collectFacts>,
 *   env?: NodeJS.ProcessEnv,
 *   lsof: Parameters<typeof processCwds>[0],
 *   outstanding?: () => ReturnType<typeof outstandingRuns>,
 * }} facts
 */
export function worktreeFacts({
  main,
  base,
  env = process.env,
  lsof,
  outstanding = () =>
    outstandingRuns({
      git: (args) => git(main, args),
      gh: (args) => hostGh(args, { cwd: main, timeout: 15_000 }),
    }),
}) {
  const trunk = env.TRUNK || branchKinds().trunk;
  const loops = join(main, ".loops");
  const backlog = join(HERE, "../../backlog/backlog.mjs");
  const planStatus = (/** @type {string} */ topic, /** @type {string} */ dir) => {
    if (!existsSync(backlog)) return null;
    const r = spawnSync(process.execPath, [backlog, "plans", "status", topic, "--dir", dir], {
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
  };

  // Tips that landed: a merged (non-first) parent of a merge commit on the trunk.
  const landedTips = new Set(
    lines(git(main, ["log", "--merges", "--format=%P", "-n", "5000", trunk]).out).flatMap((l) =>
      l.split(" ").slice(1),
    ),
  );
  const inTrunk = (/** @type {string} */ ref) => git(main, ["merge-base", "--is-ancestor", ref, trunk]).ok;

  // An inspection that failed keeps every worktree as busy: unknown, not idle.
  const cwds = processCwds(lsof);
  const unknown = cwds ? undefined : unknownProcesses(lsof);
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
    const detached = !w.branch && w.name.startsWith("plan-");
    return {
      name: w.name,
      branch: w.branch,
      ...(detached ? { detached, plans: planStatus(w.name.slice("plan-".length), dir) } : {}),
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
 * as itself and is never followed. Null when any of it can't be read.
 */
export function newestMtime(/** @type {string} */ path) {
  try {
    const st = lstatSync(path);
    let newest = st.mtimeMs;
    if (st.isDirectory())
      for (const name of readdirSync(path)) {
        const n = newestMtime(join(path, name));
        if (n === null) return null;
        newest = Math.max(newest, n);
      }
    return newest;
  } catch {
    return null;
  }
}

/**
 * The sessions' temp folders (session.sh: <root>/<name>, the root RISA_TMP_ROOT else
 * ~/.risa/tmp, RISA-2538): each folder (never a loose file or a symlink) whose newest
 * mtime in its tree is past SESSION_TMP_SECS, with whether a live or rotating session
 * of its name runs in any repo on the machine (names aren't project-qualified: risa's
 * and caretook's backlog share one). The machine's repos come from its config
 * (landing/link-check.mjs machineRepos) with MAIN's records (RISA_SESSIONS_DIR else MAIN's
 * .loops/.sessions); none, or a records folder that can't be read, gives `skipped`.
 * @param {{ main: string, env?: Record<string, string | undefined>, now?: number }} opts
 */
export function collectSessionTmp({ main, env = process.env, now = Date.now() }) {
  const root = env.RISA_TMP_ROOT || join(env.HOME || homedir(), ".risa", "tmp");
  /** @type {{ name: string, path: string, ageSecs: number, live?: boolean }[]} */
  const dirs = [];
  let names;
  try {
    names = readdirSync(root);
  } catch {
    return { root, dirs };
  }
  for (const name of names) {
    const path = join(root, name);
    try {
      if (!lstatSync(path).isDirectory()) continue;
    } catch {
      continue;
    }
    const newest = newestMtime(path);
    if (newest === null) continue;
    const ageSecs = Math.floor((now - newest) / 1000);
    if (ageSecs > SESSION_TMP_SECS) dirs.push({ name, path, ageSecs });
  }
  if (!dirs.length) return { root, dirs };
  const where = sessionRecordDirs({ main, env });
  if ("skipped" in where) return { root, dirs, skipped: where.skipped };
  for (const d of dirs) d.live = where.dirs.some((rd) => nameHeldIn(rd, d.name, now));
  return { root, dirs };
}

/**
 * The record folders a session name can be held in (RISA_SESSIONS_DIR else MAIN's
 * .loops/.sessions, and each machine repo's), each read once to know it can be; a config
 * naming no repos, or a folder that can't be read, gives `skipped` instead.
 * @param {{ main: string, env: Record<string, string | undefined> }} opts
 * @returns {{ dirs: string[] } | { skipped: string }}
 */
function sessionRecordDirs({ main, env }) {
  const repos = machineRepos(env);
  if (!repos.length)
    return { skipped: "the machine config names no repos, so which sessions are live is unknown" };
  const dirs = [
    ...new Set([
      env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions"),
      ...repos.map((r) => join(r, ".loops", ".sessions")),
    ]),
  ];
  for (const d of dirs)
    try {
      readdirSync(d);
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT")
        return { skipped: `${d} can't be read (${messageOf(e)})` };
    }
  return { dirs };
}

/** Whether NAME is held in the record folder DIR: a start claim, a rotating or live record, or a record that can't be read. */
function nameHeldIn(/** @type {string} */ dir, /** @type {string} */ name, /** @type {number} */ now) {
  if (!isSessionName(name)) return false;
  if (readPending(dir, name)) return true;
  let record;
  try {
    record = readRecordStrict(dir, name);
  } catch {
    // fallback: a corrupt or half-written record may be a live session's, so it holds the name (RISA-2553)
    return true;
  }
  return !!record && !!(record.rotating || recordLive(record, { now }));
}

/**
 * Whether a session holds NAME anywhere on the machine (RISA-2551, RISA-2553): true for a
 * start claim (`<name>.pending`), a rotating or live record, or a `<name>.json` that can't
 * be parsed; null when a records folder can't be read or the config names no repos. Asked
 * again just before a session's temp folder is removed: a reopen claims the name before
 * session.sh's tmp step and drops the claim only once its record is written.
 * @param {string} name
 * @param {{ main: string, env?: Record<string, string | undefined>, now?: number }} opts
 * @returns {boolean | null}
 */
export function sessionNameHeld(name, { main, env = process.env, now = Date.now() }) {
  const where = sessionRecordDirs({ main, env });
  if ("skipped" in where) return null;
  return where.dirs.some((d) => nameHeldIn(d, name, now));
}

const messageOf = (/** @type {unknown} */ e) => (e instanceof Error ? e.message : String(e));
/** Whether PATH exists, a dangling link included. */
const lexists = (/** @type {string} */ path) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** One release folder's facts: worktree or clone, its owning clone, whether it is clean. */
function releaseFolder(/** @type {string} */ name, /** @type {string} */ path) {
  /** @type {import("./tidy.mjs").TidyRelease} */
  const f = { name, path, worktree: false, clean: false };
  try {
    f.worktree = !lstatSync(join(path, ".git")).isDirectory();
  } catch {
    // A removal stopped part-way can leave the folder without its .git.
    return { ...f, unclean: "it has no .git, so its state can't be read" };
  }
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
 * @param {{ main: string, env: Record<string, string | undefined>, now: number, dir: string,
 *   cwds: { pid: number, cwd: string }[] | null, procs: Map<number, { ppid: number, args: string }> | null }} o
 * @returns {{ keep: { name: string, why: string }[], unknown?: string }}
 */
function releaseKeep({ main, env, now, dir, cwds, procs }) {
  /** @type {{ name: string, why: string }[]} */ const keep = [];
  const fail = (/** @type {string} */ unknown) => ({ keep, unknown });
  const add = (/** @type {string | null} */ name, /** @type {string} */ why) => {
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
  const inDir = (/** @type {string} */ path) => {
    for (const d of prefixes)
      if (path.startsWith(`${d}/`)) {
        const name = path.slice(d.length + 1).split("/")[0];
        return RELEASE_NAME.test(name) ? name : null;
      }
    return null;
  };

  // The risa link: a dangling one still names where it points.
  const link = binLink(/** @type {NodeJS.ProcessEnv} */ (env));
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

  // The installed watchdog job: no host or no job file is no job.
  const job = (() => {
    try {
      return where(/** @type {NodeJS.ProcessEnv} */ (env));
    } catch {
      return null;
    }
  })();
  if (job) {
    let text = null;
    try {
      text = readFileSync(job.file, "utf8");
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT")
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
  const recordDirs = new Set([
    env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions"),
    ...repos.map((r) => join(r, ".loops", ".sessions")),
  ]);
  for (const d of recordDirs) {
    let records;
    try {
      records = readRecords(d);
    } catch (e) {
      return fail(`the session records in ${d} can't be read (${messageOf(e)})`);
    }
    for (const { name, record } of records) {
      if (!recordLive(record, { now })) continue;
      if (!record.release) return fail(`the live session ${name} records no release`);
      add(String(record.release), `the live session ${name} started from it`);
    }
  }

  // The processes: each one's working folder, and the folders its command line names.
  if (!cwds) return fail("the processes' working folders can't be read (lsof failed)");
  for (const c of cwds) add(inDir(c.cwd), `pid ${c.pid} works in it`);
  if (!procs) return fail("the process list can't be read (ps failed)");
  const escaped = (/** @type {string} */ d) => d.replace(/[.*+?^$|()[\]{}\\]/g, "\\$&");
  const named = prefixes.map((d) => new RegExp(`${escaped(d)}/(v\\d+\\.\\d+\\.\\d+)(?=/|\\s|$)`, "g"));
  for (const [pid, p] of procs)
    for (const re of named) for (const m of p.args.matchAll(re)) add(m[1], `pid ${pid} runs it`);
  return { keep };
}

/**
 * The release folders (v<major>.<minor>.<patch> in releasesDir; other names skipped)
 * with their facts, and the keep set (releaseKeep). Undefined when there's no releases
 * folder, and under Vitest without RISA_RELEASES_DIR: a test never reads the machine's.
 * @param {{ main: string, env?: Record<string, string | undefined>, now?: number,
 *   cwds: { pid: number, cwd: string }[] | null, procs: Map<number, { ppid: number, args: string }> | null }} o
 * @returns {import("./tidy.mjs").TidyReleases | undefined}
 */
export function collectReleases({ main, env = process.env, now = Date.now(), cwds, procs }) {
  if (env.VITEST && !env.RISA_RELEASES_DIR) return undefined;
  const dir = releasesDir(env);
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  const folders = names.sort().flatMap((name) => {
    const path = join(dir, name);
    try {
      if (!RELEASE_NAME.test(name) || !lstatSync(path).isDirectory()) return [];
    } catch {
      return [];
    }
    return [releaseFolder(name, path)];
  });
  if (!folders.length) return { dir, folders, keep: [] };
  return { dir, folders, ...releaseKeep({ main, env, now, dir, cwds, procs }) };
}

/**
 * Removes the release folder F.path: a worktree (F.owner its clone) with `git worktree
 * remove --force` then `git worktree prune`, both in the owning clone; a clone's folder
 * deleted. "removed", "gone" (already gone, or gone after a failed removal: another
 * tidy raced it), or "failed". GIT runs git in a folder (injectable for tests).
 * @param {{ path?: string, owner?: string }} f
 */
export function removeRelease(
  f,
  {
    git: gitIn = (/** @type {string} */ cwd, /** @type {string[]} */ args) =>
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
  }),
  outstanding = undefined,
  base = collectFacts({ main, env, now }),
  table = undefined,
  cwdOf = undefined,
  claude = undefined,
} = {}) {
  const loops = join(main, ".loops");
  const { worktrees, cwds } = worktreeFacts({ main, base, env, lsof, outstanding });
  const byName = new Map(worktrees.map((w) => [w.name, w]));

  const sessionsDir = env.RISA_SESSIONS_DIR || join(loops, ".sessions");
  const sessions = readRecords(sessionsDir).map(({ name, record }) => {
    const m = /^(prd|plan|hotfix)-(.+)$/.exec(name);
    const worktree = m ? (m[1] === "prd" ? m[2] : `${m[1]}-${m[2]}`) : null;
    const w = worktree ? byName.get(worktree) : undefined;
    const path = join(sessionsDir, `${name}.json`);
    const state = liveState(record, { now }).state;
    const mtime = mtimeOf(path);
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
      path,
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
        .filter((r) => !!r)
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
        .filter((f) => f.endsWith(".log"))
        .map((f) => ({ path: join(hangs, f), ageSecs: ageSecs(join(hangs, f), now) ?? 0 }))
    : [];

  const looseFiles = collectLooseFiles(loops, listedWorktrees, now);

  const backlog = join(HERE, "../../backlog/backlog.mjs");
  const json = (/** @type {string[]} */ args) => {
    if (!existsSync(backlog)) return null;
    const r = run(process.execPath, [backlog, ...args], { cwd: main, env });
    try {
      return r.ok ? JSON.parse(r.out) : null;
    } catch {
      return null;
    }
  };

  const allItems = json(["list", "--all", "--json"]);
  /** @type {{ topic: string, flags: string[], state: string, waiting: number, notes?: string }[] | null} */
  const registry = json(["prd", "list", "--json"]);

  // Landed topics with leftovers: every topic the registry or a prd/ worktree names.
  const kinds = branchKinds();
  const prdWorktree = (/** @type {string} */ topic) =>
    worktrees.find((w) => w.branch === kinds.branch("prd", topic))?.name ?? null;
  const topics = [...new Set([...(registry ?? []).map((r) => r.topic), ...(prdWorktrees ?? [])])];
  // The configured trunk, as landing/finish.ts reads it.
  const landTrunk = env.TRUNK || kinds.trunk;
  const plain = landedTopics(main, topics, landTrunk);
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
  const planning = !!planningStore(loadConfig().config);
  const planningLeaks = planning ? collectPlanningLeaks(main, landTrunk, kinds.kept) : [];

  // Live claudes in each topic's prd/ and slice worktrees.
  /** @type {{ topic: string, pid: number, worktree: string }[]} */
  const claudes = [];
  /** @type {Map<number, { ppid: number, args: string }> | null} */
  let procs = table ?? null;
  if (!procs)
    try {
      procs = processTable();
    } catch {
      procs = null;
    }
  const releases = collectReleases({ main, env, now, cwds, procs });
  if (procs) {
    const name = claude ?? claudeName();
    // One lookup per pid: from the lsof sweep above when it worked, else each pid's own.
    /** @type {Map<string, string>} */ const reals = new Map();
    const realOf = (/** @type {string} */ p) => {
      if (!reals.has(p))
        try {
          reals.set(p, realpathSync(p));
        } catch {
          reals.set(p, p);
        }
      return /** @type {string} */ (reals.get(p));
    };
    const swept = cwds ? new Map(cwds.map((c) => [c.pid, c.cwd])) : null;
    /** @type {Map<number, string | null>} */ const seen = new Map();
    const cwdFor = (/** @type {number} */ pid) => {
      if (cwdOf) return cwdOf(pid);
      if (!seen.has(pid)) {
        const c = swept ? swept.get(pid) : cwdOfPid(pid);
        seen.set(pid, c ? realOf(c) : null);
      }
      return seen.get(pid) ?? null;
    };
    for (const w of worktrees) {
      const topic = kinds.nameOf(w.branch, "prd") ?? kinds.sliceOf(w.branch)?.topic;
      if (!topic) continue;
      let dir = join(loops, w.name);
      try {
        dir = realpathSync(dir);
      } catch {
        continue;
      }
      for (const pid of liveIn(dir, { table: procs, cwdOf: cwdFor, claude: name }))
        claudes.push({ topic, pid, worktree: w.name });
    }
  }

  // A moved asks folder's sent files; an unreadable folder or mark gives none.
  const asksDir = env.RISA_ASKS_DIR || join(loops, ".asks");
  /** @type {{ dir: string, go: string[], kept: string[], age: string } | undefined} */
  let sentAsks;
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
    quarantineDone: collectQuarantineDone(main),
    locks,
    testDbOrphans,
    volumes,
    ...(volumesSkipped ? { volumesSkipped } : {}),
    hangLogs,
    looseFiles,
    jobs: collectOldJobs(main, env, now),
    // --all: a plain list leaves out live and dropped items, which are what gets archived.
    items: allItems && allItems.filter((/** @type {{ archived?: boolean }} */ i) => !i.archived),
    prdWorktrees,
    registry,
    landed,
    dispatcherRunning: !!base.dispatcher?.running,
    claudes,
    planning,
    planningLeaks,
    ...(sentAsks ? { sentAsks } : {}),
    sessionTmp: collectSessionTmp({ main, env, now }),
    ...(releases ? { releases } : {}),
  };
}

/** PATH's own modification time (a symlink's, not its target's); null when unreadable. */
const mtimeOf = (/** @type {string} */ path) => {
  try {
    return lstatSync(path).mtimeMs;
  } catch {
    return null;
  }
};

/**
 * The top level of LOOPS (the main checkout's .loops/), dot-named entries left
 * out: each file (a symlink counts as one) with its age, each folder with whether
 * `git worktree list --porcelain` (LISTED, git()'s result) registers it; a failed
 * listing makes it null (unknown, so kept). Sockets and the like are left out.
 * @returns {import("./tidy.mjs").TidyLoose[]}
 */
export function collectLooseFiles(
  /** @type {string} */ loops,
  /** @type {{ ok: boolean, out: string }} */ listed,
  /** @type {number} */ now,
) {
  const entries = (() => {
    try {
      return readdirSync(loops, { withFileTypes: true });
    } catch {
      return [];
    }
  })();
  const real = (/** @type {string} */ p) => {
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
  return entries.flatMap((e) => {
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
 * @param {{ main: string, env?: NodeJS.ProcessEnv, checkedOut: Set<string>, kinds?: ReturnType<typeof branchKinds> }} opts
 * @returns {import("./tidy.mjs").TidyBranch[]}
 */
export function collectBranches({ main, env = process.env, checkedOut, kinds = branchKinds() }) {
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
 * Removes the machine-wide lease at PATH (<root>/<kind>/<N>) only through
 * lease.sh's takeover (lease_take_over): under the kind's `.takeover` mutex and
 * after a fresh liveness check, so a lease taken again since tidy's snapshot
 * stays. "removed" when it's gone, "kept" when it's still there (its holder is
 * running, or another taker holds the mutex), "failed" when lease.sh failed.
 */
export function removeLease(/** @type {string} */ path, { env = process.env } = {}) {
  const n = basename(path);
  const kindDir = dirname(path);
  const kind = basename(kindDir);
  if (!/^\d+$/.test(n) || !/^[a-z][a-z0-9-]*$/.test(kind)) {
    console.error(`tidy: ${path} isn't a lease (<root>/<kind>/<N>)`);
    return "failed";
  }
  // lease_dir answers with this lease's own directory, wherever the kind's
  // leases were moved to: the takeover acts on exactly the path tidy found.
  const r = spawnSync(
    "bash",
    [
      "-c",
      'source "$1" && tidy_kind_dir=$4 && lease_dir() { echo "$tidy_kind_dir"; } && lease_take_over "$2" "$3"',
      "tidy",
      join(HERE, "../lease.sh"),
      kind,
      n,
      kindDir,
    ],
    { env, encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] },
  );
  if (r.status !== 0) {
    console.error(`tidy: lease.sh's takeover of ${path} failed${r.stderr ? `:\n${r.stderr.trim()}` : ""}`);
    return "failed";
  }
  return existsSync(path) ? "kept" : "removed";
}

/**
 * Deletes the local branch NAME in the main checkout with `git branch -d`:
 * "removed", "gone" when it was already deleted (another tidy raced it), or
 * "refused" when -d kept it (not merged where git looks), stderr with why.
 */
export function deleteBranch(/** @type {string} */ main, /** @type {string} */ name) {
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
  /** @type {ReturnType<typeof tidy>["safe"]} */ safe,
  /** @type {string} */ main,
  /** @type {ReturnType<typeof tidy>["ask"]} */ ask = [],
  /** @type {Record<string, string | undefined>} */ env = process.env,
) {
  let failed = 0;
  let pruned = false;
  let unquarantined = false;
  const step = (/** @type {string} */ label, /** @type {() => boolean} */ fn, done = "removed") => {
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
  const sh = (/** @type {string[]} */ args) =>
    spawnSync(args[0], args.slice(1), { cwd: main, stdio: ["ignore", "inherit", "inherit"] }).status === 0;
  const hook = (/** @type {string} */ name, /** @type {string[]} */ args) => {
    const r = runHook(name, args);
    if (r.out) console.log(r.out);
    if (r.err) console.error(r.err);
    return r.ok;
  };
  for (const f of safe) {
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
              spawnSync(process.execPath, [join(HERE, "../../backlog/backlog.mjs"), "ci-file"], {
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
            spawnSync(process.execPath, [join(HERE, "../../backlog/backlog.mjs"), "archive", ...f.ids], {
              cwd: main,
              stdio: ["ignore", "inherit", "inherit"],
            }).status === 0,
          "archived",
        );
        break;
      case "registry-archive":
        // One backlog commit; prd archive itself keeps a row whose prd/ worktree is back.
        step(
          f.target,
          () =>
            spawnSync(process.execPath, [join(HERE, "../../backlog/backlog.mjs"), "prd", "archive"], {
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
        // Through lease.sh's takeover, never from the snapshot: a lease retaken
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
          for (const p of f.paths ?? []) rmSync(p, { force: true });
          return true;
        });
        break;
      case "asks": {
        // A running move or a hub that can't be read: the next run; neither fails.
        /** @type {ReturnType<typeof clearSentAsks>} */ let r;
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
        if ((newestMtime(f.path ?? "") ?? 0) > Date.now() - SESSION_TMP_SECS * 1000)
          console.log(`kept ${label}: written to since it was read`);
        // Asked again: a reopen's claim or record doesn't change the folder's mtime.
        else if (sessionNameHeld(f.target, { main, env }) !== false)
          console.log(`kept ${label}: a session holds the name again`);
        else
          step(label, () => {
            rmSync(f.path ?? "", { recursive: true, force: true });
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
        markEnded(f, label, step);
        break;
      case "record":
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
 * Sets `ended` on a dead headless record's file (sessions.mjs writeRecord), only while its pid is
 * the finding's and a second liveState, made now, still finds it dead: a session the daemon
 * resumed since the read stays open, and one that took the name again keeps its record.
 * @param {import("./tidy.mjs").Finding} f @param {string} label
 * @param {(label: string, fn: () => boolean, done?: string) => void} step
 */
function markEnded(f, label, step) {
  const dir = dirname(f.path ?? "");
  const name = basename(f.path ?? "", ".json");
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
  let mode = "text";
  let yes = false;
  for (const a of argv) {
    if (a === "--yes" || a === "-y") yes = true;
    else if (a === "--json") mode = "json";
    else if (a === "--facts") mode = "facts";
    else if (a === "-h" || a === "--help") {
      console.log(
        `${toolCmd.prd} tidy [--yes] [--json]: list leftovers (safe, ask); --yes removes the safe ones`,
      );
      return;
    } else {
      console.error(`tidy: unknown argument ${a} (--yes, --json)`);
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
        join(HERE, "..", "asks", "ask.ts"),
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
          RISA_ASKS_DIR: process.env.RISA_ASKS_DIR || join(mainDir, ".loops/.asks"),
        },
      },
    );
    if (r.status !== 0) {
      console.error(`tidy: couldn't file the report (${toolCmd.prd} ask --report)`);
      process.exit(1);
    }
  } else console.log("Nothing to ask about: no report filed.");
  if (failed) {
    console.error(`tidy: ${failed} not removed`);
    process.exit(1);
  }
}

if (isMain(import.meta.url)) main();
