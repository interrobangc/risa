// What became of each session an account swap ended (RISA-4609). drain.ts marks it here (`swapEnded`
// in the dispatcher's state) as it ends it; each tick then settles the marks:
//
//   - a session live again under another pid is logged as reopened, with its account, only then;
//   - a headless slice is started again here (`risa slice <topic> <n> --restart`), one a tick, once
//     its orchestrator is live on the new account (a restart opens the slice on its orchestrator's)
//     and it has claimed a free slice slot (slice-budget.ts --claim), so never past the cap. The
//     others' reopening stays the resume's (resume.ts) and the keep-alive's;
//   - a slice that is merged, or handed off with nothing under way, or whose worktree is gone, needs
//     no reopening: logged once;
//   - one still down REOPEN_MS after its end is logged once with the reason, a slice's orchestrator
//     told once (its mailbox). It stays marked, and is reopened when the reason passes.
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { frontDoor } from "../commands/launch.ts";
import { toolCmd } from "../config/config.ts";
import { accountKey } from "../providers/door.ts";
import { machineConfigPath } from "../config/machine.ts";
import { heartbeatDirOf, readHeartbeats } from "../sessions/heartbeat.ts";
import { readRecord, recordLive } from "../sessions/sessions.ts";
import { readHandoff, sliceOfName } from "../sessions/slice-handoff.ts";
import { HERE, launchBin } from "./base.ts";
import { drainHolds } from "./drain-core.ts";
import { run } from "./run.ts";
import { isIdle, isMergedSlice } from "./slice-budget.ts";
import { readState, updateState } from "./state.ts";
import type { Drain } from "./drain-core.ts";
import type { pathsOf } from "./state.ts";

/** How long after a swap ended a session it may stay down before that is logged and told. */
export const REOPEN_MS = 20 * 60_000;
/** A slice restart's limit within a tick: its slot is claimed already, so it waits for none. */
const RESTART_TIMEOUT_MS = 5 * 60_000;

/**
 * A session a swap ended: when, its pid then, the account it was on (accountKey's form) and the
 * name of the one swapped to; busy: a slice at work then, so an earlier hand-off doesn't close it;
 * told: its overdue line is out.
 */
export type SwapEnded = {
  at: number;
  pid: number;
  from: string | null;
  to: string;
  busy?: boolean;
  told?: boolean;
};

type Rec = { record: Record<string, any>; live: boolean; unknown?: boolean; starting?: boolean };
type Facts = {
  entry: SwapEnded;
  rec: Rec | null;
  /** A slice's topic, its orchestrator's record and its row; null for any other session. */
  slice: { topic: string; prd: Rec | null; row?: { state?: string; flags?: string[] } } | null;
  /** The current account (accountKey's form). */
  current: string | null;
  drain: Pick<Drain, "state" | "why"> & { allow?: string | null };
  paused: boolean;
  /** Why the slice needs no reopening (merged, handed off, its worktree gone), or null. Read last. */
  done: () => string | null;
  /** Why the resume or the keep-alive hasn't reopened any other session, when it says. */
  waits?: string;
  env?: NodeJS.ProcessEnv;
};
export type SwapVerdict =
  { type: "live" } | { type: "drop"; why: string } | { type: "wait"; why: string } | { type: "start" };

/** What to do about one session a swap ended. Pure but for DONE, its caller's read. */
export function swapVerdict(f: Facts): SwapVerdict {
  const { entry, rec, slice } = f;
  const wait = (why: string): SwapVerdict => ({ type: "wait", why });
  if (!rec) return { type: "drop", why: "its session record is gone" };
  // Back on the account it was moved from, unless that is the current one again.
  const old = (r: Rec) =>
    typeof r.record.configDir === "string" &&
    accountKey(r.record.configDir, f.env) === entry.from &&
    entry.from !== f.current;
  if (rec.unknown) return wait("whether it is live can't be read");
  if (rec.record.pid && Number(rec.record.pid) !== entry.pid) {
    if (!rec.live) return { type: "drop", why: "it was started again and has ended since" };
    return old(rec) ? wait("it came back on the old account") : { type: "live" };
  }
  if (rec.live) return wait("its old session hasn't ended yet");
  if (rec.starting) return wait("it is starting");
  if (!slice) return wait(f.waits ?? "nothing has reopened it yet");
  if (slice.row?.state === "done") return { type: "drop", why: "its topic is done" };
  const done = f.done();
  if (done) return { type: "drop", why: done };
  if (f.paused) return wait("the dispatcher is paused");
  if (drainHolds(f.drain, slice.topic)) return wait(`usage is ${f.drain.state}: ${f.drain.why}`);
  if (slice.row?.flags?.includes("hold")) return wait("its topic is on hold");
  if (!slice.prd?.live) return wait(`its orchestrator prd-${slice.topic} isn't live`);
  if (old(slice.prd)) return wait(`its orchestrator prd-${slice.topic} is still on the old account`);
  return { type: "start" };
}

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

