// What the fleet's store changes in the pick's facts, as steps of the tick (RISA-5075), all from its last fetched
// copy: the ranks and the account's budget, and the claims the machines hold. Scheduling decides; the facts the
// pick reads are its overlay's, the tick's own staying as they were (the digest has the table's own rows).
import { loadConfig } from "../config/config.ts";
import { accountNameOf } from "../scheduling/door.ts";
import type { Claims } from "../scheduling/door.ts";
import type { Ranks } from "../../backlog/door.ts";
import type { RotationGates } from "./dispatch-context.ts";
import type { FleetDigest, homeModule } from "./project-load.ts";
import type { HomeNow } from "./step-home.ts";
import type { Say, Step, StepFacts } from "./step.ts";

export type PickFacts = StepFacts["g"]["facts"];
export type Target = NonNullable<ReturnType<FleetDigest["targetOf"]>>;
const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Ranked = { fleet: FleetDigest; account: string | null };

/** READ with the store's ranks applied, and the ranks read (null: none, or unreadable), which share the budget. */
function withRanks({ g, env, mode }: StepFacts, { fleet }: Ranked, say: Say) {
  let ranks: Ranks | null = null;
  let read = g.facts;
  if (!fleet.ranksNow || !fleet.applyRanks) return { read, ranks };
  try {
    const target = fleet.targetOf(loadConfig({ env }).config, env);
    ranks = (target ? fleet.ranksNow({ store: target.store, env }) : null) ?? null;
    if (target && ranks) {
      const r = fleet.applyRanks(read, ranks, target.project);
      read = r.facts;
      if (mode.dryRun) r.notes.forEach((n) => say(`fleet: ${n}`));
    }
  } catch (e) {
    say(`fleet: ${wordsOf(e)}; no rank applied`);
  }
  return { read, ranks };
}

/**
 * READ with the account's budget applied (RISA-1170): a lower lane cap, from it and the digests and shares of the
 * account's other projects. An unreadable budgets file is one line and nothing applied.
 */
function withBudget(
  { g, env, mode }: StepFacts,
  { fleet, account }: Ranked,
  { read, ranks }: { read: PickFacts; ranks: Ranks | null },
  say: Say,
) {
  if (!fleet.applyBudget || !fleet.budgetsNow || !fleet.digestsNow) return read;
  try {
    const target = fleet.targetOf(loadConfig({ env }).config, env);
    const budgets = target ? fleet.budgetsNow({ store: target.store, env }) : null;
    if (!target || !budgets) return read;
    const r = fleet.applyBudget(read, {
      project: target.project,
      account: accountNameOf(account, env),
      budgets,
      digests: fleet.digestsNow({ store: target.store }),
      ranks,
      now: g.facts.now,
    });
    if (mode.dryRun) r.notes.forEach((n) => say(`fleet: ${n}`));
    return r.facts;
  } catch (e) {
    say(`fleet: ${wordsOf(e)}; no budget applied`);
    return read;
  }
}

/** The pick's facts by the ranks (scheduling's rank-overlay.ts), then by the budget. ACCOUNT: the current one's key. */
export const ranksStep: Step<Ranked, PickFacts> = {
  name: "fleet",
  runs: ({ hubDown }) => !hubDown,
  fails: "throws",
  step: (facts, earlier, say) => withBudget(facts, earlier, withRanks(facts, earlier, say), say),
};

/** The claims as the store has them, and what follows from them here. */
export type ClaimsNow = {
  placing: boolean;
  claimsTarget: Target | null;
  claimsRead: Claims | null;
  /** Away from the home, placement on: the topics this machine holds a running claim for here. */
  lanes: string[];
  /**
   * What stops a rotation here: the home's gates hold the automatic ones too, so no fresh session opens on a
   * machine that lost it (RISA-1084). `lanes`, away with the claims read: its claimed lanes are rotated as at home.
   */
  gates: RotationGates;
};

/**
 * The claims read (scheduling's, RISA-1194), wherever the project has a store: the lanes' step reads them too.
 * RISA_FLEET_PLACEMENT=off: none.
 */
export const claimsStep: Step<
  { fleet: FleetDigest | null; home: typeof homeModule; at: HomeNow },
  ClaimsNow
> = {
  name: "fleet",
  runs: () => true,
  fails: "throws",
  step({ env }, { fleet, home, at }, say) {
    const placing = env.RISA_FLEET_PLACEMENT !== "off";
    const gates: RotationGates = { project: at.homeBlocked, inbox: at.homeInbox };
    const now: ClaimsNow = { placing, claimsTarget: null, claimsRead: null, lanes: [], gates };
    if (!placing || !fleet?.claimsNow || !home || at.holds === null) return now;
    try {
      now.claimsTarget = fleet.targetOf(loadConfig({ env }).config, env);
      now.claimsRead = now.claimsTarget ? fleet.claimsNow({ store: now.claimsTarget.store }) : null;
    } catch (e) {
      say(`fleet: ${wordsOf(e)}; no claim read`);
    }
    const { claimsTarget: target, claimsRead } = now;
    if (!at.away || !target || !claimsRead) return now;
    now.lanes = claimsRead.claims
      .filter((c) => c.state === "running" && c.machine === at.homeMe && c.project === target.project)
      .map((c) => c.topic);
    gates.lanes = now.lanes;
    return now;
  },
};

type Claimed = { fleet: FleetDigest; read: PickFacts; claims: Claims; project: string; machine: string };

/** The pick's facts by the claims, at the home: a topic another machine holds isn't started here. */
export const claimedStep: Step<Claimed, PickFacts> = {
  name: "fleet",
  runs: ({ hubDown }) => !hubDown,
  fails: "throws",
  step({ mode }, { fleet, read, claims, project, machine }, say) {
    if (!fleet.applyClaims) return read;
    const r = fleet.applyClaims(read, claims, { project, machine });
    if (mode.dryRun) r.notes.forEach((n) => say(`fleet: ${n}`));
    return r.facts;
  },
};
