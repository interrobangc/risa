// The claims' rules (fleet-placement, RISA-1194): which machine runs each topic, so two machines never run
// one and a dead machine's claim shows up instead of vanishing. One value, the
// hub's rows (claims.ts reads and writes them):
//
//   { v: 1, claims: [{ project, topic, machine, account, at, renewedAt,
//     state: "running" | "landed", kind }] }
//
// One entry per project and topic. The edits are pure, `(claims, args) → { claims, holder }`, never changing
// their input; `holder` is the topic's claim after the edit (a drop: the one dropped), or null with none.
//
// Imports nothing: the hub's child loads it on every call (hub-ops.ts), so it stays light.

/** The store file releases before the hub kept the claims in (`risa db clear claims`). */
export const CLAIMS_FILE = "fleet-claims.json";
/** The value's format version. */
export const CLAIMS_V = 1;
/** A running claim unrenewed this long is stale. */
export const STALE_MS = 20 * 60_000;

/** What a running claim is for: a lane at work, a planner, or a topic at rest, which holds no lane (RISA-5449). */
export type ClaimKind = "lane" | "plan" | "rest";
/**
 * KIND: null where the release that wrote it told none, and it counts as a lane then; missing on a hub without its
 * column yet (migration claim-kind).
 */
export type Claim = {
  project: string;
  topic: string;
  machine: string;
  account: string | null;
  at: string;
  renewedAt: string;
  state: "running" | "landed";
  kind?: ClaimKind | null;
};
/** OWNONLY: the hub couldn't be asked, so these are this machine's own alone, as last read: the others' are unknown. */
export type Claims = { v: 1; claims: Claim[]; ownOnly?: true };
/** OVER: refused because the account, named, is at its budget; nothing written. A claim has no holder then, a renewal the claim as it was. */
export type Edit = { claims: Claims; holder: Claim | null; over?: string };

/** PROJECT/TOPIC's claim in CLAIMS, or null. Pure. */
export const claimOf = (
  claims: Claims,
  { project, topic }: { project: string; topic: string },
): Claim | null => claims.claims.find((c) => c.project === project && c.topic === topic) ?? null;

/** A claim's name: "bakery/oven-timer". */
export const claimName = (c: { project: string; topic: string }) => `${c.project}/${c.topic}`;

/** Whether claim C is to be written as KIND: it says another; never where it can't say one, its hub without the column. */
export const kindMoves = (c: Claim, kind: ClaimKind | undefined): kind is ClaimKind =>
  !!kind && c.kind !== undefined && c.kind !== kind;

const isoNow = (at: string | undefined) => at ?? new Date().toISOString();

/** CLAIMS with OLD replaced by NEXT (OLD null: NEXT added). */
const swap = (claims: Claims, old: Claim | null, next: Claim): Claims => ({
  v: CLAIMS_V,
  claims: old ? claims.claims.map((c) => (c === old ? next : c)) : [...claims.claims, next],
});

/** Whether the running claims on ACCOUNT, those in CLAIMS and the ELSEWHERE they don't hold, already number BUDGET. */
const full = (
  claims: Claims,
  account: string,
  { budget, elsewhere }: { budget: number | null; elsewhere: number },
): boolean =>
  typeof budget === "number" &&
  claims.claims.filter((c) => c.state === "running" && c.account === account).length + elsewhere >= budget;

/**
 * MACHINE claims PROJECT/TOPIC: written when the topic has no claim or a landed one (the
 * landed one replaced); a running claim refuses it, CLAIMS as given and the holder its. MACHINE's own running
 * claim on another account than ACCOUNT (a start cut off, a planner's) is replaced as a new one, under BUDGET (RISA-5612).
 * With BUDGET (ACCOUNT's lanes across the fleet, RISA-1782) it is refused too, `over` naming the account,
 * when the running claims on ACCOUNT already number BUDGET: those in CLAIMS and ELSEWHERE, the count of
 * those CLAIMS doesn't hold (the hub's, whose edit sees one project). Decided in the write itself, so two
 * machines claiming at once can't both pass. KIND, what it is claimed for, is written on MACHINE's own running claim
 * too: a planner's becomes a lane's with the start (RISA-5449). Pure.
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
    kind,
  }: {
    project: string;
    topic: string;
    machine: string;
    account?: string | null;
    at?: string;
    budget?: number | null;
    elsewhere?: number;
    kind?: ClaimKind;
  },
): Edit {
  const old = claimOf(claims, { project, topic });
  const moves = old?.machine === machine && account !== null && old.account !== account;
  if (old && old.state === "running" && !moves) {
    if (old.machine !== machine || !kindMoves(old, kind)) return { claims, holder: old };
    const next = { ...old, kind };
    return { claims: swap(claims, old, next), holder: next };
  }
  if (account && full(claims, account, { budget, elsewhere })) return { claims, holder: null, over: account };
  const when = isoNow(at);
  const claim: Claim = {
    ...{ project, topic, machine, account, at: when, renewedAt: when, state: "running" as const },
    ...(kind ? { kind } : {}),
  };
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
 * no account's budget (RISA-5570). With BUDGET, a claim going to another account is held to it as claimTopic's is
 * (ELSEWHERE the same): refused, CLAIMS as given, the holder its claim as it was and `over` the account (RISA-5357).
 * KIND, what the claim is for now, is written too. Anyone else's renew changes nothing. Pure.
 */
export function renew(
  claims: Claims,
  args: HolderArgs & {
    account?: string | null;
    budget?: number | null;
    elsewhere?: number;
    kind?: ClaimKind;
  },
): Edit {
  const { account, budget = null, elsewhere = 0 } = args;
  const old = claimOf(claims, args);
  const moves = old?.state === "running" && old.machine === args.machine && old.account !== account;
  if (moves && account && full(claims, account, { budget, elsewhere }))
    return { claims, holder: old, over: account };
  return byHolder(claims, args, (c) => ({
    ...c,
    ...(account === null || account ? { account } : {}),
    ...(args.kind ? { kind: args.kind } : {}),
    renewedAt: isoNow(args.at),
  }));
}

/**
 * The holder marks its running claim landed, for nothing any more: an older release that claims the topic next leaves
 * the kind as it finds it. Anyone else's land changes nothing. Pure.
 */
export const land = (claims: Claims, args: HolderArgs): Edit =>
  byHolder(claims, args, (c) => ({
    ...c,
    ...(c.kind ? { kind: null } : {}),
    state: "landed",
    renewedAt: isoNow(args.at),
  }));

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
