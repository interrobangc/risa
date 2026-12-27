// The claims' rules (fleet-placement, RISA-1194): which machine runs each topic, so two machines never run
// one and a dead machine's claim shows up instead of vanishing. One value, a file of the inbox store or the
// hub's rows (claims.ts reads and writes both):
//
//   fleet-claims.json: { v: 1, claims: [{ project, topic, machine, account, at, renewedAt,
//                        state: "running" | "landed" }] }
//
// One entry per project and topic. The edits are pure, `(claims, args) → { claims, holder }`, never changing
// their input; `holder` is the topic's claim after the edit (a drop: the one dropped), or null with none.
//
// Imports nothing: the hub's child loads it on every call (hub-ops.ts), so it stays light.

/** The claims file's store name. */
export const CLAIMS_FILE = "fleet-claims.json";
/** The file's format version. */
export const CLAIMS_V = 1;
/** A running claim unrenewed this long is stale. */
export const STALE_MS = 20 * 60_000;

/** A claims file that can't be read: not JSON, not an object, another version, no list. */
export class ClaimsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaimsError";
  }
}

export type Claim = {
  project: string;
  topic: string;
  machine: string;
  account: string | null;
  at: string;
  renewedAt: string;
  state: "running" | "landed";
};
export type Claims = { v: 1; claims: Claim[] };
/** OVER: a claim refused because its account, named, is at its budget (claimTopic); nothing written, no holder. */
export type Edit = { claims: Claims; holder: Claim | null; over?: string };

/**
 * The claims file's value; an absent file (null) is the empty one. Throws a ClaimsError
 * naming FILE when the text isn't one JSON object, carries another `v`, or has no list.
 */
export function parseClaims(text: string | null | undefined, file = CLAIMS_FILE): Claims {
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

/** The claims file's text. */
export const renderClaims = (claims: Claims) => `${JSON.stringify(claims, null, 2)}\n`;

/** PROJECT/TOPIC's claim in CLAIMS, or null. Pure. */
export const claimOf = (
  claims: Claims,
  { project, topic }: { project: string; topic: string },
): Claim | null => claims.claims.find((c) => c.project === project && c.topic === topic) ?? null;

/** A claim's name: "bakery/oven-timer". */
export const claimName = (c: { project: string; topic: string }) => `${c.project}/${c.topic}`;

const isoNow = (at: string | undefined) => at ?? new Date().toISOString();

/** CLAIMS with OLD replaced by NEXT (OLD null: NEXT added). */
const swap = (claims: Claims, old: Claim | null, next: Claim): Claims => ({
  v: CLAIMS_V,
  claims: old ? claims.claims.map((c) => (c === old ? next : c)) : [...claims.claims, next],
});

/**
 * MACHINE claims PROJECT/TOPIC: written when the topic has no claim or a landed one (the
 * landed one replaced); a running claim refuses it, CLAIMS as given and the holder its. MACHINE's own running
 * claim on another account than ACCOUNT (a start cut off, a planner's) is replaced as a new one, under BUDGET (RISA-5612).
 * With BUDGET (ACCOUNT's lanes across the fleet, RISA-1782) it is refused too, `over` naming the account,
 * when the running claims on ACCOUNT already number BUDGET: those in CLAIMS and ELSEWHERE, the count of
 * those CLAIMS doesn't hold (the hub's, whose edit sees one project). Decided in the write itself, so two
 * machines claiming at once can't both pass. Pure.
 */
export function claimTopic(
  claims: Claims,
  {
    project,
    topic,
    machine,
    account = null,
    at,
    budget = null,
    elsewhere = 0,
  }: {
    project: string;
    topic: string;
    machine: string;
    account?: string | null;
    at?: string;
    budget?: number | null;
    elsewhere?: number;
  },
): Edit {
  const old = claimOf(claims, { project, topic });
  const moves = old?.machine === machine && account !== null && old.account !== account;
  if (old && old.state === "running" && !moves) return { claims, holder: old };
  if (account && typeof budget === "number") {
    const running = claims.claims.filter((c) => c.state === "running" && c.account === account).length;
    if (running + elsewhere >= budget) return { claims, holder: null, over: account };
  }
  const when = isoNow(at);
  const claim: Claim = { project, topic, machine, account, at: when, renewedAt: when, state: "running" };
  return { claims: swap(claims, old, claim), holder: claim };
}

export type HolderArgs = { project: string; topic: string; machine: string; at?: string };

/** The holder's edit of its running claim: CLAIMS as given unless MACHINE holds it. */
function byHolder(claims: Claims, args: HolderArgs, change: (c: Claim) => Claim): Edit {
  const old = claimOf(claims, args);
  if (!old || old.state !== "running" || old.machine !== args.machine) return { claims, holder: old };
  const next = change(old);
  return { claims: swap(claims, old, next), holder: next };
}

/**
 * The holder renews its running claim (`renewedAt`); with ACCOUNT, the account its lane runs on now is
 * written too (RISA-1782: a lane that changed account); null writes none, for a topic that is down and so counts in
 * no account's budget (RISA-5570). Anyone else's renew changes nothing. Pure.
 */
export const renew = (claims: Claims, args: HolderArgs & { account?: string | null }): Edit =>
  byHolder(claims, args, (c) => ({
    ...c,
    ...(args.account === null || args.account ? { account: args.account } : {}),
    renewedAt: isoNow(args.at),
  }));

/**
 * The holder marks its running claim landed; anyone else's land changes nothing. Pure.
 */
export const land = (claims: Claims, args: HolderArgs): Edit =>
  byHolder(claims, args, (c) => ({ ...c, state: "landed", renewedAt: isoNow(args.at) }));

/**
 * PROJECT/TOPIC's claim removed, whoever holds it; the holder is the one dropped (null:
 * there was none, CLAIMS as given). With MACHINE, only MACHINE's running claim is removed:
 * any other claim leaves CLAIMS as given, the holder the claim found (as byHolder). Pure.
 */
export function drop(
  claims: Claims,
  { project, topic, machine }: { project: string; topic: string; machine?: string; state?: string },
): Edit {
  const old = claimOf(claims, { project, topic });
  if (!old) return { claims, holder: null };
  if (machine !== undefined && (old.state !== "running" || old.machine !== machine))
    return { claims, holder: old };
  return { claims: { v: CLAIMS_V, claims: claims.claims.filter((c) => c !== old) }, holder: old };
}

/** Whether CLAIM is running and unrenewed for more than STALE_MS at NOW. Pure. */
export function stale(claim: Claim, now: number) {
  if (claim.state !== "running") return false;
  const t = Date.parse(claim.renewedAt ?? claim.at ?? "");
  return !Number.isFinite(t) || now - t > STALE_MS;
}
