// What the landing's phases share to run other programs: git, and a child's exit and output as a
// shell reads them.
import { spawn, spawnSync } from "node:child_process";
import { constants } from "node:os";

/** S without its last newlines, as a shell's $(…) gives it. */
export const trimmed = (s: string | null) => (s ?? "").replace(/\n+$/, "");

/** A child's exit as a shell reads it: 128 + n for a signal, which is no answer of the child's own. */
export const exitOf = (r: { status: number | null; signal: NodeJS.Signals | null }) =>
  r.status ?? (r.signal ? 128 + constants.signals[r.signal] : 127);

export type GitIn = (...args: string[]) => string | null;
/** Git in DIR: null where it failed, its own words on stderr; `ignore` is for a question whose no is an answer. */
export const gitIn =
  (dir: string, stderr: "inherit" | "ignore" = "inherit"): GitIn =>
  (...args) => {
    const r = spawnSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", stderr],
      maxBuffer: 64 * 1024 * 1024,
    });
    return r.status === 0 ? trimmed(r.stdout) : null;
  };

export type LiveOptions = { cwd?: string; env?: NodeJS.ProcessEnv; stdio?: unknown };
/** A child a phase waits on: its exit, once it has ended, and how to end it. */
export type Live = { done: Promise<number>; stop(): void };

/**
 * CMD started beside the phase. TERM and INT end it, are waited for, and then end the phase with 143,
 * as land.sh's own children were ended: run_phase kills what is left of a phase after 5 seconds, and
 * a typecheck's clean-up or a run's cancel may take longer. EACH hears its output, where it is piped,
 * and what a stopped child leaves running is waited for by its `stopped`, a second signal included:
 * land.sh's own TERM may come once the child has ended (Ctrl-C reaches both, RISA-5643).
 */
export function startLive(
  cmd: string,
  args: string[],
  opts: LiveOptions = {},
  each: { out?: (text: string) => void; err?: (text: string) => void; stopped?: () => Promise<void> } = {},
): Live {
  const child = spawn(cmd, args, { stdio: ["ignore", "inherit", "inherit"], ...opts });
  let stopped = false;
  const stop = () => void child.kill("SIGTERM");
  const ended = () => {
    stopped = true;
    stop();
  };
  process.on("SIGTERM", ended).on("SIGINT", ended);
  child.stdout?.setEncoding("utf8").on("data", (text: string) => each.out?.(text));
  child.stderr?.setEncoding("utf8").on("data", (text: string) => each.err?.(text));
  const done = new Promise<number>((resolve) => {
    child.on("error", () => resolve(127));
    child.on("close", (status: number | null, signal: NodeJS.Signals | null) =>
      resolve(exitOf({ status, signal })),
    );
  }).then(async (code) => {
    if (stopped) await each.stopped?.();
    process.off("SIGTERM", ended).off("SIGINT", ended);
    if (!stopped) return code;
    return process.exit(143);
  });
  return { done, stop };
}

/** CMD to its end, its output live. */
export const runLive = (cmd: string, args: string[], opts?: LiveOptions) => startLive(cmd, args, opts).done;

/** CMD to its end: its exit and all it said, both streams in order of arrival. */
export async function runHeard(cmd: string, args: string[], opts: LiveOptions = {}) {
  let out = "";
  const hear = (text: string) => void (out += text);
  const stdio: LiveOptions["stdio"] = ["ignore", "pipe", "pipe"];
  const code = await startLive(cmd, args, { ...opts, stdio }, { out: hear, err: hear }).done;
  return { code, out: trimmed(out) };
}
