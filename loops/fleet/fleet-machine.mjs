// The machine record (fleet-placement, RISA-1194): what each machine says it can run, so
// placement and the user both see the fleet's room. One inbox-store file a machine,
// `<machine>.machine.json` (`<machine>` home.mjs's machineName), written only by that
// machine's inbox keeper's dispatcher (home.mjs inboxKeeper). The store module
// (backlog/inbox-store.mjs) does every git step.
//
// machineRecordOf (pure) builds it from the facts the tick gathered:
//
//   { v: 1, machine, at, load: { five, cores, busy }, lanes: { cap, running },
//     accounts: [{ name, fiveHour, sevenDay, resetsAt, stalled }], tags,
//     projects: [{ project, ready, why }] }
//
// `lanes.cap` is machine.json's `lanes` (null: no machine-wide cap); `running`, the managed
// orchestrator (`prd`) session records with a live pid across every configured repo
// (runningLanes). Each account's numbers are its merged usage reading (usage.mjs
// mergeReadings); `stalled`, whether a stall holds. `projects`, dispatch/ready.mjs readyAll's
// readings from the last fetched copy.
//
// machineStep writes it when one is due (machineDue, pure, the digest's rules without the
// urgent one): anything but `at` differs from the last write and 5 minutes have passed
// ("changed"), or 30 minutes have ("heartbeat"). The last write's hash and time are the
// dispatcher's state (`machine` in .dispatch.json). A dry run prints what it would write;
// a store failure is one line and a retry at the next due tick.
//
// machinesNow reads every machine's record from the store's last fetched copy; one whose
// `at` is over 60 minutes old (its machine is off or cut off) is left out, as is one that
// doesn't parse.
//
// On the hub (fleet-state-2-2: `machines` in the store's marker, live-backend.mjs), the
// step writes the record as the `records` row of kind `machine` keyed by the machine
// (hub-records.mjs putRecord), with no store commit; a hub that can't serve is the failed
// write's line, the state unchanged. machinesNow reads the rows (listRecords) and filters
// them as the files; a hub that can't serve throws HubDown (no fallback). Before that
// cutover, a step given MIRROR (the dispatcher's) puts the row on a configured hub too
// after the store write (hub-records.mjs mirrorLines, RISA-2933). parseMachineRecord refuses a file that isn't JSON or carries another `v`,
// naming the file.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { listRecords, mirrorLines, putRecord } from "../store/hub-records.mjs";
import { processProbe, readRecords, recordLive } from "../sessions/sessions.mjs";

/** The record's format version. */
export const MACHINE_V = 1;
/** A changed record waits this long after the last write. */
export const CHANGED_MS = 5 * 60_000;
/** With nothing changed, the record is written again this often. */
export const HEARTBEAT_MS = 30 * 60_000;
/** A record older than this is left out by machinesNow. */
export const STALE_MS = 60 * 60_000;

/** A machine record file's suffix: `<machine>.machine.json`. */
export const MACHINE_SUFFIX = ".machine.json";
const SUFFIX = MACHINE_SUFFIX;
/** The marker kind of the machine records, and their `records` kind on the hub. */
const MARKER_KIND = "machines";
const RECORD_KIND = "machine";

/** A record that can't be read: not JSON, not an object, or another version. */
export class MachineRecordError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "MachineRecordError";
  }
}

/** The store file of machine NAME's record. @param {string} name */
export const machineFileFor = (name) => `${name}${SUFFIX}`;

const iso = (/** @type {number | null | undefined} */ t) =>
  typeof t === "number" && Number.isFinite(t) ? new Date(t).toISOString() : null;

/**
 * @typedef {{ v: 1, machine: string, at: string,
 *   load: { five: number | null, cores: number, busy: boolean },
 *   lanes: { cap: number | null, running: number },
 *   accounts: { name: string, fiveHour: number | null, sevenDay: number | null,
 *     resetsAt: string | null, stalled: boolean }[],
 *   tags: string[], projects: { project: string, ready: boolean, why: string[] }[] }} MachineRecord
 */

