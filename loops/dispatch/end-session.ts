// Ending a session (cut from run.ts): a headless one through its daemon, any other by a signal.
import { join } from "node:path";
import { isHeadless } from "../sessions/door.ts";
import { sessionsMayHaveChanged } from "../shared/tick-memo.ts";
import { HERE } from "./code-stamp.ts";
import { run } from "./run.ts";
import type { pathsOf } from "./state.ts";

/** The names of G's headless records (session.sh --headless writes `headless`, RISA-438). */
export const headlessNames = (g: { records: { name: string; record: Record<string, any> }[] }) =>
  new Set(g.records.filter((r) => isHeadless(r.record)).map((r) => r.name));

/**
 * Ends session NAME and says how, for the log line: a headless one (RISA-438) through
 * `headless.ts stop <name>` (its daemon's `claude stop <bgId>`; it writes `ended`), never
 * a signal to its pid; any other one's PID gets SIGNAL.
 */
export function endSession(
  p: ReturnType<typeof pathsOf>,
  env: NodeJS.ProcessEnv,
  s: { name: string; pid: number; headless: boolean; signal: "SIGTERM" | "SIGKILL" },
) {
  if (s.headless) {
    const r = run("node", [join(HERE, "sessions", "headless.ts"), "stop", s.name], {
      cwd: p.main,
      env: { ...env, RISA_SESSIONS_DIR: p.sessions },
    });
    return r.ok
      ? "headless stop"
      : `headless stop failed (${(r.err || r.out).split("\n").pop() || `exit ${r.code ?? "timeout"}`})`;
  }
  const word = s.signal === "SIGTERM" ? "TERM" : "KILL";
  try {
    process.kill(s.pid, s.signal);
    return word;
  } catch (e) {
    return `${word} failed (${(e as NodeJS.ErrnoException).code ?? e})`;
  } finally {
    sessionsMayHaveChanged();
  }
}