/** What the step runs, injected in tests. */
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
  const queue =
    env.RISA_SLICE_QUEUE || join(dirname(machineConfigPath(env) ?? join(p.loops, "x")), ".slice-queue");
  const opts = { cwd: p.main, env: { ...env, RISA_SESSIONS_DIR: p.sessions } };
  const budget = (...args: string[]) =>
    run("node", [join(HERE, "dispatch", "slice-budget.ts"), ...args, "--state", queue], opts);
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

/** Settles the marks (above). Returns whether it acted. */
export function swapReopenStep(
  p: ReturnType<typeof pathsOf>,
  facts: {
    now: number;
    records: ({ name: string } & Rec)[];
    rows: { topic: string; state?: string; flags?: string[] }[];
    paused: boolean;
    drain: Facts["drain"];
    current: string | null;
    /** The resume's waits this tick. */
    waits?: { session: string; why: string }[];
  },
  {
    dryRun,
    env,
    out,
    tell,
    deps = swapDeps(p, env),
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    out: (l: string) => void;
    tell: (text: string, to: string) => void;
    deps?: SwapDeps;
  },
): boolean {
  const marks = Object.entries(readState(p.state).swapEnded ?? {}).sort(
    ([a, x], [b, y]) => x.at - y.at || a.localeCompare(b),
  );
  const byName = new Map<string, Rec>(facts.records.map((r) => [r.name, r]));
  let acted = false;
  let started: string | null = null;
  for (const [name, entry] of marks) {
    const s = sliceOfName(name, byName.get(name)?.record);
    const judge = (rec: Rec | null) =>
      swapVerdict({
        entry,
        rec,
        slice: s && {
          topic: s.topic,
          prd: byName.get(`prd-${s.topic}`) ?? null,
          row: facts.rows.find((r) => r.topic === s.topic),
        },
        current: facts.current,
        drain: facts.drain,
        paused: facts.paused,
        done: () => (s ? deps.done(s.topic, s.n, entry) : null),
        waits: facts.waits?.find((w) => w.session === name)?.why,
        env,
      });
    /** The record as it is now: its orchestrator may have restarted it since the facts were read. */
    const fresh = (): Rec | null => {
      const record = readRecord(p.sessions, name) as Record<string, any> | null;
      return record && { record, live: recordLive(record) };
    };
    let v = judge(byName.get(name) ?? null);
    if (dryRun) {
      if (v.type === "start") out(`account swap: would reopen ${name}`);
      continue;
    }
    if (v.type === "start" && started) v = { type: "wait", why: `one slice a tick: ${started} first` };
    if (v.type === "start" && s) {
      const worktree = join(p.loops, basename(`${s.topic}-${s.n}`));
      const full = deps.claim(worktree);
      if (full) v = { type: "wait", why: full };
      else {
        v = judge(fresh());
        if (v.type === "start") {
          started = name;
          acted = true;
          const failed = deps.restart(s.topic, s.n, worktree);
          if (failed) out(`account swap: ${name} not reopened: ${failed}; a later tick retries`);
          v = judge(fresh());
          if (v.type === "start") v = { type: "wait", why: failed ?? "it was started and isn't live yet" };
        }
      }
    }
    if (v.type === "live" || v.type === "drop") {
      acted = true;
      updateState(p.state, (st) => {
        delete st.swapEnded?.[name];
      });
      const on = readRecord(p.sessions, name)?.account ?? entry.to;
      out(
        v.type === "live"
          ? `account swap: ${name} reopened, live on ${on}`
          : `account swap: ${name} not reopened by the dispatcher: ${v.why}`,
      );
      continue;
    }
    if (v.type !== "wait" || entry.told || facts.now - entry.at < REOPEN_MS) continue;
    acted = true;
    // Marked first, so a repeat tick tells nothing again, a failed send included (its line says so).
    updateState(p.state, (st) => {
      const e = st.swapEnded?.[name];
      if (e) e.told = true;
    });
    const minutes = Math.floor((facts.now - entry.at) / 60_000);
    out(`account swap: ${name} still not reopened after ${minutes} min: ${v.why}`);
    if (!s) continue;
    try {
      tell(
        `The account swap to ${entry.to} ended ${name} ${minutes} min ago, and it is still down: ${v.why}. The dispatcher reopens it once that passes; to start it yourself: \`${toolCmd.prd} slice ${s.topic} ${s.n} --restart\`.`,
        `prd-${s.topic}`,
      );
    } catch (e) {
      out(
        `account swap: telling prd-${s.topic} about ${name} failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  return acted;
}
