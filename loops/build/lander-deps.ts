// What the lander's runner is handed (lander.ts): its effects, injected as DEPS, and their defaults on this
// machine; this release's own command and front door; a job's record as a fact.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, loadConfig } from "../config/config.ts";
import { frontDoor } from "../shared/front-door.ts";
import { SEAMS } from "./lander.ts";
import { namedJobsFile } from "./lander-store.ts";
import { thisMachine } from "../store/live-backend.ts";
import { mainOrHere } from "../shared/checkout.ts";
import { sliceWorktree } from "./slice-name.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
/** This release's front door, for jobs that run one of its commands (check, lander do). */
export const FRONT = frontDoor(join(HERE, "..", ".."));
/**
 * This release's own command: every `risa` the lander runs (deps.run) goes through it, so the
 * front commands (backlog, job, report) run too (m1021).
 */
export const RISA_BIN = join(HERE, "..", "..", "bin", "risa");
/** The topic's row can't be read: nothing steps. */
export class RowUnread extends Error {
  constructor(topic: string, why: string) {
    super(`the ${topic} row can't be read (${why}); nothing stepped`);
    this.name = "RowUnread";
  }
}

export type RunOut = { status: number | null; stdout: string; stderr: string };
export type Deps = {
  env: NodeJS.ProcessEnv;
  now: () => number;
  log: (line: string) => void;
  mainDir: string;
  project: string;
  machine: string;
  topicDir: (topic: string) => string;
  sliceDir: (topic: string, n: number) => string;
  run: (args: string[], opts?: { cwd?: string }) => RunOut;
  git: (args: string[], cwd: string) => RunOut;
  job: {
    start: (a: { label: string; cmd: string[]; cwd: string }) => string;
    list: (ids?: string[], topic?: string) => { id: string; state: string; exit?: number | null }[];
    stop: (id: string) => void;
  };
  agent?: any;
  hub: Record<string, any>;
  seams: any[];
  lockWaitMs?: number;
  partLockMs?: number;
  drain?: string | null;
  dryRun?: boolean;
  judgment?: string[] | null;
  config?: Record<string, any>;
  /** The watch's action per slice number; handed in by the front (no default: gatherFacts throws with none). */
  watch?: (
    topic: string,
    deps: Deps,
  ) =>
    | Record<number, { action: string; since?: any }>
    | Promise<Record<number, { action: string; since?: any }>>;
  /** Whether a dispatcher runs here; handed in by the front (no default: its readers throw with none). */
  dispatcher?: (deps: Deps) => { running: boolean; why: string };
  /** The user's standing orders, for a slice's review; handed in by the front (no default: the review throws with none). */
  orders?: (deps: Deps) => string;
  session?: (topic: string, n: number) => any;
  limitMark?: (topic: string, n: number) => boolean;
  asks?: (wave: any) => Record<string, any>;
  handlers?: Record<string, Function>;
  /** Whether wake ID's side session (`side-<id>`) still runs; default: its session record's pid. */
  sideLive?: (id: string) => boolean;
};

// ---- the defaults ------------------------------------------------------------------

/** The project's config (loops/config/config.ts loadConfig: RISA_CONFIG, `.risa/config.json` or
 * risa.json, from the main checkout), read once per deps; DEPS.config when given. */
const configs = new WeakMap();
export function configOf(deps: Deps) {
  if (deps.config) return deps.config;
  let c = configs.get(deps);
  if (!c) {
    c = loadConfig({ path: configPath(deps.env, deps.mainDir), env: deps.env }).config;
    configs.set(deps, c);
  }
  return c;
}

// The output a spawn may give: `risa job list --all --json` passed spawnSync's 1 MiB default
// on a machine with a few thousand jobs, and its run failed with ENOBUFS (RISA-2153).
const maxBuffer = 256 * 1024 * 1024;

const spawnOut = (r: {
  status: number | null;
  stdout?: string | null;
  stderr?: string | null;
  error?: Error;
}) => ({
  status: r.status,
  stdout: r.stdout ?? "",
  stderr: [r.stderr ?? "", r.error ? String(r.error.message) : ""].filter(Boolean).join("\n"),
});

