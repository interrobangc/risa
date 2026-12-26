// The fleet's account mode (RISA-2660): one row on the hub (kind `account-mode`, key `fleet`) that says
// how every machine chooses the account a session opens on. The only reader and writer of that kind; it
// has no copy in git or on a machine.
//
//   readFleetMode(opts)      the row, or null with none; a malformed row throws
//   setFleetMode(row, opts)  writes it, and forgets what this process kept
//   fleetModeNow(env)        the row; null (no row, or no hub configured); "unread" when the hub can't
//                            serve. Kept 30 seconds in the process, so a loop asks the hub once a round
//   fleetLock(env)           the account every machine is locked to, null, or "unread"
//   fleetHub(env)            whether there is a hub to hold the row, with no call to it
//   keepFleetMode(env, row)  a test's row, kept as if read
//
// What a mode means for a start is not decided here: scheduling reads the row. The store's modules load
// on the first call, since every hook loads providers' door.
import { createRequire } from "node:module";
import { ACCOUNT_MODES } from "../config/machine.ts";
import type { AccountModeName } from "../config/machine.ts";

export const KIND = "account-mode";
/** The one row's key. */
export const FLEET_KEY = "fleet";
/** The modes the fleet's row may hold: the machine config's one list. */
export type FleetModeName = AccountModeName;

/** The row: `account` with `fleet-locked` alone; `by` as its writer gave it. */
export type FleetMode = {
  mode: FleetModeName;
  account?: string;
  why: string;
  by?: unknown;
  at: string;
};

/** What a read answers: the row, none, or a hub that can't serve. */
export type FleetModeRead = FleetMode | null | "unread";

/** `fresh`: the hub is asked though a read is kept, as before a write of what it says. */
export type FleetModeOpts = import("../store/hub-kinds.ts").HubKindOpts & { fresh?: boolean };

const require = createRequire(import.meta.url);
const kinds = (): typeof import("../store/hub-kinds.ts") => require("../store/hub-kinds.ts");
const outage = (): typeof import("../store/hub-outage.ts") => require("../store/hub-outage.ts");

/** How long a read is kept in the process. */
export const KEEP_MS = 30_000;

/** Why RECORD isn't a mode row, or null. */
function malformed(rec: any): string | null {
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return "not an object";
  if (!ACCOUNT_MODES.includes(rec.mode)) return `mode must be one of ${ACCOUNT_MODES.join(", ")}`;
  if (typeof rec.at !== "string") return "no time";
  const named = typeof rec.account === "string" && rec.account !== "";
  if (rec.mode === "fleet-locked" && !named) return "fleet-locked names no account";
  if (rec.mode !== "fleet-locked" && rec.account !== undefined) return `${rec.mode} takes no account`;
  return null;
}

/** The fleet's row, or null with none. A row that isn't a mode throws. */
export function readFleetMode(opts: FleetModeOpts = {}): FleetMode | null {
  const row = kinds()
    .listHubRecords({ kind: KIND, ...opts })
    .find((r) => r.key === FLEET_KEY);
  if (!row) return null;
  const why = malformed(row.record);
  if (why) throw new Error(`the hub's account mode can't be read (${why}): ${JSON.stringify(row.record)}`);
  return row.record;
}

/** Write the fleet's row. Throws on one that isn't a mode, and HubDown when the hub can't serve. */
export function setFleetMode(row: FleetMode, opts: FleetModeOpts = {}): void {
  const why = malformed(row);
  if (why) throw new Error(`not an account mode (${why}): ${JSON.stringify(row)}`);
  kinds().putHubRecord({ kind: KIND, key: FLEET_KEY, record: row, at: row.at, ...opts });
  kept.clear();
}

// One map a process, whichever way this module was loaded (the door loads it on a call).
const KEPT = Symbol.for("risa.fleet-mode.kept");
type Kept = Map<string, { at: number; value: FleetModeRead }>;
const holder = globalThis as { [KEPT]?: Kept };
const kept: Kept = (holder[KEPT] ??= new Map());

/** Whether ENV has a hub, which may hold a mode; it isn't asked. */
export const fleetHub = (env: NodeJS.ProcessEnv = process.env): boolean => outage().hubConfigured(env);

/** Forget every kept read (tests, and a process that must see a change at once). */
export const forgetFleetMode = (): void => kept.clear();

/** What a read is kept under: the hub ENV names. */
const keyOf = (env: NodeJS.ProcessEnv) => env.RISA_HUB_URL ?? env.RISA_MACHINE_CONFIG ?? env.HOME ?? "";

/** Keep VALUE as ENV's hub's row, read at NOW: a test's fleet mode with no hub behind it. */
export function keepFleetMode(env: NodeJS.ProcessEnv, value: FleetModeRead, now = Date.now()): void {
  kept.set(keyOf(env), { at: now, value });
}

/**
 * The fleet's row as this process last read it, read again once KEEP_MS old: null with no row or no hub
 * configured, "unread" when the hub can't serve. FRESH reads it now. OPTS inject the hub call and the clock.
 */
export function fleetModeNow(
  env: NodeJS.ProcessEnv = process.env,
  { fresh = false, ...opts }: FleetModeOpts = {},
): FleetModeRead {
  if (opts.hub === undefined && !outage().hubConfigured(env)) return null;
  const now = opts.now ?? Date.now();
  const key = opts.hub ? "" : keyOf(env);
  const had = opts.hub || fresh ? undefined : kept.get(key);
  if (had && now - had.at < KEEP_MS && now >= had.at) return had.value;
  let value: FleetModeRead;
  try {
    value = readFleetMode({ ...opts, env });
  } catch (e) {
    if ((e as Error | null)?.name !== "HubDown") throw e;
    value = "unread";
  }
  if (!opts.hub) kept.set(key, { at: now, value });
  return value;
}

/** The account the fleet is locked to: its name, null with no lock, "unread" when the hub can't serve. */
export function fleetLock(
  env: NodeJS.ProcessEnv = process.env,
  opts: FleetModeOpts = {},
): string | null | "unread" {
  const row = fleetModeNow(env, opts);
  if (row === "unread") return row;
  return row?.mode === "fleet-locked" ? (row.account ?? null) : null;
}
