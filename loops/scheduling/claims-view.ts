// What `risa fleet claims` lists and how each claim reads: the store's file, or on the hub its list, else the
// dispatcher's cached one with its age. The command (fleet-verbs.ts) prints it and words the refusals.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { span } from "../shared/span.ts";
import {
  CLAIMS_CACHE,
  cacheDir,
  defaultHub,
  liveBackend,
  saveClaims,
  unserved,
} from "../store/live-backend.ts";
import { CLAIMS_FILE, claimName, parseClaims, stale } from "./claim-rules.ts";
import type { Claims } from "./claim-rules.ts";

type ViewStore = {
  names: (o?: { fetch?: boolean }) => string[];
  read: (f: string, o?: { fetch?: boolean }) => string | null;
};

/**
 * The claims view: one line per claim by project and topic, a stale one marked. Pure.
 */
export function formatClaims(claims: Claims, { now }: { now: number }) {
  if (!claims.claims.length) return "no claims";
  const since = (iso: string) => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? `${span(now - t)} ago` : "at no time";
  };
  return [...claims.claims]
    .sort((a, b) => claimName(a).localeCompare(claimName(b)))
    .map(
      (c) =>
        `${claimName(c)}: ${c.state} on ${c.machine}${c.account ? ` (${c.account})` : ""}, claimed ${since(c.at)}, ${c.state === "landed" ? "landed" : "renewed"} ${since(c.renewedAt)}${stale(c, now) ? " (stale)" : ""}`,
    )
    .join("\n");
}

/**
 * The claims the view lists: before the cutover the store's file (FETCH: fetch first); on
 * the hub its list (saved to the dispatcher's cache), or with the hub unable to serve the
 * cache's last list, `cachedAt` its write time (null with none saved) and `why` the hub's
 * error. A file that doesn't read is a ClaimsError. OPTS inject the hub call, the cache folder and the env.
 */
export function claimsListed(
  store: ViewStore,
  {
    fetch = true,
    hub,
    dir,
    env = process.env,
  }: {
    fetch?: boolean;
    hub?: (op: string, args?: any) => any;
    dir?: string;
    env?: NodeJS.ProcessEnv;
  } = {},
): { from: "git" | "hub" | "cache"; claims: Claims; cachedAt?: number | null; why?: string } {
  const names = store.names({ fetch });
  if (liveBackend(store, "claims") !== "hub") {
    const text = names.includes(CLAIMS_FILE) ? store.read(CLAIMS_FILE, { fetch: false }) : null;
    return { from: "git", claims: parseClaims(text) };
  }
  const folder = dir ?? cacheDir(env);
  try {
    const got = (hub ?? defaultHub(env))("claims.list", null);
    saveClaims(got, { dir: folder });
    return { from: "hub", claims: got };
  } catch (e) {
    if (!unserved(e)) throw e;
    const file = join(folder, CLAIMS_CACHE);
    let raw = null;
    let cachedAt = null;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
      cachedAt = statSync(file).mtimeMs;
    } catch {
      // fallback: no cache saved (or none that reads) is an empty list; cacheNote says so
    }
    const list = Array.isArray(raw?.claims) ? raw.claims : [];
    return {
      from: "cache",
      claims: { v: 1, claims: list },
      cachedAt,
      why: e instanceof Error ? e.message : String(e),
    };
  }
}

/** The cache line of a LISTED from the cache, else null. Pure. */
export function cacheNote(listed: ReturnType<typeof claimsListed>, { now }: { now: number }) {
  if (listed.from !== "cache") return null;
  const age =
    listed.cachedAt === null || listed.cachedAt === undefined
      ? "none saved on this machine"
      : `saved ${span(Math.max(0, now - listed.cachedAt))} ago`;
  return `the hub can't serve the claims (${listed.why}): the dispatcher's last list, ${age}`;
}
