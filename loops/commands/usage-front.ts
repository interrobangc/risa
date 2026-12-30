// `risa usage`, a session's status line and its StopFailure hook: the front loops/cost/usage.mjs
// starts. It reads stdin, finds the session's pid in sessions' record, and prints; the readings and
// their words are usage's (loops/usage/PAGE.md).
//
//   node loops/cost/usage.mjs statusline     (stdin) write this session's reading; print a short line
//   node loops/cost/usage.mjs stop-failure   (stdin) on a rate_limit, mark this session stalled; on a
//                                 refused login or failed billing, its account (login-refusals.ts)
//   node loops/cost/usage.mjs [--json]       usage: the merged reading
//   node loops/cost/usage.mjs status         the line status prints
//
// The first two never fail: any error is swallowed (exit 0). Every status line loads this, so it
// imports only usage's door, sessions' record and heartbeat, and the config.
import { readFileSync } from "node:fs";
import { toolCmd } from "../config/config.ts";
import { readRecord, sessionPidFor } from "../sessions/door.ts";
import {
  limitsReport,
  readUsage,
  runStatusLine,
  runStopFailure,
  staleMsOf,
  statusLine,
  usageDirOf,
} from "../usage/door.ts";
import type { PidOf } from "../usage/door.ts";

/**
 * How ENV's hook finds a session's pid: RISA_SESSION_PID's when set; else, for a headless session
 * (its record read by name, as the context hook reads it), sessionPidFor's, false for an input that
 * rule doesn't take for the record's (a copy, the daemon's other session); else null (unknown).
 */
export const pidIn =
  (env: NodeJS.ProcessEnv): PidOf =>
  (session, raw) => {
    const n = Number(env.RISA_SESSION_PID);
    if (env.RISA_SESSION_PID) return Number.isInteger(n) && n > 0 ? n : null;
    const record: (NonNullable<ReturnType<typeof readRecord>> & { headless?: boolean | string }) | null =
      env.RISA_SESSIONS_DIR ? readRecord(env.RISA_SESSIONS_DIR, session) : null;
    if (record?.headless !== true && record?.headless !== "true") return null;
    return sessionPidFor(env, record, raw) ?? false;
  };

const readStdin = () => {
  try {
    return readFileSync(0, "utf8");
  } catch {
    // fallback: a hook with no input reads as an empty one
    return "";
  }
};

/** The command line: the hooks', status's and `usage`'s. */
export function main(args: string[]): void {
  const [cmd = "", ...rest] = args;
  const now = Date.now();
  if (cmd === "statusline" || cmd === "stop-failure") {
    // A status line or hook: never fails, never says anything a session depends on.
    try {
      const raw = readStdin();
      const opts = { pidOf: pidIn(process.env), now };
      if (cmd === "statusline") {
        const line = runStatusLine(raw, opts);
        if (line) process.stdout.write(`${line}\n`);
      } else runStopFailure(raw, opts);
    } catch {
      // fallback: watching never hurts the work: a status line or hook must not disturb its session
    }
    process.exit(0);
  }
  const staleMs = staleMsOf();
  const u = readUsage(usageDirOf(), { now });
  if (cmd === "status") process.stdout.write(`${statusLine(u, { now, staleMs })}\n`);
  else if (cmd === "--json" || rest.includes("--json"))
    process.stdout.write(`${JSON.stringify(u, null, 2)}\n`);
  else if (cmd === "") process.stdout.write(limitsReport(u, { now, staleMs }));
  else {
    console.error(
      `usage: ${toolCmd.prd} usage [--json]   (usage.mjs statusline|stop-failure|status: the hooks' and status's)`,
    );
    process.exit(2);
  }
}
