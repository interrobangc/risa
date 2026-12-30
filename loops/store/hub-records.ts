// The fleet's records on the hub (fleet-state-2-2): digests and machine records, each a
// whole JSON document replaced on each write, in the hub's `records` table (loops/store/hub-ops.ts
// records.put, records.list, records.delete).
//
// putRecord writes one, listRecords gives a kind's rows ([{ key, record }]) and dropRecord deletes one,
// giving its time, or null when there was none. Nothing stands in for a down hub: the call goes through
// viaHub for its one log line and its quiet period, and viaHub's `down` answer (a HubDown or a HubOld) is
// thrown as HubDown. No file is written for the records, and nothing is returned in the hub's place.
//
// A list is remembered in this process's memory for FRESH ms (default 5 s) per STORE (its folder, else its
// repo) and kind, so a tick reading one kind twice makes one hub call; a put or a drop forgets its
// kind's. OPTS inject the hub call, the logger, the cache folder (viaHub's state), the
// clock, FRESH and the env; callers pass none.
import { HubDown } from "./hub-db.ts";
import { cacheDir, defaultHub, defaultLog, viaHub } from "./live-backend.ts";

/** How long a list is remembered in memory. */
export const FRESH_MS = 5_000;

/** The kinds of record, each with the word a hub's outage line names them by. */
const WORDS = { digest: "digests", machine: "machines" };
export type RecordKind = keyof typeof WORDS;

type RecordOpts = {
  hub?: (op: string, args?: any) => any;
  log?: (line: string) => void;
  dir?: string;
  now?: number;
  fresh?: number;
  env?: NodeJS.ProcessEnv;
};
/** The inbox store the records' project is in: only the remembered list's key. */
type Store = { dir?: string; repo?: string };
type Row = { key: string; record: any };

/** The lists remembered: memo key → { at, rows }. */
const memo = new Map<string, { at: number; rows: Row[] }>();

/** The memo key of STORE's KIND. */
const memoKey = (store: Store, kind: RecordKind) => `${store?.dir ?? store?.repo ?? ""}\0${kind}`;

/** CALL through viaHub, its down answer thrown. */
function onHub(call: () => any, kind: RecordKind, opts: RecordOpts) {
  const word = WORDS[kind];
  const r = viaHub(call, {
    log: opts.log ?? defaultLog,
    dir: opts.dir ?? cacheDir(opts.env),
    now: opts.now ?? Date.now(),
    kind: word,
  });
  if (r.down === true) throw new HubDown(`the hub can't serve the ${word}`);
  return r.result;
}

/** Write one record. */
export function putRecord({
  store,
  kind,
  key,
  record,
  at,
  ...opts
}: { store: Store; kind: RecordKind; key: string; record: any; at?: string } & RecordOpts): void {
  memo.delete(memoKey(store, kind));
  const hub = opts.hub ?? defaultHub(opts.env);
  onHub(() => hub("records.put", { kind, key, record, at }), kind, opts);
}

/** Every record of KIND (remembered for FRESH ms). */
export function listRecords({
  store,
  kind,
  ...opts
}: { store: Store; kind: RecordKind } & RecordOpts): Row[] {
  const now = opts.now ?? Date.now();
  const fresh = opts.fresh ?? FRESH_MS;
  const k = memoKey(store, kind);
  const kept = memo.get(k);
  if (kept && now - kept.at < fresh) return kept.rows;
  const hub = opts.hub ?? defaultHub(opts.env);
  const rows = onHub(() => hub("records.list", { kind }), kind, { ...opts, now });
  memo.set(k, { at: now, rows });
  return rows;
}

/**
 * Delete one record row (a digest or a machine record, by name), forgetting KIND's remembered list. Given
 * NOTAFTER (the time the caller checked), a row written later stays: { deleted: null, newer: <its time> }.
 */
export function dropRecord({
  store,
  kind,
  key,
  notAfter,
  ...opts
}: { store: Store; kind: RecordKind; key: string; notAfter?: string } & RecordOpts): {
  deleted: string | null;
  newer?: string;
} {
  memo.delete(memoKey(store, kind));
  const hub = opts.hub ?? defaultHub(opts.env);
  const r = onHub(() => hub("records.delete", { kind, key, notAfter }), kind, opts);
  return r?.newer ? { deleted: null, newer: r.newer } : { deleted: r?.deleted ?? null };
}
