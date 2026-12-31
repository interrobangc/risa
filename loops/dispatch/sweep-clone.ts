// The machine sweep's clone (RISA-4170): a project the machine config lists with `work: true`, that the
// user's URL file gives a git URL (fleet's cloneUrls) and that has no folder at its path, is cloned by
// the leader's watchdog (machine-sweep.ts), so adding a machine to a project is one config entry and one
// URL. The sweep then installs its watchdog job as for any checkout without one, and its dispatcher gets
// its first start (`dispatch --restart`: through the service where that is installed, else detached).
//
// A clone that fails is reported once, through the watchdog's asks as the incident's report is, and
// tried again no sooner than an hour on (fleet's cloneDue; the tries are a file on the machine). The first
// start is kept there too from the clone on, until it is made: one that fails, or whose job can't be
// installed, is reported and tried again the same way (RISA-5470). A machine with no checkout at all isn't
// covered: the sweep runs from one.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Machine } from "../config/machine.ts";
import {
  cloneConfigured,
  cloneDue,
  cloneUrls,
  readCloneTries,
  risaBin,
  writeCloneTries,
  type CloneTries,
} from "../fleet/door.ts";
import { dispatcherHere } from "./dispatcher-here.ts";
import { readDownRecord, stayDownMark } from "./marks.ts";
import { bootTime, pathsOf as watchdogPaths } from "./watchdog-facts.ts";
import { CAP_SESSION } from "./watchdog-rules.ts";

export type Run = (
  cmd: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv },
) => { status: number | null; out: string };

const ASK = join(dirname(fileURLToPath(import.meta.url)), "..", "commands", "ask-front.ts");
/** The tries' key for the URL file itself, when it can't be read. */
const URLS_KEY = "(the URL file)";

/** Whether `down` was run in PATH with no reboot since (the watchdog's own rule: a record it can't read counts as one of no date). */
function leftDown(path: string, env: NodeJS.ProcessEnv): boolean {
  const { record, error } = readDownRecord(path);
  if (!record && error === undefined) return false;
  const [down, boot] = [Date.parse(record?.at ?? ""), bootTime(env)];
  return boot === null || (!Number.isNaN(down) && boot <= down);
}

/** The tries' key for the first start PATH's dispatcher is still owed. */
const START = " (first start)";
const startKey = (path: string) => `${path}${START}`;

/** Whether PATH's dispatcher needs no first start any more: it runs, or was stopped on purpose. A file it can't read is said on OUT. */
function settled(path: string, env: NodeJS.ProcessEnv, out: (line: string) => void): boolean {
  const unread = (file: string, e: Error) => out(`sweep: ${file} can't be read: ${e.message}`);
  const { alive, stopped } = dispatcherHere(path, { env, unread });
  return alive || stopped?.by === "--stop" || stayDownMark(path);
}

const lastLine = (text: string) => text.split("\n").pop() ?? "";

/** File TEXT as a report in MAIN's asks, as the watchdog's incident does; whether it was filed. */
function report(main: string, env: NodeJS.ProcessEnv, run: Run, text: string): boolean {
  const asks = watchdogPaths(main, env).asks;
  const r = run("node", [ASK, "ask", "--topic", "watchdog", "--report", text, "--session", CAP_SESSION], {
    cwd: main,
    env: { ...env, RISA_ASKS_DIR: asks },
  });
  return r.status === 0;
}

/** Keep TRIES; a record that can't be written is said on OUT, never thrown: what was done stands. */
function keepTries(tries: CloneTries, env: NodeJS.ProcessEnv, out: (line: string) => void) {
  try {
    writeCloneTries(tries, env);
  } catch (e) {
    out(
      `sweep: the record of failed clones couldn't be kept (${e instanceof Error ? e.message : String(e)})`,
    );
  }
}

/**
 * Clone each of REPOS (the machine's `work: true` repos) that has a URL and no folder at its path. Returns
 * the paths cloned now. A failure is one line on OUT, reported once from MAIN and not tried again within
 * the hour; a folder that is there, or a path with no URL, is left alone. CLONE: a test's.
 */
