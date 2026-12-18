// machine-sweep: one watchdog per machine keeps every working project's job (RISA-4350).
// The leader's watchdog tick (the first `work: true` repo in the machine config whose
// installed job runs this release) calls `sweep`: each other `work: true` repo whose
// watchdog job file is missing, or whose launcher is gone, gets its pin-following job
// installed through this release's `bin/risa autostart install --main <repo>`, run in
// that repo (its launcher then follows the repo's own pin). Files and the injected `run`
// only: no launchctl or systemctl by name (the autostart host's forms do that).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CONFIG_DIR, CONFIG_FILE, CONFIG_NAME, loadConfig, sharedNames } from "../config/config.ts";
import { autostartHost } from "../config/host.ts";
import { loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { HERE, jobOf, risaBin, runsRelease } from "./autostart.ts";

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

type Job = { kind: "launchd" | "systemd"; file: string; text: string | null };

/** REPO's watchdog job on this host: its file's path and text (null when missing). Throws when REPO has no readable config or the host is unknown. */
function jobOfRepo(repo: string, env: NodeJS.ProcessEnv): Job {
  const path = [join(repo, CONFIG_DIR, CONFIG_FILE), join(repo, CONFIG_NAME)].find((f) => existsSync(f));
  if (!path) throw new Error(`no project config in ${repo}`);
  const label = sharedNames(loadConfig({ path, env }).config).launchdLabel;
  const host = autostartHost(env);
  const file = host.filesOf(label)[0];
  let text: string | null = null;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    // fallback: none installed
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return { kind: host.kind, file, text };
}

const working = (machine: Machine | null) => (machine?.repos ?? []).filter((r) => r.work === true);

/**
 * Whether MAIN's watchdog leads the machine: it is the first `work: true` repo of
 * MACHINE whose installed job runs this release (TOOL's). Reads the job files.
 */
export function leads(
  main: string,
  machine: Machine | null,
  { env = process.env, tool = HERE }: { env?: NodeJS.ProcessEnv; tool?: string } = {},
): boolean {
  for (const r of working(machine)) {
    try {
      const j = jobOfRepo(r.path, env);
      if (j.text !== null && runsRelease(j.kind, j.text, tool, env.HOME || homedir()))
        return resolve(r.path) === resolve(main);
    } catch {
      // fallback: a repo whose job can't be read isn't the leader
    }
  }
  return false;
}

/**
 * For each `work: true` repo but MAIN: ok when its job file exists and its launcher is
 * there, else install it with RUN. One result per repo; never throws.
 */
export function sweep({
  main,
  env = process.env,
  run = defaultRun,
  out = () => {},
  machine,
  tool = HERE,
}: {
  main: string;
  env?: NodeJS.ProcessEnv;
  run?: Run;
  out?: (line: string) => void;
  machine?: Machine | null;
  tool?: string;
}): SweepLine[] {
  const results: SweepLine[] = [];
  let repos: Machine["repos"];
  try {
    repos = working(machine === undefined ? loadMachineConfig({ env }) : machine);
  } catch (e) {
    const line = `sweep: can't read the machine config (${e instanceof Error ? e.message : String(e)})`;
    out(line);
    return [{ repo: main, job: "failed", line }];
  }
  for (const r of repos) {
    if (resolve(r.path) === resolve(main)) continue;
    const res = one(r.path, env, run, tool);
    out(res.line);
    results.push(res);
  }
  return results;
}

function one(repo: string, env: NodeJS.ProcessEnv, run: Run, tool: string): SweepLine {
  const fail = (why: string): SweepLine => ({ repo, job: "failed", line: `sweep: ${repo}: ${why}` });
  try {
    const j = jobOfRepo(repo, env);
    const entry = j.text === null ? null : jobOf(j.kind, j.text)?.entry;
    if (j.text !== null && !(entry && !existsSync(entry)))
      return { repo, job: "ok", line: `sweep: ${repo}: the watchdog job is installed` };
    const r = run(risaBin(tool), ["autostart", "install", "--main", repo], { cwd: repo, env });
    if (r.status !== 0)
      return fail(
        `installing the watchdog job failed (exit ${r.status ?? "none"}): ${r.out.split("\n").pop() ?? ""}`.trim(),
      );
    return {
      repo,
      job: "installed",
      line: `sweep: ${repo}: installed the watchdog job (${j.text === null ? "none was there" : "its launcher was gone"})`,
    };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}
