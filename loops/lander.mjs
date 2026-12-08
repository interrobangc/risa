// The lander's runner (fix-lander, PRD _The steps_ and the tick of _The switch_): it reads the
// facts, asks loops/dispatch/lander-plan.ts `nextSteps` what to do, runs each step's handler and writes
// the record after every step (dispatch/lander-store.ts), so a kill leaves every finished step
// written. It decides nothing itself: the handlers do what a step says and report.
//
//   gatherFacts(wave, deps)        the facts nextSteps reads, from the machine and git
//   stepWave(topic, deps)          one step of the topic's wave, under its lock (no wait)
//   doJob(topic, kind, deps)       a job step's parts, each under the lock (a minute's wait)
//   tickAll(deps)                  stepWave for each marker on the machine, and the session mark
//                                  (PRD _The switch_); no marker and no mark: nothing at all
//   dispatcherRunning(env, now)    { running, why }: a live, unpaused, ticking dispatcher here
//
// The seams: loops/lander-{state,wake,review,land,start}.mjs each export `steps` (handlers run
// in the tick, by step kind), `jobSteps` (kinds run as a job: a list of `{ name, run }` parts)
// and `commands` (`node lander.mjs <name> …`). A step with no handler is left as it is, with one
// step line saying so (`unrecognised`).
//
// Effects are injected (DEPS): `run(args, { cwd })` runs this release's own bin/risa (beside the folder
// this module is in), never `risa` from the path; `job` starts, lists and stops jobs; `agent`
// starts a side session; `hub` is the store's hub options; `now()`; `env`; `log(line)`.
//
//   node lander.mjs step <topic>
//   node lander.mjs do <topic> <kind>          exit 75 when a part can't get the lock
//   node lander.mjs tick [--drain <state>] [--dry-run]
//   node lander.mjs <seam command> …
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { branchKinds, configPath, loadConfig } from "./config.mjs";
import { HubDown } from "./hub-db.mjs";
import { isMain } from "./is-main.mjs";
import { JOB_KINDS, LINES_KEPT, applyResult, nextSteps, openMerge } from "./dispatch/lander-plan.ts";
import {
  LockBusy,
  OtherMachine,
  clearMarker,
  landerDir,
  listMarkers,
  readMarker,
  ownWave,
  readBack,
  readWave,
  withLock,
  writeWave,
} from "./dispatch/lander-store.ts";
import { thisMachine } from "./live-backend.mjs";
import { readRecord, readRecords, writeRecord } from "./sessions.mjs";
import { lockHolder } from "./dispatch/state.ts";
import { isStuck, staleLimitS, tickAgeS } from "./dispatch/dispatch-tick.ts";
import { readHandoff } from "./slice-handoff.mjs";
import { readReadings, stallHolds, usageDirOf } from "./usage.mjs";
import * as landSeam from "./dispatch/lander-land.ts";
import * as reviewSeam from "./dispatch/lander-review.ts";
import * as startSeam from "./dispatch/lander-start.ts";
import * as stateSeam from "./dispatch/lander-state.ts";
import * as wakeSeam from "./dispatch/lander-wake.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
/** This release's orchestration script, for jobs that run one of its commands (check, lander do). */
export const PRD_SH = join(HERE, "prd.sh");
/**
 * This release's own command: every `risa` the lander runs (deps.run) goes through it, so the
 * front commands (backlog, job, report), which prd.sh refuses, run too (m1021).
 */
export const RISA_BIN = join(HERE, "..", "bin", "risa");
/** The seams, in a fixed order. */
export const SEAMS = [stateSeam, wakeSeam, reviewSeam, landSeam, startSeam];
/** A job part's wait for the lock. */
export const PART_LOCK_MS = 60_000;
/** Rounds of nextSteps in one stepWave (each re-reads the facts); a round with no change ends it. */
const ROUNDS = 12;

/** The topic's row can't be read: nothing steps. */
export class RowUnread extends Error {
  constructor(/** @type {string} */ topic, /** @type {string} */ why) {
    super(`the ${topic} row can't be read (${why}); nothing stepped`);
    this.name = "RowUnread";
  }
}

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string }} RunOut
 * @typedef {{
 *   env: NodeJS.ProcessEnv, now: () => number, log: (line: string) => void,
 *   mainDir: string, project: string, machine: string,
 *   topicDir: (topic: string) => string, sliceDir: (topic: string, n: number) => string,
 *   run: (args: string[], opts?: { cwd?: string }) => RunOut,
 *   git: (args: string[], cwd: string) => RunOut,
 *   job: { start: (a: { label: string, cmd: string[], cwd: string }) => string,
 *     list: (ids?: string[], topic?: string) => { id: string, state: string, exit?: number | null }[], stop: (id: string) => void },
 *   agent?: any, hub: Record<string, any>, seams: any[], lockWaitMs?: number, partLockMs?: number,
 *   drain?: string | null, dryRun?: boolean, judgment?: string[] | null, config?: Record<string, any>,
 *   watch?: (topic: string) => Record<number, { action: string, since?: any }>,
 *   session?: (topic: string, n: number) => any, limitMark?: (topic: string, n: number) => boolean,
 *   asks?: (wave: any) => Record<string, any>, handlers?: Record<string, Function>,
 * }} Deps
 */

