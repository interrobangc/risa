// This machine's lanes as two steps of the tick (RISA-5075), at the project's home or not: the account each
// runs on, and the claims they hold. Scheduling answers both; here its answer is written down.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { branchKinds, loadConfig } from "../config/config.ts";
import { emptyLanes, laneAccounts, lanesNow, stillStarting } from "../scheduling/door.ts";
import type { Claims, PickFacts } from "../scheduling/door.ts";
import { readRecord, writeRecord } from "../sessions/door.ts";
import type { AccountsNow } from "./drain-reading.ts";
import { behindHere, markBehind, underAccounts } from "./lane-places.ts";
import { inHand } from "./lane-empty.ts";
import type { FleetDigest } from "./project-load.ts";
import type { Target } from "./step-claims.ts";
import { budgetLanes } from "./step-place.ts";
import type { Mode, Say, Step, StepFacts } from "./step.ts";

type Facts = Pick<StepFacts, "p" | "g" | "env"> & { mode: Pick<Mode, "dryRun"> };
/** The project on its store with the claims read there, this machine's name, and the pick's facts. */
type Claimed = { target: Target; claims: Claims; machine: string; read: PickFacts };

/**
 * The account TOPIC's lane runs on by its record, or for one that names none the launch's own (BACKON) where its claim
 * is on none either (UNNAMED), as a parked topic's is that is a lane again; null: neither.
 */
function accountOn(p: Facts["p"], topic: string, unnamed: boolean, backOn?: (topic: string) => string) {
  const record = readRecord(p.sessions, `prd-${topic}`);
  const on: unknown = record?.account;
  if (typeof on === "string" && on) return on;
  return record && unnamed ? (backOn?.(topic) ?? null) : null;
}

/** This machine's claims that aren't on the account their lane runs on now, each with that account. */
function claimsBehind(
  p: Facts["p"],
  { target: { project }, claims, machine, read }: Claimed,
  backOn?: (topic: string) => string,
) {
  const { parked, unsure } = lanesNow(read);
  return claims.claims.flatMap(({ topic, account: was, ...c }) => {
    if (c.project !== project || c.machine !== machine || c.state !== "running") return [];
    if (parked.has(topic) || unsure.has(topic)) return [];
    const account = accountOn(p, topic, !was, backOn);
    return account && account !== was ? [{ topic, account }] : [];
  });
}

/**
 * The accounts of this project's lanes here that no claim is known for, of claims that are the cache's alone
 * (`ownOnly`): the hub may count each on another account, or not at all (RISA-6261).
 */
function accountsUntold(
  p: Facts["p"],
  { target: { project }, claims, machine, read }: Claimed,
  backOn?: (topic: string) => string,
): string[] {
  const own = claims.claims.filter((c) => c.project === project && c.machine === machine);
  const told = new Set(own.filter((c) => c.state === "running").map((c) => c.topic));
  const { parked, unsure } = lanesNow(read);
  const kinds = branchKinds();
  return (read.worktrees ?? []).flatMap(({ branch }) => {
    const topic = kinds.nameOf(branch, "prd");
    if (!topic || told.has(topic) || parked.has(topic) || unsure.has(topic)) return [];
    return accountOn(p, topic, true, backOn) ?? [];
  });
}

/**
 * CHANGES less those whose account has no room left on the hub: a lane's claim goes to its new account first, held to
 * the account's budget in the write itself, so two machines can't both move one into the last place (RISA-5357). One
 * refused stays where it is, said. With no answer, or no claim of its own, a lane moves as it did: what it leaves may
 * have run dry. SEATED: the topics whose claims have gone. SILENT: the accounts moved to with no answer.
 */
function withRoom<C extends { name: string; account: string }>(
  changes: C[],
  { fleet, env, now }: { fleet: FleetDigest; env: NodeJS.ProcessEnv; now: number },
  { target: { project, store }, claims, machine, read }: Claimed,
  say: Say,
): { kept: C[]; seated: Set<string>; silent: string[] } {
  const seated = new Set<string>();
  const silent: string[] = [];
  const { parked, unsure } = lanesNow(read);
  const ours = claims.claims.filter(
    (c) => c.project === project && c.machine === machine && c.state === "running",
  );
  const kept = changes.filter(({ name, account }) => {
    const topic = name.replace(/^prd-/, "");
    // A parked lane's claim is on no account, and one nobody can tell of keeps its own.
    if (!ours.some((c) => c.topic === topic) || parked.has(topic) || unsure.has(topic)) return true;
    try {
      const budget = budgetLanes(fleet, store, account, env);
      if (budget === null) return true;
      const at = new Date(now).toISOString();
      const got = fleet.renewIn!(store, { project, topic, machine, at, account, budget });
      if (got.over) {
        say(`lanes: ${name} stays where it is: ${account} is at its budget across the fleet`);
        return false;
      }
      if (got.written) seated.add(topic);
      if (got.written === false) silent.push(account);
    } catch (e) {
      say(`lanes: whether ${account} has room for ${name} can't be asked: ${(e as Error).message}`);
      silent.push(account);
    }
    return true;
  });
  return { kept, seated, silent };
}

