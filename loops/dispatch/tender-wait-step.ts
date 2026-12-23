// The tender's own wait on the user (RISA-2530). The tender raises every other session's
// permission prompt or dialog (tend-waiting.ts), but stopped on one itself it runs no `tend`,
// so its heartbeat's waitingAt is read by no one. The dispatcher, which keeps the tender
// alive, reads it here, in the tick's keep-alive part, by the pattern of inboxReportStep.
//
//   - tenderWaitStep(p, { dryRun, env, out, now }): one report (ask-front.ts --report, session
//     KEEP_SESSION) once the live tender has waited WAIT_MIN (RISA_TEND_WAIT_MIN) minutes,
//     recorded as the state's tenderWaitReported (its waitingAt): a new waitingAt reports
//     again; no wait (cleared, under WAIT_MIN, or no live tender) clears the record. A dry
//     tick says "would report" and writes nothing; a failed filing is one line and no record,
//     so the next tick retries. Returns whether it filed one.
import { join } from "node:path";
import { WAIT_MIN, waitingSessions } from "../sessions/tend-waiting.ts";
import { HERE } from "./base.ts";
import { KEEP_SESSION } from "../shared/dispatch-names.ts";
import { TENDER_KIND } from "./keep-alive.ts";
import { run } from "./run.ts";
import { readState, updateState } from "./state.ts";
import type { pathsOf } from "./state.ts";

/** RISA_TEND_WAIT_MIN's minutes, else WAIT_MIN. */
const waitMinOf = (env: NodeJS.ProcessEnv) => {
  const n = Number(env.RISA_TEND_WAIT_MIN);
  return env.RISA_TEND_WAIT_MIN && Number.isFinite(n) && n >= 0 ? n : WAIT_MIN;
};

/** An ISO time as hh:mm UTC. */
const hhmm = (iso: string) => new Date(Date.parse(iso)).toISOString().slice(11, 16) + " UTC";

export function tenderWaitStep(
  p: ReturnType<typeof pathsOf>,
  {
    dryRun,
    env,
    out,
    now = Date.now(),
  }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void; now?: number },
) {
  const reported = readState(p.state).tenderWaitReported;
  const since = waitingSessions(p.sessions).find((w) => w.session === TENDER_KIND)?.since;
  if (!since || now - Date.parse(since) < waitMinOf(env) * 60_000) {
    if (reported !== undefined && !dryRun)
      updateState(p.state, (s) => {
        delete s.tenderWaitReported;
      });
    return false;
  }
  if (reported === since) return false;
  if (dryRun) {
    out(`keep-alive tender: would report its wait since ${hhmm(since)}`);
    return false;
  }
  const r = run(
    "node",
    [
      join(HERE, "commands", "ask-front.ts"),
      "ask",
      "--topic",
      "dispatch",
      "--report",
      `The tender has waited on a permission prompt or dialog since ${hhmm(since)} and runs nothing until it is answered in its session (tender tab)`,
      "--session",
      KEEP_SESSION,
    ],
    { cwd: p.main, env: { ...env, RISA_ASKS_DIR: p.asks } },
  );
  if (!r.ok) {
    out(`keep-alive tender: filing its wait's report failed: ${(r.err || r.out).split("\n").pop()}`);
    return false;
  }
  updateState(p.state, (s) => {
    s.tenderWaitReported = since;
  });
  out(`keep-alive tender: reported its wait since ${hhmm(since)}`);
  return true;
}
