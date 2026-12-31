// What a start cut off at its time limit leaves behind (RISA-4610): a session that came up with no
// record naming it, or a worktree whose removal was itself cut off. Both are records the dispatcher
// wrote that name no pid. Each tick settles them before the pick's facts are read: a live session
// is adopted, and a cut-off removal is finished, so neither is planned over nor counted as a planner.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  dropRecord,
  findLaunched,
  launchRuns,
  launchUnanswered,
  pendingPid,
  readRecord,
  readRecords,
  recordLive,
  releaseCommand,
  writeRecord,
} from "../sessions/door.ts";
import type { LaunchFound } from "../sessions/door.ts";
import { launchBin } from "./launch-bin.ts";
import { nowOf } from "./cadence.ts";
import { resultOf, run, setOnRun } from "./run.ts";
import { runLimit } from "./worktrees.ts";
import { updateState } from "./state.ts";
import type { DispatchState, pathsOf } from "./state.ts";
import { pauseRuns } from "./step-memory.ts";
import type { EarlyFacts, Say, Step } from "./step.ts";
import { removalsGoingOn, startRemoval } from "./start-removal.ts";

/** How long after a removal began a cut-off one is tried again. */
export const REMOVAL_RETRY_MS = 5 * 60_000;
type Paths = ReturnType<typeof pathsOf>;
type Find = typeof findLaunched;

/**
 * Puts the live session a failed launch of SESSION in worktree NAME left running into its record,
 * saying so. What was found: on `none` alone may the worktree go. A dead session's return is adopted only as
 * the conversation it had: an agent job may work in that folder too, and its record may still be to come.
 */
export function adoptLaunched(
  p: Paths,
  session: string,
  name: string,
  out: (l: string) => void,
  find: Find = findLaunched,
): LaunchFound["state"] {
  const record = readRecord(p.sessions, session);
  const returned = record && (record.pid || record.ended) && launchUnanswered(record);
  const since = returned ? Date.parse(String(record.launchingAt)) : undefined;
  const own = returned ? String(record.sessionId ?? "") || null : undefined;
  const found = find(p.sessions, session, join(p.loops, name), since, own);
  if (found.state === "live") {
    writeRecord(p.sessions, session, found.fields);
    out(`  ${session}: its launch failed, but its session is live (pid ${found.pid}): adopted`);
  } else if (found.state === "unknown")
    out(`  ${session}: can't tell whether its session came up (${found.cause}); its worktree stays`);
  return found.state;
}

/**
 * Starts the removal of worktree NAME of a start that came to nothing (commands/rm.sh, the registry row left
 * alone), its record naming no pid; it goes on beside the ticks (start-removal.ts). rm marks it `removing`
 * once past its refusals: cut off part way, that is what a later tick finishes it by. Only a forced removal
 * (which may have no record yet) and a RESUMED one are marked here: an unforced first try's refusals must not
 * read as rm's own deletions.
 */
export function removeStart(
  p: Paths,
  {
    kind,
    topic,
    name,
    force = false,
    resumed = false,
  }: { kind: "prd" | "plan"; topic: string; name: string; force?: boolean; resumed?: boolean },
  { bin, now }: { bin: string; now: number },
): string {
  const session = `${kind}-${topic}`;
  writeRecord(p.sessions, session, {
    kind,
    topic,
    managed: true,
    auto: true,
    pid: undefined,
    started: undefined,
    ended: undefined,
    exit: undefined,
    removing: force || resumed ? new Date(now).toISOString() : undefined,
  });
  const args = [name, "--no-registry", ...(force ? ["--force"] : [])];
  return startRemoval(p, { session, name }, { script: releaseCommand(bin, "rm.sh"), args, now });
}

/** What the settling reads and does, one start at a time; a test hands the act a fake. */
export interface LeftDoor {
  hasFolder(name: string): boolean;
  adopt(session: string, name: string, say: Say): LaunchFound["state"];
  /** Takes the mark of a launch still out off SESSION's record: nothing came of it. */
  unlaunch(session: string): void;
  /** Starts a cut-off removal again; how that went. */
  remove(left: Left): string;
  /** Clears what a removal cut off past the folder left, its record with it; or how that was cut off again. */
  clear(left: Left): string | null;
  update(change: (state: DispatchState) => void): void;
}

/** A start left with a record that names no pid: its session, its worktree's name, when a removal began and whether its launch reads as still out. */
export type Left = {
  session: string;
  kind: "prd" | "plan";
  topic: string;
  name: string;
  removing?: string;
  launching?: boolean;
};