/**
 * This machine's claims put on the accounts their lanes run on: a lane moved a moment ago, or back by hand, counts there
 * before any start or return asks for a place (RISA-6165). A parked topic's counts on none. The lanes' step does the
 * same later, and says it; here only a failure is said. Returns the accounts a lane runs on whose claim couldn't follow:
 * the hub counts one lane too few there.
 */
function claimsFollow(
  now: number,
  renewIn: NonNullable<FleetDigest["renewIn"]>,
  behind: ReturnType<typeof claimsBehind>,
  { target: { project, store }, machine }: Claimed,
  say: Say,
): string[] {
  const short = new Set<string>();
  for (const { topic, account } of behind)
    try {
      const at = new Date(now).toISOString();
      const got = renewIn(store, { project, topic, machine, at, account });
      if (got.written === false) throw new Error("the hub gave no answer");
    } catch (e) {
      say(`fleet: ${project}/${topic}'s claim isn't on ${account} yet (${(e as Error).message})`);
      short.add(account);
    }
  return [...short];
}

/**
 * A lane whose own account runs dry, stalls or is logged out moves: each change is written to its record, and
 * the context hook tells the session to hand off. Its claim goes with it, in one go under the machine's lock on the
 * accounts' lanes, where the move is decided again: another project may have claimed the place meanwhile; and the hub
 * is asked for a place on an account with a budget before the record is written (withRoom). CLAIMED null: a project
 * with no claims. BACKON: the account a lane whose record names none runs on. Its result: the accounts that have a
 * lane its claim doesn't show yet (claimsFollow), or may have (accountsUntold), where no start takes a place
 * (RISA-6204); the machine's other projects are told of them too (markBehind).
 */
export const laneAccountsStep: Step<
  {
    fleet: FleetDigest | null;
    acct: AccountsNow;
    claimed?: Claimed | null;
    backOn?: (topic: string) => string;
  },
  string[],
  Facts
> = {
  name: "lane account",
  runs: () => true,
  fails: "said",
  step({ p, g, env, mode }, { fleet, acct, claimed, backOn }, say) {
    const decide = () => laneAccounts(p, { fleet, env, now: g.facts.now, acct });
    const act = ({ changes, unlocked, lines }: ReturnType<typeof decide>, kept = changes) => {
      // Before the moves: one of these lanes may move too.
      for (const name of unlocked) writeRecord(p.sessions, name, { accountLock: undefined });
      for (const { name, account, accountAt, accountLock } of kept)
        writeRecord(p.sessions, name, { account, accountAt, accountLock });
      // A line for each change, in order (laneAccounts); one that is no change's stands.
      lines.filter((_, i) => !changes[i] || kept.includes(changes[i])).forEach(say);
      return [];
    };
    const first = decide();
    if (mode.dryRun) {
      first.lines.forEach((l) => say(`would move ${l}`));
      return [];
    }
    const renewIn = fleet?.renewIn;
    if (!claimed || !renewIn) return act(first);
    const { now } = g.facts;
    // One marked stays so until the claims are read from the hub: the cache alone may never show it was behind.
    const untold = () =>
      claimed.claims.ownOnly ? [...accountsUntold(p, claimed, backOn), ...behindHere(env, p.sessions)] : [];
    if (!first.changes.length && !claimsBehind(p, claimed, backOn).length && !untold().length) {
      markBehind(env, p.sessions, []);
      return act(first);
    }
    return underAccounts(env, () => {
      const plan = first.changes.length ? decide() : first;
      const { kept, seated, silent } = withRoom(plan.changes, { fleet, env, now }, claimed, say);
      // Before the records say so: cut off here, the other projects still know.
      if (kept.length)
        markBehind(env, p.sessions, [...new Set([...kept.map((c) => c.account), ...untold()])]);
      act(plan, kept);
      const behind = claimsBehind(p, claimed, backOn).filter(({ topic }) => !seated.has(topic));
      // The cache's own claim may be older than the hub's, and say the new account by chance.
      const unsure = claimed.claims.ownOnly ? silent : [];
      const short = [
        ...new Set([...claimsFollow(now, renewIn, behind, claimed, say), ...untold(), ...unsure]),
      ];
      markBehind(env, p.sessions, short);
      return short;
    });
  },
};