// ---- the defaults ------------------------------------------------------------------

const alive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};

const readJson = (/** @type {string} */ file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** The project's config (loops/config.mjs loadConfig: RISA_CONFIG, `.risa/config.json` or
 * risa.json, from the main checkout), read once per deps; DEPS.config when given. */
const configs = new WeakMap();
export function configOf(/** @type {Deps} */ deps) {
  if (deps.config) return deps.config;
  let c = configs.get(deps);
  if (!c) {
    c = loadConfig({ path: configPath(deps.env, deps.mainDir), env: deps.env }).config;
    configs.set(deps, c);
  }
  return c;
}

/** The main checkout of CWD (its git common dir's parent). */
function mainOf(/** @type {string} */ cwd) {
  const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const common = r.status === 0 ? r.stdout.trim() : "";
  return common && basename(common) === ".git" ? dirname(common) : cwd;
}

// The output a spawn may give: `risa job list --all --json` passed spawnSync's 1 MiB default
// on a machine with a few thousand jobs, and its run failed with ENOBUFS (RISA-2153).
const maxBuffer = 256 * 1024 * 1024;

const spawnOut = (
  /** @type {{ status: number | null, stdout?: string | null, stderr?: string | null, error?: Error }} */ r,
) => ({
  status: r.status,
  stdout: r.stdout ?? "",
  stderr: [r.stderr ?? "", r.error ? String(r.error.message) : ""].filter(Boolean).join("\n"),
});

/** The job and agent ids WAVE names: its jobs, its slices' review agents, its exceptions' wakes. */
export function namedJobIds(/** @type {any} */ wave) {
  const ids = [
    ...Object.values(wave.jobs ?? {}).map((/** @type {any} */ j) => j?.id),
    ...(wave.slices ?? []).map((/** @type {any} */ s) => s.reviewAgent?.id),
    ...(wave.exceptions ?? []).flatMap((/** @type {any} */ e) => e.wakes ?? []),
  ];
  return [...new Set(ids.filter((id) => typeof id === "string" && id))];
}

/**
 * Records IDS as TOPIC's named jobs, `<lander dir>/<topic>.jobs`, one a line: the job tick's
 * prune keeps them while the topic's marker is there (job-tick.mjs oldJobFiles). A failed
 * write is no fault of the read.
 * @param {string} topic @param {string[]} ids @param {{ env?: NodeJS.ProcessEnv, cwd?: string }} at
 */
function nameJobs(topic, ids, at) {
  try {
    const file = join(landerDir(at), `${topic}.jobs`);
    const text = ids.map((id) => `${id}\n`).join("");
    if (existsSync(file) && readFileSync(file, "utf8") === text) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  } catch {
    // the prune then keeps nothing for this wave beyond the keep
  }
}

/** The state a `risa job list --json` record reads as, for the facts. */
export function jobFact(/** @type {any} */ rec) {
  if (rec.state === "waiting" || rec.state === "running") return { state: "live" };
  if (rec.state === "lost") return { state: "lost" };
  return { state: "ended", exit: typeof rec.exit === "number" ? rec.exit : 1 };
}

/**
 * The real effects, for the CLI; every field may be replaced (tests pass fakes). The project
 * and machine are read only when first asked for, so a tick with no marker reads nothing.
 * @param {Partial<Deps> & { cwd?: string }} [over] @returns {Deps}
 */
