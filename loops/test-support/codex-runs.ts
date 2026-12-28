// Ending the Codex runs a test's sessions started, so its next start of the same name finds nothing of them.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { CHAT_FOLDER } from "../sessions/chat-run.ts";
import { scaledWait } from "./test-limits.mjs";
import { runShort } from "./test-temp.mjs";

/** Those of the process groups PGIDS with a member that still runs: a zombie, which a container's init may never reap, doesn't. */
function running(pgids: number[]): number[] {
  const ps = runShort("ps", ["-A", "-o", "pgid=,stat="], { encoding: "utf8" });
  if (ps.status !== 0) throw new Error(`codex-runs: ps failed: ${ps.error ?? ps.stderr}`);
  const live = new Set<number>();
  for (const line of String(ps.stdout).split("\n")) {
    const [pgid, stat] = line.trim().split(/\s+/);
    if (stat && !stat.startsWith("Z")) live.add(Number(pgid));
  }
  return pgids.filter((p) => live.has(p));
}

/**
 * Kills the runs of DRIVERS (each one's process group: the driver, its app-server and its companion), waits until none
 * runs, then removes phone chat's files under LOOPS (a project's `.loops`): a companion killed in a change leaves the
 * chat's lock, which would refuse the name's next start for 30 s (RISA-5712).
 */
export async function endCodexRuns(drivers: number[], loops: string): Promise<void> {
  for (const pid of drivers)
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // fallback: gone already
    }
  const end = Date.now() + scaledWait(10_000);
  for (let left = drivers; left.length && (left = running(left)).length;) {
    if (Date.now() > end) throw new Error(`codex-runs: still running after SIGKILL: ${left.join(", ")}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  rmSync(join(loops, CHAT_FOLDER), { recursive: true, force: true });
}
