// The pushes as steps of the tick (RISA-5075): a headless session's question goes to the
// user's phone through the push helper, one a tick, and the helpers of earlier ticks that have ended leave
// Claude Code's list (push-helpers.ts).
import { listAsks, pushText, toPush, toldAt } from "../attention/door.ts";
import type { Ask } from "../attention/door.ts";
import { isLateCard } from "../planning/door.ts";
import { machineFlavor, sessionLabel } from "../sessions/door.ts";
import { HELPER_SESSION } from "./names.ts";
import { loggedInEnv } from "./login-check.ts";
import type { Logins } from "./login-check.ts";
import { removeEndedInboxes } from "../sessions/door.ts";
import { removeEndedHelpers } from "./push-helpers.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";

/** The line `ask` would have printed for A: its session's label, its topic and text. */
function lineOf(a: Ask, { records, facts }: StepFacts["g"]) {
  const record = records.find((r) => r.name === a.session)?.record;
  const label = record?.kind
    ? sessionLabel({ name: a.session, kind: record.kind, remote: record.remote ?? null }, machineFlavor())
    : "";
  // The default's time as the mark leaves it once pushed.
  return pushText(toldAt(a, facts.now), label ? `${label} · ` : "");
}

const whoOf = (a: Ask) => a.session ?? "a headless session";

/** Pushes LINE for A through DOOR; a helper that didn't start is tried again next tick. Whether it started. */
export function pushOne(a: Ask, line: string, now: number, door: StepDoor, say: Say): boolean {
  const refused = door.push(line);
  if (refused !== null) {
    const why = refused.failed || `exit ${refused.exit ?? "timeout"}`;
    say(`push: ${HELPER_SESSION} didn't start for ${a.id} (tried again next tick): ${why}`);
    return false;
  }
  door.markPushed(a.id, now);
  say(`push: pushed ${a.id} (${a.topic}) for ${whoOf(a)}`);
  return true;
}

/**
 * The push of a headless session's question (RISA-438): the oldest open ask with `push: "dispatcher"` and no
 * `pushedAt` (attention's toPush). Not while limited: the helper is a claude. It opens on a logged-in
 * account of LOGINS. Returns whether it started one.
 */
export const pushStep: Step<{ logins: Logins | null | undefined }> = {
  name: "push",
  runs: (mode) => !mode.limited && !mode.hubDown,
  fails: "said",
  step(facts, { logins }, say) {
    const { p, g, mode } = facts;
    const env = loggedInEnv(facts.env, logins);
    const [ask] = toPush(listAsks(p.asks, { owed: isLateCard }));
    if (!ask) return false;
    const line = lineOf(ask, g);
    if (!mode.dryRun) return pushOne(ask, line, g.facts.now, stepDoor({ ...facts, env }), say);
    say(`push: would push ${ask.id} for ${whoOf(ask)}: ${line}`);
    return false;
  },
};

/** The helpers and the inbox sessions that have ended, taken out of their program's list (RISA-3266, RISA-5727). It never counts as acting. */
export const helpersStep: Step = {
  name: "push helper",
  runs: (mode) => !mode.dryRun && !mode.hubDown,
  fails: "said",
  step({ p }, _earlier, say) {
    removeEndedHelpers(p.sessions, say);
    removeEndedInboxes(p.sessions, say);
    return false;
  },
};
