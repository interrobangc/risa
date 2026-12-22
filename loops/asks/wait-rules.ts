// Whose a wait is (RISA-1708): the role a `risa job watch` tells when it ends, the session that role
// is, and which message is a wait's. jobs keeps these facts with the wait (its `data`) and never
// reads them; wait-tell.ts does the telling.
//
// sessions/context.ts loads this with require(), so neither it nor what it imports has a top-level
// await: it never imports message.ts.
import { JobRefusal, jobState, liveWait, runnerAlive } from "../jobs/door.ts";
import type { JobRecord } from "../jobs/door.ts";

/** What a wait's declarer hands in for the telling: read back by `toldOf`, printed beside `watch`'s own fields. */
export type Told = {
  /** The role to tell. */
  tell: string;
  note: string;
  /** The declarer's commit. */
  since: string | null;
  /** The declaring checkout's top. */
  checkout?: string;
  /** In the message's `storeId`, so a second try writes no second message and no other project can name a local wait. */
  tellKey: string;
};

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Wait RECORD's facts for the telling; none for a record with none. */
export const toldOf = (record: JobRecord): Partial<Told> => record.data?.watch ?? {};

const MET = "wait met: ";
/** The result a met wait printed in its LOG (loops/jobs/PAGE.md, the env contract), or null. */
export function resultOf(log: string): string | null {
  const line = log
    .split("\n")
    .filter((l) => l.startsWith(MET))
    .at(-1);
  return line === undefined ? null : line.slice(MET.length).trim();
}

/** The store id of the message wait ID writes. */
export const waitStoreId = (id: string, tellKey: string) => `wait:${id}:${tellKey}`;

/**
 * The session a role tells: `backlog` (its mailbox is the project's), `prd-<topic>`,
 * `plan-<topic>`. Throws a one-line JobRefusal on any other.
 */
export function sessionOf(role: string) {
  const r = String(role ?? "").trim();
  if (r === "backlog") return "backlog";
  const m = /^(orchestrator|planner):(.+)$/.exec(r);
  if (m && NAME.test(m[2])) return `${m[1] === "orchestrator" ? "prd" : "plan"}-${m[2]}`;
  throw new JobRefusal(
    `unknown role ${r || "(none)"}: give backlog, orchestrator:<topic> or planner:<topic>`,
  );
}

/** A role's session, or null when it names none. */
const sessionOrNull = (role: string) => {
  try {
    return sessionOf(role);
  } catch {
    // fallback: no role any wait can tell
    return null;
  }
};

/**
 * The live waits whose role resolves to SESSION. STATEOF reads a record's state.
 */
export const told = (
  records: any[],
  session: string,
  stateOf: (record: any) => string = (r) => jobState(r, runnerAlive(r)),
) =>
  records.filter(
    (r) => r?.watch && sessionOrNull(toldOf(r).tell ?? "") === session && liveWait(r, stateOf(r)),
  );

/** `waitStoreId`'s parts. */
const STORE_ID = /^wait:([A-Za-z0-9][A-Za-z0-9._-]*):([0-9a-f]+)$/;

/**
 * Whether MESSAGE is a local wait's: marked `via: "wait"`, its storeId `wait:<id>:<key>`
 * naming a wait READRECORD finds whose data has that key. Another project's
 * message can't know a local key.
 */
export function waitMessage(message: any, readRecordOf: (id: string) => any) {
  if (message?.via !== "wait") return false;
  const m = STORE_ID.exec(String(message.storeId ?? ""));
  if (!m) return false;
  const record = readRecordOf(m[1]);
  return Boolean(record?.watch) && toldOf(record).tellKey === m[2];
}
