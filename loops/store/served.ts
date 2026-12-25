// Whether a project's records are on the hub: the one test of a hub-backed project, read by the
// landing line (landing/land-line.ts), the landing journal (landing/journal-store.ts), the session
// requests and the skeptic's records (review/record-store.ts).
import { loadConfig } from "../config/config.ts";
import { targetOf } from "../fleet/door.ts";
import { MARKER_FILE, liveBackend, parseMarker } from "./live-backend.ts";

/**
 * Whether CONFIG's project store serves claims from the hub.
 * STRICT (the journal's and the skeptic's records'): a store with no read function, or no
 * marker, is not on the hub, but a marker git can't read (RISA-4669) or text that can't be parsed
 * throws; not strict, both read as not on the hub (liveBackend).
 */
export function servedFromHub({
  config,
  store,
  env = process.env,
  strict = false,
}: { config?: Record<string, any>; store?: any; env?: NodeJS.ProcessEnv; strict?: boolean } = {}): boolean {
  const cfg = config ?? loadConfig({ env }).config;
  const target = targetOf(cfg, env);
  if (!target) return false;
  const s = store ?? target.store;
  if (!strict) return liveBackend(s, "claims") === "hub";
  if (typeof s?.read !== "function") return false;
  return parseMarker(s.read(MARKER_FILE, { fetch: false, strict: true })).kinds.includes("claims");
}
