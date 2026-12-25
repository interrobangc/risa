// The machine sweep's clone (RISA-4170): a project the machine config lists with `work: true`, that the
// user's URL file gives a git URL (fleet's cloneUrls) and that has no folder at its path, is cloned by
// the leader's watchdog (machine-sweep.ts), so adding a machine to a project is one config entry and one
// URL. The sweep then installs its watchdog job as for any checkout without one, and its dispatcher gets
// its first start (`dispatch --restart`: through the service where that is installed, else detached).
//
// A clone that fails is reported once, through the watchdog's asks as the incident's report is, and
// tried again no sooner than an hour on (fleet's cloneDue; the tries are a file on the machine). A
// machine with no checkout at all isn't covered: the sweep runs from one.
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
import { pathsOf as watchdogPaths } from "./watchdog-facts.ts";
import { CAP_SESSION } from "./watchdog-rules.ts";

export type Run = (
  cmd: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv },
) => { status: number | null; out: string };

const ASK = join(dirname(fileURLToPath(import.meta.url)), "..", "commands", "ask-front.ts");
/** The tries' key for the URL file itself, when it can't be read. */
const URLS_KEY = "(the URL file)";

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
  if (JSON.stringify(tries) !== JSON.stringify(before) || unread) {
    try {
      writeCloneTries(tries, env);
    } catch (e) {
      // Said, never thrown: the clones made above are still handed back for their first start.
      out(
        `sweep: the record of failed clones couldn't be kept (${e instanceof Error ? e.message : String(e)})`,
      );
    }
  }
  return cloned;
}

/** The first start of a cloned checkout's dispatcher, by this release's launcher (TOOL's); its line. */
export function startCloned(
  path: string,
  { env, run, tool }: { env: NodeJS.ProcessEnv; run: Run; tool: string },
) {
  const r = run(risaBin(tool), ["dispatch", "--restart"], { cwd: path, env });
  return r.status === 0
    ? `sweep: ${path}: started its dispatcher`
    : `sweep: ${path}: its dispatcher didn't start (exit ${r.status ?? "none"}): ${lastLine(r.out)}`.trim();
}
