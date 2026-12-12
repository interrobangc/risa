// The fleet's records on the hub (fleet-state-2-2): digests and machine records, each a
// whole JSON document replaced on each write, in the hub's `records` table (loops/store/hub-ops.mjs
// records.put, records.list, records.delete).
//
// putRecord, listRecords and dropRecord ask live-backend.mjs liveBackend(store, MARKERKIND)
// (`digests`, `machines`): on "git" they return { backend: "git" } and call nothing, so the
// caller runs its store code unchanged. On "hub" a put returns { written: true }, a list
// { rows } ([{ key, record }]) and a drop { deleted } (the row's time, or null when there
// was none). Nothing stands in for a down hub: the call goes through viaHub for its one log
// line and its quiet period, and viaHub's `down` answer (a HubDown or a HubOld) is thrown
// as HubDown. No file is written for the records, and nothing is returned in the hub's
// place.
//
// A list is remembered in this process's memory for FRESH ms (default 5 s) per store and
// kind, so a tick reading one kind twice makes one hub call; a put or a drop forgets its
// kind's. OPTS inject the hub call, the logger, the cache folder (viaHub's state), the
// clock, FRESH and the env; callers pass none.
//
// mirrorRecord (RISA-2933) is the writers' step before the cutover: while MARKERKIND isn't
// in the marker, the store file stays the record, and the same row is put on the hub too
// when one is configured (RISA_HUB_URL, else the machine's hub.url), so the console, which
// reads the hub only, sees it. Best effort: a hub that can't serve is viaHub's one line
// and { mirrored: false }; any other failure is thrown for the caller's line.
import { HubDown } from "./hub-db.mjs";
import { cacheDir, defaultHub, defaultLog, hubEnv, liveBackend, viaHub } from "./live-backend.mjs";
import { HUB_VAR } from "../config/machine.mjs";

/** How long a list is remembered in memory. */
export const FRESH_MS = 5_000;

/**
 * @typedef {{ hub?: (op: string, args?: any) => any, log?: (line: string) => void,
 *   dir?: string, now?: number, fresh?: number, env?: NodeJS.ProcessEnv }} RecordOpts
 * @typedef {{ read?: (file: string, opts?: { fetch?: boolean }) => string | null,
 *   dir?: string, repo?: string }} Store
 */

/** The lists remembered: memo key → { at, rows }. */
const memo = new Map();

/** The memo key of STORE's KIND. @param {Store} store @param {string} kind */
const memoKey = (store, kind) => `${store?.dir ?? store?.repo ?? ""}\0${kind}`;

/** CALL through viaHub, its down answer thrown. */
function onHub(
  /** @type {() => any} */ call,
  /** @type {string} */ markerKind,
  /** @type {RecordOpts} */ opts,
) {
  const r = viaHub(call, {
    log: opts.log ?? defaultLog,
    dir: opts.dir ?? cacheDir(opts.env),
    now: opts.now ?? Date.now(),
    kind: markerKind,
  });
  if (r.down) throw new HubDown(`the hub can't serve the ${markerKind}`);
  return r.result;
}

/**
 * Write one record: on the hub, or { backend: "git" } when MARKERKIND isn't there.
 * @param {{ store: Store, markerKind: string, kind: string, key: string, record: any, at?: string } & RecordOpts} args
 * @returns {{ backend: "git" } | { written: true }}
 */
export function putRecord({ store, markerKind, kind, key, record, at, ...opts }) {
  if (liveBackend(store, markerKind) !== "hub") return { backend: "git" };
  memo.delete(memoKey(store, kind));
  const hub = opts.hub ?? defaultHub(opts.env);
  onHub(() => hub("records.put", { kind, key, record, at }), markerKind, opts);
  return { written: true };
}

/**
 * Put one record on the hub as well while MARKERKIND isn't in the marker (the store file is
 * the caller's own write). { mirrored: false } when the marker lists it (putRecord's case),
 * no hub is configured (no URL in ENV or the machine config) or the hub can't
 * serve (viaHub logs it); else { mirrored: true }.
 * @param {{ store: Store, markerKind: string, kind: string, key: string, record: any, at?: string } & RecordOpts} args
 * @returns {{ mirrored: boolean }}
 */
export function mirrorRecord({ store, markerKind, kind, key, record, at, ...opts }) {
  if (liveBackend(store, markerKind) === "hub") return { mirrored: false };
  if (!hubEnv(opts.env ?? process.env)[HUB_VAR]) return { mirrored: false };
  memo.delete(memoKey(store, kind));
  const hub = opts.hub ?? defaultHub(opts.env);
  try {
    onHub(() => hub("records.put", { kind, key, record, at }), markerKind, opts);
  } catch (e) {
    if (e instanceof HubDown) return { mirrored: false };
    throw e;
  }
  return { mirrored: true };
}

/**
 * The mirror's lines for ROW (mirrorRecord's arguments): one when it was put on the hub,
 * one naming a failed put, none when it wasn't tried or the hub can't serve (viaHub logged
 * that). The store write stands either way.
 * @param {Parameters<typeof mirrorRecord>[0]} row @param {string} file
 */
export function mirrorLines(row, file) {
  try {
    return mirrorRecord(row).mirrored ? [`fleet: put ${file} on the hub too`] : [];
  } catch (e) {
    return [`fleet: couldn't put ${file} on the hub (${e instanceof Error ? e.message : e})`];
  }
}

/**
 * Every record of KIND: on the hub (remembered for FRESH ms), or { backend: "git" } when
 * MARKERKIND isn't there.
 * @param {{ store: Store, markerKind: string, kind: string } & RecordOpts} args
 * @returns {{ backend: "git" } | { rows: { key: string, record: any }[] }}
 */
export function listRecords({ store, markerKind, kind, ...opts }) {
  if (liveBackend(store, markerKind) !== "hub") return { backend: "git" };
  const now = opts.now ?? Date.now();
  const fresh = opts.fresh ?? FRESH_MS;
  const k = memoKey(store, kind);
  const kept = memo.get(k);
  if (kept && now - kept.at < fresh) return { rows: kept.rows };
  const hub = opts.hub ?? defaultHub(opts.env);
  const rows = onHub(() => hub("records.list", { kind }), markerKind, { ...opts, now });
  memo.set(k, { at: now, rows });
  return { rows };
}

/**
 * Delete one record row (a digest or a machine record, by name): on the hub, or
 * { backend: "git" } when MARKERKIND isn't there (nothing is deleted: the record is a store
 * file). Forgets KIND's remembered list. Given NOTAFTER (the time the caller checked), a row
 * written later stays: { deleted: null, newer: <its time> }.
 * @param {{ store: Store, markerKind: string, kind: string, key: string, notAfter?: string } & RecordOpts} args
 * @returns {{ backend: "git" } | { deleted: string | null, newer?: string }}
 */
export function dropRecord({ store, markerKind, kind, key, notAfter, ...opts }) {
  if (liveBackend(store, markerKind) !== "hub") return { backend: "git" };
  memo.delete(memoKey(store, kind));
  const hub = opts.hub ?? defaultHub(opts.env);
  const r = onHub(() => hub("records.delete", { kind, key, notAfter }), markerKind, opts);
  return r?.newer ? { deleted: null, newer: r.newer } : { deleted: r?.deleted ?? null };
}
