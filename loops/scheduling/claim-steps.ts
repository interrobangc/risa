// The steps the tick takes with the claims (RISA-1194), pure but for the effects handed in:
//
// - applyClaims, beside applyRanks and applyBudget: another machine's running claim reads as a running row,
//   its landed claim on a non-standing row as a done row; this machine's own are left to its own records.
// - homeStep, the home dispatcher's start: a start it can run claims first (a topic it offered starts only on
//   a claim it holds; one it never offered starts unclaimed when the store can't be reached); a start it can't
//   run (the load gate busy, the machine's set lane cap full, or no account with room) becomes the offer when its plan file is on
//   origin's trunk. The offer's `at` is kept while the topic stays the same and while the store gives no
//   answer, so its age doesn't restart on an outage.
// - laneStep renews each live lane's claim due for it or left on an account its lane has moved off, marks a gone lane's claim landed when its prd/ branch is
//   merged into origin's trunk and drops it otherwise, and drops a landed claim once the home's own row reads
//   done.
import { branchKinds } from "../config/config.ts";
import type { PickFacts } from "./pick-facts.ts";
import { claimName } from "./claim-rules.ts";
import type { Claim, Claims } from "./claim-rules.ts";

/**
 * FACTS with PROJECT's claims from other machines applied. Pure: FACTS is never changed,
 * and only `rows` is ever replaced (a copy). Another machine's running claim makes its
 * topic a running row (added when the table has none), so the home neither starts it nor
 * counts it out of the lane cap; its landed claim makes a non-standing row done. A
 * standing row ignores a landed claim; a done row stays done; MACHINE's own claims are
 * left alone. NOTES: one line per effect.
 */
