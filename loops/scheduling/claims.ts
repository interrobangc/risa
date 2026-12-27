// The claims through the store (claim-rules.ts holds the rules). Each wrapper (claimIn, renewIn, landIn,
// dropIn) runs one edit in a single store write, which rebuilds the edit on a moved tip, so each is a
// compare-and-swap; claimsNow reads the store's last fetched copy (no network).
//
// The switch (fleet-state, RISA-1325): each asks live-backend.ts liveBackend(store, "claims"). On "git" they
// do as above; on "hub" the wrappers run claims.edit and claimsNow claims.list (the list saved to the cache)
// through viaHub. With the hub down or old, a wrapper writes nothing and says so (no holder: claimStep starts
// nothing), and claimsNow returns this machine's own claims from the cache. OPTS inject the hub call, the
// logger, the cache folder, the clock, this machine's name and the env; callers pass none.
import {
  cacheDir,
  cachedOwnClaims,
  defaultHub,
  defaultLog,
  liveBackend,
  saveClaims,
  thisMachine,
  viaHub,
} from "../store/live-backend.ts";
import {
  CLAIMS_FILE,
  claimName,
  claimTopic,
  drop,
  land,
  parseClaims,
  renderClaims,
  renew,
} from "./claim-rules.ts";
import type { Claim, Claims, Edit, HolderArgs } from "./claim-rules.ts";

type WriteStore = {
  write: (
    file: string,
    edit: (t: string | null) => string | null,
    message: string,
    opts?: { log?: (l: string) => void },
  ) => string | null;
};

/**
 * One store write of the claims file running EDIT on the tip's copy (again on a moved
 * tip); the holder from the copy that was written, or the refusing one. `written`: the
 * commit, null when the edit changed nothing.
 */
function writeClaims(
  store: WriteStore,
  edit: (c: Claims) => Edit,
  message: string,
): { holder: Claim | null; written: string | null; over?: string } {
  let holder: Claim | null = null;
  let over: string | undefined;
  const written = store.write(
    CLAIMS_FILE,
    (text) => {
      const before = parseClaims(text);
      const r = edit(before);
      holder = r.holder;
      over = r.over;
      return r.claims === before ? text : renderClaims(r.claims);
    },
    message,
    { log: () => {} },
  );
  return over ? { holder, written, over } : { holder, written };
}

type HubOpts = {
  hub?: (op: string, args?: any) => any;
  log?: (line: string) => void;
  dir?: string;
  now?: number;
  machine?: string;
  env?: NodeJS.ProcessEnv;
};

/** A wrapper's result when the hub can't serve: no holder, nothing written. */
const notWritten = () => ({ holder: null, written: false as null | false });

/** The viaHub options from OPTS. */
const hubOpts = (opts: HubOpts) => ({
  log: opts.log ?? defaultLog,
  dir: opts.dir ?? cacheDir(opts.env),
  now: opts.now ?? Date.now(),
});

/**
 * EDIT (claim, renew, land, drop) on the hub, or on the store with GIT on git.
 */
function routed(
  store: WriteStore & { read?: any },
  edit: string,
  args: { project: string; topic: string; by?: string } & Record<string, any>,
  opts: HubOpts,
  git: () => { holder: Claim | null; written: string | null; over?: string },
): { holder: Claim | null; written: string | number | null | false; over?: string } {
  if (liveBackend(store, "claims") !== "hub") return git();
  const hub = opts.hub ?? defaultHub(opts.env);
  const { project, by: _, ...rest } = args;
  const r: { down: boolean; result?: any } = viaHub(
    () => hub("claims.edit", { project, edit, args: rest }),
    hubOpts(opts),
  );
  return r.down ? notWritten() : r.result;
}

/**
 * claimTopic in one store write (or on the hub). The claim holds when `holder.machine` is
 * MACHINE; `over` names its account when the account's `budget` refused it.
 */
export const claimIn = (store: WriteStore, args: Parameters<typeof claimTopic>[1], opts: HubOpts = {}) =>
  routed(store, "claim", args, opts, () =>
    writeClaims(store, (c) => claimTopic(c, args), `fleet: claim ${claimName(args)} on ${args.machine}`),
  );

/** renew in one store write (or on the hub); with `account`, the claim follows its lane onto it. */
export const renewIn = (store: WriteStore, args: Parameters<typeof renew>[1], opts: HubOpts = {}) =>
  routed(store, "renew", args, opts, () =>
    writeClaims(store, (c) => renew(c, args), `fleet: renew ${claimName(args)} on ${args.machine}`),
  );

/** land in one store write (or on the hub). */
export const landIn = (store: WriteStore, args: HolderArgs, opts: HubOpts = {}) =>
  routed(store, "land", args, opts, () =>
    writeClaims(store, (c) => land(c, args), `fleet: ${claimName(args)} landed on ${args.machine}`),
  );

/**
 * drop in one store write (or on the hub); BY names who dropped it in the commit.
 */
export const dropIn = (
  store: WriteStore,
  args: Parameters<typeof drop>[1] & { by?: string },
  opts: HubOpts = {},
) =>
  routed(store, "drop", args, opts, () =>
    writeClaims(
      store,
      (c) => drop(c, args),
      `fleet: drop the claim on ${claimName(args)}${args.by ? ` from ${args.by}` : ""}`,
    ),
  );

/**
 * The claims: on git from the store's last fetched copy (no fetch), the empty value with
 * no file, a ClaimsError naming the file when it can't be read; on the hub its list
 * (saved to the cache), or with the hub down this machine's own cached claims; LIVE: it throws
 * then, for a caller whose act rests on the other machines' claims as they are now.
 */
export function claimsNow({
  store,
  live = false,
  ...opts
}: {
  store: { read: (file: string, opts?: { fetch?: boolean }) => string | null };
  live?: boolean;
} & HubOpts): Claims {
  if (liveBackend(store, "claims") !== "hub") return parseClaims(store.read(CLAIMS_FILE, { fetch: false }));
  const hub = opts.hub ?? defaultHub(opts.env);
  const o = hubOpts(opts);
  const r: { down: boolean; result?: any } = viaHub(() => hub("claims.list", null), o);
  if (r.down && live) throw new Error("the hub can't be reached, so the other machines' claims are unknown");
  if (r.down) return cachedOwnClaims(opts.machine ?? thisMachine(opts.env), { dir: o.dir }) as Claims;
  saveClaims(r.result, { dir: o.dir });
  return r.result;
}
