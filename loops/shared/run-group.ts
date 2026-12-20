// node run-group.ts MS CAP CMD [ARGS...]: dispatch.mjs's run() (RISA-1098). CMD runs in a
// process group of its own (a new session: node's `detached`); this process passes its stdout
// and stderr on, after a first stderr line naming the group (PGID_LINE), so run() can kill
// the group itself when this process dies without doing so (killed from outside).
// - It ending in time (its output closed) ends this process the same way: its exit code, or
//   its signal. A process it left running, its output elsewhere, is left alone, as before.
// - Past MS, or past CAP bytes on stdout or on stderr, the whole group is killed (SIGKILL);
//   this waits until none of it is left, ends stderr with TIMED_OUT or OVERFLOW and exits
//   124 or 125, so the caller's failure path starts with nothing of the command alive.
// - A TERM, INT or HUP sent here takes the group with it too.
// - CMD starts only once the group's line is out (RISA-1104): a gate shell (GATE) waits on a
//   pipe this process writes after that line, then execs CMD in its place (same pid, same
//   group). One that killed this process at once used to win the race on Linux (dash starts
//   fast), so run() never learned the group; now a wrapper that dies first runs nothing.
// A descendant that moved itself to another group or session is out of reach.
import { spawn } from "node:child_process";
import { writeSync } from "node:fs";
import { constants } from "node:os";
import { isMain } from "./is-main.mjs";

/** The line a timeout ends stderr with; run() reads it (with exit 124) as timed out. */
export const TIMED_OUT = "run-group: timed out, process group killed";
/** The line an output past the cap ends stderr with; run() reads it (with exit 125). */
export const OVERFLOW = "run-group: output past its cap, process group killed";
/** The first stderr line: the command's group, for run() to kill if this dies first. */
export const PGID_LINE = /^run-group: pgid (\d+)\n/;
/**
 * The gate CMD runs behind: it reads a go line on fd 3 (EOF, the wrapper gone, runs nothing),
 * closes it, and execs CMD ARGS; a CMD not found reads as spawn's ENOENT did, exit 127.
 */
export const GATE =
  'read -r _ <&3 || exit 1; exec 3<&-; command -v "$1" >/dev/null 2>&1 || ' +
  '{ echo "$1: spawn $1 ENOENT" >&2; exit 127; }; exec "$@"';
/** The longest the wait for a killed group to be gone may take. */
const GONE_WAIT_MS = 2000;

/** Whether any process of group PGID is left. */
export const groupAlive = (pgid: number) => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Sends group PGID a SIGKILL, if any of it is left. */
export const killGroupNow = (pgid: number) => {
  try {
    process.kill(-pgid, "SIGKILL");
  } catch {
    /* already gone */
  }
};

/** Sends group PGID SIGNAL, if any of it is left. */
export const signalGroup = (pgid: number, signal: NodeJS.Signals) => {
  try {
    process.kill(-pgid, signal);
  } catch {
    // fallback: the group is gone already
  }
};

/** Ends the groups PGIDS: TERM, then KILL for any left after GRACE_MS. Resolves once they are gone (or the wait's cap is reached). */
export async function endGroups(pgids: number[], graceMs: number): Promise<void> {
  for (const pgid of pgids) signalGroup(pgid, "SIGTERM");
  const gone = async (ms: number) => {
    const until = Date.now() + ms;
    while (pgids.some(groupAlive) && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  };
  await gone(graceMs);
  for (const pgid of pgids) killGroupNow(pgid);
  await gone(GONE_WAIT_MS);
}

/** Kills group PGID, then calls DONE once it is gone (or the wait's cap is reached). */
const killGroup = (pgid: number, done: () => void) => {
  killGroupNow(pgid);
  const until = Date.now() + GONE_WAIT_MS;
  const poll = () => (!groupAlive(pgid) || Date.now() > until ? done() : setTimeout(poll, 10));
  poll();
};

/** Writes all of BUF to FD, synchronously (a full pipe is waited on). */
const writeAll = (fd: number, buf: Uint8Array) => {
  let off = 0;
  while (off < buf.length)
    try {
      off += writeSync(fd, buf, off);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EAGAIN") return;
    }
};

// Run as a script (its path may come through a link), never when imported for its names.
if (isMain(import.meta.url)) {
  const [ms, cap, cmd = "", ...args] = process.argv.slice(2);
  const child = spawn("/bin/sh", ["-c", GATE, "run-group", cmd, ...args], {
    stdio: ["ignore", "pipe", "pipe", "pipe"],
    detached: true,
  });
  /** Lets the gate exec CMD: only once run() can find its group. */
  const gate: { on(event: "error", fn: () => void): void; end(data: string): void } = child.stdio[3];
  gate.on("error", () => {}); // the gate gone already (killed): nothing left to release
  const release = () => gate.end("go\n");
  // RISA_RUN_GROUP_REPORT_DELAY_MS (tests only) holds the report back, widening the race.
  const delay = Number(process.env.RISA_RUN_GROUP_REPORT_DELAY_MS) || 0;
  const report = () => {
    if (ending) return;
    writeSync(2, `run-group: pgid ${child.pid}\n`);
    release();
  };
  if (child.pid) setTimeout(report, delay);
  let ending = false;
  const end = (fn: () => void) => {
    if (ending) return;
    ending = true;
    clearTimeout(timer);
    fn();
  };
  /** Kills the group, then ends stderr with LINE and exits CODE. */
  const killed = (line: string, code: number) =>
    end(() => {
      const exit = () => {
        writeSync(2, `\n${line}\n`);
        process.exit(code);
      };
      if (child.pid) killGroup(child.pid, exit);
      else exit();
    });
  const timer = setTimeout(() => killed(TIMED_OUT, 124), Number(ms));
  // Each stream passed on up to the cap; past it the command goes, so run() never overflows.
  for (const [stream, fd] of [
    [child.stdout, 1],
    [child.stderr, 2],
  ] as const) {
    let seen = 0;
    stream.on("data", (chunk: Uint8Array) => {
      if (ending) return;
      const room = Number(cap) - seen;
      seen += chunk.length;
      writeAll(fd, room >= chunk.length ? chunk : chunk.subarray(0, Math.max(0, room)));
      if (seen > Number(cap)) killed(OVERFLOW, 125);
    });
  }
  child.on("error", (e: Error) =>
    end(() => {
      writeSync(2, `${cmd}: ${e.message}\n`);
      process.exit(127);
    }),
  );
  // Close, not exit: all its output is passed on first.
  child.on("close", (code: number | null, signal: string | null) =>
    end(() => {
      if (signal) {
        // Die of the same signal, so the caller reads it as before; one node ignores falls through.
        for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.removeAllListeners(s);
        process.kill(process.pid, signal);
        process.exit(128 + (constants.signals[signal] ?? 0));
      }
      process.exit(code ?? 1);
    }),
  );
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(s, () =>
      end(() =>
        child.pid ? killGroup(child.pid, () => process.exit(128 + constants.signals[s])) : process.exit(1),
      ),
    );
}
