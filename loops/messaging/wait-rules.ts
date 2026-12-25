// Whose a wait is (RISA-1708): the role a `risa job watch` tells when it ends, the session that role
// is, and which waits tell a session. wait-message.ts has what a wait's record and message say;
// wait-tell.ts does the telling. The door loads both this and that on a call, as jobs' door is slow to load.
import { JobRefusal, jobState, liveWait } from "../jobs/door.ts";
import type { JobRecord } from "../jobs/door.ts";
import { TOPIC_NAME, toldOf } from "./wait-message.ts";

/** The name of the session that has KIND's work on TOPIC: the roles' to say. */
export type NameOf = (kind: "prd" | "plan", topic: string) => string;

/**
 * The session a role tells: `backlog` or `coordinator` (the project's mailbox is both's), or its topic's orchestrator or
 * planner, by NAMEOF. Throws a one-line JobRefusal on any other.
 */
export function sessionOf(role: string, nameOf: NameOf) {
  const r = String(role ?? "").trim();
  if (r === "backlog" || r === "coordinator") return r;
  const m = /^(orchestrator|planner):(.+)$/.exec(r);
  if (m && TOPIC_NAME.test(m[2])) return nameOf(m[1] === "orchestrator" ? "prd" : "plan", m[2]);
  throw new JobRefusal(
    `unknown role ${r || "(none)"}: give backlog, coordinator, orchestrator:<topic> or planner:<topic>`,
  );
}

/** A role's session, or null when it names none. */
const sessionOrNull = (role: string, nameOf: NameOf) => {
  try {
    return sessionOf(role, nameOf);
  } catch {
    // fallback: no role any wait can tell
    return null;
  }
};

/**
 * The live waits whose role resolves to SESSION. STATEOF reads a record's state.
 */
export const told = (
  records: JobRecord[],
  session: string,
  nameOf: NameOf,
  stateOf: (record: JobRecord) => string = (r) => jobState(r),
) =>
  records.filter(
    (r) => r?.watch && sessionOrNull(toldOf(r).tell ?? "", nameOf) === session && liveWait(r, stateOf(r)),
  );