export function defaultDeps(over = {}) {
  const env = over.env ?? process.env;
  const cwd = over.cwd ?? process.cwd();
  const mainDir = over.mainDir ?? mainOf(cwd);
  /** @type {any} */
  const d = {
    env,
    now: () => Date.now(),
    log: (/** @type {string} */ line) => void process.stdout.write(`${line}\n`),
    mainDir,
    topicDir: (/** @type {string} */ topic) => join(mainDir, ".loops", topic),
    sliceDir: (/** @type {string} */ topic, /** @type {number} */ n) =>
      join(mainDir, ".loops", `${topic}-${n}`),
    run: (/** @type {string[]} */ args, { cwd: at = mainDir } = {}) =>
      spawnOut(
        spawnSync(RISA_BIN, args, {
          cwd: at,
          env,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          maxBuffer,
        }),
      ),
    git: (/** @type {string[]} */ args, /** @type {string} */ at) =>
      spawnOut(
        spawnSync("git", args, {
          cwd: at,
          env,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          maxBuffer,
        }),
      ),
    hub: { env, log: () => {} },
    seams: SEAMS,
    ...over,
  };
  if (!("project" in over))
    Object.defineProperty(d, "project", {
      get: () => {
        try {
          return configOf(d).name ?? basename(mainDir);
        } catch {
          return basename(mainDir);
        }
      },
      enumerable: true,
    });
  if (!("machine" in over))
    Object.defineProperty(d, "machine", { get: () => thisMachine(env), enumerable: true });
  if (!over.job)
    d.job = {
      start: ({ label, cmd, cwd: at }) => {
        const r = d.run(["job", "start", "--label", label, "--", ...cmd], { cwd: at });
        if (r.status !== 0) throw new Error(`risa job start failed: ${r.stderr.trim()}`);
        return r.stdout.trim().split(/\s+/).pop();
      },
      // A failed listing throws (the tick logs it): read as no jobs, every job would read live
      // and a wave would wait on an ended check with no exception raised (RISA-2153). Only the
      // ids the wave names are read (`--id`, RISA-2159), and TOPIC's `<topic>.jobs` in the
      // lander folder records them first, so the job tick's prune keeps them.
      list: (/** @type {string[]} */ ids = [], /** @type {string | undefined} */ topic) => {
        if (topic) nameJobs(topic, ids, { env, cwd: mainDir });
        if (!ids.length) return [];
        const r = d.run(["job", "list", "--json", ...ids.flatMap((id) => ["--id", id])]);
        if (r.status !== 0)
          throw new Error(`risa job list failed (exit ${r.status}): ${r.stderr.trim() || "no output"}`);
        return JSON.parse(r.stdout || "[]");
      },
      stop: (/** @type {string} */ id) => void d.run(["job", "stop", id]),
    };
  return d;
}

// ---- the facts ----------------------------------------------------------------------

const out = (/** @type {RunOut} */ r) => (r.status === 0 ? r.stdout.trim() : null);

/** The topic's row, `{ ...row, lander }`, or null when `risa backlog prd show` exits non-zero. */
function readRow(/** @type {Deps} */ deps, /** @type {string} */ topic) {
  const r = deps.run(["backlog", "prd", "show", topic, "--json"]);
  if (r.status !== 0) return null;
  try {
    const row = JSON.parse(r.stdout);
    const flags = Array.isArray(row.flags) ? row.flags : [];
    return {
      ...row,
      lander: row.lander === true || flags.some((/** @type {string} */ f) => /^lander\b/.test(String(f))),
    };
  } catch {
    return null;
  }
}

/** The watch's action per slice number, from its reading (none: {}). */
async function watchOf(/** @type {Deps} */ deps, /** @type {string} */ topic) {
  if (deps.watch) return deps.watch(topic);
  try {
    const { reading } = await import("./watch.mjs");
    const r = reading({ topic, env: deps.env, now: deps.now() });
    /** @type {Record<number, any>} */
    const by = {};
    for (const w of r.workers ?? [])
      if (w.action && w.action !== "none") by[Number(w.n)] = { action: w.action, since: w.since ?? null };
    return by;
  } catch {
    return {};
  }
}

/** Slice N's session record, as nextSteps reads it, or null. */
function sessionOf(/** @type {Deps} */ deps, /** @type {string} */ topic, /** @type {number} */ n) {
  if (deps.session) return deps.session(topic, n);
  const dir = deps.env.RISA_SESSIONS_DIR || join(deps.mainDir, ".loops", ".sessions");
  const file = join(dir, `slice-${topic}-${n}.json`);
  const rec = readJson(file);
  if (!rec) return null;
  return {
    live: Boolean(rec.pid && alive(Number(rec.pid))),
    started: rec.started ?? rec.startedAt ?? null,
    rotating: rec.rotating ? rotatingAt(rec, file) : null,
  };
}

/**
 * When a record went rotating (ms or ISO), as the dispatcher reads it (loops/dispatch/facts.ts):
 * its own rotatingAt, else the file's mtime (the last write is rotate-into.sh's marking), so an
 * old marking reads as old; null when neither can be read.
 */
