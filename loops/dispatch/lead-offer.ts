// The lead given up for a machine that can do its work (RISA-5481): one that can't open the project's standing
// sessions (its usage draining or limited, keeping them turned off, their login out) while one of them is down
// gives the lease up, once another machine works on the project with room on an account. Given, never left to
// lapse: the row goes before anyone may take it, so no two machines act as the lead. The giver then leaves the
// lease alone for OFFER_MS, and takes it back if nobody wanted it. A lease is kept KEEP_MS from its taking, a
// user's `risa lead take` included, so two machines that both can't never pass it back and forth each tick.
// With no other such machine known, the lead stays: its other work goes on.
import type { MachineRecord } from "../fleet/door.ts";
import { type Drain, drainLineFor } from "../scheduling/door.ts";
import { drainHeld, hubConfigured, keepAliveDecision, keepOff, keptKinds } from "./keep-alive.ts";
import { startHeld } from "./login-check.ts";
import type { Logins } from "./login-check.ts";
import { readState } from "./state.ts";
import type { StepFacts } from "./step.ts";

/** What the keep-alive opens by: this machine's usage, and its logins. */
export type Opens = { drain: Drain; logins: Logins | null | undefined };

/** How long a lease is kept from its taking before it is given up. */
export const KEEP_MS = 30 * 60_000;
/** How long a machine that gave the lease up leaves it free for another's tick. */
export const OFFER_MS = 5 * 60_000;

/** Whether a lease given up at OFFEREDAT is still left for another machine. Pure. */
export const offering = (offeredAt: number | undefined, now: number) =>
  typeof offeredAt === "number" && now >= offeredAt && now - offeredAt < OFFER_MS;

/** Whether a lease held since SINCE (an ISO time) may be given up; one with no readable time isn't. Pure. */
export const mayGive = (since: string, now: number) => now - Date.parse(since) >= KEEP_MS;

/** Why this machine can't open a standing session of the project that is down now, or null: none is, or it can. */
export function cannotOpen(
  { p, g, env }: Pick<StepFacts, "p" | "g" | "env">,
  { drain, logins }: Opens,
): string | null {
  // The inbox session goes by its own lease.
  const kinds = keptKinds(env, { hub: hubConfigured(env) }).filter((k) => k !== "inbox");
  const { sessions, now, work } = g.facts;
  const keep = readState(p.state).keepAlive ?? {};
  const down = keepAliveDecision({ kinds, sessions, keep, now, work }).filter((d) => d.action === "open");
  if (!down.length) return null;
  const why = keepOff(env) ?? drainHeld(drain);
  if (why) return why;
  for (const { kind } of down) {
    const held = startHeld(logins, kind);
    if (held) return held;
  }
  return null;
}

/** The machines of RECORDS but MACHINE that work on PROJECT. Pure. */
export const othersOn = (
  records: Record<string, MachineRecord>,
  { project, machine }: { project: string; machine: string },
) =>
  Object.values(records).filter(
    (r) => r.machine !== machine && r.projects.some((x) => x.project === project && x.ready),
  );

/** Whether A, an account in a machine's record, has met LINE (percent) or a limit at NOW, by its figures or its last ones. */
function full(a: MachineRecord["accounts"][number], line: number, now: number) {
  const ahead = (t: string | null | undefined) => Date.parse(t ?? "") > now;
  return (
    a.stalled ||
    Math.max(a.fiveHour ?? 0, a.sevenDay ?? 0) >= line ||
    ahead(a.last?.limitedUntil) ||
    (a.last?.windows ?? []).some((w) => w.percent >= line && ahead(w.resetsAt))
  );
}

/**
 * Another machine working on PROJECT with an account no record of any machine shows full, or null. An account is
 * one login wherever it is used, so one full here is full there, though that machine hasn't read it. Pure.
 */
export function machineWithRoom(
  records: Record<string, MachineRecord>,
  {
    project,
    machine,
    now,
    line = drainLineFor(),
  }: { project: string; machine: string; now: number; line?: number },
): string | null {
  const out = new Set(
    Object.values(records)
      .flatMap((r) => r.accounts)
      .filter((a) => full(a, line, now))
      .map((a) => a.name),
  );
  const other = othersOn(records, { project, machine }).find((r) => r.accounts.some((a) => !out.has(a.name)));
  return other?.machine ?? null;
}
