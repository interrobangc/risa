// machine-sweep: one watchdog per machine keeps every working project's job (RISA-4350).
// The leader's watchdog tick (the first `work: true` repo in the machine config whose
// installed job runs this release) calls `sweepIfLeader` once its own decision is acted
// on: each other `work: true` repo whose watchdog job files aren't all there, or whose
// launcher is gone (autostart.ts launcherGone, as otherRelease reads it), gets its
// pin-following job installed through this release's `bin/risa autostart install --main
// <repo>`, run in that repo (its launcher then follows the repo's own pin). Files and the
// injected `run` only: no launchctl or systemctl by name (the autostart host's forms do).
//
// A known race, accepted (the PRD's "no lock"): repos pinned to different releases each
// see their own leader (the first working repo on *their* release), so two watchdogs may
// sweep one machine. A sweep installs only a missing or gone job, so the two only both
// install when their ticks overlap, and a second install rewrites the same job.
//
// Before the jobs, a configured project with no checkout is cloned (sweep-clone.ts, RISA-4170); the
// sweep then installs its job as any other's, and its dispatcher gets its first start, owed until it is made.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { configIn, loadConfig, sharedNames } from "../config/config.ts";
import { autostartHost } from "../config/host.ts";
import { loadMachineConfig, type Machine } from "../config/machine.ts";
import { HERE } from "./dispatcher-service.ts";
import { launcherGone, risaBin, runsRelease } from "../fleet/door.ts";
import { cloneMissing, startOwed } from "./sweep-clone.ts";

export type SweepLine = { repo: string; job: "ok" | "installed" | "failed"; line: string };
export type Run = (
  cmd: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv },
) => { status: number | null; out: string };

const defaultRun: Run = (cmd, args, opts) => {
  const r = spawnSync(cmd, args, { ...opts, encoding: "utf8", timeout: 120_000 });
  return {
    status: r.status,
    out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? r.error.message : ""}`.trim(),
  };
};

type Job = { kind: "launchd" | "systemd"; file: string; text: string | null; missing: string[] };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * REPO's watchdog job on this host: its first file's path and text (null when missing)
 * and every file of it that is missing (systemd's .service and .timer). Throws when REPO
 * has no config, two (configIn's ConfigError), an unreadable one, an unknown host or a
 * job file that can't be read for a reason other than its absence.
 */
function jobOfRepo(repo: string, env: NodeJS.ProcessEnv): Job {
  const path = configIn(repo);
  if (!path) throw new Error(`no project config in ${repo}`);
  const label = sharedNames(loadConfig({ path, env }).config).launchdLabel;
  const host = autostartHost(env);
  const files = host.filesOf(label);
  const missing = files.filter((f) => !existsSync(f));
  const text = missing.includes(files[0]) ? null : readFileSync(files[0], "utf8");
  return { kind: host.kind, file: files[0], text, missing };
}

const working = (machine: Machine | null) => (machine?.repos ?? []).filter((r) => r.work === true);

/**
 * Whether MAIN's watchdog leads the machine: it is the first `work: true` repo of
 * MACHINE whose installed job runs this release (TOOL's). Reads the job files; a repo
 * whose job can't be read isn't the leader, and says why on OUT.
 */
export function leads(
  main: string,
  machine: Machine | null,
  {
    env = process.env,
    tool = HERE,
    out = (l: string) => console.error(l),
  }: { env?: NodeJS.ProcessEnv; tool?: string; out?: (line: string) => void } = {},
): boolean {
  for (const r of working(machine)) {
    let j: Job;
    try {
      j = jobOfRepo(r.path, env);
    } catch (e) {
      out(`sweep: ${r.path}: can't read its watchdog job, so it can't lead (${message(e)})`);
      continue;
    }
    if (j.text !== null && runsRelease(j.kind, j.text, tool, env.HOME || homedir()))
      return resolve(r.path) === resolve(main);
  }
  return false;
}

/**
 * For each `work: true` repo but MAIN: ok when its job files are all there and its
 * launcher isn't gone, else install it with RUN. One result per repo; an install or a
 * failure is one line on OUT (an ok repo is quiet). First, one with a URL and no folder is
 * cloned (CLONE: a test's), and once its job is in, its dispatcher is started. Never throws.
 */
export function sweep({
  main,
  env = process.env,
  run = defaultRun,
  out = () => {},
  machine,
  tool = HERE,
  now = Date.now(),
  clone,
}: {
  main: string;
  env?: NodeJS.ProcessEnv;
  run?: Run;
  out?: (line: string) => void;
  machine?: Machine | null;
  tool?: string;
  now?: number;
  clone?: Parameters<typeof cloneMissing>[0]["clone"];
}): SweepLine[] {
  let repos: Machine["repos"];
  try {
    repos = working(machine === undefined ? loadMachineConfig({ env }) : machine);
  } catch (e) {
    const line = `sweep: can't read the machine config (${message(e)})`;
    out(line);
    return [{ repo: main, job: "failed", line }];
  }
  let cloned: string[] = [];
  try {
    cloned = cloneMissing({ main, repos, env, run, out, now, ...(clone ? { clone } : {}) });
  } catch (e) {
    out(`sweep: no project cloned this tick (${message(e)})`);
  }
  const results: SweepLine[] = [];
  for (const r of repos) {
    if (resolve(r.path) === resolve(main)) continue;
    const res = one(r.path, env, run, tool);
    if (res.job !== "ok") out(res.line);
    results.push(res);
  }
  try {
    // MAIN too, whose own job runs this: a clone listed first leads from the next tick on.
    const own: SweepLine = { repo: main, job: "ok", line: "" };
    startOwed({ main, cloned, jobs: [own, ...results], env, run, out, now, tool });
  } catch (e) {
    out(`sweep: no cloned project started this tick (${message(e)})`);
  }
  return results;
}

/**
 * The watchdog's step: the machine config read, then `sweep` when MAIN `leads`. Null
 * when MAIN doesn't lead (nothing run); every failure is a line on OUT. Never throws.
 */
export function sweepIfLeader({
  main,
  env = process.env,
  run = defaultRun,
  out = () => {},
  tool = HERE,
}: {
  main: string;
  env?: NodeJS.ProcessEnv;
  run?: Run;
  out?: (line: string) => void;
  tool?: string;
}): SweepLine[] | null {
  let machine: Machine | null;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    out(`sweep: nothing swept this tick: can't read the machine config (${message(e)})`);
    return null;
  }
  if (!leads(main, machine, { env, tool, out })) return null;
  return sweep({ main, env, run, out, machine, tool });
}

function one(repo: string, env: NodeJS.ProcessEnv, run: Run, tool: string): SweepLine {
  const fail = (why: string): SweepLine => ({ repo, job: "failed", line: `sweep: ${repo}: ${why}` });
  try {
    const j = jobOfRepo(repo, env);
    const gone = j.text !== null && launcherGone(j.kind, j.text);
    if (!j.missing.length && !gone)
      return { repo, job: "ok", line: `sweep: ${repo}: the watchdog job is installed` };
    const r = run(risaBin(tool), ["autostart", "install", "--main", repo], { cwd: repo, env });
    if (r.status !== 0)
      return fail(
        `installing the watchdog job failed (exit ${r.status ?? "none"}): ${r.out.split("\n").pop() ?? ""}`.trim(),
      );
    const why = gone ? "its launcher was gone" : `${j.missing.join(", ")} missing`;
    return { repo, job: "installed", line: `sweep: ${repo}: installed the watchdog job (${why})` };
  } catch (e) {
    return fail(message(e));
  }
}
