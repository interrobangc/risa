// A project's install steps (RISA-1801): each machine repo whose config names
// `hooks.install` runs it at the end of every `risa install` without `--no-link`
// (install.mjs), in the repo's main checkout (the machine config's repo path), with an
// env holding none of the caller's `RISA_*` or `CLAUDE*` keys and RISA_INSTALL_VERSION
// set. Pure cores (installSteps, hookEnv) and one runner with the spawn injected
// (runInstallSteps); a failed step never fails the install: its line says so.
//
//   installSteps({ repos, configs, machine, home }) → { where, cwd, command } | { where, skipped }
//   hookEnv(env, extra)               → env without RISA_* / CLAUDE*, plus EXTRA
//   runInstallSteps(steps, opts)      → `hook=<where> ok|failed (exit n|timeout)|skipped (<why>)`
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { basename } from "node:path";

type Env = Record<string, string | undefined>;

/** A repo's config as install read it: its values, or why it didn't load. */
export type LoadedConfig = { config: Record<string, any> } | { error: string };

/** One step to run, or one repo skipped. */
export type InstallStep =
  { where: string; cwd: string; command: string } | { where: string; skipped: string };

/** What a step's run returned (spawnSync's shape; a timeout is error.code ETIMEDOUT). */
export type StepResult = {
  status: number | null;
  signal?: NodeJS.Signals | null;
  error?: (Error & { code?: string }) | undefined;
  /** The tail of what the step printed (stdout and stderr as they came), when kept. */
  output?: string;
};

export type StepSpawn = (
  cmd: string,
  args: string[],
  opts: { cwd: string; env: Env; timeout: number; graceMs?: number },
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
  machine,
  home = homedir(),
}: {
  repos: string[];
  configs: Record<string, LoadedConfig | null | undefined>;
  machine?: { install?: string[] } | null;
  home?: string;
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
  // The machine's own steps (machine.json `install`) follow the projects', from home.
  for (const command of machine?.install ?? []) steps.push({ where: "machine", cwd: home, command });
  return steps;
}

/** ENV without any `RISA_*` or `CLAUDE*` key, plus EXTRA. Pure. */
export function hookEnv(env: Env, extra: Env = {}): Env {
  const out: Env = {};
  for (const [k, v] of Object.entries(env)) if (!k.startsWith("RISA_") && !k.startsWith("CLAUDE")) out[k] = v;
  return { ...out, ...extra };
}

/** How long a timed-out step's process group has after SIGTERM before SIGKILL. */
export const STEP_GRACE_MS = 5_000;

/** How much of a step's output (its last characters) the supervisor keeps for its result. */
export const STEP_OUTPUT_TAIL = 20_000;

// The supervisor the default spawn runs (node -e): it starts the step detached (its own
// process group), and past the timeout SIGTERMs the whole group, then SIGKILLs it after
// the grace, so a compound step's children never outlive a `failed (timeout)`. The
// detached group is outside the terminal's foreground group, so a SIGINT, SIGTERM or
// SIGHUP to the supervisor (Ctrl-C on risa install) is forwarded to the group, SIGKILL
// after the grace, and the supervisor then ends on that signal. The step's stdout and
// stderr stream to the supervisor's stderr as they come and their tail (the last TAIL
// characters) is kept (RISA-3376); it writes {status, signal, timedOut, output} to its stdout.
// A step's exit waits up to a moment for its pipes to drain, never for a child that
// still holds them open.
export const STEP_SUPERVISOR = `
const { spawn } = require("node:child_process");
const [ms, grace, tail, cmd, ...args] = process.argv.slice(1);
const c = spawn(cmd, args, { detached: true, stdio: ["ignore", "pipe", "pipe"] });
let output = "";
let open = 2;
let drained = () => {};
for (const from of [c.stdout, c.stderr]) {
  from.setEncoding("utf8");
  from.on("data", (s) => { process.stderr.write(s); output = (output + s).slice(-Number(tail)); });
  from.on("close", () => { if (--open === 0) drained(); });
}
const send = (r) => { process.stdout.write(JSON.stringify({ ...r, output })); process.exit(0); };
const kill = (s) => { try { process.kill(-c.pid, s); return true; } catch { return false; } };
let stopping = false;
const stop = (first, done) => {
  stopping = true;
  kill(first);
  const hard = Date.now() + Number(grace);
  const poll = setInterval(() => {
    if (!kill(0)) { clearInterval(poll); done(); }
    else if (Date.now() >= hard) { kill("SIGKILL"); clearInterval(poll); setTimeout(done, 100); }
  }, 50);
};
c.on("error", (e) => send({ status: null, signal: null, error: e.message }));
c.on("exit", (status, signal) => {
  if (stopping) return;
  const r = { status, signal, timedOut: false };
  if (open === 0) return send(r);
  drained = () => send(r);
  setTimeout(() => send(r), 250);
});
const timer = setTimeout(() => stop("SIGTERM", () => send({ status: null, signal: null, timedOut: true })), Number(ms));
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => {
  if (stopping) return;
  clearTimeout(timer);
  stop(sig, () => { process.removeAllListeners(sig); process.kill(process.pid, sig); });
});
`;

/**
 * The default spawn: CMD ARGS run under the supervisor, in their own process group,
 * the whole group stopped past TIMEOUT (SIGTERM, then SIGKILL after GRACEMS). The
 * step's output streams to stderr, stdout keeps install's lines, and its tail comes back as
 * `output` (STEP_OUTPUT_TAIL). Upgrade's postUpgrade runs
 * under it too (upgrade.ts).
 */
export const stepSpawn: StepSpawn = (cmd, args, { cwd, env, timeout, graceMs = STEP_GRACE_MS }) => {
  const r = spawnSync(
    process.execPath,
    ["-e", STEP_SUPERVISOR, String(timeout), String(graceMs), String(STEP_OUTPUT_TAIL), cmd, ...args],
    {
      cwd,
      env: env as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", 2],
      encoding: "utf8",
    },
  );
  if (r.error) return { status: null, error: r.error };
  let out: {
    status: number | null;
    signal: NodeJS.Signals | null;
    timedOut?: boolean;
    error?: string;
    output?: string;
  };
  try {
    out = JSON.parse(r.stdout || "");
  } catch {
    return { status: null, error: new Error(`the step's supervisor ended (exit ${r.status ?? r.signal})`) };
  }
  const output = out.output ?? "";
  if (out.timedOut)
    return { status: null, error: Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }), output };
  if (out.error) return { status: null, error: new Error(out.error), output };
  return { status: out.status, signal: out.signal, output };
};

/**
 * Run STEPS in order, each `bash -c <command>` in its cwd with ENV (hookEnv's), each
 * stopped past TIMEOUTMS with its whole process group (SIGKILL after GRACEMS); SPAWN
 * injected for tests. One line per step; never throws.
 */
export function runInstallSteps(
  steps: InstallStep[],
  {
    env,
    timeoutMs = STEP_TIMEOUT_MS,
    graceMs = STEP_GRACE_MS,
    spawn = stepSpawn,
  }: { env: Env; timeoutMs?: number; graceMs?: number; spawn?: StepSpawn },
): string[] {
  const lines: string[] = [];
  for (const step of steps) {
    if ("skipped" in step) {
      lines.push(`hook=${step.where} skipped (${step.skipped})`);
      continue;
    }
    let r: StepResult;
    try {
      r = spawn("bash", ["-c", step.command], { cwd: step.cwd, env, timeout: timeoutMs, graceMs });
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
