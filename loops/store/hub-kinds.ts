// The hub-only record kinds (chore-automation): `releases`, `pin-bump` and `usage-notice`
// rows in the hub's `records` table (loops/store/hub-ops.mjs records.put, records.list).
//
// Unlike loops/store/hub-records.mjs, these kinds have no git copy, so no cut-over marker is read:
// every call goes to the hub. Each goes through viaHub for its one log line and its quiet
// period, and viaHub's `down` answer (a HubDown or a HubOld) is thrown as HubDown. Nothing
// stands in for a down hub: a writer fails (the ship's record phase) or skips its tick (the
// dispatcher's and the watchdog's steps).
//
//   putHubRecord({ kind, key, record, at, ifAt? })  replaces KIND's row KEY, given IFAT only where the
//                                             row's at is still that (null: no row); returns { written }
//   listHubRecords({ kind })                  KIND's rows, by key: [{ key, record }]
//   deleteHubRecord({ kind, key, notAfter?, ifAt? })  deletes KIND's row KEY (records.delete, only where
//                                             its at is no later than NOTAFTER, or exactly IFAT);
//                                             returns { deleted, newer? }
//
// OPTS inject the hub call, the logger, the cache folder (viaHub's state), the clock and the
// env; callers pass none.
import { HubDown } from "./hub-db.mjs";
import { cacheDir, defaultHub, defaultLog, viaHub } from "./live-backend.mjs";

export type HubKindOpts = {
  hub?: (op: string, args?: any) => any;
  log?: (line: string) => void;
  dir?: string;
  now?: number;
  env?: NodeJS.ProcessEnv;
};

/** CALL through viaHub, naming KIND in its lines; its down answer thrown as HubDown. */
function onHub(call: () => any, kind: string, opts: HubKindOpts) {
  const r: { down: boolean; result?: any } = viaHub(call, {
    log: opts.log ?? defaultLog,
    dir: opts.dir ?? cacheDir(opts.env),
    now: opts.now ?? Date.now(),
    kind,
  });
  if (r.down) throw new HubDown(`the hub can't serve the ${kind}`);
  return r.result;
}

/**
 * Write one record of KIND on the hub, given IFAT only over the row of that time (null: over none).
 * `written` is false for a row left so. Throws HubDown when the hub can't serve it.
 */
export function putHubRecord({
  kind,
  key,
  record,
  at,
  ifAt,
  ...opts
}: { kind: string; key: string; record: any; at?: string; ifAt?: string | null } & HubKindOpts): {
  written: boolean;
} {
  const hub = opts.hub ?? defaultHub(opts.env);
  const args = { kind, key, record, at, ...(ifAt === undefined ? {} : { ifAt }) };
  const r = onHub(() => hub("records.put", args), kind, opts);
  return { written: r?.written !== false };
}

/** Every record of KIND on the hub, ordered by key. Throws HubDown when the hub can't serve it. */
export function listHubRecords({
  kind,
  ...opts
}: { kind: string } & HubKindOpts): { key: string; record: any }[] {
  const hub = opts.hub ?? defaultHub(opts.env);
  return onHub(() => hub("records.list", { kind }), kind, opts);
}

/**
 * Delete KIND's row KEY on the hub, given NOTAFTER only where its time is no later, given IFAT only
 * where it is exactly that (the hub's records.delete). Returns `{ deleted: <its at> | null }`, and
 * `newer` for a row NOTAFTER kept.
 * Throws HubDown when the hub can't serve it.
 */
export function deleteHubRecord({
  kind,
  key,
  notAfter,
  ifAt,
  ...opts
}: { kind: string; key: string; notAfter?: string; ifAt?: string } & HubKindOpts): {
  deleted: string | null;
  newer?: string;
} {
  const hub = opts.hub ?? defaultHub(opts.env);
  return onHub(() => hub("records.delete", { kind, key, notAfter, ifAt }), kind, opts);
}