/**
 * Whether TOPIC's prd/ branch is merged into origin's trunk (the last fetched copy): a
 * branch still there (origin's, else the local one) by ancestry; a gone one (the land's
 * --delete-branch, rm's merged-branch removal) when DONE (its row reads done) or a trunk
 * commit names it. Never throws.
 */
function branchMerged(
  main: string,
  topic: string,
  { config, done }: { config: Record<string, any>; done: boolean },
) {
  const kinds = branchKinds(config);
  const trunk = `refs/remotes/origin/${kinds.trunk}`;
  const branch = kinds.branch("prd", topic);
  const git = (args: string[]) => {
    try {
      return execFileSync("git", ["-C", main, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 10_000,
      }).trim();
    } catch (e) {
      // fallback: exit 1 is git's no (no such ref, not an ancestor)
      if ((e as { status?: unknown }).status !== 1)
        console.error(`lanes: git ${args.join(" ")} failed: ${(e as Error).message}`);
      return null;
    }
  };
  for (const ref of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`])
    if (git(["rev-parse", "--verify", "--quiet", ref]) !== null)
      return git(["merge-base", "--is-ancestor", ref, trunk]) !== null;
  if (done) return true;
  return Boolean(git(["log", trunk, "-1", "--format=%H", "--fixed-strings", `--grep=${branch}`]));
}

/**
 * TARGET: the project on its store. LEAD: this machine leads it (or no lease is in use). CLAIMED: the topic this
 * tick starts or plans. ACCOUNT:
 * what a topic claimed again runs on. BACKON: the account a lane whose record names none runs on.
 */
type Earlier = {
  fleet: FleetDigest | null;
  target: NonNullable<ReturnType<FleetDigest["targetOf"]>>;
  claims: Claims;
  machine: string;
  lead: boolean;
  rows: { topic: string; state: string }[];
  /** The pick's facts: which lanes are parked is judged on them. */
  read: PickFacts;
  claimed: string | null;
  worktrees?: { name: string; branch: string; dir: string }[];
  account?: (topic: string) => string | null;
  backOn?: (topic: string) => string;
  /** What is in hand in an empty lane's folder; a test's stand-in. */
  handsIn?: typeof inHand;
};

/**
 * The topics of emptyLanes whose folder here holds nothing either, which need no claim of this machine's (RISA-6336).
 * One that can't be read is said, and keeps its claim; so does one just started, or started by hand and its session
 * not opened yet (RISA-6299).
 */
function laneless(
  facts: Parameters<typeof inHand>[1],
  { read, claimed, claims, target, machine, handsIn = inHand }: Earlier,
  say: Say,
) {
  const { now } = facts.g.facts;
  const starting = (topic: string) =>
    claims.claims.some(
      (c) =>
        c.project === target.project &&
        c.topic === topic &&
        c.machine === machine &&
        stillStarting(c, { opened: !!read.sessions?.some((s) => s.name === `prd-${topic}`), now }),
    );
  return [...emptyLanes(read)].filter((topic) => {
    if (topic === claimed || starting(topic)) return false;
    try {
      return handsIn(topic, facts) === null;
    } catch (e) {
      say(
        `fleet: ${topic}'s claim is kept: whether its lane is empty can't be told (${(e as Error).message})`,
      );
      return false;
    }
  });
}

/**
 * This machine's claims on the project's topics (scheduling's laneStep), a lane live while its worktree is here
 * or its plan worktree is (a planner's claim), or it is CLAIMED, this tick's start; on the LEAD, a landed claim
 * goes once its row reads done. The re-claim
 * (fleet-state-2-3): a topic this machine runs (runningHere over WORKTREES, the tick's list) with no claim row
 * for the project is claimed again as a start claims. No write on a dry run. A lane's claim follows its record's account (RISA-1782): one the lane accounts' step moved this
 * tick is renewed onto the new account now, due or not. A parked topic's names no account (RISA-5570).
 * An empty standing lane has no claim: it is dropped, and not claimed again (RISA-6336).
 */
export const laneClaimsStep: Step<Earlier, void, Facts> = {
  name: "fleet: the lane step",
  runs: () => true,
  fails: "said",
  step({ p, g, env, mode: { dryRun } }, earlier, say) {
    const {
      fleet,
      target,
      claims,
      machine,
      lead,
      rows,
      claimed,
      worktrees = [],
      account,
      backOn,
      read,
    } = earlier;
    if (!fleet?.laneStep || !fleet.renewIn || !fleet.landIn || !fleet.dropIn) return;
    const { renewIn, landIn, dropIn, claimIn, runningHere } = fleet;
    const now = g.facts.now;
    const { project } = target;
    const config = loadConfig({ env }).config;
    const kinds = branchKinds(config);
    const done = rows.filter((r) => r.state === "done").map((r) => r.topic);
    const lanes = claims.claims
      .filter((c) => c.project === project && c.machine === machine)
      .map((c) => c.topic)
      .filter((t) => t === claimed || existsSync(join(p.loops, t)) || existsSync(join(p.loops, `plan-${t}`)));
    const at = new Date(now).toISOString();
    const given = laneless({ p, g, env }, earlier, say);
    const held = new Set(claims.claims.filter((c) => c.project === project).map((c) => c.topic));
    const unclaimed =
      claimIn && runningHere
        ? runningHere({
            worktrees,
            rows,
            prdBranch: (t) => kinds.branch("prd", t),
            planBranch: (t) => kinds.branch("plan", t),
          }).filter((t) => !held.has(t) && t !== claimed && !given.includes(t))
        : [];
    const { parked: atRest, unsure } = lanesNow(read);
    const parked = [...atRest].filter((t) => t !== claimed);
    const unnamed = new Set(
      claims.claims.filter((c) => c.project === project && !c.account).map((c) => c.topic),
    );
    /**
     * The account TOPIC's lane runs on by its record; null: it can't be read (said), or none is written. A claim that
     * names none either, as one parked does, gets the launch's own once it is a lane again, but for this tick's
     * CLAIMED: its account went out with the claim. One nobody can tell of keeps the claim as it is: back in its
     * account's budget it goes by a claim alone.
     */
    const accountOf = (topic: string) => {
      if (topic === claimed || unsure.has(topic)) return null;
      try {
        return accountOn(p, topic, unnamed.has(topic), backOn);
      } catch (e) {
        say(`fleet: prd-${topic}'s record unread: ${(e as Error).message}`);
        return null;
      }
    };
    /**
     * What TOPIC's claim is for now, by which the other machines count their lanes (RISA-5449): a planner's only where
     * its plan worktree is all there is. Undefined for this tick's CLAIMED, whose claim went out with it, and for one
     * nobody can tell of.
     */
    const kindOf = (topic: string) => {
      if (topic === claimed || unsure.has(topic)) return undefined;
      if (atRest.has(topic)) return "rest";
      const planned = existsSync(join(p.loops, `plan-${topic}`)) && !existsSync(join(p.loops, topic));
      return planned ? "plan" : "lane";
    };
    const { lines } = fleet.laneStep({
      project,
      machine,
      lanes,
      claims,
      accountOf,
      kindOf,
      down: parked,
      renew: (c, on, kind) =>
        dryRun ||
        renewIn(target.store, {
          project,
          topic: c.topic,
          machine,
          at,
          ...(on === undefined ? {} : { account: on }),
          ...(kind ? { kind } : {}),
        }),
      land: (c) => dryRun || landIn(target.store, { project, topic: c.topic, machine, at }),
      drop: (c) => dryRun || dropIn(target.store, { project, topic: c.topic, by: machine }),
      given,
      // Its own claim alone: another machine may have taken the topic since.
      give: (c) => dryRun || dropIn(target.store, { project, topic: c.topic, machine, by: machine }),
      merged: (t) => branchMerged(p.main, t, { config, done: done.includes(t) }),
      done: lead ? done : [],
      now,
      unclaimed,
      claim: (topic) =>
        dryRun ||
        (claimIn as NonNullable<typeof claimIn>)(target.store, {
          project,
          topic,
          machine,
          account: parked.includes(topic) || unsure.has(topic) ? null : (account?.(topic) ?? null),
          at,
          kind: kindOf(topic),
        }),
    });
    lines.map((l) => (dryRun ? l.replace(/^fleet: /, "fleet: would have ") : l)).forEach(say);
  },
};
