// The project's dispatch pause on the hub (dispatch-pause-hub, PRD _The pause module_). The only
// reader and writer of the hub's `dispatch-pause` records.
//
//   readPause(project)                     the row keyed `project`, or null; a malformed row throws
//   setPause(project, pause, { ifAt })     puts the row, its time `pause.at`; given IFAT only over the
//                                          row of that time (null: over none); whether it did
//   liftPause(project, { notAfter, ifAt }) deletes it: "lifted", "newer" (a later row kept), "none"
//   markFollower(project, machine, at)     the mark `<project>/<machine>`: a dispatcher reads the pause
//   followers(project)                     the machines with a mark
//   standing(row, unsent)                  which pause stands (pure)
//   pauseText(paused, ago)                 the words that describe a pause (pure)
//   byWhom(by)                             "by <who>", or "by hand" (pure)
//   projectOf(env)                         the project's name on the hub, its digest's
//   syncPause({ state, project, machine }) brings a machine's copy (`paused` in its .dispatch.json)
//                                          in line with the hub's row; the lines to log
//
// The hub calls are store/hub-kinds.ts's: a down hub throws HubDown, with no fallback. OPTS inject
// the hub call, the logger, the cache folder, the clock and the env.
import { loadConfig, storeNameOf } from "../config/config.mjs";
import { deleteHubRecord, listHubRecords, putHubRecord } from "../store/hub-kinds.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { HUB_RESUMED } from "../sessions/coordinator.mjs";
import { firstLine, readState, updateState } from "./state.ts";
import type { DispatchState } from "./state.ts";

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

/**
 * Put the project's pause row, its time the pause's `at`; given IFAT only over the row of that time
 * (null: over none). False when another row stands, or the one named is gone: nothing was written.
 */
export function setPause(
  project: string,
  pause: PauseRow,
  opts: HubOpts & { ifAt?: string | null } = {},
): boolean {
  const record = { ...pause, project };
  return putHubRecord({ kind: KIND, key: project, record, at: pause.at, ...opts }).written;
}

/**
 * Delete the project's pause: given NOTAFTER only one no later, given IFAT only the one of exactly
 * that time ("none" where another stands).
 */
