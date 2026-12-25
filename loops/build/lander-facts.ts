// The facts the lander's plan reads (lander-plan.ts `nextSteps`), gathered from the machine and git.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { branchKinds } from "../config/config.ts";
import { codexOut } from "../landing/door.ts";
import { configOf, jobFact, namedJobIds } from "./lander-deps.ts";
import type { Deps, RunOut } from "./lander-deps.ts";
import { readBack } from "./lander-store.ts";
import { readRecord, recordChangedAt, sessionsDirFor, sideRuns } from "../sessions/door.ts";
import { readHandoff } from "./handoff.ts";
import { recordName } from "./slice-name.ts";
import { readReadings, stallHolds, usageFolderFor } from "../usage/door.ts";

// ---- the facts ----------------------------------------------------------------------

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The project's config (loops/config/config.ts loadConfig: RISA_CONFIG, `.risa/config.json` or
 * risa.json, from the main checkout), read once per deps; DEPS.config when given. */
export const out = (r: RunOut) => (r.status === 0 ? r.stdout.trim() : null);

/** The topic's row, `{ ...row, lander }`, or null when `risa backlog prd show` exits non-zero. */
function readRow(deps: Deps, topic: string) {
  const r = deps.run(["backlog", "prd", "show", topic, "--json"]);
  if (r.status !== 0) return null;
  try {
    const row = JSON.parse(r.stdout);
    const flags = Array.isArray(row.flags) ? row.flags : [];
    return {
      ...row,
      lander: row.lander === true || flags.some((f: string) => /^lander\b/.test(String(f))),
    };
  } catch (e) {
    deps.log(`lander: ${topic}'s row unreadable: ${(e as Error).message}`);
    return null;
  }
}

/** The watch's action per slice number, as the front's `watch` reads it (none: {}). None handed in throws. */
async function watchOf(deps: Deps, topic: string) {
  if (typeof deps.watch !== "function")
    throw new Error("the lander was handed no watch (deps.watch): its front hands it in");
  return deps.watch(topic, deps);
}

/** Slice N's session record, as nextSteps reads it, or null. */
function sessionOf(deps: Deps, topic: string, n: number) {
  if (deps.session) return deps.session(topic, n);
  const dir = sessionsDirFor(deps.mainDir, deps.env);
  const name = recordName(topic, n);
  const rec = readRecord(dir, name);
  if (!rec) return null;
  return {
    live: Boolean(rec.pid && alive(Number(rec.pid))),
    started: rec.started ?? rec.startedAt ?? null,
    rotating: rec.rotating ? rotatingAt(rec, dir, name) : null,
  };
}

/**
 * When a record went rotating (ms or ISO), as the dispatcher reads it (loops/dispatch/facts.ts):
 * its own rotatingAt, else the file's mtime (the last write is rotate-into.sh's marking), so an
 * old marking reads as old; null when neither can be read.
 */
function rotatingAt(rec: any, dir: string, name: string) {
  if (rec.rotatingAt != null) return rec.rotatingAt;
  try {
    return recordChangedAt(dir, name);
  } catch {
    // fallback: the record went between its read and this stat
    return null;
  }
}

/**
 * Whether wake ID's side session still runs: the record `risa job agent` writes
 * read live by the sessions area, its pid
 * and start time (RISA-2172; a reused pid is no live wake, RISA-3880; an unknown read is live).
 */
function sideLiveOf(deps: Deps, id: string) {
  if (deps.sideLive) return deps.sideLive(id);
  return sideRuns(id, deps.env, deps.mainDir);
}

/** Whether slice N's session holds a usage stall (the usage module's stalled mark). */
function limitOf(deps: Deps, topic: string, n: number) {
  if (deps.limitMark) return deps.limitMark(topic, n);
  const r = readReadings(usageFolderFor(deps.mainDir, deps.env)).find(
    (x) => x.session === recordName(topic, n),
  );
  return Boolean(r && stallHolds(r.stalled, deps.now()));
}

/** paths.judgment from the project's config, or []; a config that can't be read throws. */
function judgmentOf(deps: Deps) {
  if (deps.judgment) return deps.judgment;
  const j = configOf(deps).paths?.judgment;
  return Array.isArray(j) ? j : [];
}

/**
 * The facts loops/build/lander-plan.ts `nextSteps` reads, for WAVE. BACK: the hand-back
 * request already read (undefined: read it).
 */
export async function gatherFacts(wave: Record<string, any>, deps: Deps, { back }: { back?: any } = {}) {
  const { topic } = wave;
  const git = (args: string[], cwd: string) => (existsSync(cwd) ? out(deps.git(args, cwd)) : null);
  const topicDir = deps.topicDir(topic);
  const branches = branchKinds(configOf(deps));
  const base = branches.branch("prd", topic);
  const jobs: Record<string, any> = {};
  const agents: Record<string, any> = {};
  for (const rec of deps.job.list(namedJobIds(wave), topic)) {
    const f = jobFact(rec);
    jobs[rec.id] = f;
    agents[rec.id] = { state: f.state === "live" ? "live" : "ended" };
  }
  // A wake whose job record ended while its side session still runs is live: a second wake
  // on the same worktree waits for it, and a hand-back stops it (RISA-2172).
  for (const ex of wave.exceptions ?? [])
    for (const id of ex.wakes ?? [])
      if (id && agents[id]?.state === "ended" && sideLiveOf(deps, id)) agents[id] = { state: "live" };
  const working = wave.slices.filter((s: any) => !["done", "dropped"].includes(s.state));
  const watch = working.length ? await watchOf(deps, topic) : {};
  const slices: Record<number, any> = {};
  for (const s of working) {
    const dir = deps.sliceDir(topic, s.n);
    const h = readHandoff(deps.mainDir, topic, s.n);
    const tip = git(
      ["rev-parse", "--verify", "--quiet", `${branches.branch("slice", topic, s.n)}^{commit}`],
      topicDir,
    );
    const status = git(["status", "--porcelain"], dir);
    const gitDir = git(["rev-parse", "--absolute-git-dir"], dir);
    const checked = gitDir ? readFileSync_(join(gitDir, `${deps.project}-checked`), deps.log) : null;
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
  const facts: Record<string, any> = {
    now: deps.now(),
    row: readRow(deps, topic),
    judgment: judgmentOf(deps),
    codexOut: codexOut(deps.mainDir),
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

/** F's text; null when it isn't there, and LOG names any other read error (RISA-3441). */
const readFileSync_ = (f: string, log: (line: string) => void) => {
  try {
    return readFileSync(f, "utf8");
  } catch (e) {
    // fallback: no check record
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      log(`lander: ${f} unreadable: ${(e as Error).message}`);
    return null;
  }
};

/** Whether a merge stands half done in DIR (MERGE_HEAD). */
function mergeHalfDone(deps: Deps, dir: string) {
  if (!existsSync(dir)) return false;
  const p = out(deps.git(["rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD"], dir));
  return Boolean(p && existsSync(p));
}