/**
 * The record from the tick's facts. Pure.
 * @param {{ machine: string, now: number,
 *   load: { load: number | null, cores: number, busy: boolean },
 *   lanes: { cap: number | null, running: number },
 *   accounts: { name: string, usage: Record<string, any> | null }[],
 *   tags: string[], projects: { project: string, ready: boolean, why: string[] }[] }} facts
 *   load: the load gate (dispatch/load-gate.mjs readLoadGate); accounts: each account's merged reading
 *   (usage.mjs mergeReadings; null: none); projects: readyAll's readings
 * @returns {MachineRecord}
 */
export function machineRecordOf({ machine, now, load, lanes, accounts, tags, projects }) {
  return {
    v: MACHINE_V,
    machine,
    at: /** @type {string} */ (iso(now)),
    load: {
      five: typeof load.load === "number" ? Math.round(load.load * 100) / 100 : null,
      cores: load.cores,
      busy: Boolean(load.busy),
    },
    lanes: { cap: lanes.cap ?? null, running: lanes.running },
    accounts: accounts.map(({ name, usage }) => ({
      name,
      fiveHour: usage?.known ? (usage.fiveHour?.percent ?? null) : null,
      sevenDay: usage?.known ? (usage.sevenDay?.percent ?? null) : null,
      resetsAt: usage?.known || usage?.stalled?.length ? iso(usage.resetsAt) : null,
      stalled: Boolean(usage?.stalled?.length),
    })),
    tags: [...tags],
    projects: projects.map((p) => ({ project: p.project, ready: p.ready, why: [...p.why] })),
  };
}

/** The record's file text. Pure. @param {MachineRecord} r */
export const machineText = (r) => `${JSON.stringify(r, null, 2)}\n`;

/**
 * A record file's object. Throws a MachineRecordError naming FILE when it isn't JSON,
 * isn't one object, or carries a `v` this release doesn't read.
 * @param {string} text @param {string} file
 * @returns {MachineRecord}
 */
export function parseMachineRecord(text, file) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new MachineRecordError(`${file}: not JSON (${e instanceof Error ? e.message : e})`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new MachineRecordError(`${file}: must hold one JSON object`);
  if (raw.v !== MACHINE_V)
    throw new MachineRecordError(
      `${file}: version ${JSON.stringify(raw.v)}, and this release reads v: ${MACHINE_V}`,
    );
  return raw;
}

/** The record's hash but `at`. Pure. @param {MachineRecord} r */
export const machineHash = (r) => {
  const { at: _at, ...rest } = r;
  return createHash("sha256").update(JSON.stringify(rest)).digest("hex");
};

/** @typedef {{ at?: number, hash?: string }} MachineState the dispatcher's state's `machine` */

/**
 * Whether a write is due, and why. Pure.
 * @param {MachineState | undefined} state the last write's time and hash
 * @param {MachineRecord} record @param {number} now
 * @returns {"changed" | "heartbeat" | null}
 */
export function machineDue(state, record, now) {
  const since = typeof state?.at === "number" ? now - state.at : Infinity;
  if (machineHash(record) !== state?.hash && since >= CHANGED_MS) return "changed";
  if (since >= HEARTBEAT_MS) return "heartbeat";
  return null;
}

/**
 * One tick's machine step: builds the record only when a write may be due by time, and
 * writes it through the store when one is. Returns the lines and the next state (a dry
 * run, a store failure and no write: the state as it was).
 * @param {{ store: { write: (file: string, edit: (t: string | null) => string | null, message: string,
 *   opts?: { log?: (l: string) => void }) => string | null,
 *   read?: (file: string, opts?: { fetch?: boolean }) => string | null }, machine: string,
 *   state?: MachineState, build: () => MachineRecord, now: number, dryRun?: boolean,
 *   hub?: (op: string, args?: any) => any, env?: NodeJS.ProcessEnv, log?: (line: string) => void,
 *   mirror?: boolean }} opts
 *   hub, env, log: the hub call, its env and the hub's log line (hub-records.mjs), defaulted;
 *   mirror: before the cutover, put the row on a configured hub too (mirrorLines)
 * @returns {{ lines: string[], state: MachineState }}
 */
