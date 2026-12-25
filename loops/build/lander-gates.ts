// What the lander's plan reads of the facts (lander-plan.ts): where a job stands and what its end allows,
// a raise, a held one, whether a slice's session is dead. Pure.
import { ROTATING_GRACE_MS } from "./lander-exceptions.ts";
import { ms } from "./lander-wave.ts";
import type { Facts, Step, Wave } from "./lander-wave.ts";

// ---- reading the facts ----------------------------------------------------------

const jobOf = (facts: Facts, id: string) => facts.jobs?.[id] ?? { state: "live" };
export const agentLive = (facts: Facts, id: string | null | undefined) =>
  id != null && (facts.agents?.[id]?.state ?? "live") === "live";
export const sliceFacts = (facts: Facts, n: number) => facts.slices?.[n] ?? {};
export const openOf = (wave: Wave) => wave.exceptions.filter((e: any) => e.state === "open");
export const lastWake = (ex: any) => (ex.wakes.length ? ex.wakes[ex.wakes.length - 1] : null);

/** The live wakes of the wave, not stopped: every wake of every exception, not only its last. */
export function liveWakes(wave: Wave, facts: Facts) {
  return wave.exceptions
    .flatMap((ex: any) => ex.wakes)
    .filter((id: any) => id && agentLive(facts, id) && !wave.stopped.includes(id));
}

/** A job's standing; `rec` is set unless none started, the rest once ended. */
export type Stand = {
  status: string;
  rec?: any;
  exit?: number;
  outcome?: { state: string } | null;
  cause?: any;
  why?: any;
  head?: any;
};
type Gate = { start?: true; steps?: Step[]; ended?: Stand };

/**
 * Where the job for KEY stands: none started, live, lost, or ended, with its exit and, for a
 * landing or a review, what landing's door said it came to (`outcome`).
 */
export function jobStand(wave: Wave, facts: Facts, key: string): Stand {
  const rec = wave.jobs[key];
  if (!rec) return { status: "none" };
  const f = jobOf(facts, rec.id);
  if (f.state === "lost") return { status: "lost", rec };
  if (f.state !== "ended") return { status: "live", rec };
  return {
    status: "ended",
    rec,
    exit: Number(f.exit),
    outcome: f.outcome ?? null,
    cause: f.cause ?? null,
    why: f.why ?? null,
    head: f.head ?? rec.head ?? null,
  };
}

/**
 * The generic part of a job step: null when there's none to read (start one), [] while it
 * runs, the step given again (lost once; exit 75 of the lander's own jobs, where it means
 * "couldn't get the lock"), or `unrecognised` (lost twice; a hand-back's: `force-back`). Else
 * { ended } for the caller. OWN75: a landing's or a review's job, whose end the caller reads
 * from its outcome, never from the exit here.
 */
export function jobGate(wave: Wave, facts: Facts, key: string, step: Step, { own75 = false } = {}): Gate {
  const s = jobStand(wave, facts, key);
  if (s.status === "none") return { start: true };
  if (s.status === "live") return { steps: [] };
  if (s.status === "lost") {
    if ((s.rec.lost ?? 0) >= 1)
      return {
        steps: [
          step.kind === "hand-back"
            ? { kind: "force-back", key, slice: null }
            : raise("unrecognised", step.slice ?? null, `the ${step.kind} job was lost twice`, {
                jobKey: key,
              }),
        ],
      };
    return { steps: [{ ...step, key, lost: true }] };
  }
  if (s.exit === 75 && !own75) return { steps: [{ ...step, key, again: true }] };
  return { ended: s };
}

/**
 * What an ended landing or review came to, as landing's door said it (the job fact's `outcome`).
 * There is none to fall back on: the exit is never read for it, so a fact without one throws.
 */
export function stateOf(ended: Stand, key: string): string {
  if (!ended.outcome?.state)
    throw new Error(`the ended ${key} job has no outcome: landing's door wasn't asked`);
  return ended.outcome.state;
}

/** A raise step. */
export function raise(name: string, slice: number | null, evidence: any, more: Record<string, any> = {}) {
  return { kind: "raise", case: name, slice, evidence, ...more };
}

/**
 * Whether the latest `unrecognised` exception of the wave was followed by no step: only raises,
 * wakes, resolves and stops since it. A second `unrecognised` then is held (no wake) and told to
 * the coordinator (RISA-2556): a model woken again would close it again with nothing moved.
 */
export function unrecognisedAgain(wave: Wave) {
  const prev = [...wave.exceptions].reverse().find((e: any) => e.case === "unrecognised");
  if (!prev || prev.state !== "closed") return false;
  const quiet = ["raise", "wake", "resolve", "stop"];
  return !wave.lines.some((l: any) => l.at >= prev.at && !quiet.includes(l.step));
}

/** A held raise: no wake starts for it, and its raise tells the coordinator TELL. */
export const held = (wave: Wave, tell: string) => ({
  held: true,
  tell: `the ${wave.topic} lander, wave ${wave.wave}: ${tell}`,
});

/**
 * Whether slice F's session is dead: no live session and not rotating inside the grace. A
 * session not there yet (no record since the wave's start, or only one older than the slice's
 * last restart) gets the grace to appear.
 */
export function sessionDead(wave: Wave, slice: any, f: any, now: number) {
  const s = f.session;
  if (s?.live) return false;
  const rotating = ms(s?.rotating);
  if (rotating != null && now - rotating < ROTATING_GRACE_MS) return false;
  const restart = ms(slice.restartAt);
  const before = restart != null && (ms(s?.started) ?? -Infinity) < restart;
  if (s && !before) return true;
  const since = Math.max(ms(wave.startedAt) ?? 0, restart ?? 0);
  return now - since >= ROTATING_GRACE_MS;
}

/** Whether the wave has an exception of NAME on SLICE with KEY, open (or, with any, closed too). */
export const raisedBefore = (wave: Wave, name: string, slice: number | null, key: string) =>
  wave.exceptions.some((e: any) => e.case === name && e.slice === slice && e.key === key);

/** Whether the drain says draining or limited: no wake or review agent starts. */
export const drained = (facts: Facts) => facts.drain === "draining" || facts.drain === "limited";