function leftDoor(p: Paths, env: NodeJS.ProcessEnv): LeftDoor {
  const bin = () => launchBin({ main: p.main, env });
  return {
    hasFolder: (name) => existsSync(join(p.loops, name)),
    adopt: (session, name, say) => adoptLaunched(p, session, name, say),
    unlaunch: (session) => writeRecord(p.sessions, session, { launchingAt: undefined }),
    remove: (left) => removeStart(p, { ...left, resumed: true }, { bin: bin(), now: nowOf(env) }),
    clear({ session, name }) {
      // rm releases what is left of it (services, slot, dev server), then says there is no
      // worktree: seconds, so it stays in the tick.
      const r = run("bash", [releaseCommand(bin(), "rm.sh"), name, "--no-registry"], {
        cwd: p.main,
        timeout: runLimit(),
      });
      if (r.code === null) return resultOf(r);
      // Git's entry for it, if left, reads as a worktree still.
      const dir = join(p.loops, name);
      const listed = execFileSync("git", ["-C", p.main, "worktree", "list", "--porcelain"], {
        encoding: "utf8",
        timeout: runLimit(),
      });
      if (listed.split("\n").includes(`worktree ${dir}`))
        execFileSync("git", ["-C", p.main, "worktree", "remove", "--force", dir], {
          timeout: runLimit(),
          stdio: "pipe",
        });
      dropRecord(p.sessions, session);
      return null;
    },
    update: (change) => void updateState(p.state, change),
  };
}

/** Whether a removal begun at REMOVING is tried again at NOW; a mark that doesn't parse is old. Pure. */
export const removalDue = (removing: string | undefined, now: number) =>
  !!removing && !(now - Date.parse(removing) < REMOVAL_RETRY_MS);

/**
 * The starts left in SESSIONS: the dispatcher's own, with no pid, no end and no launch still pending; and a dead
 * session's return whose launch came to no session its record knows of. That record keeps the earlier session's pid and
 * end, and a second launch would open over the first's (RISA-6156). Its mark stays for the retry, which has its lane by it.
 */
export function* readLeft(sessions: string): Generator<Left> {
  for (const { name: session, record } of readRecords(sessions)) {
    const { kind, topic, removing, launchingAt } = record;
    if ((kind !== "prd" && kind !== "plan") || !topic || !record.managed) continue;
    const again = Boolean(record.pid || record.ended);
    if (again && (removing || !launchUnanswered(record) || recordLive(record))) continue;
    // Asked as its turn comes: settling another may take minutes.
    if (pendingPid(sessions, session) !== null) continue;
    const name = kind === "plan" ? session : topic;
    yield { session, kind, topic, name, removing, launching: Boolean(launchingAt) && !again };
  }
}

/** Settles one start through DOOR. Returns whether its session may be live, unrecorded. */
export function settleOne(left: Left, now: number, door: LeftDoor, say: Say): boolean {
  const { session, kind, topic, name, removing, launching } = left;
  if (door.hasFolder(name)) {
    const state = door.adopt(session, name, say);
    // It came up after all: its failed launch no longer counts toward the ask.
    if (state === "live")
      door.update((st) => {
        if (st.codexFailed?.[session] === undefined) return;
        delete st.codexFailed[session];
        if (kind === "plan") delete st.planRestarts?.[topic];
        else delete st.reopens?.[session];
      });
    // Known now to have started nothing: no other start waits on it (machine-load.ts; RISA-6145).
    if (state === "none" && launching) door.unlaunch(session);
    if (state === "none" && removalDue(removing, now))
      say(`  ${session}: its removal was cut off: ${door.remove(left)}`);
    return state === "unknown";
  }
  if (!removing) return false;
  // Cut off past the folder. Cut off again, the record stays for the next try.
  const cut = door.clear(left);
  say(
    cut === null
      ? `  ${session}: its removal was cut off past the worktree: its record cleared`
      : `  ${session}: its removal was cut off past the worktree: ${cut}`,
  );
  return false;
}

/**
 * Settles every start left with a record that names no pid. Returns the sessions that may be live
 * unrecorded, and those whose worktree is being removed: none of them is reopened this tick. A removal is
 * never forced here: files that are not its own deletions are somebody's, and rm refuses them.
 */
export const settleLeftStep: Step<object, Set<string>, EarlyFacts> = {
  name: "cut-off starts",
  runs: (mode) => !mode.dryRun,
  fails: "throws",
  step({ p, env }, _earlier, say) {
    const now = nowOf(env);
    const door = leftDoor(p, env);
    // One of these removed beside the ticks is left alone till that ends.
    const unsettled = removalsGoingOn(p, now, say);
    // Settling may take minutes, and this runs before the tick's own heartbeat is set (RISA-4750).
    pauseRuns({ p, env });
    try {
      for (const left of readLeft(p.sessions)) {
        if (unsettled.has(left.session)) continue;
        try {
          // The launcher outlives its wrapper: till it ends, nothing says what it leaves.
          if (launchRuns(p.sessions, left.session)) {
            unsettled.add(left.session);
            say(`  ${left.session}: its cut-off launch still runs, or can't be told of`);
          } else if (settleOne(left, now, door, say)) unsettled.add(left.session);
        } catch (e) {
          // Its session may be up, and its record not written.
          unsettled.add(left.session);
          say(
            `  ${left.session}: settling its cut-off start failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
    } finally {
      setOnRun(null);
    }
    return unsettled;
  },
};
