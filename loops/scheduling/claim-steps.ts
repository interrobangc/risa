// The steps the tick takes with the claims (RISA-1194), pure but for the effects handed in:
//
// - applyClaims, beside applyRanks and applyBudget: another machine's running claim reads as a running row,
//   its landed claim on a non-standing row as a done row; this machine's own are left to its own records.
// - claimStep, every machine's start: a start or a plan that fits this machine (start-here.ts) claims the topic
//   first, and starts only on a claim this machine holds; a refused claim, or a store that gives no answer,
//   starts nothing.
// - laneStep renews each live lane's claim due for it or left on an account its lane has moved off, marks a gone lane's claim landed when its prd/ branch is
//   merged into origin's trunk and drops it otherwise, and drops a landed claim once the lead's own row reads
//   done.
import { branchKinds } from "../config/config.ts";
import { MAYBE_ELSEWHERE } from "./caps.ts";
import type { PickFacts } from "./pick-facts.ts";
import { worktreeOf } from "./pick-holds.ts";
import { claimName, kindMoves } from "./claim-rules.ts";
import type { Claim, ClaimKind, Claims } from "./claim-rules.ts";
import type { StartHere } from "./start-here.ts";

/**
 * ROWS with each topic of a worktree here that none of OURS, this machine's own claims as last read, covers marked as
 * run elsewhere: a topic has one claim, so only that one says the lane is still this machine's (RISA-6160). One
 * with no row is added: a backlog that couldn't be read either gives no rows at all.
 */
function ownedOnly(rows: PickFacts["rows"], worktrees: PickFacts["worktrees"], ours: Set<string>) {
  const here = (worktrees ?? []).flatMap((w) => worktreeOf(w)?.topic ?? []);
  const unsure = new Set(here.filter((topic) => !ours.has(topic)));
  const marked = rows.map((r) =>
    unsure.has(r.topic) && r.state !== "done" && !r.elsewhere ? { ...r, elsewhere: MAYBE_ELSEWHERE } : r,
  );
  const listed = new Set(rows.map((r) => r.topic));
  const added = [...unsure].filter((topic) => !listed.has(topic));
  return [
    ...marked,
    ...added.map((topic) => ({ topic, flags: [], state: "running", elsewhere: MAYBE_ELSEWHERE })),
  ];
}

/**
 * FACTS with PROJECT's claims from other machines applied. Pure: FACTS is never changed,
 * and only `rows` is ever replaced (a copy). Another machine's running claim makes its
 * topic a running row (added when the table has none), so this machine neither starts it nor
 * counts it out of the lane cap, though a worktree of it here is parked (`elsewhere`, RISA-6160), but one for a planner
 * or a topic at rest holds no lane (`noLane`, RISA-5449); its landed claim
 * makes a non-standing row done. A
 * standing row ignores a landed claim; a done row stays done; MACHINE's own claims are
 * left alone, but for a young one with no worktree of its topic here: a start by hand is making it, so the topic reads
 * as running and isn't started beside it (RISA-6299). Of claims that are `ownOnly`, the topics here they don't cover may be another machine's (ownedOnly).
 * NOTES: one line per effect.
 */
export function applyClaims<F extends PickFacts>(
  facts: F,
  claims: Pick<Claims, "claims" | "ownOnly"> | null | undefined,
  { project, machine }: { project: string; machine: string },
): { facts: F; notes: string[] } {
  if (claims?.ownOnly) {
    const ours = claims.claims.filter((c) => c.project === project && c.machine === machine);
    const topics = new Set(ours.filter((c) => c.state === "running").map((c) => c.topic));
    return { facts: { ...facts, rows: ownedOnly(facts.rows ?? [], facts.worktrees, topics) }, notes: [] };
  }
  const inProject = (claims?.claims ?? []).filter((c) => c.project === project);
  const theirs = inProject.filter((c) => c.machine !== machine);
  const { now, worktrees } = facts;
  const here = new Set((worktrees ?? []).flatMap((w) => worktreeOf(w)?.topic ?? []));
  const starting = new Set(
    now === undefined
      ? []
      : inProject
          .filter((c) => c.machine === machine && c.state === "running" && !here.has(c.topic))
          .filter((c) => ageOf(c, now) < CLAIM_GRACE_MS)
          .map((c) => c.topic),
  );
  if (!theirs.length && !starting.size) return { facts, notes: [] };
  const notes: string[] = [];
  let rows = (facts.rows ?? []).map((r) =>
    starting.has(r.topic) && r.state !== "done" ? { ...r, state: "running" } : r,
  );
  let changed = starting.size > 0;
  for (const c of theirs) {
    const i = rows.findIndex((r) => r.topic === c.topic);
    const row = i >= 0 ? rows[i] : null;
    if (row?.state === "done") continue;
    if (c.state === "running") {
      const noLane = c.kind === "plan" || c.kind === "rest";
      const running = { state: "running", elsewhere: c.machine, ...(noLane ? { noLane } : {}) };
      if (row?.state !== "running") notes.push(`claim ${claimName(c)} by ${c.machine} reads as running`);
      if (row) rows[i] = { ...row, ...running };
      else rows = [...rows, { topic: c.topic, flags: [], ...running }];
      changed = true;
    } else if (c.state === "landed" && row && !(row.flags ?? []).includes("standing")) {
      notes.push(`claim ${claimName(c)} landed on ${c.machine}: reads as done`);
      rows[i] = { ...row, state: "done" };
      changed = true;
    }
  }
  if (!changed) return { facts, notes };
  return { facts: { ...facts, rows }, notes };
}

