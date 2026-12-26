// This machine's lanes as two steps of the tick (RISA-5075), at the project's home or not: the account each
// runs on, and the claims they hold. Scheduling answers both; here its answer is written down.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { branchKinds, loadConfig } from "../config/config.ts";
import { fleetLocks, laneAccounts } from "../scheduling/door.ts";
import type { Claims } from "../scheduling/door.ts";
import { readRecord, writeRecord } from "../sessions/door.ts";
import type { AccountsNow } from "./drain-reading.ts";
import type { FleetDigest } from "./project-load.ts";
import type { Mode, Step, StepFacts } from "./step.ts";

type Facts = Pick<StepFacts, "p" | "g" | "env"> & { mode: Pick<Mode, "dryRun"> };

/**
 * A lane whose own account runs dry, stalls or is logged out moves: each change is written to its record, and
 * the context hook tells the session to hand off. What the fleet's lock says is written to each record for that
 * hook, which may not ask the hub.
 */
export const laneAccountsStep: Step<{ fleet: FleetDigest | null; acct: AccountsNow }, void, Facts> = {
  name: "lane account",
  runs: () => true,
  fails: "said",
  step({ p, g, env, mode }, { fleet, acct }, say) {
    const facts = { fleet, env, now: g.facts.now, acct };
    const { changes, unlocked, lines } = laneAccounts(p, facts);
    if (mode.dryRun) return lines.forEach((l) => say(`would move ${l}`));
    // Before the moves: one of these lanes may move too.
    for (const name of unlocked) writeRecord(p.sessions, name, { accountLock: undefined });
    for (const { name, fleetLock, pid } of fleetLocks(p, facts))
      writeRecord(p.sessions, name, { fleetLock }, { ifPid: pid });
    for (const { name, account, accountAt, accountLock } of changes)
      writeRecord(p.sessions, name, { account, accountAt, accountLock });
    lines.forEach(say);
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
 * what a topic claimed again runs on.
 */
type Earlier = {
  fleet: FleetDigest | null;
  target: NonNullable<ReturnType<FleetDigest["targetOf"]>>;
  claims: Claims;
  machine: string;
  lead: boolean;
  rows: { topic: string; state: string }[];
  claimed: string | null;
  worktrees?: { name: string; branch: string; dir: string }[];
  account?: (topic: string) => string | null;
};

/**
 * This machine's claims on the project's topics (scheduling's laneStep), a lane live while its worktree is here
 * or its plan worktree is (a planner's claim), or it is CLAIMED, this tick's start; on the LEAD, a landed claim
 * goes once its row reads done. With `claims` on the
 * hub (the re-claim, fleet-state-2-3), a topic this machine runs (runningHere over WORKTREES, the tick's list)
 * with no claim row for the project is claimed again as a start claims; in git mode none is. No store write on
 * a dry run. A lane's claim follows its record's account (RISA-1782): one the lane accounts' step moved this
 * tick is renewed onto the new account now, due or not.
 */
export const laneClaimsStep: Step<Earlier, void, Facts> = {
  name: "fleet: the lane step",
  runs: () => true,
  fails: "said",
  step({ p, g, env, mode: { dryRun } }, earlier, say) {
    const { fleet, target, claims, machine, lead, rows, claimed, worktrees = [], account } = earlier;
    if (!fleet?.laneStep || !fleet.renewIn || !fleet.landIn || !fleet.dropIn) return;
    const { renewIn, landIn, dropIn, claimIn, runningHere, liveBackend } = fleet;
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
    const onHub = Boolean(claimIn && runningHere && liveBackend?.(target.store, "claims") === "hub");
    const held = new Set(claims.claims.filter((c) => c.project === project).map((c) => c.topic));
    const unclaimed =
      onHub && runningHere
        ? runningHere({
            worktrees,
            rows,
            prdBranch: (t) => kinds.branch("prd", t),
            planBranch: (t) => kinds.branch("plan", t),
          }).filter((t) => !held.has(t))
        : [];
    /** The account TOPIC's lane runs on by its record; null: none written, or it can't be read (said). */
    const accountOf = (topic: string) => {
      try {
        const on: unknown = readRecord(p.sessions, `prd-${topic}`)?.account;
        return typeof on === "string" && on ? on : null;
      } catch (e) {
        say(`fleet: prd-${topic}'s record unread: ${(e as Error).message}`);
        return null;
      }
    };
    const { lines } = fleet.laneStep({
      project,
      machine,
      lanes,
      claims,
      accountOf,
      renew: (c, on) =>
        dryRun ||
        renewIn(target.store, { project, topic: c.topic, machine, at, ...(on ? { account: on } : {}) }),
      land: (c) => dryRun || landIn(target.store, { project, topic: c.topic, machine, at }),
      drop: (c) => dryRun || dropIn(target.store, { project, topic: c.topic, by: machine }),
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
          account: account?.(topic) ?? null,
          at,
        }),
    });
    lines.map((l) => (dryRun ? l.replace(/^fleet: /, "fleet: would have ") : l)).forEach(say);
  },
};
