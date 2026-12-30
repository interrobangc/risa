// What a drain is, and what it lets through (RISA-5075): the decision is drain-rules.ts's, its readings
// drain-facts.ts's. No imports: the door loads it at once, and the watchdog and a ship take it from there.

/** A session sent TERM this long ago and still live is sent KILL (as `end` does). */
export const END_WAIT_MS = 10_000;
/** The stall error the dispatcher's own stop writes. */
export const LIMITED_ERROR = "limited";
/** The stall error an account swap's end writes (swapActions): resumed at once, on the new account. */
export const SWAP_ERROR = "swap";
/** How long after a swap ended a session it may stay down before that is logged and told. */
export const SWAP_REOPEN_MS = 20 * 60_000;
/** The topic name an allowance may hold (a registry topic: letters, digits, dashes). */
const TOPIC_RE = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/** Whether TEXT is a topic an allowance may name. */
export const allowableTopic = (text: string) => TOPIC_RE.test(text);

export type Drain = {
  state: "normal" | "draining" | "limited";
  resetsAt: number | null;
  why: string;
  /** No current reading while a session has been live longer than staleMs (report it). */
  unknown: boolean;
  /** The topic let past the drain line (drainHolds), set only while draining. */
  allow?: string | null;
};

/**
 * Whether DRAIN holds TOPIC (no start, plan, reopen, resume or slice worktree): limited always;
 * draining unless TOPIC is its allowance. Pure.
 */
export function drainHolds(
  drain: Pick<Drain, "state"> & { allow?: string | null },
  topic: string | null | undefined,
) {
  if (drain.state === "limited") return true;
  if (drain.state !== "draining") return false;
  return !topic || drain.allow !== topic;
}

/** The drain KIND is judged by on the machine's accounts: its repo's pinned account's, where it pins one, else the current one's (RISA-5403). Pure. */
export const accountDrain = <D, P>(
  facts: { drain?: D; pinDrains?: Partial<Record<"prd" | "plan", P>> },
  kind: string,
): D | P | undefined =>
  (kind === "prd" || kind === "plan" ? facts.pinDrains?.[kind] : undefined) ?? facts.drain;

/**
 * The program with an account of its own that a start of KIND for TOPIC is judged by, or null for one on the
 * machine's accounts: S's, a session opened again (it stays on its program); the topic's, where its orchestrator or
 * its planner starts on another program than the kind's role (RISA-5425); else the kind's role's. A hotfix is an interactive role, on the default
 * program. Pure.
 */
export const ownProgram = (
  facts: { ownKinds?: Record<string, string>; ownTopics?: Record<string, string | null> },
  kind: string,
  topic?: string | null,
  s?: { own?: string | null },
): string | null => {
  if (kind === "hotfix") return null;
  if (s?.own !== undefined) return s.own;
  const topics = facts.ownTopics ?? {};
  const name = `${kind}-${topic}`;
  if (topic && Object.hasOwn(topics, name)) return topics[name] ?? null;
  return facts.ownKinds?.[kind] ?? null;
};

/** Whether anything may run a claude to probe the limit (`claude -p`): never while limited. Pure. */
export const probeAllowed = (d: Drain) => d.state !== "limited";