export function applyClaims<F extends PickFacts>(
  facts: F,
  claims: Claims | null | undefined,
  { project, machine }: { project: string; machine: string },
): { facts: F; notes: string[] } {
  const theirs = (claims?.claims ?? []).filter((c) => c.project === project && c.machine !== machine);
  if (!theirs.length) return { facts, notes: [] };
  const notes: string[] = [];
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

/** A live lane's claim is renewed this often. */
export const RENEW_MS = 5 * 60_000;

/** The digest's `offer`. */
export type Offer = { topic: string; at: string; needs: string[] };

/** What a plan's slices need of a machine: `["stack"]` when a slice reads `Stack: yes`. Pure. */
export const needsOf = (planText: string) => (/\bStack:\s*yes\b/i.test(planText ?? "") ? ["stack"] : []);

/**
 * The home's start. CHOICE: the start the pick chose (or would have, but for the load
 * gate), or a lone urgent item's hotfix (RISA-1743): the gate and the lane cap hold it as a
 * start, but it is never offered (it waits for a lane here) and claims nothing (the topic's
 * claim is its orchestrator's); anything else is no start and no offer. OFFERED: the last tick's offer. GATE: the
 * load gate (`busy`). LANEROOM: the machine's lane cap (null: none) and its running lanes. ACCOUNT: whether
 * an account signed in here has room for a start (RISA-1782; unset or null: not judged), never asked of a hotfix.
 * PUBLISHED: a topic's plan text on origin's trunk, or null. CLAIM: claims the topic in the
 * store, returning the holder after the write; it throws when the store can't be reached.
 * Pure, but for CLAIM.
 */
export function homeStep({
  project,
  machine,
  choice,
  offered,
  gate,
  laneRoom,
  account,
  published,
  claim,
  now,
}: {
  project: string;
  machine: string;
  choice: { action: string; topic?: string | null } | null | undefined;
  offered?: Offer | null;
  gate?: { busy?: boolean } | null;
  laneRoom?: { cap: number | null; running: number } | null;
  account?: { ok: boolean; why: string | null } | null;
  published: (topic: string) => string | null;
  claim: (topic: string) => { holder: Claim | null; over?: string };
  now: number;
}): { start: boolean; offer: Offer | null; why: string | null; lines: string[] } {
  const hotfix = choice?.action === "hotfix";
  if ((choice?.action !== "start" && !hotfix) || !choice?.topic)
    return { start: false, offer: null, why: null, lines: [] };
  const topic = choice.topic;
  const name = claimName({ project, topic });
  const full = laneRoom && laneRoom.cap !== null && laneRoom.running >= laneRoom.cap;
  const noLane = gate?.busy
    ? "the machine is busy"
    : full
      ? `the machine's lane cap is full (${laneRoom?.running} of ${laneRoom?.cap})`
      : null;
  if (hotfix)
    return noLane
      ? { start: false, offer: null, why: `${noLane}: its hotfix waits for a lane here`, lines: [] }
      : { start: true, offer: null, why: null, lines: [] };
  const cant = noLane ?? (account && !account.ok ? `no account here has room (${account.why})` : null);
  const was = offered?.topic === topic ? offered : null;
  const offerFor = (cant: string) => {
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
  };
  if (cant) return offerFor(cant);
  let holder: Claim | null;
  try {
    const got = claim(topic);
    // Refused in the write itself: its account is at its budget across the fleet (claimTopic).
    if (got.over) return offerFor(`no account here has room (${got.over} is at its budget across the fleet)`);
    holder = got.holder;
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
 */
export function runningHere({
  worktrees,
  rows,
  prdBranch = (t) => branchKinds().branch("prd", t),
}: {
  worktrees: { name: string; branch: string; dir?: string }[];
  rows: { topic: string; state: string }[];
  prdBranch?: (topic: string) => string;
}): string[] {
  const branches = new Set((worktrees ?? []).map((w) => w.branch));
  const out: string[] = [];
  for (const r of rows ?? [])
    if (!NOT_RUN.has(r.state) && !out.includes(r.topic) && branches.has(prdBranch(r.topic)))
      out.push(r.topic);
  return out;
}

/**
 * The lane step: over PROJECT's claims, MACHINE's running claim on a topic in LANES (its
 * worktree is here) is renewed once RENEW_MS has passed since its last renewal, or at once when ACCOUNTOF
 * (the account the topic's lane runs on now, null: not known) names another account than the claim's, and
 * RENEW is handed that account (RISA-1782: the fleet's count follows the lane); one whose
 * topic isn't in LANES (the worktree went) is landed when MERGED says its prd/ branch is in
 * origin's trunk, else dropped. A landed claim (any machine's) on a topic in DONE (the
 * home's own rows that read done; pass none away from home) is dropped. Each topic in
 * UNCLAIMED (run here, the hub holding no claim on it) is claimed again by CLAIM: `true` (a
 * dry run) or a holder that is MACHINE is one claimed-again line, another machine's holder
 * one line naming it, and no holder (nothing written: the hub down) none. Each effect's
 * failure is one line, the rest still run. Pure, but for the effects.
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
  accountOf,
}: {
  project: string;
  machine: string;
  lanes: string[];
  claims: Claims | null | undefined;
  renew: (c: Claim, account: string | null) => unknown;
  land: (c: Claim) => unknown;
  drop: (c: Claim) => unknown;
  merged: (topic: string) => boolean;
  done?: string[];
  now: number;
  unclaimed?: string[];
  claim?: (topic: string) => true | { holder: Claim | null };
  accountOf?: (topic: string) => string | null;
}): { lines: string[] } {
  const lines: string[] = [];
  const act = (what: string, f: () => unknown) => {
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
        const account = accountOf?.(c.topic) ?? null;
        if (account !== null && account !== c.account)
          act(`renewed ${name}: its lane is on ${account} now`, () => renew(c, account));
        else if (!Number.isFinite(last) || now - last >= RENEW_MS)
          act(`renewed ${name}`, () => renew(c, account));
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
const VERB: Record<string, string> = { renewed: "renew", landed: "land", dropped: "drop" };