/** A live lane's claim is renewed this often. */
export const RENEW_MS = 5 * 60_000;

/**
 * A claim of this machine's this young is left alone with no worktree of its topic here: a start is being made
 * (RISA-6299). The worktree is made before the install and the stack, so only its checks and a fetch fall in it.
 */
export const CLAIM_GRACE_MS = 5 * 60_000;
/** A lane started by hand whose session hasn't been opened keeps its claim this long (RISA-6299). */
export const HAND_OPEN_MS = 24 * 3_600_000;

const ageOf = (c: Pick<Claim, "at">, now: number) => now - Date.parse(c.at ?? "");

/**
 * Whether C, this machine's claim on a topic whose lane here looks empty, is a start's whose session is still to
 * come: it was just made, or the topic has no session's record here (OPENED: it has; its close removes it), so the
 * lane was started by hand and waits for somebody to open it, for a day at most. Such a claim isn't given up as an empty lane's is (RISA-6336).
 */
export const stillStarting = (c: Pick<Claim, "at">, { opened, now }: { opened: boolean; now: number }) =>
  ageOf(c, now) < (opened ? CLAIM_GRACE_MS : HAND_OPEN_MS);

type Choice = { action?: string; topic?: string | null; returns?: true };
/** Whether CHOICE goes ahead only on a claim: the pick's start or plan, or a parked topic's return, a start too. */
export const claimsFirst = <C extends Choice>(
  choice: C | null | undefined,
): choice is C & { action: string; topic: string } =>
  !!choice?.topic &&
  (choice.action === "start" || choice.action === "plan" || (choice.action === "reopen" && !!choice.returns));

/**
 * Claim, then start. CHOICE: the pick's; one that claimsFirst doesn't name is no start. MAY: whether it
 * fits this machine (mayStartHere), asked first: a no starts nothing and writes no claim. CLAIM: claims the topic
 * in the store, returning the holder after the write; it throws when the store can't be reached, and nothing
 * starts then: the claim is the only lock between machines. WHOLE, on a no: nothing else would start here now
 * either (the machine is full or busy, or no claim can be made); without it the no is the topic's own. FAULT: as mayStartHere's. CLAIM null (placement off, or a project with no
 * store): the start goes ahead unclaimed. Pure, but for CLAIM.
 */
export function claimStep({
  project,
  machine,
  choice,
  may,
  claim,
}: {
  project: string;
  machine: string;
  choice: Choice | null | undefined;
  may: (choice: { action: string; topic: string }) => StartHere;
  claim: ((topic: string) => { holder: Claim | null; over?: string; behind?: string }) | null;
}): { start: boolean; why: string | null; whole?: true; fault?: true; lines: string[] } {
  if (!claimsFirst(choice)) return { start: false, why: null, lines: [] };
  const { action, topic } = choice;
  const name = claimName({ project, topic });
  const fits = may({ action, topic });
  if (fits.ok !== true)
    return {
      start: false,
      why: fits.why,
      ...(fits.whole ? { whole: true } : {}),
      ...(fits.fault ? { fault: true } : {}),
      lines: [],
    };
  if (!claim) return { start: true, why: null, lines: [] };
  let got: { holder: Claim | null; over?: string; behind?: string };
  try {
    got = claim(topic);
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    return {
      start: false,
      why: `its claim couldn't be made (${err}): it starts only on a claim`,
      whole: true,
      fault: true,
      lines: [`fleet: couldn't claim ${name} (${err}); nothing starts without its claim`],
    };
  }
  // Refused in the write itself: its account is at its budget across the fleet (claimTopic).
  if (got.over)
    return {
      start: false,
      why: `no account signed in here has room: ${got.over} is at its budget across the fleet`,
      lines: [],
    };
  // Never asked of the hub: a lane runs on that account whose claim doesn't show it yet.
  if (got.behind)
    return {
      start: false,
      why: `a lane moved to ${got.behind} and its claim couldn't follow yet, so its lanes can't be counted against its budget`,
      fault: true,
      lines: [],
    };
  const { holder } = got;
  if (!holder || holder.machine !== machine) {
    const by = holder ? `${holder.machine} holds it since ${holder.at}` : "no claim was written";
    return {
      start: false,
      why: `claimed elsewhere: ${by}`,
      ...(holder ? {} : { whole: true, fault: true }),
      lines: [`fleet: no start of ${name}: ${by}`],
    };
  }
  return { start: true, why: null, lines: [`fleet: claimed ${name} on ${machine}`] };
}

/** A row state no lane runs in: a done topic, or one whose plan isn't written. */
const NOT_RUN = new Set(["done", "to-write"]);

