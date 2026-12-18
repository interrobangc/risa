// The notice board's gate: what a gated command (check, sync, slice, browser, pr, ready, land)
// shows on stderr before it starts: the hub outage line, then other sessions' live notices
// (notices.ts sessionGateLines). Apart from notice.ts so the front door (commands/cli.ts) runs
// it in its own process, no Node started for it (RISA-4482). It starts nothing and writes
// nothing to a stream: cli.ts may not touch process.stdout or stderr.
import { gateLine } from "../store/hub-outage.ts";
import { sessionGateLines } from "./notices.ts";

/**
 * The gate's text for the session SELF (null: none, every live notice each time), from the
 * board's folder DIR (none: the outage line alone) under ENV: five notices at most, each shown
 * to a session once. On a slice BRANCH (SLICEPREFIX) nothing: notices are for top-level
 * sessions, whose seen-set it leaves alone (RISA-1479). TOOL: the command its "more" line names
 * (default: the config's). Never throws: whatever goes wrong, what it has so far.
 */
export function gateText({
  self,
  dir,
  env,
  branch,
  slicePrefix,
  tool,
}: {
  self: string | null;
  dir: string | undefined;
  env: NodeJS.ProcessEnv;
  branch: string | null;
  slicePrefix: string;
  tool?: string;
}): string {
  if (branch?.startsWith(slicePrefix || "slice/")) return "";
  const lines: string[] = [];
  const add = (read: () => string[]): void => {
    try {
      lines.push(...read());
    } catch {
      // fallback: advisory only, it never fails the command it decorates
    }
  };
  add(() => {
    const outage = gateLine({ env, session: self });
    return outage ? [outage] : [];
  });
  if (dir) add(() => sessionGateLines(dir, self, { tool }));
  return lines.map((l) => `${l}\n`).join("");
}
