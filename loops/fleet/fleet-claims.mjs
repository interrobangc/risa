// The claims (fleet-placement, RISA-1194): which machine runs each topic, so two machines
// never run one and a dead machine's claim shows up instead of vanishing. One inbox-store
// file, written from any machine through the store module (backlog/inbox-store.mjs):
//
//   fleet-claims.json: { v: 1, claims: [{ project, topic, machine, account, at, renewedAt,
//                        state: "running" | "landed" }] }
//
// One entry per project and topic. The edits are pure, `(claims, args) → { claims, holder }`,
// never changing their input; each store wrapper (claimIn, renewIn, landIn, dropIn) runs one
// in a single store write, which rebuilds the edit on a moved tip, so each is a
// compare-and-swap:
//
// - claimTopic writes when the topic has no claim or a `landed` one (a standing topic claims
//   again after it lands); it refuses a running one, its claims as given and the holder the
//   running claim's.
// - renew (the holder only) sets `renewedAt`; land (the holder only) sets `landed`.
// - drop (anyone: the user's command, or a failed start's) removes the entry; given a
//   machine (rm's release), only that machine's running claim, else its claims as given.
//
// `holder` is the topic's claim after the edit (a drop: the one dropped), or null with none.
// stale (pure): a running claim unrenewed for STALE_MS. applyClaims (pure) is the home
// dispatcher's side, beside applyRanks and applyBudget: another machine's running claim
// reads as a running row, its landed claim on a non-standing row as a done row; a standing
// row ignores a landed claim, and this machine's own claims are left to its own records.
// claimsNow reads the store's last fetched copy (no network). With the marker naming
// "claims" (live-backend.mjs), the wrappers and claimsNow go to the hub instead (below).

import { branchKinds } from "../config/config.mjs";
import {
  cacheDir,
  cachedOwnClaims,
  defaultHub,
  defaultLog,
  liveBackend,
  saveClaims,
  thisMachine,
  viaHub,
} from "../store/live-backend.mjs";

/** The claims file's store name. */
export const CLAIMS_FILE = "fleet-claims.json";
/** The file's format version. */
export const CLAIMS_V = 1;
/** A running claim unrenewed this long is stale. */
export const STALE_MS = 20 * 60_000;

/** A claims file that can't be read: not JSON, not an object, another version, no list. */
export class ClaimsError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ClaimsError";
  }
}

/**
 * @typedef {{ project: string, topic: string, machine: string, account: string | null,
 *   at: string, renewedAt: string, state: "running" | "landed" }} Claim
 * @typedef {{ v: 1, claims: Claim[] }} Claims
 * @typedef {{ claims: Claims, holder: Claim | null }} Edit
 */

/**
 * The claims file's value; an absent file (null) is the empty one. Throws a ClaimsError
 * naming FILE when the text isn't one JSON object, carries another `v`, or has no list.
 * @param {string | null | undefined} text @param {string} [file]
 * @returns {Claims}
 */
