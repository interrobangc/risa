// The hub-only record kinds (chore-automation): `releases`, `pin-bump` and `usage-notice`
// rows in the hub's `records` table (loops/hub-ops.mjs records.put, records.list).
//
// Unlike loops/hub-records.mjs, these kinds have no git copy, so no cut-over marker is read:
// every call goes to the hub. Each goes through viaHub for its one log line and its quiet
// period, and viaHub's `down` answer (a HubDown or a HubOld) is thrown as HubDown. Nothing
// stands in for a down hub: a writer fails (the ship's record phase) or skips its tick (the
// dispatcher's and the watchdog's steps).
//
//   putHubRecord({ kind, key, record, at })  replaces KIND's row KEY; returns { written: true }
//   listHubRecords({ kind })                  KIND's rows, by key: [{ key, record }]
//
// OPTS inject the hub call, the logger, the cache folder (viaHub's state), the clock and the
// env; callers pass none.
import { HubDown } from "./hub-db.mjs";
import { cacheDir, defaultHub, defaultLog, viaHub } from "./live-backend.mjs";

/**
 * @typedef {{ hub?: (op: string, args?: any) => any, log?: (line: string) => void,
 *   dir?: string, now?: number, env?: NodeJS.ProcessEnv }} HubKindOpts
 */

/** CALL through viaHub, naming KIND in its lines; its down answer thrown as HubDown. */
function onHub(/** @type {() => any} */ call, /** @type {string} */ kind, /** @type {HubKindOpts} */ opts) {
  const r = viaHub(call, {
    log: opts.log ?? defaultLog,
    dir: opts.dir ?? cacheDir(opts.env),
    now: opts.now ?? Date.now(),
    kind,
  });
  if (r.down) throw new HubDown(`the hub can't serve the ${kind}`);
  return r.result;
}

/**
 * Write one record of KIND on the hub. Throws HubDown when the hub can't serve it.
 * @param {{ kind: string, key: string, record: any, at?: string } & HubKindOpts} args
 * @returns {{ written: true }}
 */
export function putHubRecord({ kind, key, record, at, ...opts }) {
  const hub = opts.hub ?? defaultHub(opts.env);
  onHub(() => hub("records.put", { kind, key, record, at }), kind, opts);
  return { written: true };
}

/**
 * Every record of KIND on the hub, ordered by key. Throws HubDown when the hub can't serve it.
 * @param {{ kind: string } & HubKindOpts} args
 * @returns {{ key: string, record: any }[]}
 */
export function listHubRecords({ kind, ...opts }) {
  const hub = opts.hub ?? defaultHub(opts.env);
  return onHub(() => hub("records.list", { kind }), kind, opts);
}
