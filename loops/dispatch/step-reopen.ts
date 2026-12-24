// What became of each session an account swap ended, as a step of the tick (RISA-4609, RISA-5075). step-end.ts
// has it marked (`swapEnded` in the dispatcher's state) as it is ended; each tick then settles the marks, by
// scheduling's verdict (swapVerdict):
//
//   - a session live again under another pid is logged as reopened, with its account, only then;
//   - a headless slice is started again here (`risa slice <topic> <n> --restart`), one a tick, once
//     its orchestrator is live on the new account (a restart opens the slice on its orchestrator's)
//     and it has claimed a free slice slot (slice-budget.ts --claim), so never past the cap. The
//     others' reopening stays the resume's (step-resume.ts) and the keep-alive's;
//   - a slice that is merged, or handed off with nothing under way, or whose worktree is gone, needs
//     no reopening: logged once;
//   - one still down SWAP_REOPEN_MS after its end is logged once with the reason, a slice's orchestrator
//     told once (its mailbox). It stays marked, and is reopened when the reason passes.
import { basename, join } from "node:path";
import { sliceOfName } from "../build/door.ts";
import { toolCmd } from "../config/config.ts";
import { SWAP_REOPEN_MS, swapVerdict } from "../scheduling/door.ts";
import type { Drain, SwapEnded, SwapVerdict } from "../scheduling/door.ts";
import { recordLive } from "../sessions/door.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { DoorFacts, StepDoor } from "./step-door.ts";
import type { Mode, Say, Step } from "./step.ts";

type Facts = DoorFacts & { mode: Pick<Mode, "dryRun" | "hubDown"> };
/** CURRENT: the current account (accountKey's form). WAITS: why the resume left a session this tick. */
type Earlier = {
  drain: Pick<Drain, "state" | "why"> & { allow?: string | null };
  current: string | null;
  waits?: { session: string; why: string }[];
};
type Door = Pick<StepDoor, "claimSlice" | "restartSlice" | "sliceDone" | "recordOf" | "update" | "mail">;
type Rec = Parameters<typeof swapVerdict>[0]["rec"];
type Slice = NonNullable<ReturnType<typeof sliceOfName>>;
type Waiting = Extract<SwapVerdict, { type: "wait" }>;
/** One session: its name, its mark, the slice it is (null: none), and the verdict on a record of it. */
type Ended = { name: string; entry: SwapEnded; slice: Slice | null; judge: (rec: Rec) => SwapVerdict };

const waiting = (why: string): Waiting => ({ type: "wait", why });

/** The sessions marked, the longest ended first. */
function endedOf({ p, g, env }: Facts, { drain, current, waits }: Earlier, door: Door): Ended[] {
  const { rows, paused } = g.facts;
  const byName = new Map(g.records.map((r) => [r.name, r]));
  return Object.entries(readState(p.state).swapEnded ?? {})
    .sort(([a, x], [b, y]) => x.at - y.at || a.localeCompare(b))
    .map(([name, entry]) => {
      const slice = sliceOfName(name, byName.get(name)?.record.topic);
      const facts = {
        entry,
        slice: slice && {
          topic: slice.topic,
          prd: byName.get(`prd-${slice.topic}`) ?? null,
          row: rows.find((r) => r.topic === slice.topic),
        },
        current,
        drain,
        paused: paused === true,
        done: () => (slice ? door.sliceDone(slice.topic, slice.n, entry) : null),
        waits: waits?.find((w) => w.session === name)?.why,
        env,
      };
      return { name, entry, slice, judge: (rec) => swapVerdict({ ...facts, rec }) };
    });
}

/** Claims a slot for SLICE and restarts it: whether it was started, and the verdict then. */
function reopen(
  { name, judge }: Ended,
  { topic, n }: Slice,
  loops: string,
  door: Door,
  say: Say,
): { started: boolean; verdict: SwapVerdict } {
  const worktree = join(loops, basename(`${topic}-${n}`));
  const full = door.claimSlice(worktree);
  if (full) return { started: false, verdict: waiting(full) };
  /** The record as it is now: its orchestrator may have restarted it since the facts were read. */
  const again = () => {
    const record = door.recordOf(name);
    return judge(record && { record, live: recordLive(record) });
  };
  const verdict = again();
  if (verdict.type !== "start") return { started: false, verdict };
  const failed = door.restartSlice(topic, n, worktree);
  if (failed) say(`account swap: ${name} not reopened: ${failed}; a later tick retries`);
  const after = again();
  return {
    started: true,
    verdict: after.type === "start" ? waiting(failed ?? "it was started and isn't live yet") : after,
  };
}

/** Drops the mark of a session that is live again or needs no reopening. */
function settle({ name, entry }: Ended, v: SwapVerdict, door: Door, say: Say) {
  door.update((s) => void delete s.swapEnded?.[name]);
  const on = door.recordOf(name)?.account ?? entry.to;
  say(
    v.type === "drop"
      ? `account swap: ${name} not reopened by the dispatcher: ${v.why}`
      : `account swap: ${name} reopened, live on ${on}`,
  );
}

/** Says once that a session is still down after SWAP_REOPEN_MS, and tells a slice's orchestrator. */
function sayOverdue({ name, entry, slice }: Ended, { why }: Waiting, now: number, door: Door, say: Say) {
  // Marked first, so a repeat tick tells nothing again, a failed send included (its line says so).
  door.update((s) => {
    const e = s.swapEnded?.[name];
    if (e) e.told = true;
  });
  const minutes = Math.floor((now - entry.at) / 60_000);
  say(`account swap: ${name} still not reopened after ${minutes} min: ${why}`);
  if (!slice) return;
  const prd = `prd-${slice.topic}`;
  try {
    door.mail(
      `The account swap to ${entry.to} ended ${name} ${minutes} min ago, and it is still down: ${why}. The dispatcher reopens it once that passes; to start it yourself: \`${toolCmd.prd} slice ${slice.topic} ${slice.n} --restart\`.`,
      prd,
    );
  } catch (e) {
    say(`account swap: telling ${prd} about ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Settles the marks (above) through DOOR; whether it acted. */
export function settleSwapped(facts: Facts, earlier: Earlier, door: Door, say: Say): boolean {
  const { p, g, mode } = facts;
  const now = g.facts.now;
  const records = new Map(g.records.map((r) => [r.name, r]));
  let acted = false;
  let started: string | null = null;
  for (const one of endedOf(facts, earlier, door)) {
    const { name, entry, slice } = one;
    let v = one.judge(records.get(name) ?? null);
    if (mode.dryRun) {
      if (v.type === "start") say(`account swap: would reopen ${name}`);
      continue;
    }
    if (v.type === "start" && started) v = waiting(`one slice a tick: ${started} first`);
    if (v.type === "start" && slice) {
      const r = reopen(one, slice, p.loops, door, say);
      if (r.started) started = name;
      acted ||= r.started;
      v = r.verdict;
    }
    if (v.type === "live" || v.type === "drop") {
      acted = true;
      settle(one, v, door, say);
    } else if (v.type === "wait" && !entry.told && now - entry.at >= SWAP_REOPEN_MS) {
      acted = true;
      sayOverdue(one, v, now, door, say);
    }
  }
  return acted;
}

export const reopenStep: Step<Earlier, boolean, Facts> = {
  name: "account swap",
  runs: ({ hubDown }) => !hubDown,
  fails: "said",
  step: (facts, earlier, say) => settleSwapped(facts, earlier, stepDoor(facts), say),
};
