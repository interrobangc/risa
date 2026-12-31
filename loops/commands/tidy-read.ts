// What tidy's readers share: a command run for its output, and a path's age.
import { spawnSync } from "node:child_process";
import { lstatSync, statSync } from "node:fs";
import { type passProbe, type SessionRecord, recordLive, recordNames } from "../sessions/door.ts";

export const run = (cmd: string, args: string[], opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
};

export const git = (cwd: string, args: string[]) => run("git", ["--no-optional-locks", "-C", cwd, ...args]);

export const lines = (s: string) => s.split("\n").filter(Boolean);

export const ageSecs = (p: string, now: number) => {
  try {
    return Math.max(0, Math.round((now - statSync(p).mtimeMs) / 1000));
  } catch {
    // fallback: a path gone or unreadable has no age, which its reader keeps
    return null;
  }
};

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Whether PATH exists, a dangling link included. */
export const lexists = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    // fallback: a path that can't be read isn't there
    return false;
  }
};

/** PATH's own modification time (a symlink's, not its target's); null when unreadable. */
export const mtimeOf = (path: string) => {
  try {
    return lstatSync(path).mtimeMs;
  } catch {
    // fallback: a path gone or unreadable has no time, which its caller says
    return null;
  }
};

/** liveState's probe: one ps per pid by default, passProbe's one ps for a pass. */
export type Probe = ReturnType<typeof passProbe>;

/** The pids of the live sessions with a record in any project here, Codex's too, whose processes tell nothing; null when a project's records couldn't be read. */
export function livePids(
  { pass, probe, unread }: { pass: Map<string, Map<string, SessionRecord>>; probe: Probe; unread: boolean },
  now: number,
): number[] | null {
  // A record that can't be read is told and left out of PASS: its session may be live.
  const missing = ([dir, records]: [string, Map<string, SessionRecord>]) => {
    try {
      return recordNames(dir).some((n) => !records.has(n));
    } catch (e) {
      // The folder was read a moment ago: whose sessions are live isn't known any more (RISA-6198).
      console.error(`tidy: the session records in ${dir} can't be read: ${messageOf(e)}`);
      return true;
    }
  };
  if (unread || [...pass].some(missing)) return null;
  return [...pass.values()]
    .flatMap((records) => [...records.values()])
    .flatMap((r) => (r.pid && !r.ended && recordLive(r, { now, probe }) ? [Number(r.pid)] : []));
}
