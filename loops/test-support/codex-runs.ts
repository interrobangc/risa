// Ending the Codex runs a test's sessions started, so its next start of the same name finds nothing of them.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { CHAT_FOLDER } from "../sessions/chat-run.ts";
import { scaledWait } from "./test-limits.mjs";
import { runShort } from "./test-temp.mjs";

/** The processes of the groups PGIDS that still run: a zombie, which a container's init may never reap, is none. */
export function runningIn(pgids: number[]): { pid: number; pgid: number; stat: string }[] {
  const ps = runShort("ps", ["-A", "-o", "pid=,pgid=,stat="], { encoding: "utf8" });
  if (ps.status !== 0) throw new Error(`codex-runs: ps failed: ${ps.error ?? ps.stderr}`);
  return String(ps.stdout)
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      const [pid, pgid, stat] = l.trim().split(/\s+/);
      if (!stat) throw new Error(`codex-runs: a ps row with no state: "${l}"`);
      return { pid: Number(pid), pgid: Number(pgid), stat };
    })
    .filter((p) => pgids.includes(p.pgid) && !p.stat.startsWith("Z"));
}

/** SIGKILL to PID's group. One gone, or left only zombies (EPERM on macOS), is ended; any other failure throws. */
function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    if (code !== "ESRCH" && !(code === "EPERM" && !runningIn([pid]).length)) throw e;
  }
}

/**
 * Kills the runs of DRIVERS (each one's process group: the driver, its app-server and its companion), waits until none
 * runs, then removes phone chat's files under LOOPS (a project's `.loops`): a companion killed in a change leaves the
 * chat's lock, which would refuse the name's next start for 30 s (RISA-5712).
 */
export async function endCodexRuns(drivers: number[], loops: string): Promise<void> {
  for (const pid of drivers) killGroup(pid);
  const end = Date.now() + scaledWait(10_000);
  for (let left = runningIn(drivers); left.length; left = runningIn(drivers)) {
    if (Date.now() > end)
      throw new Error(`codex-runs: still running after SIGKILL: ${left.map((p) => p.pid).join(", ")}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  rmSync(join(loops, CHAT_FOLDER), { recursive: true, force: true });
}
