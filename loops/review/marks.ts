// When a topic's plan draft began and when it last landed, and the plan verdict that counts.
//
// A plan record is the plan's one review pass (skeptic-placement): `go`, `findings` (applied, then
// the plan lands) or `redesign` (the approach is wrong), on pass 1, or pass 2 only after a pass-1
// redesign since the draft's start; `send-back` stays valid (records written before).
// A plan finish (landing/plan-finish.ts) reads planVerdict: the topic's newest plan record
// since its draft's start stamp (markPlanStart), used or not, of any age.
import { type SkepticDir, listRecords, storeOf } from "./record-store.ts";
import { SkepticError, type SkepticRecord } from "./verdict-values.ts";

/** Stamp the time TOPIC's draft began. */
export function markPlanStart(dir: SkepticDir, topic: string, now: number = Date.now()): void {
  if (!/^[\w.-]+$/.test(topic ?? "")) throw new SkepticError(`not a topic: ${topic}`, "topic");
  storeOf(dir).planStart(topic, new Date(now).toISOString());
}

/** When TOPIC's draft began (ms), or null with no stamp. */
export function planStartOf(dir: SkepticDir, topic: string): number | null {
  const at = Date.parse(storeOf(dir).planStartOf(topic) ?? "");
  return Number.isFinite(at) ? at : null;
}

/**
 * The topic's newest plan record made after its start stamp (every one with no stamp),
 * used or not and of any age: a plan finish's verdict (landing/plan-finish.ts). Null when none.
 */
export function planVerdict(dir: SkepticDir, topic: string): SkepticRecord | null {
  const start = planStartOf(dir, topic);
  const records = listRecords(dir, { topic }).filter(
    (r) => r.kind === "plan" && (start == null || Date.parse(r.at) > start),
  );
  return records.at(-1) ?? null;
}

/** When the topic last landed (ms), or 0. */
export function lastLanded(dir: SkepticDir, topic: string): number {
  const at = Date.parse(storeOf(dir).landedAt(topic) ?? "");
  return Number.isFinite(at) ? at : 0;
}

/** Mark the topic landed at NOW (land, after the merge); on the hub a later mark already there stays. */
export function markLanded(dir: SkepticDir, topic: string, now: number = Date.now()): void {
  storeOf(dir).landed(topic, new Date(now).toISOString());
}
