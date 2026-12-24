// The wake of a session a usage limit stopped (RISA-5075), one act of the step's door.
import { join } from "node:path";
import { launchBin } from "./launch-bin.ts";
import { run } from "./run.ts";
import type { pathsOf } from "./state.ts";

/**
 * Wakes the session of WORKTREE (a folder of .loops) after a usage limit, in the background
 * (offload-runner-0): open-session.ts chooses its command with the carry-on prompt, from the
 * release launchBin names; a dead headless record with its conversation comes back with
 * `--bg --resume` (session.sh --headless --resume), one without starts a fresh headless session.
 * Only a headless choice runs: a live one (attach) or a tab command is refused, never a tab.
 */
export function wake(p: ReturnType<typeof pathsOf>, worktree: string, env: NodeJS.ProcessEnv) {
  const bin = launchBin({ main: p.main, env });
  const opts = { cwd: p.main, env: { ...env, RISA_SESSIONS_DIR: p.sessions } };
  const chose = run(
    "node",
    [join(bin, "sessions", "open-session.ts"), join(p.loops, worktree), "--carry-on"],
    opts,
  );
  if (!chose.ok) return chose;
  let choice: { session?: string; mode?: string; command?: string; headless?: boolean };
  try {
    choice = JSON.parse(chose.out);
  } catch (e) {
    return {
      ok: false,
      code: null,
      out: "",
      err: `open-session.ts's choice isn't JSON: ${(e as Error).message}`,
    };
  }
  if (choice.headless !== true || !choice.command)
    return {
      ok: false,
      code: null,
      out: "",
      err: `${choice.session ?? worktree} has no background launch (${choice.mode === "attach" ? "it is live" : `its open is ${choice.mode ?? "unknown"}`})`,
    };
  const r = run("bash", ["-c", choice.command], opts);
  return r.ok
    ? {
        ...r,
        out: `woken in the background (${choice.mode === "resume" ? "resuming its conversation" : "a fresh session"})`,
      }
    : r;
}
