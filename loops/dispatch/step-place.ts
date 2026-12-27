// Claim, then start, as a step of the tick (fleet-reconciler, RISA-1333), on every machine with work on: the
// pick's start or plan is asked of this machine (scheduling's mayStartHere), claimed on the project's store, and
// started only on a claim this machine holds. The claim is the only lock between machines. Scheduling decides.
import { branchKinds, loadConfig } from "../config/config.ts";
import { laneCapOf, loadMachineConfig, tagsOf } from "../config/machine.ts";
import { checkoutFit } from "../fleet/door.ts";
import { publishedPlan as publishedText } from "../planning/door.ts";
import { claimStep, mayStartHere, needsOf } from "../scheduling/door.ts";
import type { Claims, Pick as DispatchPick } from "../scheduling/door.ts";
import { runningLanes } from "../sessions/door.ts";
import type { FleetDigest } from "./project-load.ts";
import { readState } from "./state.ts";
import type { Target } from "./step-claims.ts";
import { reportDoor } from "./step-door.ts";
import type { HubCall } from "./step-early.ts";
import type { StartAccount } from "./step-limits.ts";
import { tellCheckout } from "./step-notice.ts";
import type { Next } from "./step-pick.ts";
import type { Step } from "./step.ts";

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
type Store = Target["store"];
type Where = {
  fleet: FleetDigest | null;
  /** The project on its store; null: placement off, or no store, and a start goes ahead unclaimed. */
  target: Target | null;
  machine: string;
  account: StartAccount["nameOf"];
  /** Whether a topic's start has an account with room here (step-limits.ts). */
  room: StartAccount["room"];
  /** A test's hub call, for the checkout's report; null: the store's own. */
  hub?: HubCall | null;
};

/** What the claim made of the pick: whether its start or plan goes ahead here, and the choice now. */
export type Started = { start: boolean; choice: DispatchPick };

/** TOPIC's published plan by the project's config, or null: none, or one that can't be read (said). */
export function publishedPlan(main: string, topic: string, env: NodeJS.ProcessEnv = process.env) {
  try {
    return publishedText(loadConfig({ env }).config, main, topic, { env });
  } catch (e) {
    console.error(`lanes: ${topic}'s published plan unread: ${(e as Error).message}`);
    return null;
  }
}

/**
 * Why OURS, a claim this machine just wrote, must not start (RISA-1782): the claims read once more, its
 * account is over its budget across the fleet and OURS is among the newest over it (scheduling's
 * overBudget). Null: it fits, the account has no budget, or the fleet's door lacks the parts. The claims are
 * read only when some budget exists. Throws what the reads throw.
 */
export function overFleetBudget(
  fleet: Pick<FleetDigest, "budgetsNow" | "claimsNow" | "overBudget">,
  store: Store,
  ours: Claims["claims"][number],
  env: NodeJS.ProcessEnv,
): string | null {
  if (!fleet.budgetsNow || !fleet.claimsNow || !fleet.overBudget || !ours.account) return null;
  const budgets = fleet.budgetsNow({ store, env });
  if (!budgets?.budgets.some((b) => b.account === ours.account)) return null;
  return fleet.overBudget(fleet.claimsNow({ store, env }), ours, budgets)
    ? `${ours.account} is at its budget across the fleet`
    : null;
}

/**
 * ACCOUNT's lanes across the fleet, for the claim's own write to hold it to (claimTopic's `budget`); null with
 * no account, no budget for it or no budgets read here. Throws what the read throws.
 */
export function budgetLanes(
  fleet: Pick<FleetDigest, "budgetsNow">,
  store: Store,
  account: string | null,
  env: NodeJS.ProcessEnv,
): number | null {
  if (!account || !fleet.budgetsNow) return null;
  return fleet.budgetsNow({ store, env })?.budgets.find((b) => b.account === account)?.lanes ?? null;
}

/** The choice a claim is made for: the pick's start or plan, or a lone urgent item's hotfix (RISA-1743). Pure. */
export const candidateOf = ({ choice }: Pick<Next, "choice">): DispatchPick | null =>
  (choice.action === "start" || choice.action === "plan" || choice.action === "hotfix") && choice.topic
    ? choice
    : null;

/** CHOICE once TOPIC doesn't start here, by WHY. Pure. */
export function notStarted(choice: DispatchPick, topic: string, why: string): DispatchPick {
  const reasons = [{ topic, why }, ...choice.reasons.filter((r) => r.topic !== topic)];
  return { action: "none", why: `${topic}: ${why}`, reasons };
}

/**
 * Another machine, working on PROJECT by its record, that has TAG; null: none. Records that can't be read name
 * none either, said on SAY: the start is then this machine's, as on a project with one machine.
 */
function otherWith(
  fleet: FleetDigest | null,
  target: Target | null,
  { tag, machine, now }: { tag: string; machine: string; now: number },
  say: (line: string) => void,
): string | null {
  if (!fleet?.machinesNow || !target) return null;
  let records: ReturnType<NonNullable<FleetDigest["machinesNow"]>>;
  try {
    records = fleet.machinesNow({ store: target.store, now });
  } catch (e) {
    say(
      `fleet: the machines' records couldn't be read (${wordsOf(e)}), so nobody is known to have ${tag}: a topic that needs it starts here`,
    );
    return null;
  }
  const other = Object.values(records).find(
    (r) =>
      r.machine !== machine &&
      r.tags.includes(tag) &&
      r.projects.some((p) => p.project === target.project && p.ready),
  );
  return other?.machine ?? null;
}

