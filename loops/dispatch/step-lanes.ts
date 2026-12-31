// This machine's lanes as two steps of the tick (RISA-5075), at the project's home or not: the account each
// runs on, and the claims they hold. Scheduling answers both; here its answer is written down.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { branchKinds, loadConfig } from "../config/config.ts";
import { laneAccounts, lanesNow } from "../scheduling/door.ts";
import type { Claims, PickFacts } from "../scheduling/door.ts";
import { readRecord, writeRecord } from "../sessions/door.ts";
import type { AccountsNow } from "./drain-reading.ts";
import type { FleetDigest } from "./project-load.ts";
import type { Target } from "./step-claims.ts";
import type { Mode, Say, Step, StepFacts } from "./step.ts";

type Facts = Pick<StepFacts, "p" | "g" | "env"> & { mode: Pick<Mode, "dryRun"> };
/** The project on its store with the claims read there, this machine's name, and the pick's facts. */
type Claimed = { target: Target; claims: Claims; machine: string; read: PickFacts };

/**
 * This machine's claims put on the accounts its lanes' records name: a lane moved a moment ago counts on its new
 * account before any start or return asks for a place there (RISA-6165). A parked topic's counts on none. The lanes'
 * step does the same later, and says it; here only a failure is said.
 */
function claimsFollow(
  { p, g }: Pick<Facts, "p" | "g">,
  fleet: Pick<FleetDigest, "renewIn"> | null,
  { target, claims, machine, read }: Claimed,
  say: Say,
) {
  if (!fleet?.renewIn || claims.ownOnly) return;
  const { project, store } = target;
  const { parked } = lanesNow(read);
  for (const { topic, account: was, ...c } of claims.claims) {
    if (c.project !== project || c.machine !== machine || c.state !== "running") continue;
    if (!was || parked.has(topic)) continue;
    const account: unknown = readRecord(p.sessions, `prd-${topic}`)?.account;
    if (typeof account !== "string" || !account || account === was) continue;
    try {
      const at = new Date(g.facts.now).toISOString();
      const got = fleet.renewIn(store, { project, topic, machine, at, account });
      if (got.written === false) throw new Error("the hub gave no answer");
    } catch (e) {
      say(`fleet: ${project}/${topic}'s claim isn't on ${account} yet (${(e as Error).message})`);
    }
  }
}

/**
 * A lane whose own account runs dry, stalls or is logged out moves: each change is written to its record, and
 * the context hook tells the session to hand off. Its claim goes with it. CLAIMED null: no claims were read.
 */
export const laneAccountsStep: Step<
  { fleet: FleetDigest | null; acct: AccountsNow; claimed?: Claimed | null },
  void,
  Facts
> = {
  name: "lane account",
  runs: () => true,
  fails: "said",
  step({ p, g, env, mode }, { fleet, acct, claimed }, say) {
    const { changes, unlocked, lines } = laneAccounts(p, { fleet, env, now: g.facts.now, acct });
    if (mode.dryRun) return lines.forEach((l) => say(`would move ${l}`));
    // Before the moves: one of these lanes may move too.
    for (const name of unlocked) writeRecord(p.sessions, name, { accountLock: undefined });
    for (const { name, account, accountAt, accountLock } of changes)
      writeRecord(p.sessions, name, { account, accountAt, accountLock });
    lines.forEach(say);
    if (claimed) claimsFollow({ p, g }, fleet, claimed, say);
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
};

/**
 * This machine's claims on the project's topics (scheduling's laneStep), a lane live while its worktree is here
 * or its plan worktree is (a planner's claim), or it is CLAIMED, this tick's start; on the LEAD, a landed claim
 * goes once its row reads done. The re-claim
 * (fleet-state-2-3): a topic this machine runs (runningHere over WORKTREES, the tick's list) with no claim row
 * for the project is claimed again as a start claims. No write on a dry run. A lane's claim follows its record's account (RISA-1782): one the lane accounts' step moved this
 * tick is renewed onto the new account now, due or not. A parked topic's names no account (RISA-5570).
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
    const held = new Set(claims.claims.filter((c) => c.project === project).map((c) => c.topic));
    const unclaimed =
      claimIn && runningHere
        ? runningHere({
            worktrees,
            rows,
            prdBranch: (t) => kinds.branch("prd", t),
            planBranch: (t) => kinds.branch("plan", t),
          }).filter((t) => !held.has(t) && t !== claimed)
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
        const record = readRecord(p.sessions, `prd-${topic}`);
        const on: unknown = record?.account;
        if (typeof on === "string" && on) return on;
        return record && unnamed.has(topic) ? (backOn?.(topic) ?? null) : null;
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
      down: parked,
      renew: (c, on) =>
        dryRun ||
        renewIn(target.store, {
          project,
          topic: c.topic,
          machine,
          at,
          ...(on === undefined ? {} : { account: on }),
        }),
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
          account: parked.includes(topic) || unsure.has(topic) ? null : (account?.(topic) ?? null),
          at,
        }),
    });
    lines.map((l) => (dryRun ? l.replace(/^fleet: /, "fleet: would have ") : l)).forEach(say);
  },
};
