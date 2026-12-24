// Whether the process a file names by its pid is still the one that wrote it: a lock's holder
// (lock.ts, RISA-5185) and a foreground wait's mark (sessions/heard.ts, RISA-5210) are their
// writer's only while it runs, and a pid alone doesn't say so: a later process can have the number.
//
//   - signal 0 is asked first: a pid that isn't there wrote nothing that stands, and no `ps` runs;
//   - the writer is at least as old as its file, the file's age on the filesystem's clock (a probe's
//     mtime, RISA-1210) and the process's from `ps`: a younger process took the number since;
//   - a process that is there and that `ps` can't read is `unknown`, with the cause: the caller says
//     what an unread writer keeps.
import { rmSync, statSync, writeFileSync } from "node:fs";
import { processLive } from "./live.ts";
import { type ProcessState, processProbe } from "./processes.ts";

/** ps gives a process's age in whole seconds: one this much younger than its file is still its writer. */
const START_SLACK_MS = 5_000;

/** How a process is read: processProbe, or a test's stand-in. */
export type Probe = (pid: number, now?: number) => ProcessState;

/** A file's writer: still `running`, `gone` (or its pid another's), or there and `unknown` to ps. */
export type WriterState = { state: "running" } | { state: "gone" } | { state: "unknown"; cause: string };

/**
 * Now on the filesystem's clock: a probe's mtime, written beside `path`; the
 * system clock when it can't be written (RISA-1210).
 */
export function fsNow(path: string): number {
  const probe = `${path}.clock.${process.pid}`; // beside path, never in it
  try {
    writeFileSync(probe, "");
    return statSync(probe).mtimeMs;
  } catch {
    // fallback: nowhere to write a probe: the system's clock
    return Date.now();
  } finally {
    rmSync(probe, { force: true });
  }
}

/** The seams of a writer's read: PROBE reads a process, LIVE asks signal 0, and the clock's probe goes beside CLOCKAT. */
export type WriterOpts = { probe?: Probe; live?: (pid: number) => boolean; clockAt?: string };

/**
 * The state of FILE's writer, the process PID it names. A file that is gone has no writer.
 */
export function writerOf(file: string, pid: number, opts: WriterOpts = {}): WriterState {
  const { probe = processProbe, live = processLive, clockAt = file } = opts;
  if (!Number.isInteger(pid) || pid <= 0 || !live(pid)) return { state: "gone" };
  const now = Date.now();
  const read = probe(pid, now);
  if (read.state !== "running") return read;
  let written: number;
  try {
    written = statSync(file).mtimeMs;
  } catch {
    // fallback: the file went meanwhile: nothing of its writer's stands
    return { state: "gone" };
  }
  const fileAge = fsNow(clockAt) - written;
  return fileAge <= now - read.proc.startedMs + START_SLACK_MS ? { state: "running" } : { state: "gone" };
}
