// A start placed here from the fleet's queue, on a machine away from the project's home (moved from
// loops/dispatch.mjs): scheduling's placeTick decides, handed this machine's dispatcher and the checks on its
// checkout.
import { branchKinds, loadConfig } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { publishedPlan as publishedText } from "../planning/door.ts";
import { dispatcherHere } from "./dispatcher-here.ts";
import { run } from "./run.ts";
import type { Claims } from "../scheduling/door.ts";
import type { FleetDigest } from "./project-load.ts";
import type { pathsOf } from "./state.ts";

/** TOPIC's published plan by the project's config, or null: none, or one that can't be read (said). What the offer needs before the fleet sees it. */
export function publishedPlan(main: string, topic: string, env: NodeJS.ProcessEnv = process.env) {
  try {
    return publishedText(loadConfig({ env }).config, main, topic, { env });
  } catch (e) {
    console.error(`lanes: ${topic}'s published plan unread: ${(e as Error).message}`);
    return null;
  }
}

const ok = { ok: true, why: null };

/**
 * Why OURS, a claim this machine just wrote, must not start (RISA-1782): the claims read once more, its
 * account is over its budget across the fleet and OURS is among the newest over it (scheduling's
 * overBudget). Null: it fits, the account has no budget, or the fleet's door lacks the parts. The claims are
 * read only when some budget exists. Throws what the reads throw.
 */
export function overFleetBudget(
  fleet: Pick<FleetDigest, "budgetsNow" | "claimsNow" | "overBudget">,
  store: NonNullable<ReturnType<FleetDigest["targetOf"]>>["store"],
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
  store: NonNullable<ReturnType<FleetDigest["targetOf"]>>["store"],
  account: string | null,
  env: NodeJS.ProcessEnv,
): number | null {
  if (!account || !fleet.budgetsNow) return null;
  return fleet.budgetsNow({ store, env })?.budgets.find((b) => b.account === account)?.lanes ?? null;
}

/** The checks on MAIN's checkout before a start is placed: clean and on TRUNK, then fast-forwarded to origin's. */
function checkoutChecks(main: string, trunk: string) {
  const git = (args: string[]) => run("git", ["-C", main, ...args], { timeout: 30_000 });
  const lastLine = (r: { out: string; err: string; code: number | null }) =>
    (r.err || r.out).split("\n").pop() || `exit ${r.code ?? "timeout"}`;
  return {
    onTrunk() {
      const dirty = git(["status", "--porcelain", "--untracked-files=no"]);
      if (!dirty.ok) return { ok: false, why: `git status ${lastLine(dirty)}` };
      if (dirty.out.trim()) return { ok: false, why: "the main checkout has uncommitted changes" };
      const on = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
      const branch = on.ok ? on.out.trim() : "";
      if (branch === trunk) return ok;
      const at = branch ? `on ${branch}` : "no branch";
      return { ok: false, why: `the main checkout isn't on ${trunk} (${at})` };
    },
    fastForward() {
      const ff = git(["merge", "--ff-only", "--quiet", `origin/${trunk}`]);
      return ff.ok ? ok : { ok: false, why: lastLine(ff) };
    },
  };
}

/**
 * The tick's placement (scheduling's placeTick) on a machine away from the project's home:
 * the store's queue (last fetched copy) and this machine's facts on it (hereOf; this project's
 * plan by publishedPlan, its dispatcher this one, ROOM whether an account here has room), the claim through claimIn on ACCOUNT's
 * account, the trunk checks on the main checkout (clean, on the trunk branch), the trunk
 * fast-forwarded to origin's (`git merge --ff-only`), readinessOf without a fetch, START
 * making the topic the tick's start, and dropIn on a failure after the claim (the first: its account over
 * its budget across the fleet, overFleetBudget). Its lines go
 * to OUT; the topic placed, else null. A dry run claims, fast-forwards and drops nothing: it
 * prints `fleet: would place …` and starts nothing.
 */
export function placeStep(
  p: ReturnType<typeof pathsOf>,
  {
    fleet,
    target,
    machine,
    gate,
    env,
    now,
    dryRun,
    account,
    room,
    start,
    out,
  }: {
    fleet: Required<FleetDigest>;
    target: NonNullable<ReturnType<FleetDigest["targetOf"]>>;
    machine: string;
    gate: { busy?: boolean } | null;
    env: NodeJS.ProcessEnv;
    now: number;
    dryRun: boolean;
    account: (topic: string) => string | null;
    room?: (topic: string) => { ok: boolean; why: string | null };
    start: (topic: string, why: string) => void;
    out: (l: string) => void;
  },
): string | null {
  const { project, store } = target;
  const m = loadMachineConfig({ env });
  const { queue, records } = fleet.queueNow({ store, env, now });
  const here = fleet.hereOf({
    store,
    records,
    machine,
    config: m,
    env,
    now,
    gate,
    self: { project, published: (topic) => publishedPlan(p.main, topic, env) !== null },
    dispatcherOf: dispatcherHere,
    ...(room ? { account: room } : {}),
  });
  const trunk = branchKinds(loadConfig({ env }).config).trunk;
  const trip = { project, queue, here, now };
  if (dryRun) {
    const r = fleet.placeTick({
      ...trip,
      claim: () => ({ ok: true, holder: machine }),
      onTrunk: () => ok,
      fastForward: () => ok,
      ready: () => ok,
      start: () => ok,
      drop: () => {},
    });
    if (r.placed)
      out(
        `fleet: would place ${project}/${r.placed} here (claim it, fast-forward ${trunk} to origin's, check its readiness, start it)`,
      );
    return null;
  }
  let written: Claims["claims"][number] | null = null;
  const r = fleet.placeTick({
    ...trip,
    claim: (e, { at }) => {
      const on = account(e.topic);
      const budget = budgetLanes(fleet, store, on, env);
      const got = fleet.claimIn(store, { project, topic: e.topic, machine, account: on, at, budget });
      written = got.holder?.machine === machine ? got.holder : null;
      const mine = got.holder?.machine === machine;
      return { ok: mine, holder: got.holder?.machine ?? null, ...(got.over ? { over: got.over } : {}) };
    },
    budget: () => {
      const over = written ? overFleetBudget(fleet, store, written, env) : null;
      return over ? { ok: false, why: over } : ok;
    },
    ...checkoutChecks(p.main, trunk),
    ready: () => {
      const r = fleet.readinessOf({ main: p.main, env, fetch: false, machine: m });
      return r.ready ? ok : { ok: false, why: r.why.join("; ") };
    },
    start: (e) => {
      start(e.topic, `placed here from the fleet queue (offered by ${project}'s home)`);
      return ok;
    },
    drop: (e) => void fleet.dropIn(store, { project, topic: e.topic, by: machine }),
  });
  for (const l of r.lines) out(l);
  return r.placed;
}
