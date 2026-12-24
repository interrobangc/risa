// The acts on a session an account swap ended (RISA-4609), run by the steps' door: step-end.ts has it marked as
// it is ended, and step-reopen.ts settles the marks, a headless slice's through a slot claimed and a restart.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { readHandoff, sliceOfName } from "../build/door.ts";
import { frontDoor } from "../shared/front-door.ts";
import { isIdle, isMergedSlice, sliceQueue } from "../scheduling/door.ts";
import type { SwapEnded } from "../scheduling/door.ts";
import { heartbeatDirOf, readHeartbeats } from "../sessions/door.ts";
import { HERE } from "./code-stamp.ts";
import { launchBin } from "./launch-bin.ts";
import { run } from "./run.ts";
import { updateState } from "./state.ts";
import type { pathsOf } from "./state.ts";

/** A slice restart's limit within a tick: its slot is claimed already, so it waits for none. */
const RESTART_TIMEOUT_MS = 5 * 60_000;

/** Marks NAME as ended by a swap to the account TO, in the dispatcher's state, before its end. */
export function markSwapEnded(
  p: ReturnType<typeof pathsOf>,
  name: string,
  { at, pid, from, to }: Pick<SwapEnded, "at" | "pid" | "from" | "to">,
) {
  const busy =
    sliceOfName(name) !== null &&
    readHeartbeats(heartbeatDirOf(p.sessions), () => true, { sessions: (s) => s === name }).some(
      (h) => h.session === name && !h.agent && Number(h.pid) === pid && !isIdle(h),
    );
  updateState(p.state, (s) => {
    s.swapEnded = { ...s.swapEnded, [name]: { at, pid, from, to, ...(busy ? { busy } : {}) } };
  });
}

/** What reopening a slice runs. */
export type SwapDeps = {
  /** Claims a slice slot for the worktree: null when it has one, else why not. */
  claim: (worktree: string) => string | null;
  /** Restarts the slice: null when it started, else how it failed. */
  restart: (topic: string, n: number, worktree: string) => string | null;
  /** Why the slice needs no reopening, or null. */
  done: (topic: string, n: number, entry: SwapEnded) => string | null;
};

/** The real ones: this release's slice-budget.ts and front door, from the main checkout. */
export function swapDeps(p: ReturnType<typeof pathsOf>, env: NodeJS.ProcessEnv): SwapDeps {
  // commands/new.sh's slot-queue folder: the claim taken here is the one its restart finds held.
  const queue = sliceQueue(env, p.loops);
  const opts = { cwd: p.main, env: { ...env, RISA_SESSIONS_DIR: p.sessions } };
  const budget = (...args: string[]) =>
    run("node", [join(HERE, "scheduling", "slice-budget.ts"), ...args, "--state", queue], opts);
  const last = (r: { out: string; err: string }) => (r.err || r.out).split("\n").pop() ?? "";
  return {
    claim: (worktree) => {
      const r = budget("--main", p.main, "--claim", worktree);
      const [state, count, cap] = r.out.split("\n")[0].split(" ");
      if (r.ok && ["held", "ok", "off"].includes(state)) return null;
      return r.ok && state === "full"
        ? `no free slice slot (${count} of ${cap} live)`
        : `the slice slots can't be read (${r.ok ? state : last(r)})`;
    },
    restart: (topic, n, worktree) => {
      const [door, ...args] = frontDoor(dirname(launchBin({ main: p.main, env })));
      const r = run(door as string, [...args, "slice", topic, String(n), "--restart"], {
        ...opts,
        timeout: RESTART_TIMEOUT_MS,
      });
      if (r.ok) return null;
      // One killed at its limit gave nothing back.
      budget("--release", worktree);
      return `its restart failed (exit ${r.code ?? "timeout"}): ${last(r)}`;
    },
    done: (topic, n, entry) => {
      const name = `${topic}-${n}`;
      if (!existsSync(join(p.loops, name))) return "its worktree is gone";
      if (isMergedSlice(p.loops, name).merged) return "it is merged";
      return !entry.busy && readHandoff(p.main, topic, n)?.final === true ? "it has handed off" : null;
    },
  };
}
