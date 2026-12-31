// The claims on the hub (claim-rules.ts holds the rules), the one place for them. Each wrapper (claimIn,
// renewIn, landIn, dropIn) runs one edit there (claims.edit), decided in the hub's own transaction; claimsNow
// lists them (claims.list), the list saved to this machine's cache. Both go through viaHub: with the hub down,
// old or not set, a wrapper writes nothing and says so (no holder: a start starts nothing), and claimsNow
// returns this machine's own claims from the cache, so running work carries on. The store a caller hands is the
// project's, and is never read. OPTS inject the hub call, the logger, the cache folder, the clock, this
// machine's name and the env; callers pass none.
import {
  cacheDir,
  cachedOwnClaims,
  defaultHub,
  defaultLog,
  saveClaims,
  thisMachine,
  viaHub,
} from "../store/live-backend.ts";
import { CLAIMS_V } from "./claim-rules.ts";
import type { Claim, Claims, HolderArgs, claimTopic, drop, renew } from "./claim-rules.ts";

type HubOpts = {
  hub?: (op: string, args?: any) => any;
  log?: (line: string) => void;
  dir?: string;
  now?: number;
  machine?: string;
  env?: NodeJS.ProcessEnv;
};

/** A wrapper's result when the hub can't serve: no holder, nothing written. */
const notWritten = (): Edited => ({ holder: null, written: false });

/** The viaHub options from OPTS. */
const hubOpts = (opts: HubOpts) => ({
  log: opts.log ?? defaultLog,
  dir: opts.dir ?? cacheDir(opts.env),
  now: opts.now ?? Date.now(),
});

/** A wrapper's answer: the topic's claim after the edit, or the refusing one; the rows written, null for none, false with the hub down. */
type Edited = { holder: Claim | null; written: number | null | false; over?: string };

/** EDIT (claim, renew, land, drop) on the hub. */
function edited(
  edit: string,
  args: { project: string; topic: string; by?: string } & Record<string, any>,
  opts: HubOpts,
): Edited {
  const hub = opts.hub ?? defaultHub(opts.env);
  const { project, by: _, ...rest } = args;
  const r: { down: boolean; result?: any } = viaHub(
    () => hub("claims.edit", { project, edit, args: rest }),
    hubOpts(opts),
  );
  return r.down ? notWritten() : r.result;
}

/**
 * claimTopic on the hub. The claim holds when `holder.machine` is MACHINE; `over` names its account when the
 * account's `budget` refused it.
 */
export const claimIn = (_store: unknown, args: Parameters<typeof claimTopic>[1], opts: HubOpts = {}) =>
  edited("claim", args, opts);

/** renew on the hub; with `account`, the claim follows its lane onto it, or `over` names it when its `budget` refused that. */
export const renewIn = (_store: unknown, args: Parameters<typeof renew>[1], opts: HubOpts = {}) =>
  edited("renew", args, opts);

/** land on the hub. */
export const landIn = (_store: unknown, args: HolderArgs, opts: HubOpts = {}) => edited("land", args, opts);

/** drop on the hub; BY is who dropped it. */
export const dropIn = (
  _store: unknown,
  args: Parameters<typeof drop>[1] & { by?: string },
  opts: HubOpts = {},
) => edited("drop", args, opts);

/** The claims where not even this machine's own could be read: none is known, the others' least. */
export const claimsUnread = (): Claims => ({ v: CLAIMS_V, claims: [], ownOnly: true });

/**
 * The claims, as the hub lists them now (saved to the cache); with the hub down this machine's own cached
 * claims (`ownOnly`; with no hub set too: that is no proof that no other machine runs the project, RISA-6190). LIVE: it throws then, for a caller whose act rests on the other machines' claims as they are now.
 */
export function claimsNow({
  live = false,
  ...opts
}: { store?: unknown; live?: boolean } & HubOpts = {}): Claims {
  const hub = opts.hub ?? defaultHub(opts.env);
  const o = hubOpts(opts);
  const r: { down: boolean; result?: any } = viaHub(() => hub("claims.list", null), o);
  if (r.down && live) throw new Error("the hub can't be reached, so the other machines' claims are unknown");
  if (r.down) {
    const own = cachedOwnClaims(opts.machine ?? thisMachine(opts.env), { dir: o.dir }) as Claims;
    return { ...own, ownOnly: true };
  }
  saveClaims(r.result, { dir: o.dir });
  return r.result;
}