export function cloneMissing({
  main,
  repos,
  env,
  run,
  out,
  now = Date.now(),
  clone = cloneConfigured,
}: {
  main: string;
  repos: Machine["repos"];
  env: NodeJS.ProcessEnv;
  run: Run;
  out: (line: string) => void;
  now?: number;
  clone?: typeof cloneConfigured;
}): string[] {
  const { tries: before, problem: unread } = readCloneTries(env);
  if (unread) out(`sweep: ${unread}`);
  const tries: CloneTries = { ...before };
  /** A failure under KEY: said, reported unless WHY was reported already, and kept. */
  const failed = (key: string, why: string, text: string) => {
    const prev = tries[key];
    const told = (prev?.told === true && prev.why === why) || report(main, env, run, text);
    if (prev?.why !== why) out(`sweep: ${why}`);
    tries[key] = { at: now, why, told };
  };
  const { urls, problem } = cloneUrls(env);
  if (problem)
    failed(
      URLS_KEY,
      problem,
      `${problem}. Mend it, or remove it: no configured project is cloned meanwhile.`,
    );
  else delete tries[URLS_KEY];
  const cloned: string[] = [];
  for (const r of repos) {
    const path = resolve(r.path);
    if (existsSync(path)) {
      delete tries[path];
      continue;
    }
    const url = urls[path];
    if (!url || !cloneDue(tries[path], now)) continue;
    const res = clone(path, url, { env });
    if (!("why" in res)) {
      delete tries[path];
      // Kept at once: a sweep ended before the start leaves the next one to make it.
      tries[startKey(path)] = { at: 0, why: "", told: false };
      keepTries(tries, env, out);
      out(`sweep: ${path}: cloned from ${url}`);
      cloned.push(path);
    } else if (res.why !== null) {
      const why = `${path}: not cloned: ${res.why}`;
      failed(
        path,
        why,
        `The project configured at ${path} couldn't be cloned from ${url}: ${res.why}. It takes no work on this machine until it is there; the clone is tried again in an hour.`,
      );
    }
  }
  if (JSON.stringify(tries) !== JSON.stringify(before) || unread) keepTries(tries, env, out);
  return cloned;
}

/** The first start of a cloned checkout's dispatcher, by this release's launcher (TOOL's); why it failed, or null. */
function startCloned(
  path: string,
  { env, run, tool }: { env: NodeJS.ProcessEnv; run: Run; tool: string },
): string | null {
  const r = run(risaBin(tool), ["dispatch", "--restart"], { cwd: path, env });
  return r.status === 0
    ? null
    : `${path}: its dispatcher didn't start (exit ${r.status ?? "none"}): ${lastLine(r.out)}`.trim();
}

/**
 * Start the dispatcher of each of JOBS' checkouts that is owed its first start: one of CLONED (this sweep's),
 * or one an earlier sweep cloned and never started. Its watchdog job comes first: where that failed, the start
 * waits for it. A failure of either is reported once from MAIN; a failed start is tried again an hour on. JOBS are
 * all this machine works on, MAIN too: a start owed to any other checkout is forgotten, as is one no longer needed.
 */
export function startOwed({
  main,
  cloned,
  jobs,
  env,
  run,
  out,
  now,
  tool,
}: {
  main: string;
  cloned: string[];
  jobs: { repo: string; job: "ok" | "installed" | "failed"; line: string }[];
  env: NodeJS.ProcessEnv;
  run: Run;
  out: (line: string) => void;
  now: number;
  tool: string;
}): void {
  // One that can't be read was said by cloneMissing: this sweep's own clones are started all the same.
  const { tries: before } = readCloneTries(env);
  const tries: CloneTries = { ...before };
  const paths = new Set(jobs.map((j) => startKey(resolve(j.repo))));
  for (const key of Object.keys(tries)) if (key.endsWith(START) && !paths.has(key)) delete tries[key];
  for (const { repo, job, line } of jobs) {
    const path = resolve(repo);
    const key = startKey(path);
    const prev = tries[key];
    if (!prev && !cloned.includes(path)) continue;
    /** The start is still owed: WHY, reported unless it was already, and AT, the last try. */
    const owed = (why: string, at: number) => {
      const text = `The project cloned to ${path} isn't running yet: ${why}. It takes no work on this machine until its dispatcher runs; it is tried again by itself.`;
      const told = (prev?.told === true && prev.why === why) || report(main, env, run, text);
      tries[key] = { at, why, told };
    };
    if (!existsSync(path) || settled(path, env, out)) delete tries[key];
    // As the watchdog has it: down until a reboot or a recover, which bring it back.
    else if (leftDown(path, env)) continue;
    else if (job === "failed") owed(line.replace(/^sweep: /, ""), prev?.at ?? 0);
    else if (cloneDue(prev, now)) {
      const why = startCloned(path, { env, run, tool });
      out(`sweep: ${why ?? `${path}: started its dispatcher`}`);
      if (why === null) delete tries[key];
      else owed(why, now);
    }
  }
  if (JSON.stringify(tries) !== JSON.stringify(before)) keepTries(tries, env, out);
}