/**
 * The topics this machine runs (fleet-state-2-3, the re-claim): a worktree in WORKTREES
 * (dispatch.mjs worktreesOf's list) checked out on the topic's PRD branch (PRDBRANCH, by
 * default the config module's `prd/<topic>`) and a row in ROWS neither done nor to-write (a
 * held, replanning or idle lane counts); or a worktree on the topic's plan branch (PLANBRANCH,
 * `plan/<topic>`) whatever its row's state, so a planner's claim lasts while its plan worktree
 * does (fleet-reconciler). A folder named as the topic on another branch (another topic's
 * slice worktree) is not one. In ROWS order, once each. Pure.
 */
export function runningHere({
  worktrees,
  rows,
  prdBranch = (t) => branchKinds().branch("prd", t),
  planBranch = (t) => branchKinds().branch("plan", t),
}: {
  worktrees: { name: string; branch: string; dir?: string }[];
  rows: { topic: string; state: string }[];
  prdBranch?: (topic: string) => string;
  planBranch?: (topic: string) => string;
}): string[] {
  const branches = new Set((worktrees ?? []).map((w) => w.branch));
  const out: string[] = [];
  for (const r of rows ?? []) {
    if (out.includes(r.topic)) continue;
    const lane = !NOT_RUN.has(r.state) && branches.has(prdBranch(r.topic));
    if (lane || (r.state !== "done" && branches.has(planBranch(r.topic)))) out.push(r.topic);
  }
  return out;
}

/**
 * The lane step: over PROJECT's claims, MACHINE's running claim on a topic in LANES (its
 * worktree is here) is renewed once RENEW_MS has passed since its last renewal, or at once when ACCOUNTOF
 * (the account the topic's lane runs on now, null: not known) names another account than the claim's, and
 * RENEW is handed that account (RISA-1782: the fleet's count follows the lane), undefined where it isn't known. The
 * claim of a topic in DOWN (it holds no lane: lanesNow's parked) is renewed with null, at once and then as any: it stays
 * this machine's and counts in no account's budget, so the topic it waits on can start (RISA-5570). KINDOF, what a
 * topic is run for now (undefined: not known), goes with each renewal, and a claim that says another is renewed at once,
 * as the other machines count their lanes by it (RISA-5449). The claim of a topic in GIVEN (its lane here is empty) is
 * dropped by GIVE, so any machine may take the topic (RISA-6336). One whose
 * topic isn't in LANES is left alone for CLAIM_GRACE_MS from its `at`; past it (the worktree went) it is landed when MERGED says its prd/ branch is in
 * origin's trunk, else dropped. A landed claim (any machine's) on a topic in DONE (the
 * lead's own rows that read done; pass none on a machine that isn't the lead) is dropped. Each topic in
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
  kindOf,
  down = [],
  given = [],
  give,
}: {
  project: string;
  machine: string;
  lanes: string[];
  claims: Claims | null | undefined;
  renew: (c: Claim, account: string | null | undefined, kind: ClaimKind | undefined) => unknown;
  land: (c: Claim) => unknown;
  drop: (c: Claim) => unknown;
  merged: (topic: string) => boolean;
  done?: string[];
  now: number;
  unclaimed?: string[];
  claim?: (topic: string) => true | { holder: Claim | null };
  accountOf?: (topic: string) => string | null;
  kindOf?: (topic: string) => ClaimKind | undefined;
  down?: string[];
  given?: string[];
  give?: (c: Claim) => unknown;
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
      if (give && given.includes(c.topic))
        act(`dropped ${name}: its lane here is empty, so any machine may take it`, () => give(c));
      else if (lanes.includes(c.topic)) {
        const last = Date.parse(c.renewedAt ?? c.at ?? "");
        const account = down.includes(c.topic) ? null : (accountOf?.(c.topic) ?? undefined);
        const kind = kindOf?.(c.topic);
        if (account === null && c.account)
          act(`renewed ${name}: it is parked, and counts on no account`, () => renew(c, null, kind));
        else if (account && account !== c.account)
          act(`renewed ${name}: its lane is on ${account} now`, () => renew(c, account, kind));
        else if (kindMoves(c, kind))
          act(`renewed ${name}: it is ${KIND_WORDS[kind]} now`, () => renew(c, account, kind));
        else if (!Number.isFinite(last) || now - last >= RENEW_MS)
          act(`renewed ${name}`, () => renew(c, account, kind));
      } else if (ageOf(c, now) < CLAIM_GRACE_MS) continue;
      else if (merged(c.topic)) act(`landed ${name}: its lane is gone and its branch merged`, () => land(c));
      else act(`dropped ${name}: its lane is gone and its branch isn't merged`, () => drop(c));
    } else if (c.state === "landed" && done.includes(c.topic))
      act(`dropped ${name}'s landed claim: its row reads done`, () => drop(c));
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

/** What a claim is for, in a line. */
const KIND_WORDS: Record<ClaimKind, string> = { lane: "a lane", plan: "a planner's", rest: "at rest" };

/** A line's past verb as the verb a failure line names. */
const VERB: Record<string, string> = { renewed: "renew", landed: "land", dropped: "drop" };
