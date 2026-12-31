// The removal of a start that came to nothing, beside the ticks (RISA-4785): commands/rm.sh in a process of its own.
// On a loaded machine it takes minutes, and inside the tick it held every other start and session request. The state
// names each one from its start until a tick finds it ended; meanwhile its session is neither started nor reopened,
// as rm releases the slot and the record of whatever has the name by its last steps.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readRecord } from "../sessions/door.ts";
import { lastLine } from "../shared/last-line.ts";
import { START_ROUNDING_MS, processProbe } from "../shared/processes.ts";
import { groupAlive, killGroupNow } from "../shared/run-group.ts";
import { detach } from "./run.ts";
import { readState, updateState } from "./state.ts";
import type { pathsOf } from "./state.ts";
import type { Say } from "./step.ts";

/** How long a removal may take beside the ticks: one killed part way leaves a half-deleted worktree, and it holds only its own topic. */
export const REMOVAL_LIMIT_MS = 30 * 60_000;

type Paths = Pick<ReturnType<typeof pathsOf>, "main" | "loops" | "sessions" | "state">;
/** A removal under way: its worktree's folder name, its process with a time just after it began, and AT, the tick's clock then. KILLED: past its limit. */
export type Removal = { name: string; pid: number; startedMs: number; at: number; killed?: true };

const logOf = (p: Paths, name: string) => join(p.loops, `.removal-${name}.log`);

/** Starts SCRIPT ARGS (rm.sh, its worktree NAME of SESSION's) and writes it down; how that went. */
export function startRemoval(
  p: Paths,
  { session, name }: { session: string; name: string },
  { script, args, now }: { script: string; args: string[]; now: number },
): string {
  const log = logOf(p, name);
  // Its last line is this one's word on how it went, never an earlier one's.
  rmSync(log, { force: true });
  const began = detach(script, args, { cwd: p.main, env: process.env, log });
  const { pid } = began;
  if (!pid) return `removing ${name} failed: ${began.err || `it didn't start: see ${log}`}`;
  const startedMs = Date.now();
  updateState(p.state, (s) => {
    s.removals = { ...s.removals, [session]: { name, pid, startedMs, at: now } };
  });
  return `removing ${name}: ${began.out}`;
}

/**
 * Whether R's very process runs; null: it can't be told. Another's by now began later: on a loaded machine a slow ps
 * makes a start read as earlier than it was, never as later.
 */
function runsStill({ pid, startedMs }: Removal): boolean | null {
  const is = processProbe(pid);
  if (is.state === "unknown") return null;
  return is.state === "running" && is.proc.startedMs - startedMs <= START_ROUNDING_MS;
}

/** How the ended removal R of SESSION's worktree went: by what is left, else its log's last line. */
function outcomeOf(p: Paths, session: string, { name }: Removal): string {
  const log = logOf(p, name);
  if (!existsSync(join(p.loops, name)) && !readRecord(p.sessions, session)) {
    rmSync(log, { force: true });
    return `${name} removed`;
  }
  try {
    return `removing ${name} failed: ${lastLine(readFileSync(log, "utf8")) || "it ended with no word"} (${log})`;
  } catch (e) {
    return `removing ${name} failed, and its log can't be read: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/**
 * Says how each removal that ended went, and kills one past its limit at NOW: the next tick settles that one, as only
 * then is it known to be gone. Returns the sessions whose removal goes on.
 */
export function removalsGoingOn(p: Paths, now: number, say: Say): Set<string> {
  const going = new Set<string>();
  for (const [session, r] of Object.entries(readState(p.state).removals ?? {})) {
    const over = now - r.at >= REMOVAL_LIMIT_MS;
    // One of a killed one's processes may be held by its disk, still deleting: as long again at most.
    const runs = r.killed ? groupAlive(r.pid) && now - r.at < 2 * REMOVAL_LIMIT_MS : runsStill(r);
    // One that can't be told goes on, and is never killed: the pid may be another's.
    const goesOn = runs !== false;
    if (goesOn) going.add(session);
    if (runs && over && !r.killed) {
      killGroupNow(r.pid);
      say(`  ${session}: removing ${r.name} took over ${REMOVAL_LIMIT_MS / 60_000} minutes: killed`);
      updateState(p.state, (s) => {
        const it = s.removals?.[session];
        if (it) it.killed = true;
      });
    }
    if (goesOn) continue;
    say(`  ${session}: ${outcomeOf(p, session, r)}`);
    updateState(p.state, (s) => {
      delete s.removals?.[session];
      if (s.removals && !Object.keys(s.removals).length) delete s.removals;
    });
  }
  return going;
}

/** Why SESSION can't start yet: a worktree of its name is still being removed; or null. */
export const removalHolds = (state: string, session: string): string | null => {
  const r = readState(state).removals?.[session];
  return r ? `its worktree ${r.name} is still being removed (pid ${r.pid})` : null;
};
