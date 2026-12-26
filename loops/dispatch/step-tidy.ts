// The tidy as a step of the tick (RISA-5075): `tidy --yes`, once an hour, on a tick that did nothing else. Its
// clock starts with the first tick that finds none. It runs beside the ticks, a process of its own (RISA-4746):
// listing a busy machine's leftovers takes longer than a tick's run may, so inside one it was killed each hour
// before it removed anything. One runs at a time; the first quiet tick after its end says how it went.
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { releaseCommand } from "../sessions/door.ts";
import type { Pick as DispatchPick } from "../scheduling/door.ts";
import { lastLine } from "../shared/last-line.ts";
import { processLive } from "../shared/live.ts";
import { TIDY_LIMIT_MS, tidyDue } from "./cadence.ts";
import { launchBin } from "./launch-bin.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import { sessionsMayHaveChanged } from "../shared/tick-memo.ts";
import type { Step } from "./step.ts";

/** A state with no tidy yet counts from this tick. */
export const tidyClockStep: Step<object, void> = {
  name: "tidy",
  runs: ({ dryRun, hubDown }) => !dryRun && !hubDown,
  fails: "throws",
  step(facts) {
    if (facts.g.state.lastTidy !== undefined) return;
    stepDoor(facts).update((s) => void (s.lastTidy ??= facts.g.facts.now));
  },
};

/** ACTION: the pick's. BUSY: whether the tick did anything beside it that the tidy waits for. */
type Earlier = { action: DispatchPick["action"]; busy: boolean };

/** How the tidy whose output is in LOG went: its own last line, or that it ended without one. */
export function tidyResult(log: string): string {
  let last: string;
  try {
    last = lastLine(readFileSync(log, "utf8"));
  } catch (e) {
    return `tidy --yes: ended, and ${log} can't be read: ${e instanceof Error ? e.message : String(e)}`;
  }
  return last.startsWith("tidy: ")
    ? `tidy --yes: ${last.slice("tidy: ".length)}`
    : `tidy --yes: failed, it ended with no result (${last || "no output"}): see ${log}`;
}

/** `tidy --yes` started from MAIN by TOOL, outliving the tick, its output in LOG; its pid, or null when it didn't start. */
function startTidy(tool: string, main: string, log: string): number | null {
  const fd = openSync(log, "w");
  try {
    const child = spawn(process.execPath, [tool, "--yes"], {
      cwd: main,
      detached: true,
      stdio: ["ignore", fd, fd],
    });
    // The null pid says it failed, the log why: with no listener the event would end the dispatcher.
    child.on("error", (e: Error) => appendFileSync(log, `failed to start: ${e.message}\n`));
    child.unref();
    return child.pid ?? null;
  } finally {
    closeSync(fd);
    sessionsMayHaveChanged();
  }
}

/** Returns whether it started one. */
export const tidyStep: Step<Earlier> = {
  name: "tidy",
  runs: ({ dryRun, paused, hubDown }) => !dryRun && !paused && !hubDown,
  fails: "throws",
  step(facts, { action, busy }, say) {
    const { p, g, env, mode } = facts;
    const { now } = g.facts;
    if (busy) return false;
    const log = join(p.loops, ".tidy.log");
    const door = stepDoor(facts);
    const { tidy } = readState(p.state);
    if (tidy && processLive(tidy.pid) && now - tidy.at < TIDY_LIMIT_MS) return false;
    if (tidy) {
      say(tidyResult(log));
      door.update((s) => void delete s.tidy);
    }
    if (!tidyDue(readState(p.state), now, { action, paused: mode.paused })) return false;
    const pid = startTidy(releaseCommand(launchBin({ main: p.main, env }), "tidy-cli.ts"), p.main, log);
    door.update((s) => {
      s.lastTidy = now;
      if (pid) s.tidy = { pid, at: now };
    });
    say(pid ? `tidy --yes: started (pid ${pid}, its output in ${log})` : "tidy --yes: failed to start");
    return true;
  },
};