/** The job and agent ids WAVE names: its jobs, its slices' review agents, its exceptions' wakes. */
export function namedJobIds(wave: any) {
  const ids = [
    ...Object.values(wave.jobs ?? {}).map((j: any) => j?.id),
    ...(wave.slices ?? []).map((s: any) => s.reviewAgent?.id),
    ...(wave.exceptions ?? []).flatMap((e: any) => e.wakes ?? []),
  ];
  return [...new Set(ids.filter((id) => typeof id === "string" && id))];
}

/**
 * Records IDS as TOPIC's named jobs, `<lander dir>/<topic>.jobs`, one a line: the job tick's
 * prune keeps them while the topic's marker is there (lander-store.ts namedJobs). A failed
 * write is no fault of the read.
 */
function nameJobs(
  topic: string,
  ids: string[],
  at: { env?: NodeJS.ProcessEnv; cwd?: string; log: (line: string) => void },
) {
  try {
    const file = namedJobsFile(topic, at);
    const text = ids.map((id) => `${id}\n`).join("");
    if (existsSync(file) && readFileSync(file, "utf8") === text) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  } catch (e) {
    // the prune then keeps nothing for this wave beyond the keep
    at.log(`lander: naming ${topic}'s jobs failed: ${(e as Error).message}`);
  }
}

/** The state a `risa job list --json` record reads as, for the facts. */
export function jobFact(rec: any) {
  if (rec.state === "waiting" || rec.state === "running") return { state: "live" };
  if (rec.state === "lost") return { state: "lost" };
  return { state: "ended", exit: typeof rec.exit === "number" ? rec.exit : 1 };
}

/**
 * The real effects, for the CLI; every field may be replaced (tests pass fakes). The project
 * and machine are read only when first asked for, so a tick with no marker reads nothing.
 */
export function defaultDeps(over: Partial<Deps> & { cwd?: string } = {}): Deps {
  const env = over.env ?? process.env;
  const cwd = over.cwd ?? process.cwd();
  const mainDir = over.mainDir ?? mainOrHere(cwd);
  const d: any = {
    env,
    now: () => Date.now(),
    log: (line: string) => void process.stdout.write(`${line}\n`),
    mainDir,
    topicDir: (topic: string) => join(mainDir, ".loops", topic),
    sliceDir: (topic: string, n: number) => sliceWorktree(mainDir, topic, n),
    run: (args: string[], { cwd: at = mainDir } = {}) =>
      spawnOut(
        spawnSync(RISA_BIN, args, {
          cwd: at,
          env,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          maxBuffer,
        }),
      ),
    git: (args: string[], at: string) =>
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
  let configTold = false;
  if (!("project" in over))
    Object.defineProperty(d, "project", {
      get: () => {
        try {
          return configOf(d).name ?? basename(mainDir);
        } catch (e) {
          if (!configTold) d.log(`lander: the config failed to load: ${(e as Error).message}`);
          configTold = true;
          return basename(mainDir);
        }
      },
      enumerable: true,
    });
  if (!("machine" in over))
    Object.defineProperty(d, "machine", { get: () => thisMachine(env), enumerable: true });
  if (!over.job)
    d.job = {
      start: ({ label, cmd, cwd: at }: { label: string; cmd: string[]; cwd: string }) => {
        const r = d.run(["job", "start", "--label", label, "--", ...cmd], { cwd: at });
        if (r.status !== 0) throw new Error(`risa job start failed: ${r.stderr.trim()}`);
        return r.stdout.trim().split(/\s+/).pop();
      },
      // A failed listing throws (the tick logs it): read as no jobs, every job would read live
      // and a wave would wait on an ended check with no exception raised (RISA-2153). Only the
      // ids the wave names are read (`--id`, RISA-2159), and TOPIC's `<topic>.jobs` in the
      // lander folder records them first, so the job tick's prune keeps them.
      list: (ids: string[] = [], topic: string | undefined) => {
        if (topic) nameJobs(topic, ids, { env, cwd: mainDir, log: (l: string) => d.log(l) });
        if (!ids.length) return [];
        const r = d.run(["job", "list", "--json", ...ids.flatMap((id) => ["--id", id])]);
        if (r.status !== 0)
          throw new Error(`risa job list failed (exit ${r.status}): ${r.stderr.trim() || "no output"}`);
        return JSON.parse(r.stdout || "[]");
      },
      stop: (id: string) => void d.run(["job", "stop", id]),
    };
  return d;
}