/**
 * Claim, then start (scheduling's claimStep). Before any claim the checkout is asked (fleet's checkoutFit): its
 * trunk fetched and fast-forwarded to origin's, and a checkout that can't be takes no new work, said in a line
 * and reported once (step-notice.ts tellCheckout); its lanes are tended as before. Then the pick's start or plan
 * claims its topic first; a claim another
 * machine holds, a store that gives no answer, or a start that doesn't fit this machine (the lane cap, a tag
 * another working machine has, no account with room) starts nothing here. A claim just written is checked
 * against its account's budget across the fleet once more (RISA-1782, overFleetBudget): over it, or unchecked,
 * the claim is dropped and nothing starts.
 */
export const claimStartStep: Step<Where & { next: Next }, Started> = {
  name: "fleet",
  runs: ({ workOff, hubDown }) => !workOff && !hubDown,
  fails: "throws",
  step(facts, { fleet, target, machine, account, room, next, hub = null }, say) {
    const { p, g, env, mode } = facts;
    const { now } = g.facts;
    const { dryRun } = mode;
    const { choice } = next;
    const candidate = candidateOf(next);
    if (!candidate?.topic) return { start: false, choice };
    // A lone hotfix takes no claim (the topic's claim is its orchestrator's), so nothing on the hub keeps two
    // machines off one urgent item: it is the lead's to start, once per project.
    if (candidate.action === "hotfix" && mode.notLead) {
      const why = `a hotfix that takes no claim starts on the lead (${mode.notLead})`;
      say(`fleet: ${why}`);
      return { start: false, choice: notStarted(choice, candidate.topic, why) };
    }
    // A dry run fetches and forwards nothing: it reads the claim as it would be made.
    if (!dryRun) {
      const fit = checkoutFit(p.main, branchKinds(loadConfig({ env }).config).trunk);
      const why = "why" in fit ? fit.why : null;
      const door = reportDoor(p, env, hub);
      tellCheckout(why, { now, machine, main: p.main }, door, readState(p.state).checkoutNotice, say);
      if (why !== null) {
        say(`checkout: ${why}: no new work here`);
        return {
          start: false,
          choice: notStarted(choice, candidate.topic, `checkout: ${why}: no new work here`),
        };
      }
      // The pick was made from the checkout as it stood: what the fast-forward brought (a topic done, a hold, a
      // dependency) isn't in it. Nothing is claimed on it; the next tick picks from the forwarded checkout.
      if ("forwarded" in fit && fit.forwarded) {
        const forwarded = "the checkout was just brought level with origin's trunk: picked again next tick";
        say(`checkout: ${forwarded}`);
        return { start: false, choice: notStarted(choice, candidate.topic, forwarded) };
      }
    }
    const project = target?.project ?? "";
    let started: ReturnType<typeof claimStep>;
    let written: Claims["claims"][number] | null = null;
    try {
      const m = loadMachineConfig({ env });
      const at = new Date(now).toISOString();
      const claimIn = fleet?.claimIn;
      const claim =
        target && fleet && claimIn
          ? (topic: string) => {
              const ours = {
                project,
                topic,
                machine,
                account: account(topic, candidate.action === "plan" ? "plan" : "prd"),
                at,
              };
              if (dryRun) return { holder: { ...ours, renewedAt: at, state: "running" as const } };
              // The account's budget goes with the claim: its write refuses one lane too many (RISA-1782).
              const budget = budgetLanes(fleet, target.store, ours.account, env);
              let got = claimIn(target.store, { ...ours, budget });
              // A claim of its own that a start cut off left on another account: written anew, so this one's
              // budget is asked (RISA-5612).
              const left = got.holder;
              if (
                left?.machine === machine &&
                ours.account &&
                left.account !== ours.account &&
                fleet.dropIn
              ) {
                fleet.dropIn(target.store, { project, topic, machine, by: machine });
                got = claimIn(target.store, { ...ours, budget });
              }
              written = got.holder?.machine === machine ? got.holder : null;
              return got;
            }
          : null;
      // A plan takes no lane and has no plan text yet: only a start is held by the cap, a tag or an account,
      // and the load gate holds a hotfix as the pick holds a start (RISA-1743).
      const may = ({ action, topic }: { action: string; topic: string }) =>
        action === "plan"
          ? ({ ok: true } as const)
          : mayStartHere({
              busy: action === "hotfix" && g.gate?.busy === true,
              cap: laneCapOf(m),
              running: runningLanes(m, { now }),
              needs: action === "start" ? needsOf(publishedPlan(p.main, topic, env) ?? "") : [],
              has: tagsOf(m),
              othersHave: (tag) => otherWith(fleet, target, { tag, machine, now }, say),
              account: action === "start" ? room(topic) : null,
            });
      started = claimStep({ project, machine, choice: candidate, may, claim });
    } catch (e) {
      say(`fleet: ${wordsOf(e)}; no claim, so nothing starts`);
      return { start: false, choice: notStarted(choice, candidate.topic, "its claim couldn't be made") };
    }
    const ours = written as Claims["claims"][number] | null;
    if (started.start && ours && fleet?.dropIn && target) {
      let over: string | null;
      try {
        over = overFleetBudget(fleet, target.store, ours, env);
      } catch (e) {
        over = `its account's budget across the fleet couldn't be checked (${wordsOf(e)})`;
      }
      if (over) {
        let dropped = "its claim dropped";
        try {
          fleet.dropIn(target.store, { project, topic: ours.topic, machine, by: machine });
        } catch (e) {
          dropped = `dropping its claim failed (${wordsOf(e)})`;
        }
        const line = `fleet: ${project}/${ours.topic} not started: ${over}; ${dropped}`;
        started = { start: false, why: over, lines: [...started.lines, line] };
      }
    }
    const { start, why, lines } = started;
    for (const l of lines) say(dryRun ? l.replace(/^fleet: claimed/, "fleet: would claim") : l);
    return { start, choice: !start && why ? notStarted(choice, candidate.topic, why) : choice };
  },
};