export function liftPause(
  project: string,
  { notAfter, ifAt }: { notAfter?: string; ifAt?: string } = {},
  opts: HubOpts = {},
): "lifted" | "newer" | "none" {
  const r = deleteHubRecord({ kind: KIND, key: project, notAfter, ifAt, ...opts });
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

/** A pause given by no session. */
export const BY_HAND = "by hand";

/** "by <who>", BY_HAND read as it is. */
export const byWhom = (by: string): string => (by === BY_HAND ? BY_HAND : `by ${by}`);

/** `paused[, <ago> ago][ by <by>][ on <machine>]: <why, or "by hand">`. */
export function pauseText(
  paused: { why?: string; by?: string; machine?: string },
  ago?: string | null,
): string {
  return `paused${ago ? `, ${ago} ago` : ""}${paused.by ? ` ${byWhom(paused.by)}` : ""}${
    paused.machine ? ` on ${paused.machine}` : ""
  }: ${paused.why || BY_HAND}`;
}

// ---- the sync step -------------------------------------------------------------------

type Copy = NonNullable<DispatchState["paused"]>;

/** ROW as a machine's copy of it. A field that isn't text is left out: no `until`, no end. */
function copyOf(row: PauseRow): Copy {
  const text = (v: unknown) => typeof v === "string" && v !== "";
  return {
    at: row.at,
    why: text(row.why) ? row.why : "",
    ...(text(row.until) ? { until: row.until } : {}),
    ...(text(row.by) ? { by: row.by } : {}),
    ...(text(row.machine) ? { machine: row.machine } : {}),
    hub: true,
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Bring the machine's copy (`paused` in the file STATE) in line with PROJECT's row on the hub, and
 * return the lines to log. An unsent pause (a copy without `hub`, or the `pending` beside one) goes
 * up where `standing` picks it; else the copy becomes the row, or none. A hub that can't serve or
 * can't be read changes nothing, and neither does a row written since it was read. The copy is written only where it is still what was read: a command
 * given meanwhile wins, and a pause it dropped while this sent it is taken off the hub again. A copy
 * whose lift was begun here (`pauseLifting`, drain.ts holdStep) is left to holdStep once the row is
 * gone: it files the report; so is one whose lift began after this read the state (RISA-3532).
 * FOLLOWER: mark on the hub, once, that MACHINE's dispatcher reads it.
 */
export function syncPause({
  state,
  project,
  machine,
  env = process.env,
  follower = true,
  opts = {},
}: {
  state: string;
  project: string | null;
  machine: string;
  env?: NodeJS.ProcessEnv;
  follower?: boolean;
  opts?: HubOpts;
}): string[] {
  if (project === null || (opts.hub === undefined && !hubConfigured(env))) return [];
  const hubOpts: HubOpts = { ...opts, env };
  const before = readState(state);
  const copy = before.paused ?? null;
  const lines: string[] = [];

  let row: PauseRow | null;
  try {
    row = readPause(project, hubOpts);
  } catch (e) {
    // a down hub: viaHub said it
    if (!isDown(e)) lines.push(`pause: couldn't read the hub's (${firstLine(e)}); kept as it was`);
    return lines;
  }

  const unsent = copy && (copy.hub ? copy.pending : copy);
  const lifting = Boolean(copy?.hub && before.pauseLifting === copy.at);
  let next = row ? copyOf(row) : lifting ? copy : null;
  let sent: PauseRow | null = null;
  if (unsent && !(lifting && !row) && standing(row, unsent) === unsent) {
    const { at, why, until } = unsent;
    sent = { at, why, ...(until ? { until } : {}), by: unsent.by ?? BY_HAND, machine };
    try {
      if (!setPause(project, sent, { ...hubOpts, ifAt: row?.at ?? null })) {
        lines.push("pause: not sent to the hub, whose own changed meanwhile; tried again next tick");
        return lines;
      }
    } catch (e) {
      if (!isDown(e)) lines.push(`pause: couldn't send it to the hub (${firstLine(e)}); kept as it was`);
      return lines;
    }
    next = copyOf(sent);
  }

  if (sent || !same(copy, next)) {
    const found: { paused: Copy | null; lifting: boolean } = { paused: null, lifting: false };
    updateState(state, (s) => {
      found.paused = s.paused ?? null;
      if (!same(found.paused, copy)) return;
      // holdStep began this copy's lift after the read: the row went by its hand, the rest is its.
      if (!row && !sent && copy?.hub && s.pauseLifting === copy.at) return void (found.lifting = true);
      s.paused = next;
      if (s.pauseLifting !== next?.at) delete s.pauseLifting;
    });
    if (!same(found.paused, copy)) return sent ? [...lines, ...unsend(found.paused)] : lines;
    if (sent) lines.push(`pause: sent to the hub: ${sent.why || BY_HAND} (set here ${sent.at})`);
    if (!copy && next) lines.push(pauseText(next));
    if (copy && !next && !found.lifting) lines.push(HUB_RESUMED);
  }

  if (follower && before.pauseFollower !== machine)
    try {
      markFollower(project, machine, new Date(opts.now ?? Date.now()).toISOString(), hubOpts);
      updateState(state, (s) => void (s.pauseFollower = machine));
    } catch (e) {
      lines.push(
        `pause: couldn't mark on the hub that this machine follows it (${firstLine(e)}); tried again next tick`,
      );
    }
  return lines;

  /** SENT went up while a command changed the copy to NOW: put the hub right where that dropped it. */
  function unsend(now: Copy | null): string[] {
    // It is the copy by now (the watchdog's run), or a newer unsent pause is: the next run decides.
    if (now && (!now.hub || now.pending || now.at === sent!.at)) return [];
    // Only ever the row sent: never over, or off, a row another machine wrote since, older or newer.
    const ifAt = sent!.at;
    const overSent = { ...hubOpts, ifAt };
    try {
      if (now && now.at !== copy!.at)
        setPause(project!, pauseOf(now), overSent); // a newer pause, sent by the command
      else if (now && row)
        setPause(project!, row, overSent); // the hub's own, put back
      else liftPause(project!, { ifAt }, hubOpts);
      return [];
    } catch (e) {
      return [
        `pause: ${sent!.why || BY_HAND} was dropped here while it was being sent, but the hub still has it (${firstLine(e)}): resume again`,
      ];
    }
  }
}

/** A copy as the hub's row. */
function pauseOf({ hub: _hub, pending: _pending, ...pause }: Copy): PauseRow {
  return pause;
}

/** Whether E is a hub that can't serve (store/hub-kinds.ts throws its HubDown for an old one too). */
const isDown = (e: unknown) => (e as Error | null)?.name === "HubDown";
