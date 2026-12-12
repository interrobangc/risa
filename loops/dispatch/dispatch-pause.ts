// The project's dispatch pause on the hub (dispatch-pause-hub, PRD _The pause module_). The only
// reader and writer of the hub's `dispatch-pause` records.
//
//   readPause(project)                     the row keyed `project`, or null; a malformed row throws
//   setPause(project, pause)               puts the row, its time `pause.at`
//   liftPause(project, { notAfter })       deletes it: "lifted", "newer" (a later row kept), "none"
//   markFollower(project, machine, at)     the mark `<project>/<machine>`: a dispatcher reads the pause
//   followers(project)                     the machines with a mark
//   standing(row, unsent)                  which pause stands (pure)
//   pauseText(paused, ago)                 the words that describe a pause (pure)
//   projectOf(env)                         the project's name on the hub, its digest's
//
// The hub calls are store/hub-kinds.ts's: a down hub throws HubDown, with no fallback. OPTS inject
// the hub call, the logger, the cache folder, the clock and the env.
import { loadConfig, storeNameOf } from "../config.mjs";
import { deleteHubRecord, listHubRecords, putHubRecord } from "../store/hub-kinds.ts";

export const KIND = "dispatch-pause";

export type HubOpts = import("../store/hub-kinds.ts").HubKindOpts;

export type PauseRow = {
  project?: string;
  at: string;
  why: string;
  until?: string;
  by?: string;
  machine?: string;
};

/** This project's name on the hub (its digest's), or null when its config has none. */
export const projectOf = (env: NodeJS.ProcessEnv = process.env): string | null =>
  storeNameOf(loadConfig({ env }).config) ?? null;

/** The row keyed exactly PROJECT, or null. A row that isn't an object with a string `at` throws. */
export function readPause(project: string, opts: HubOpts = {}): PauseRow | null {
  const row = listHubRecords({ kind: KIND, ...opts }).find((r) => r.key === project);
  if (!row) return null;
  const rec = row.record;
  if (!rec || typeof rec !== "object" || Array.isArray(rec) || typeof rec.at !== "string")
    throw new Error(`the hub's dispatch pause for ${project} can't be read: ${JSON.stringify(rec)}`);
  return rec;
}

/** Put the project's pause row, its time the pause's `at`. */
export function setPause(project: string, pause: PauseRow, opts: HubOpts = {}) {
  return putHubRecord({ kind: KIND, key: project, record: { ...pause, project }, at: pause.at, ...opts });
}

/** Delete the project's pause, only a pause no later than NOTAFTER when given. */
export function liftPause(
  project: string,
  { notAfter }: { notAfter?: string } = {},
  opts: HubOpts = {},
): "lifted" | "newer" | "none" {
  const r = deleteHubRecord({ kind: KIND, key: project, notAfter, ...opts });
  if (r.deleted) return "lifted";
  return r.newer ? "newer" : "none";
}

/** Mark that MACHINE's dispatcher reads PROJECT's hub pause. */
export function markFollower(project: string, machine: string, at: string, opts: HubOpts = {}) {
  return putHubRecord({
    kind: KIND,
    key: `${project}/${machine}`,
    record: { project, machine, at },
    at,
    ...opts,
  });
}

/** The machines with a follower mark for PROJECT. */
export function followers(project: string, opts: HubOpts = {}): string[] {
  const prefix = `${project}/`;
  return listHubRecords({ kind: KIND, ...opts })
    .filter((r) => r.key.startsWith(prefix) && r.key.length > prefix.length)
    .map((r) => r.record?.machine ?? r.key.slice(prefix.length));
}

/**
 * The pause that stands when the hub holds ROW and the machine an unsent pause UNSENT: the row,
 * unless the row has `until` and the unsent one has none, then the unsent one. Either may be null.
 */
export function standing<R extends { until?: string }, U extends { until?: string }>(
  row: R | null | undefined,
  unsent: U | null | undefined,
): R | U | null {
  if (!row) return unsent ?? null;
  if (!unsent) return row;
  return row.until && !unsent.until ? unsent : row;
}

/** `paused[, <ago> ago][ by <by>][ on <machine>]: <why, or "by hand">`. */
export function pauseText(
  paused: { why?: string; by?: string; machine?: string },
  ago?: string | null,
): string {
  const who = !paused.by ? "" : paused.by === "by hand" ? " by hand" : ` by ${paused.by}`;
  return `paused${ago ? `, ${ago} ago` : ""}${who}${
    paused.machine ? ` on ${paused.machine}` : ""
  }: ${paused.why || "by hand"}`;
}
