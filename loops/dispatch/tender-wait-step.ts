// The tender's own wait on the user (RISA-2530). The tender raises every other session's
// permission prompt or dialog (tend-waiting.ts), but stopped on one itself it runs no `tend`,
// so its heartbeat's waitingAt is read by no one. The dispatcher, which keeps the tender
// alive, reads it here, in the tick's keep-alive part.
//
// One report (session KEEP_SESSION) once the live tender has waited WAIT_MIN (RISA_TEND_WAIT_MIN)
// minutes, recorded as the state's tenderWaitReported (its waitingAt): a new waitingAt reports
// again; no wait (cleared, under WAIT_MIN, or no live tender) clears the record. A dry
// tick says "would report" and writes nothing; a failed filing is one line and no record,
// so the next tick retries.
import { WAIT_MIN, waitingSessions } from "../sessions/tend-waiting.ts";
import { KEEP_SESSION } from "../shared/dispatch-names.ts";
import { TENDER_KIND } from "../shared/dispatch-names.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step } from "./step.ts";

/** RISA_TEND_WAIT_MIN's minutes, else WAIT_MIN. */
const waitMinOf = (env: NodeJS.ProcessEnv) => {
  const n = Number(env.RISA_TEND_WAIT_MIN);
  return env.RISA_TEND_WAIT_MIN && Number.isFinite(n) && n >= 0 ? n : WAIT_MIN;
};

/** An ISO time as hh:mm UTC. */
const hhmm = (iso: string) => new Date(Date.parse(iso)).toISOString().slice(11, 16) + " UTC";

type Wait = { report: string } | "forget" | "none";

/**
 * What the tender's wait SINCE (none: it isn't waiting) asks for, WAITMS the least that counts and REPORTED
 * the one last reported. Pure.
 */
export function tenderWait(
  since: string | undefined,
  reported: string | undefined,
  { now, waitMs }: { now: number; waitMs: number },
): Wait {
  if (!since || now - Date.parse(since) < waitMs) return reported === undefined ? "none" : "forget";
  return reported === since ? "none" : { report: since };
}

/** Files WAIT's report through DOOR, or forgets the last one. Returns whether it filed one. */
export function actOnWait(wait: Wait, door: StepDoor, say: Say): boolean {
  if (wait === "forget") door.update((s) => void delete s.tenderWaitReported);
  if (typeof wait === "string") return false;
  const since = wait.report;
  const text = `The tender has waited on a permission prompt or dialog since ${hhmm(since)} and runs nothing until it is answered in its session (tender tab)`;
  const failed = door.report({ topic: "dispatch", text, session: KEEP_SESSION });
  if (failed !== null) {
    say(`keep-alive tender: filing its wait's report failed: ${failed}`);
    return false;
  }
  door.update((s) => void (s.tenderWaitReported = since));
  say(`keep-alive tender: reported its wait since ${hhmm(since)}`);
  return true;
}

/** Returns whether it filed a report. */
export const tenderWaitStep: Step = {
  name: "keep-alive tender",
  runs: (mode) => !mode.hubDown,
  fails: "said",
  step(facts, _earlier, say) {
    const { p, g, env, mode } = facts;
    if (env.RISA_TENDER === "off") return false;
    const since = waitingSessions(p.sessions).find((w) => w.session === TENDER_KIND)?.since;
    const at = { now: g.facts.now, waitMs: waitMinOf(env) * 60_000 };
    const wait = tenderWait(since, readState(p.state).tenderWaitReported, at);
    if (!mode.dryRun) return actOnWait(wait, stepDoor(facts), say);
    if (typeof wait === "object") say(`keep-alive tender: would report its wait since ${hhmm(wait.report)}`);
    return false;
  },
};
