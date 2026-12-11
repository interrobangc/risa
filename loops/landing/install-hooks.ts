// A project's install steps (RISA-1801): each machine repo whose config names
// `hooks.install` runs it at the end of every `risa install` without `--no-link`
// (install.mjs), in the repo's main checkout (the machine config's repo path), with an
// env holding none of the caller's `RISA_*` or `CLAUDE*` keys and RISA_INSTALL_VERSION
// set. Pure cores (installSteps, hookEnv) and one runner with the spawn injected
// (runInstallSteps); a failed step never fails the install: its line says so.
//
//   installSteps({ repos, configs })  → { where, cwd, command } | { where, skipped }
//   hookEnv(env, extra)               → env without RISA_* / CLAUDE*, plus EXTRA
//   runInstallSteps(steps, opts)      → `hook=<where> ok|failed (exit n|timeout)|skipped (<why>)`
import { spawnSync } from "node:child_process";
import { basename } from "node:path";

type Env = Record<string, string | undefined>;

/** A repo's config as install read it: its values, or why it didn't load. */
export type LoadedConfig = { config: Record<string, any> } | { error: string };

/** One step to run, or one repo skipped. */
export type InstallStep =
  { where: string; cwd: string; command: string } | { where: string; skipped: string };

/** What a step's run returned (spawnSync's shape). */
export type StepResult = {
  status: number | null;
  signal?: NodeJS.Signals | null;
  error?: (Error & { code?: string }) | undefined;
};

export type StepSpawn = (
  cmd: string,
  args: string[],
  opts: { cwd: string; env: Env; timeout: number },
) => StepResult;

/** A step's default timeout: ten minutes. */
export const STEP_TIMEOUT_MS = 600_000;

/**
 * The install steps for REPOS (the machine config's repo paths, each its main
 * checkout), in their order, once each: a repo whose CONFIGS entry names
 * `hooks.install` runs it there; one whose config didn't load is skipped with its
 * reason; one with no config (no entry) or no hook has no step. Pure.
 */
export function installSteps({
  repos,
  configs,
}: {
  repos: string[];
  configs: Record<string, LoadedConfig | null | undefined>;
}): InstallStep[] {
  const steps: InstallStep[] = [];
  const seen = new Set<string>();
  for (const repo of repos) {
    if (seen.has(repo)) continue;
    seen.add(repo);
    const loaded = configs[repo];
    if (!loaded) continue;
    if ("error" in loaded) {
      steps.push({ where: repo, skipped: loaded.error });
      continue;
    }
    const command = loaded.config?.hooks?.install;
    if (typeof command !== "string" || !command.trim()) continue;
    const name = loaded.config?.name;
    steps.push({ where: typeof name === "string" && name ? name : basename(repo), cwd: repo, command });
  }
  return steps;
}

/** ENV without any `RISA_*` or `CLAUDE*` key, plus EXTRA. Pure. */
export function hookEnv(env: Env, extra: Env = {}): Env {
  const out: Env = {};
  for (const [k, v] of Object.entries(env)) if (!k.startsWith("RISA_") && !k.startsWith("CLAUDE")) out[k] = v;
  return { ...out, ...extra };
}

/** The default spawn: the step's output goes to stderr, stdout keeps install's lines. */
const defaultSpawn: StepSpawn = (cmd, args, { cwd, env, timeout }) =>
  spawnSync(cmd, args, { cwd, env: env as NodeJS.ProcessEnv, timeout, stdio: ["ignore", 2, 2] });

/**
 * Run STEPS in order, each `bash -c <command>` in its cwd with ENV (hookEnv's), each
 * stopped past TIMEOUTMS; SPAWN injected for tests. One line per step; never throws.
 */
export function runInstallSteps(
  steps: InstallStep[],
  {
    env,
    timeoutMs = STEP_TIMEOUT_MS,
    spawn = defaultSpawn,
  }: { env: Env; timeoutMs?: number; spawn?: StepSpawn },
): string[] {
  const lines: string[] = [];
  for (const step of steps) {
    if ("skipped" in step) {
      lines.push(`hook=${step.where} skipped (${step.skipped})`);
      continue;
    }
    let r: StepResult;
    try {
      r = spawn("bash", ["-c", step.command], { cwd: step.cwd, env, timeout: timeoutMs });
    } catch (e) {
      r = { status: null, error: e as Error };
    }
    if (r.error?.code === "ETIMEDOUT") lines.push(`hook=${step.where} failed (timeout)`);
    else if (r.error) lines.push(`hook=${step.where} failed (${r.error.message})`);
    else if (r.status === 0) lines.push(`hook=${step.where} ok`);
    else lines.push(`hook=${step.where} failed (exit ${r.status ?? r.signal ?? "on a signal"})`);
  }
  return lines;
}

/** The `warning=` line for LINES' failed steps, or null when none failed. Pure. */
export function failedWarning(lines: string[]): string | null {
  const failed = lines.map((l) => /^hook=(.*) failed \(/.exec(l)?.[1]).filter((w): w is string => Boolean(w));
  return failed.length ? `warning=install steps failed: ${failed.join(", ")}` : null;
}