function rotatingAt(/** @type {any} */ rec, /** @type {string} */ file) {
  if (rec.rotatingAt != null) return rec.rotatingAt;
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

/** Whether slice N's session holds a usage stall (the usage module's stalled mark). */
function limitOf(/** @type {Deps} */ deps, /** @type {string} */ topic, /** @type {number} */ n) {
  if (deps.limitMark) return deps.limitMark(topic, n);
  const dir = usageDirOf(deps.env) ?? join(deps.mainDir, ".loops", ".usage");
  const r = readReadings(dir).find((x) => x.session === `slice-${topic}-${n}`);
  return Boolean(r && stallHolds(r.stalled, deps.now()));
}

/** paths.judgment from the project's config, or []; a config that can't be read throws. */
function judgmentOf(/** @type {Deps} */ deps) {
  if (deps.judgment) return deps.judgment;
  const j = configOf(deps).paths?.judgment;
  return Array.isArray(j) ? j : [];
}

/**
 * The facts loops/dispatch/lander-plan.ts `nextSteps` reads, for WAVE.
 * @param {Record<string, any>} wave @param {Deps} deps
 * @param {{ back?: any }} [opts] BACK: the hand-back request already read (undefined: read it)
 */
export async function gatherFacts(wave, deps, { back } = {}) {
  const { topic } = wave;
  const git = (/** @type {string[]} */ args, /** @type {string} */ cwd) =>
    existsSync(cwd) ? out(deps.git(args, cwd)) : null;
  const topicDir = deps.topicDir(topic);
  const branches = branchKinds(configOf(deps));
  const base = branches.branch("prd", topic);
  /** @type {Record<string, any>} */
  const jobs = {};
  /** @type {Record<string, any>} */
  const agents = {};
  for (const rec of deps.job.list(namedJobIds(wave), topic)) {
    const f = jobFact(rec);
    jobs[rec.id] = f;
    agents[rec.id] = { state: f.state === "live" ? "live" : "ended" };
  }
  const working = wave.slices.filter((/** @type {any} */ s) => !["done", "dropped"].includes(s.state));
  const watch = working.length ? await watchOf(deps, topic) : {};
  /** @type {Record<number, any>} */
  const slices = {};
  for (const s of working) {
    const dir = deps.sliceDir(topic, s.n);
    const h = readHandoff(deps.mainDir, topic, s.n);
    const tip = git(
      ["rev-parse", "--verify", "--quiet", `${branches.branch("slice", topic, s.n)}^{commit}`],
      topicDir,
    );
    const status = git(["status", "--porcelain"], dir);
    const gitDir = git(["rev-parse", "--absolute-git-dir"], dir);
    const checked = gitDir ? readFileSync_(join(gitDir, `${deps.project}-checked`)) : null;
    const checkHead = checked ? checked.trim().split(/\s+/)[0] : null;
    const files = tip ? git(["diff", "--name-only", `${base}...${tip}`], topicDir) : null;
    slices[s.n] = {
      handoff: h ? { final: h.final === true, head: h.head ?? null, at: h.at ?? null } : null,
      tip,
      clean: status === null ? null : status === "",
      check: checkHead ? { head: checkHead, pass: true } : null,
      files: files ? files.split("\n").filter(Boolean) : [],
      session: sessionOf(deps, topic, s.n),
      watch: watch[s.n] ?? null,
      limitMark: limitOf(deps, topic, s.n),
    };
  }
  const changed = git(["diff", "--name-only", `${branches.trunk}...${base}`], topicDir);
  const list = changed ? changed.split("\n").filter(Boolean) : [];
  /** @type {Record<string, any>} */
  const facts = {
    now: deps.now(),
    row: readRow(deps, topic),
    judgment: judgmentOf(deps),
    codexOut: existsSync(join(deps.mainDir, ".loops", ".codex-credits.json")),
    markdownOnly: list.length > 0 && list.every((f) => f.endsWith(".md")),
    mergeHalfDone: mergeHalfDone(deps, topicDir),
    jobs,
    agents,
    asks: deps.asks ? deps.asks(wave) : {},
    slices,
    back: back !== undefined ? back : readBack(wave.project, topic, deps.hub),
    drain: deps.drain ?? null,
  };
  for (const seam of deps.seams)
    if (typeof seam.facts === "function") Object.assign(facts, await seam.facts(wave, facts, deps));
  return facts;
}

const readFileSync_ = (/** @type {string} */ f) => {
  try {
    return readFileSync(f, "utf8");
  } catch {
    return null;
  }
};

/** Whether a merge stands half done in DIR (MERGE_HEAD). */
function mergeHalfDone(/** @type {Deps} */ deps, /** @type {string} */ dir) {
  if (!existsSync(dir)) return false;
  const p = out(deps.git(["rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD"], dir));
  return Boolean(p && existsSync(p));
}

// ---- the handlers ---------------------------------------------------------------------

/**
 * The handlers slice 2 owns, by step kind: (step, ctx) → the result applyResult reads.
 * ctx: { wave, topic, deps, record(result), line(line) } (record applies and writes a result at
 * once; line writes one step line as it is).
 * @type {Record<string, (step: any, ctx: any) => any>}
 */
export const HANDLERS = {
  check(step, { topic, deps }) {
    const job = deps.job.start({
      label: `lander-${topic}-check-${step.slice}`,
      cmd: [PRD_SH, "check", "--quick", `lander: slice ${step.slice}`],
      cwd: deps.sliceDir(topic, step.slice),
    });
    return { job };
  },
  restart(step, { topic, deps }) {
    const r = deps.run(["slice", topic, String(step.slice), "--restart"]);
    if (r.status !== 0) throw new Error(`risa slice ${topic} ${step.slice} --restart exited ${r.status}`);
    return {};
  },
  merge(step, { topic, deps, record, line, wave }) {
    const dir = deps.topicDir(topic);
    const git = (/** @type {string[]} */ args) => deps.git(args, dir);
    if (step.abort) {
      git(["merge", "--abort"]);
      return { id: step.id, aborted: true };
    }
    // A begun line a kill left open (no merge stands half done, or the abort step would have
    // come first) is closed before its replacement begins, so only one merge is ever open.
    const stale = openMerge(wave);
    if (stale) line({ step: "merge", slice: stale.slice, merge: stale.id, result: "interrupted" });
    const id = `m${wave.lines.length + 1}-${deps.now().toString(36)}`;
    record({ begun: id });
    const r = git(["merge", "--no-ff", "-m", step.subject, step.head]);
    if (r.status !== 0) {
      const files = (out(git(["diff", "--name-only", "--diff-filter=U"])) ?? "").split("\n").filter(Boolean);
      git(["merge", "--abort"]);
      return { id, conflict: files.length ? files : [r.stderr.trim() || r.stdout.trim()] };
    }
    return { id, sha: out(git(["rev-parse", "HEAD"])) };
  },
  done(step, { deps }) {
    if (step.id) {
      const r = deps.run(["backlog", "done", step.id, "--commit", step.sha]);
      if (r.status !== 0) throw new Error(`risa backlog done ${step.id} exited ${r.status}`);
    }
    return {};
  },
  // A held raise tells the coordinator loudly (RISA-2556, RISA-2230): no model is woken for it.
  raise(step, { topic, deps, wave }) {
    if (!step.tell) return {};
    const id = `e${wave.nextException}`;
    const text = `${step.tell}. Held: no model is woken for it until a person acts: \`risa lander resolve ${topic} ${id} --by drop\`${step.slice != null ? "" : " (on a slice's exception)"}, --by pass or --by retry, or \`risa lander back ${topic} --why "<text>"\`.`;
    const r = deps.run(["message", deps.project, text, "--to", "coordinator"]);
    if (r.status !== 0)
      throw new Error(
        `risa message --to coordinator exited ${r.status}: ${String(r.stderr).trim().split("\n")[0]}`,
      );
    return {};
  },
  "force-back": () => ({}),
  stop(step, { deps }) {
    for (const id of step.ids ?? [])
      try {
        deps.job.stop(id);
      } catch {
        /* already ended */
      }
    return {};
  },
};

/** WAVE with one step line added outside applyResult (a step with no handler, a job's part). */
function withLine(
  /** @type {any} */ wave,
  /** @type {Record<string, any>} */ line,
  /** @type {number} */ now,
) {
  const w = structuredClone(wave);
  w.lines.push({ at: new Date(now).toISOString(), slice: null, job: null, ...line });
  if (w.lines.length > LINES_KEPT) w.lines = w.lines.slice(-LINES_KEPT);
  return w;
}

const jobKindsOf = (/** @type {Deps} */ deps) =>
  Object.assign({}, ...deps.seams.map((s) => s.jobSteps ?? {}));
const handlerOf = (/** @type {Deps} */ deps, /** @type {string} */ kind) =>
  deps.handlers?.[kind] ?? Object.assign({}, ...deps.seams.map((s) => s.steps ?? {}))[kind] ?? HANDLERS[kind];

// ---- one step -----------------------------------------------------------------------------

/**
 * One step of TOPIC's wave, under its lock with no wait: read, own, gather, apply a hand-back
 * request naming this wave, then each step in turn (handler, applyResult, writeWave), round by
 * round until a round changes nothing. Returns the lines to print. Throws HubDown, LockBusy,
 * OtherMachine, RowUnread.
 * @param {string} topic @param {Deps} deps @returns {Promise<string[]>}
 */
export function stepWave(topic, deps) {
  return withLock(topic, () => stepLocked(topic, deps), {
    waitMs: deps.lockWaitMs ?? 0,
    env: deps.env,
    cwd: deps.mainDir,
  });
}

async function stepLocked(/** @type {string} */ topic, /** @type {Deps} */ deps) {
  /** @type {string[]} */
  const said = [];
  let wave = readWave(deps.project, topic, deps.hub);
  if (!wave) return [`lander ${topic}: no wave on the hub`];
  ownWave(wave, deps.machine);
  const save = (/** @type {any} */ w) => {
    writeWave(w, { ...deps.hub, now: deps.now() });
    wave = w;
  };
  const jobKinds = jobKindsOf(deps);
  const back = readBack(wave.project, topic, deps.hub);
  for (let round = 0; round < ROUNDS; round++) {
    const facts = await gatherFacts(wave, deps, { back });
    if (facts.row == null) {
      if (round === 0) throw new RowUnread(topic, "the backlog's prd show failed");
      break;
    }
    const req = facts.back;
    if (
      req &&
      !wave.backAsked &&
      !["landed", "back"].includes(wave.state) &&
      req.wave === wave.wave &&
      req.startedAt === wave.startedAt &&
      !wave.lines.some(
        (/** @type {any} */ l) =>
          l.step === "hand-back" && l.at >= req.at && /^hand-back asked/.test(l.result),
      )
    ) {
      if (deps.dryRun) {
        said.push(`lander ${topic}: would take the hand-back asked by ${req.by ?? "?"}: ${req.why}`);
        break;
      }
      save(
        applyResult(
          wave,
          { kind: "hand-back", record: true, ask: req.why, by: req.by ?? null },
          {},
          deps.now(),
        ),
      );
      said.push(`lander ${topic}: hand-back asked by ${req.by ?? "?"}: ${req.why}`);
      continue;
    }
    const steps = nextSteps(wave, facts);
    if (deps.dryRun) {
      for (const s of steps) said.push(`lander ${topic}: would ${describe(s)}`);
      break;
    }
    let changed = false;
    for (const step of steps) {
      // A half-done merge with no begun line is never the lander's: no merge runs over it.
      if (step.kind === "merge" && !step.abort && facts.mergeHalfDone && !openMerge(wave)) continue;
      const before = JSON.stringify(wave);
      if (step.record) save(applyResult(wave, step, {}, deps.now()));
      else if (jobKinds[step.kind]) {
        const job = deps.job.start({
          label: `lander-${topic}-${step.kind}`,
          cmd: [PRD_SH, "lander", "do", topic, step.kind],
          cwd: deps.topicDir(topic),
        });
        save(applyResult(wave, step, { job }, deps.now()));
      } else {
        const handler = handlerOf(deps, step.kind);
        if (!handler) {
          const line = {
            step: step.kind,
            slice: step.slice ?? null,
            result: `no handler: unrecognised${step.exception ? ` (${step.exception})` : ""}`,
          };
          const last = wave.lines[wave.lines.length - 1];
          if (!(last && last.step === line.step && last.result === line.result && last.slice === line.slice))
            save(withLine(wave, line, deps.now()));
        } else {
          const ctx = {
            wave,
            topic,
            deps,
            record: (/** @type {any} */ r) => save(applyResult(wave, step, r, deps.now())),
            line: (/** @type {any} */ l) => save(withLine(wave, l, deps.now())),
          };
          const result = await handler(step, ctx);
          save(applyResult(wave, step, result ?? {}, deps.now()));
        }
      }
      if (JSON.stringify(wave) !== before) {
        changed = true;
        said.push(`lander ${topic}: ${describe(step)}: ${wave.lines[wave.lines.length - 1]?.result ?? ""}`);
      }
    }
    if (!changed) break;
  }
  return said;
}

/** A step in a few words, for a line. */
function describe(/** @type {any} */ s) {
  return `${s.kind}${s.slice != null ? ` slice ${s.slice}` : ""}${s.case ? ` ${s.case}` : ""}`;
}

// ---- a job step's parts --------------------------------------------------------------------

/**
 * Run KIND's parts (a seam's jobSteps) for TOPIC: each under the lock with a minute's wait,
 * skipped when its step line is there since the job's last end, and followed by its line.
 * Returns the exit: 0, 1 on a part that throws, 75 on a lock it couldn't get.
 * @param {string} topic @param {string} kind @param {Deps} deps @returns {Promise<number>}
 */
export async function doJob(topic, kind, deps) {
  const parts = jobKindsOf(deps)[kind];
  if (!parts) {
    deps.log(`lander do: no job step ${kind}`);
    return 1;
  }
  const lockOpts = { waitMs: deps.partLockMs ?? PART_LOCK_MS, env: deps.env, cwd: deps.mainDir };
  const done = (/** @type {any} */ wave) => {
    const lines = wave.lines;
    let from = 0;
    for (let i = lines.length - 1; i >= 0; i--)
      if (lines[i].key === kind && lines[i].ended != null) {
        from = i + 1;
        break;
      }
    return new Set(
      lines
        .slice(from)
        .filter((/** @type {any} */ l) => l.key === kind && l.part)
        .map((/** @type {any} */ l) => l.part),
    );
  };
  const end = (/** @type {number} */ code) =>
    withLock(
      topic,
      () => {
        const wave = ownWave(readWave(deps.project, topic, deps.hub), deps.machine);
        writeWave(
          withLine(
            wave,
            { step: kind, key: kind, ended: code, result: `job parts ended ${code}` },
            deps.now(),
          ),
          { ...deps.hub, now: deps.now() },
        );
      },
      lockOpts,
    );
  try {
    for (const part of parts) {
      const ran = await withLock(
        topic,
        async () => {
          const wave = readWave(deps.project, topic, deps.hub);
          if (!wave) throw new Error(`no ${topic} wave on the hub`);
          ownWave(wave, deps.machine);
          if (done(wave).has(part.name)) return false;
          const r = await part.run({ wave, topic, deps });
          const now = readWave(deps.project, topic, deps.hub) ?? wave;
          writeWave(
            withLine(
              now,
              { step: kind, key: kind, part: part.name, result: r?.said ?? `${part.name} done` },
              deps.now(),
            ),
            { ...deps.hub, now: deps.now() },
          );
          return true;
        },
        lockOpts,
      );
      if (ran) deps.log(`lander ${topic} ${kind}: ${part.name}`);
    }
  } catch (e) {
    if (e instanceof LockBusy) {
      deps.log(e.message);
      return 75;
    }
    deps.log(`lander ${topic} ${kind}: ${e instanceof Error ? e.message : e}`);
    try {
      await end(1);
    } catch {
      /* the lock or the hub: the job's exit says it */
    }
    return 1;
  }
  try {
    await end(0);
  } catch (e) {
    if (e instanceof LockBusy) return 75;
    throw e;
  }
  return 0;
}

// ---- the tick ------------------------------------------------------------------------------

/** The machine's session records' folder: RISA_SESSIONS_DIR, else the main checkout's. */
const sessionsDirOf = (/** @type {Deps} */ deps) =>
  deps.env.RISA_SESSIONS_DIR || join(deps.mainDir, ".loops", ".sessions");

/**
 * The session mark of the marker M (PRD _The switch_), under the topic's lock: a wave of the
 * marker's number that isn't final keeps prd-<topic> marked `running` (set again when a session
 * start cleared it); a `landed` or `back` one, or none of that number on the hub (a start that
 * crashed), sets the mark `open` (a `back` one with `landerBack` its number) and clears the
 * marker. Whether the wave is still to step. A dry run writes nothing and says what it would.
 * @param {{ topic: string, wave: number }} m @param {Deps} deps @returns {boolean}
 */
function markOf(m, deps) {
  const at = { env: deps.env, cwd: deps.mainDir };
  return withLock(
    m.topic,
    () => {
      const wave = readWave(deps.project, m.topic, deps.hub);
      const dir = sessionsDirOf(deps);
      const name = `prd-${m.topic}`;
      const live = wave && wave.wave === m.wave;
      if (live && wave.state !== "landed" && wave.state !== "back") {
        if (!deps.dryRun && readRecord(dir, name)?.lander !== "running")
          writeRecord(dir, name, { lander: "running" });
        return true;
      }
      const what = !live
        ? `no wave ${m.wave} on the hub`
        : wave.state === "back"
          ? `wave ${m.wave} was handed back`
          : `wave ${m.wave} landed`;
      // What the wave started and never stopped (a wake still live when it turned final, a
      // review agent, a check job): stopped before the marker goes, an ended one harmlessly.
      const left = live ? namedJobIds(wave).filter((id) => !(wave.stopped ?? []).includes(id)) : [];
      if (deps.dryRun) {
        if (left.length) deps.log(`lander ${m.topic}: ${what}; would stop ${left.join(", ")} (dry run)`);
        deps.log(`lander ${m.topic}: ${what}; would mark ${name} open and clear the marker (dry run)`);
        return false;
      }
      if (left.length) {
        for (const id of left)
          try {
            deps.job.stop(id);
          } catch {
            /* already ended */
          }
        deps.log(`lander ${m.topic}: ${what}; stopped ${left.join(", ")}`);
      }
      writeRecord(dir, name, {
        lander: "open",
        ...(live && wave.state === "back" ? { landerBack: m.wave } : {}),
      });
      clearMarker(m.topic, at);
      deps.log(`lander ${m.topic}: ${what}; ${name} is marked open for its closer and the marker is cleared`);
      return false;
    },
    at,
  );
}

/**
 * Each prd-* session record here marked `running` with no marker (the marker was lost) is set
 * `open`, one line each, under its topic's lock: no hub call, so no topic stays closed with
 * nothing stepping it.
 * @param {Deps} deps
 */
function lostMarks(deps) {
  const dir = sessionsDirOf(deps);
  const at = { env: deps.env, cwd: deps.mainDir };
  for (const { name, record } of readRecords(dir)) {
    if (!name.startsWith("prd-") || record?.lander !== "running") continue;
    const topic = name.slice(4);
    if (readMarker(topic, at)) continue;
    try {
      withLock(
        topic,
        () => {
          if (readMarker(topic, at) || readRecord(dir, name)?.lander !== "running") return;
          if (deps.dryRun)
            return deps.log(
              `lander ${topic}: ${name} is marked running with no marker; would mark it open (dry run)`,
            );
          writeRecord(dir, name, { lander: "open" });
          deps.log(
            `lander ${topic}: ${name} was marked running with no marker (the marker was lost); marked open`,
          );
        },
        at,
      );
    } catch (e) {
      deps.log(tickLine(topic, e));
    }
  }
}

/**
 * Step every marked topic on the machine, keeping each one's session mark (markOf), then set
 * `open` the marks no marker stands behind (lostMarks). No marker and no record marked
 * `running`: nothing, no hub call, no line. A down hub, a busy lock, another machine's wave and
 * an unread row are one line each, and change neither marker nor mark.
 * @param {Deps} deps @returns {Promise<number>} the exit: always 0
 */
export async function tickAll(deps) {
  const markers = listMarkers({ env: deps.env, cwd: deps.mainDir });
  for (const m of markers) {
    try {
      if (!markOf(m, deps)) continue;
      for (const line of await stepWave(m.topic, deps)) deps.log(line);
    } catch (e) {
      deps.log(tickLine(m.topic, e));
    }
  }
  lostMarks(deps);
  return 0;
}

/** The one line for a tick's failure on TOPIC. */
function tickLine(/** @type {string} */ topic, /** @type {unknown} */ e) {
  if (e instanceof HubDown) return `lander ${topic}: the hub is down; nothing stepped`;
  if (e instanceof LockBusy) return `lander ${topic}: the lock is held by pid ${e.pid}; nothing stepped`;
  if (e instanceof OtherMachine || e instanceof RowUnread) return `lander ${topic}: ${e.message}`;
  return `lander ${topic}: ${e instanceof Error ? e.message : String(e)}`;
}

// ---- the dispatcher ------------------------------------------------------------------------

/**
 * Whether a dispatcher runs on this machine: a live pid in .loops/.dispatch.lock, .dispatch.json
 * neither stopped nor paused, its ticks not stuck. The folder is RISA_SESSIONS_DIR's parent,
 * else the main checkout's .loops.
 * @param {NodeJS.ProcessEnv} [env] @param {number} [now] @param {{ loopsDir?: string }} [opts]
 * @returns {{ running: boolean, why: string }}
 */
export function dispatcherRunning(env = process.env, now = Date.now(), { loopsDir } = {}) {
  const loops =
    loopsDir ??
    (env.RISA_SESSIONS_DIR ? dirname(env.RISA_SESSIONS_DIR) : join(mainOf(process.cwd()), ".loops"));
  const lockFile = join(loops, ".dispatch.lock");
  if (!existsSync(lockFile)) return { running: false, why: "no dispatcher is running here (no lock)" };
  // The dispatcher writes its bare pid (dispatch/state.ts), not the tender's JSON (m1021).
  const pid = lockHolder(lockFile);
  if (!pid) return { running: false, why: "the dispatcher's lock names a dead pid" };
  const holder = { pid };
  const state = readJson(join(loops, ".dispatch.json")) ?? {};
  if (state.stopped && (state.stopped.pid == null || state.stopped.pid === holder.pid))
    return {
      running: false,
      why: `the dispatcher is stopped${state.stopped.why ? ` (${state.stopped.why})` : ""}`,
    };
  if (state.paused)
    return {
      running: false,
      why: `the dispatcher is paused${state.paused.why ? ` (${state.paused.why})` : ""}`,
    };
  if (isStuck(true, tickAgeS(state, now), staleLimitS(env)))
    return { running: false, why: `the dispatcher (pid ${holder.pid}) is alive but not ticking` };
  return { running: true, why: `the dispatcher runs (pid ${holder.pid})` };
}

// ---- the command ---------------------------------------------------------------------------

const USAGE =
  "usage: lander.mjs step <topic> | do <topic> <kind> | tick [--drain <state>] [--dry-run] | <seam command> …";

/** The CLI: returns the exit. @param {string[]} argv @param {Partial<Deps>} [over] */
export async function main(argv, over = {}) {
  const [cmd, ...rest] = argv;
  const deps = defaultDeps(over);
  try {
    if (cmd === "step" && rest[0]) {
      for (const line of await stepWave(rest[0], deps)) deps.log(line);
      return 0;
    }
    if (cmd === "do" && rest[0] && rest[1]) return await doJob(rest[0], rest[1], deps);
    if (cmd === "tick") {
      const i = rest.indexOf("--drain");
      deps.drain = i >= 0 ? (rest[i + 1] ?? null) : null;
      deps.dryRun = rest.includes("--dry-run");
      return await tickAll(deps);
    }
    const command = cmd ? Object.assign({}, ...deps.seams.map((s) => s.commands ?? {}))[cmd] : null;
    if (command) return (await command(rest, deps)) ?? 0;
  } catch (e) {
    if (e instanceof HubDown || e instanceof LockBusy || e instanceof RowUnread) {
      deps.log(tickLine(rest[0] ?? "?", e));
      return 0;
    }
    if (e instanceof OtherMachine) {
      deps.log(e.message);
      return 1;
    }
    throw e;
  }
  process.stderr.write(`${USAGE}\n`);
  return 2;
}

export { JOB_KINDS };

if (isMain(import.meta.url))
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`lander: ${e instanceof Error ? e.message : e}\n`);
      process.exit(1);
    },
  );