export function parseClaims(text, file = CLAIMS_FILE) {
  if (text === null || text === undefined) return { v: CLAIMS_V, claims: [] };
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ClaimsError(`${file}: not JSON (${e instanceof Error ? e.message : e})`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new ClaimsError(`${file}: must hold one JSON object`);
  if (raw.v !== CLAIMS_V)
    throw new ClaimsError(`${file}: version ${JSON.stringify(raw.v)}, and this release reads v: ${CLAIMS_V}`);
  if (!Array.isArray(raw.claims)) throw new ClaimsError(`${file}: its claims must be a list`);
  return { v: CLAIMS_V, claims: raw.claims };
}

/** The claims file's text. @param {Claims} claims */
export const renderClaims = (claims) => `${JSON.stringify(claims, null, 2)}\n`;

/** PROJECT/TOPIC's claim in CLAIMS, or null. Pure. */
export const claimOf = (
  /** @type {Claims} */ claims,
  /** @type {{ project: string, topic: string }} */ { project, topic },
) => claims.claims.find((c) => c.project === project && c.topic === topic) ?? null;

/** A claim's name: "bakery/oven-timer". */
export const claimName = (/** @type {{ project: string, topic: string }} */ c) => `${c.project}/${c.topic}`;

const isoNow = (/** @type {string | undefined} */ at) => at ?? new Date().toISOString();

/** CLAIMS with OLD replaced by NEXT (OLD null: NEXT added). */
const swap = (/** @type {Claims} */ claims, /** @type {Claim | null} */ old, /** @type {Claim} */ next) => ({
  v: CLAIMS_V,
  claims: old ? claims.claims.map((c) => (c === old ? next : c)) : [...claims.claims, next],
});

/**
 * MACHINE claims PROJECT/TOPIC: written when the topic has no claim or a landed one (the
 * landed one replaced); a running claim refuses it, CLAIMS as given and the holder its.
 * Pure.
 * @param {Claims} claims
 * @param {{ project: string, topic: string, machine: string, account?: string | null, at?: string }} args
 * @returns {Edit}
 */
export function claimTopic(claims, { project, topic, machine, account = null, at }) {
  const old = claimOf(claims, { project, topic });
  if (old && old.state === "running") return { claims, holder: old };
  const when = isoNow(at);
  /** @type {Claim} */
  const claim = { project, topic, machine, account, at: when, renewedAt: when, state: "running" };
  return { claims: swap(claims, old, claim), holder: claim };
}

/** The holder's edit of its running claim: CLAIMS as given unless MACHINE holds it. */
function byHolder(
  /** @type {Claims} */ claims,
  /** @type {{ project: string, topic: string, machine: string }} */ args,
  /** @type {(c: Claim) => Claim} */ change,
) {
  const old = claimOf(claims, args);
  if (!old || old.state !== "running" || old.machine !== args.machine) return { claims, holder: old };
  const next = change(old);
  return { claims: swap(claims, old, next), holder: next };
}

/**
 * The holder renews its running claim (`renewedAt`); anyone else's renew changes nothing.
 * Pure.
 * @param {Claims} claims @param {{ project: string, topic: string, machine: string, at?: string }} args
 * @returns {Edit}
 */
export const renew = (claims, args) => byHolder(claims, args, (c) => ({ ...c, renewedAt: isoNow(args.at) }));

/**
 * The holder marks its running claim landed; anyone else's land changes nothing. Pure.
 * @param {Claims} claims @param {{ project: string, topic: string, machine: string, at?: string }} args
 * @returns {Edit}
 */
export const land = (claims, args) =>
  byHolder(claims, args, (c) => ({ ...c, state: "landed", renewedAt: isoNow(args.at) }));

/**
 * PROJECT/TOPIC's claim removed, whoever holds it; the holder is the one dropped (null:
 * there was none, CLAIMS as given). With MACHINE, only MACHINE's running claim is removed:
 * any other claim leaves CLAIMS as given, the holder the claim found (as byHolder). Pure.
 * @param {Claims} claims @param {{ project: string, topic: string, machine?: string, state?: string }} args
 * @returns {Edit}
 */
export function drop(claims, { project, topic, machine }) {
  const old = claimOf(claims, { project, topic });
  if (!old) return { claims, holder: null };
  if (machine !== undefined && (old.state !== "running" || old.machine !== machine))
    return { claims, holder: old };
  return { claims: { v: CLAIMS_V, claims: claims.claims.filter((c) => c !== old) }, holder: old };
}

/** Whether CLAIM is running and unrenewed for more than STALE_MS at NOW. Pure. */
export function stale(/** @type {Claim} */ claim, /** @type {number} */ now) {
  if (claim.state !== "running") return false;
  const t = Date.parse(claim.renewedAt ?? claim.at ?? "");
  return !Number.isFinite(t) || now - t > STALE_MS;
}

/**
 * FACTS with PROJECT's claims from other machines applied. Pure: FACTS is never changed,
 * and only `rows` is ever replaced (a copy). Another machine's running claim makes its
 * topic a running row (added when the table has none), so the home neither starts it nor
 * counts it out of the lane cap; its landed claim makes a non-standing row done. A
 * standing row ignores a landed claim; a done row stays done; MACHINE's own claims are
 * left alone. NOTES: one line per effect.
 * @template {import("../dispatch/dispatch-pick.mjs").PickFacts} F
 * @param {F} facts @param {Claims | null | undefined} claims
 * @param {{ project: string, machine: string }} opts
 * @returns {{ facts: F, notes: string[] }}
 */
export function applyClaims(facts, claims, { project, machine }) {
  const theirs = (claims?.claims ?? []).filter((c) => c.project === project && c.machine !== machine);
  if (!theirs.length) return { facts, notes: [] };
  /** @type {string[]} */
  const notes = [];
  let rows = [...(facts.rows ?? [])];
  for (const c of theirs) {
    const i = rows.findIndex((r) => r.topic === c.topic);
    const row = i >= 0 ? rows[i] : null;
    if (row?.state === "done") continue;
    if (c.state === "running") {
      if (row?.state === "running") continue;
      notes.push(`claim ${claimName(c)} by ${c.machine} reads as running`);
      if (row) rows[i] = { ...row, state: "running" };
      else rows = [...rows, { topic: c.topic, state: "running", flags: [] }];
    } else if (c.state === "landed" && row && !(row.flags ?? []).includes("standing")) {
      notes.push(`claim ${claimName(c)} landed on ${c.machine}: reads as done`);
      rows[i] = { ...row, state: "done" };
    }
  }
  if (!notes.length) return { facts, notes };
  return { facts: { ...facts, rows }, notes };
}

// ---- through the store ----------------------------------------------------------

/**
 * @typedef {{ write: (file: string, edit: (t: string | null) => string | null, message: string,
 *   opts?: { log?: (l: string) => void }) => string | null }} WriteStore
 */

/**
 * One store write of the claims file running EDIT on the tip's copy (again on a moved
 * tip); the holder from the copy that was written, or the refusing one. `written`: the
 * commit, null when the edit changed nothing.
 * @param {WriteStore} store @param {(c: Claims) => Edit} edit @param {string} message
 * @returns {{ holder: Claim | null, written: string | null }}
 */
function writeClaims(store, edit, message) {
  /** @type {Claim | null} */
  let holder = null;
  const written = store.write(
    CLAIMS_FILE,
    (text) => {
      const before = parseClaims(text);
      const r = edit(before);
      holder = r.holder;
      return r.claims === before ? text : renderClaims(r.claims);
    },
    message,
    { log: () => {} },
  );
  return { holder, written };
}

// ---- the backend switch (fleet-state, RISA-1325) ---------------------------------
//
// Each wrapper and claimsNow ask live-backend.mjs liveBackend(store, "claims"): on "git"
// they do as above; on "hub" the wrappers run claims.edit and claimsNow claims.list (the
// list saved to the cache) through viaHub. With the hub down or old, a wrapper writes
// nothing and returns NOT_WRITTEN (no holder: homeStep starts nothing, saying no claim was
// written), and claimsNow returns this machine's own claims from the cache. OPTS inject
// the hub call, the logger, the cache folder, the clock, this machine's name and the env;
// callers pass none.

/**
 * @typedef {{ hub?: (op: string, args?: any) => any, log?: (line: string) => void,
 *   dir?: string, now?: number, machine?: string, env?: NodeJS.ProcessEnv }} HubOpts
 */

/** A wrapper's result when the hub can't serve: no holder, nothing written. */
const notWritten = () => ({ holder: null, written: /** @type {null | false} */ (false) });

/** The viaHub options from OPTS. @param {HubOpts} opts */
const hubOpts = (opts) => ({
  log: opts.log ?? defaultLog,
  dir: opts.dir ?? cacheDir(opts.env),
  now: opts.now ?? Date.now(),
});

/**
 * EDIT (claim, renew, land, drop) on the hub, or on the store with GIT on git.
 * @param {WriteStore & { read?: any }} store @param {string} edit
 * @param {{ project: string, topic: string, by?: string } & Record<string, any>} args
 * @param {HubOpts} opts @param {() => { holder: Claim | null, written: string | null }} git
 * @returns {{ holder: Claim | null, written: string | number | null | false }}
 */
function routed(store, edit, args, opts, git) {
  if (liveBackend(store, "claims") !== "hub") return git();
  const hub = opts.hub ?? defaultHub(opts.env);
  const { project, by: _, ...rest } = args;
  const r = viaHub(() => hub("claims.edit", { project, edit, args: rest }), hubOpts(opts));
  return r.down ? notWritten() : r.result;
}

/**
 * claimTopic in one store write (or on the hub). The claim holds when `holder.machine` is
 * MACHINE.
 * @param {WriteStore} store @param {Parameters<typeof claimTopic>[1]} args @param {HubOpts} [opts]
 */
export const claimIn = (store, args, opts = {}) =>
  routed(store, "claim", args, opts, () =>
    writeClaims(store, (c) => claimTopic(c, args), `fleet: claim ${claimName(args)} on ${args.machine}`),
  );

/** renew in one store write (or on the hub). @param {WriteStore} store @param {Parameters<typeof renew>[1]} args @param {HubOpts} [opts] */
export const renewIn = (store, args, opts = {}) =>
  routed(store, "renew", args, opts, () =>
    writeClaims(store, (c) => renew(c, args), `fleet: renew ${claimName(args)} on ${args.machine}`),
  );

/** land in one store write (or on the hub). @param {WriteStore} store @param {Parameters<typeof land>[1]} args @param {HubOpts} [opts] */
export const landIn = (store, args, opts = {}) =>
  routed(store, "land", args, opts, () =>
    writeClaims(store, (c) => land(c, args), `fleet: ${claimName(args)} landed on ${args.machine}`),
  );

/**
 * drop in one store write (or on the hub); BY names who dropped it in the commit.
 * @param {WriteStore} store @param {Parameters<typeof drop>[1] & { by?: string }} args @param {HubOpts} [opts]
 */
export const dropIn = (store, args, opts = {}) =>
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
 * (saved to the cache), or with the hub down this machine's own cached claims.
 * @param {{ store: { read: (file: string, opts?: { fetch?: boolean }) => string | null } } & HubOpts} opts
 * @returns {Claims}
 */
export function claimsNow({ store, ...opts }) {
  if (liveBackend(store, "claims") !== "hub") return parseClaims(store.read(CLAIMS_FILE, { fetch: false }));
  const hub = opts.hub ?? defaultHub(opts.env);
  const o = hubOpts(opts);
  const r = viaHub(() => hub("claims.list", null), o);
  if (r.down)
    return /** @type {Claims} */ (cachedOwnClaims(opts.machine ?? thisMachine(opts.env), { dir: o.dir }));
  saveClaims(r.result, { dir: o.dir });
  return r.result;
}

// ---- the home's starts and the lane step (slice 6) ------------------------------
//
// homeStep (pure, the claim injected) is the home dispatcher's start: a start it can run
// claims first (a topic it offered starts only on a claim it holds; one it never offered
// starts unclaimed when the store can't be reached, as before the claims); a start it
// can't run (the load gate busy, or the machine's set lane cap full) becomes the offer
// when its plan file is on origin's trunk, the offer's `at` kept while the topic stays the
// same, and kept while the store gives no answer (the claim throws, or writes no claim:
// a dead hub or its quiet period), so its age doesn't restart on an outage. laneStep (the
// store's edits injected) renews each live lane's claim due for it, marks a gone lane's claim landed when its prd/ branch is merged into origin's trunk and
// drops it otherwise, and drops a landed claim once the home's own row reads done.

/** A live lane's claim is renewed this often. */
export const RENEW_MS = 5 * 60_000;

/**
 * @typedef {{ topic: string, at: string, needs: string[] }} Offer the digest's `offer`
 */

/** What a plan's slices need of a machine: `["stack"]` when a slice reads `Stack: yes`. Pure. */
export const needsOf = (/** @type {string} */ planText) =>
  /\bStack:\s*yes\b/i.test(planText ?? "") ? ["stack"] : [];

/**
 * The home's start. CHOICE: the start the pick chose (or would have, but for the load
 * gate), or a lone urgent item's hotfix (RISA-1743): the gate and the lane cap hold it as a
 * start, but it is never offered (it waits for a lane here) and claims nothing (the topic's
 * claim is its orchestrator's); anything else is no start and no offer. OFFERED: the last tick's offer. GATE: the
 * load gate (`busy`). LANEROOM: the machine's lane cap (null: none) and its running lanes.
 * PUBLISHED: a topic's plan text on origin's trunk, or null. CLAIM: claims the topic in the
 * store, returning the holder after the write; it throws when the store can't be reached.
 * Pure, but for CLAIM.
 * @param {{ project: string, machine: string,
 *   choice: { action: string, topic?: string | null } | null | undefined,
 *   offered?: Offer | null, gate?: { busy?: boolean } | null,
 *   laneRoom?: { cap: number | null, running: number } | null,
 *   published: (topic: string) => string | null,
 *   claim: (topic: string) => { holder: Claim | null }, now: number }} input
 * @returns {{ start: boolean, offer: Offer | null, why: string | null, lines: string[] }}
 */
export function homeStep({ project, machine, choice, offered, gate, laneRoom, published, claim, now }) {
  const hotfix = choice?.action === "hotfix";
  if ((choice?.action !== "start" && !hotfix) || !choice?.topic)
    return { start: false, offer: null, why: null, lines: [] };
  const topic = choice.topic;
  const name = claimName({ project, topic });
  const full = laneRoom && laneRoom.cap !== null && laneRoom.running >= laneRoom.cap;
  const cant = gate?.busy
    ? "the machine is busy"
    : full
      ? `the machine's lane cap is full (${laneRoom?.running} of ${laneRoom?.cap})`
      : null;
  if (hotfix)
    return cant
      ? { start: false, offer: null, why: `${cant}: its hotfix waits for a lane here`, lines: [] }
      : { start: true, offer: null, why: null, lines: [] };
  const was = offered?.topic === topic ? offered : null;
  if (cant) {
    const plan = published(topic);
    if (plan === null)
      return {
        start: false,
        offer: null,
        why: `${cant}; not offered: its plan isn't on origin's trunk`,
        lines: [],
      };
    const offer = { topic, at: was?.at ?? new Date(now).toISOString(), needs: needsOf(plan) };
    return {
      start: false,
      offer,
      why: `${cant}: offered to the fleet`,
      lines: was ? [] : [`fleet: offered ${name} (${cant})`],
    };
  }
  let holder;
  try {
    holder = claim(topic).holder;
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    if (was)
      return {
        start: false,
        offer: was,
        why: `offered, and its claim couldn't be made (${err}): it starts only on a claim`,
        lines: [`fleet: couldn't claim ${name} (${err}); it was offered, so it waits`],
      };
    return {
      start: true,
      offer: null,
      why: null,
      lines: [`fleet: couldn't claim ${name} (${err}); never offered, so it starts unclaimed`],
    };
  }
  if (!holder || holder.machine !== machine) {
    const by = holder ? `${holder.machine} holds it since ${holder.at}` : "no claim was written";
    return {
      start: false,
      // No answer from the store (a dead hub, or its quiet period) keeps the offer and its
      // `at`; another machine's hold drops it (RISA-1861).
      offer: holder ? null : was,
      why: `claimed elsewhere: ${by}`,
      lines: [`fleet: no start of ${name}: ${by}`],
    };
  }
  return { start: true, offer: null, why: null, lines: [`fleet: claimed ${name} on ${machine}`] };
}

/** A row state no lane runs in: a done topic, or one whose plan isn't written. */
const NOT_RUN = new Set(["done", "to-write"]);

/**
 * The topics this machine runs (fleet-state-2-3, the re-claim): a worktree in WORKTREES
 * (dispatch.mjs worktreesOf's list) checked out on the topic's PRD branch (PRDBRANCH, by
 * default the config module's `prd/<topic>`) and a row in ROWS neither done nor to-write (a
 * held, replanning or idle lane counts). A folder named as the topic on another branch
 * (another topic's slice worktree) is not one. In ROWS order, once each. Pure.
 * @param {{ worktrees: { name: string, branch: string, dir?: string }[],
 *   rows: { topic: string, state: string }[], prdBranch?: (topic: string) => string }} input
 * @returns {string[]}
 */
export function runningHere({ worktrees, rows, prdBranch = (t) => branchKinds().branch("prd", t) }) {
  const branches = new Set((worktrees ?? []).map((w) => w.branch));
  /** @type {string[]} */
  const out = [];
  for (const r of rows ?? [])
    if (!NOT_RUN.has(r.state) && !out.includes(r.topic) && branches.has(prdBranch(r.topic)))
      out.push(r.topic);
  return out;
}

/**
 * The lane step: over PROJECT's claims, MACHINE's running claim on a topic in LANES (its
 * worktree is here) is renewed once RENEW_MS has passed since its last renewal; one whose
 * topic isn't in LANES (the worktree went) is landed when MERGED says its prd/ branch is in
 * origin's trunk, else dropped. A landed claim (any machine's) on a topic in DONE (the
 * home's own rows that read done; pass none away from home) is dropped. Each topic in
 * UNCLAIMED (run here, the hub holding no claim on it) is claimed again by CLAIM: `true` (a
 * dry run) or a holder that is MACHINE is one claimed-again line, another machine's holder
 * one line naming it, and no holder (nothing written: the hub down) none. Each effect's
 * failure is one line, the rest still run. Pure, but for the effects.
 * @param {{ project: string, machine: string, lanes: string[], claims: Claims | null | undefined,
 *   renew: (c: Claim) => unknown, land: (c: Claim) => unknown, drop: (c: Claim) => unknown,
 *   merged: (topic: string) => boolean, done?: string[], now: number, unclaimed?: string[],
 *   claim?: (topic: string) => true | { holder: Claim | null } }} input
 * @returns {{ lines: string[] }}
 */
export function laneStep({
  project,
  machine,
  lanes,
  claims,
  renew,
  land,
  drop,
  merged,
  done = [],
  now,
  unclaimed = [],
  claim,
}) {
  /** @type {string[]} */
  const lines = [];
  const act = (/** @type {string} */ what, /** @type {() => unknown} */ f) => {
    try {
      f();
      lines.push(`fleet: ${what}`);
    } catch (e) {
      lines.push(
        `fleet: couldn't ${what.replace(/^\S+/, (v) => VERB[v] ?? v)} (${e instanceof Error ? e.message : e})`,
      );
    }
  };
  for (const c of claims?.claims ?? []) {
    if (c.project !== project) continue;
    const name = claimName(c);
    if (c.state === "running" && c.machine === machine) {
      if (lanes.includes(c.topic)) {
        const last = Date.parse(c.renewedAt ?? c.at ?? "");
        if (!Number.isFinite(last) || now - last >= RENEW_MS) act(`renewed ${name}`, () => renew(c));
      } else if (merged(c.topic))
        act(`landed ${name}: its lane is gone and its branch merged`, () => land(c));
      else act(`dropped ${name}: its lane is gone and its branch isn't merged`, () => drop(c));
    } else if (c.state === "landed" && done.includes(c.topic))
      act(`dropped ${name}'s landed claim: the home's row reads done`, () => drop(c));
  }
  if (claim)
    for (const topic of unclaimed) {
      const name = claimName({ project, topic });
      try {
        const r = claim(topic);
        const holder = r === true ? { machine } : r?.holder;
        if (!holder) continue;
        lines.push(
          holder.machine === machine
            ? `fleet: claimed ${name} again: the hub had no claim`
            : `fleet: ${name} is unclaimed here and ${holder.machine} holds it`,
        );
      } catch (e) {
        lines.push(`fleet: couldn't claim ${name} again (${e instanceof Error ? e.message : e})`);
      }
    }
  return { lines };
}

/** A line's past verb as the verb a failure line names. */
const VERB = /** @type {Record<string, string>} */ ({ renewed: "renew", landed: "land", dropped: "drop" });
