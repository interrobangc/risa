// A command run to its end with a limit, in a process group of its own that goes with it: through
// run-group.ts, so nothing it started outlives a timeout.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { OVERFLOW, PGID_LINE, TIMED_OUT, groupAlive, killGroupNow } from "./run-group.ts";

/** The wrapper each command runs under: its own process group, its limit kept. */
const RUN_GROUP = fileURLToPath(new URL("./run-group.ts", import.meta.url));
/** How long past a command's limit the wrapper itself may take before it is killed too. */
export const RUN_GROUP_GRACE_MS = 10_000;
/** The most a command may print on stdout or on stderr (spawnSync's old default buffer). */
export const RUN_OUTPUT_CAP = 1024 * 1024;

/** Kills group PGID and waits (at most 2 s) until none of it is left. */
const killGroupSync = (pgid: number) => {
  killGroupNow(pgid);
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (const until = Date.now() + 2000; groupAlive(pgid) && Date.now() < until;) Atomics.wait(nap, 0, 0, 10);
};

/**
 * CMD ARGS, bounded (RISA-1094): one past its limit (opts.timeout) is killed
 * (SIGKILL, so one that ignores TERM goes too) and reads as failed, code null, its err the
 * limit; a caller's failure path handles it as any other failure, never as empty output.
 * It runs under run-group.ts (RISA-1098), in a process group of its own, so the kill takes
 * the shells and installs under it too, and they are gone before this returns; one that ends
 * in time comes back as before, its output and exit code (or signal) its own. Output past
 * RUN_OUTPUT_CAP on either stream is killed the same way and reads as failed, never as
 * complete. A wrapper that died without ending the group (killed from outside, or past the
 * grace) has the group killed here, by the pgid its first stderr line names.
 */
export const boundedRun = (cmd: string, args: string[], opts: Record<string, any> & { timeout: number }) => {
  const { timeout } = opts;
  const r = spawnSync(process.execPath, [RUN_GROUP, String(timeout), String(RUN_OUTPUT_CAP), cmd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    killSignal: "SIGKILL",
    // Room past the cap for the wrapper's own lines: the wrapper's cap is always reached first.
    maxBuffer: RUN_OUTPUT_CAP + 64 * 1024,
    ...opts,
    timeout: timeout + RUN_GROUP_GRACE_MS,
  });
  const out = String(r.stdout ?? "").trim();
  const raw = String(r.stderr ?? "");
  const pgid = Number(PGID_LINE.exec(raw)?.[1] ?? 0);
  const err = raw.replace(PGID_LINE, "").trim();
  // The wrapper didn't end on its own terms: whatever is left of the group goes now.
  if (pgid && r.status === null) killGroupSync(pgid);
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ETIMEDOUT" || (r.status === 124 && err.endsWith(TIMED_OUT)))
    return { ok: false, code: null, out, err: `timed out after ${timeout / 1000}s (killed)`, timedOut: true };
  if (code === "ENOBUFS" || (r.status === 125 && err.endsWith(OVERFLOW)))
    return {
      ok: false,
      code: null,
      out,
      err: `output passed ${RUN_OUTPUT_CAP / 1024 / 1024} MiB (killed)`,
      timedOut: false,
    };
  if (r.error) return { ok: false, code: null, out, err: `${r.error.message} (killed)`, timedOut: false };
  return { ok: r.status === 0, code: r.status, out, err, timedOut: false };
};