export function machineStep({
  store,
  machine,
  state = {},
  build,
  now,
  dryRun = false,
  hub,
  env,
  log,
  mirror = false,
}) {
  const since = typeof state.at === "number" ? now - state.at : Infinity;
  if (since < CHANGED_MS) return { lines: [], state };
  const record = build();
  const why = machineDue(state, record, now);
  if (!why) return { lines: [], state };
  const file = machineFileFor(machine);
  const text = machineText(record);
  const what = `${file} (${why})`;
  if (dryRun) return { lines: [`fleet: would write ${what}`], state };
  let where = "";
  const row = {
    store,
    markerKind: MARKER_KIND,
    kind: RECORD_KIND,
    key: machine,
    record,
    at: record.at,
    ...hubOpts({ hub, env, log }),
  };
  try {
    const put = putRecord(row);
    if ("backend" in put)
      store.write(file, () => text, `fleet: ${machine}'s machine record (${why})`, { log: () => {} });
    else where = " on the hub";
  } catch (e) {
    return {
      lines: [
        `fleet: couldn't write ${file} (${e instanceof Error ? e.message : e}); tried again next due tick`,
      ],
      state,
    };
  }
  const lines = [`fleet: wrote ${what}${where}`];
  if (!where && mirror) lines.push(...mirrorLines(row, file));
  return { lines, state: { at: now, hash: machineHash(record) } };
}

/** The hub options given, without the ones left unset (hub-records.mjs defaults them). */
const hubOpts = (/** @type {Record<string, any>} */ o) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/**
 * Every machine's record, by machine: the hub's rows when the marker lists `machines`
 * (a hub that can't serve throws HubDown), else the store's last fetched copy's files. One
 * over STALE_MS old, without a readable `at`, or that doesn't parse is left out.
 * @param {{ store: { names: (o?: { fetch?: boolean }) => string[],
 *   read: (file: string, o?: { fetch?: boolean }) => string | null }, now: number,
 *   hub?: (op: string, args?: any) => any, env?: NodeJS.ProcessEnv, log?: (line: string) => void }} opts
 * @returns {Record<string, MachineRecord>}
 */
export function machinesNow({ store, now, hub, env, log }) {
  const listed = listRecords({
    store,
    markerKind: MARKER_KIND,
    kind: RECORD_KIND,
    ...hubOpts({ hub, env, log }),
  });
  /** @type {{ file: string, text: string | null }[]} */
  const texts =
    "rows" in listed
      ? listed.rows.map((r) => ({ file: machineFileFor(r.key), text: JSON.stringify(r.record) }))
      : store
          .names({ fetch: false })
          .filter((n) => n.endsWith(SUFFIX))
          .map((file) => ({ file, text: store.read(file, { fetch: false }) }));
  /** @type {Record<string, MachineRecord>} */
  const out = {};
  for (const { file, text } of texts) {
    if (text === null) continue;
    let r;
    try {
      r = parseMachineRecord(text, file);
    } catch (e) {
      if (!(e instanceof MachineRecordError)) throw e;
      continue;
    }
    const at = Date.parse(r.at ?? "");
    if (!Number.isFinite(at) || now - at > STALE_MS) continue;
    out[r.machine || file.slice(0, -SUFFIX.length)] = r;
  }
  return out;
}

/**
 * The running orchestrator lanes on this machine: managed `prd` session records with a
 * live pid, over every repo the machine config lists (each one's `.loops/.sessions`); a headless
 * session the daemon moved counts (sessions.mjs recordLive, RISA-3355). PROC stands in for ps (tests).
 * @param {import("../config/machine.mjs").Machine | null} machine
 * @param {{ records?: (dir: string) => { name: string, record: any }[],
 *   proc?: (pid: number) => { startedMs: number } | null, now?: number }} [probes]
 * @returns {number}
 */
export function runningLanes(machine, { records = readRecords, proc, now = Date.now() } = {}) {
  /** @type {(pid: number, at: number) => import("../sessions/sessions.mjs").ProcessState} */
  const probe = proc
    ? (pid) => {
        const p = proc(pid);
        return p ? { state: "running", proc: p } : { state: "gone" };
      }
    : processProbe;
  let n = 0;
  for (const repo of machine?.repos ?? [])
    for (const { record } of records(join(repo.path, ".loops", ".sessions")))
      if (record?.managed === true && record.kind === "prd" && recordLive(record, { now, probe })) n++;
  return n;
}
