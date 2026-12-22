// The dispatcher's lanes (moved from loops/dispatch.mjs): the digest, the unblock pass, the
// accounts a start and a lane open on, the machine step, placement and the lane step.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { drainSettings, planOf } from "./drain-core.ts";
import { accountModeOf, accountsOf, laneCapOf, loadMachineConfig, tagsOf } from "../config/machine.ts";
import { CONFIG_DIR_VAR, accountKey } from "../config/host.ts";
import { runningRelease } from "../landing/pin.ts";
import { readRecords, recordLive, writeRecord } from "../sessions/sessions.ts";
import { isCodexAccount, mergeReadings, readReadings, readUsage, staleMsOf } from "../cost/usage.ts";
import { backlogIds, branchKinds, loadConfig } from "../config/config.ts";
import { HERE, OWN_ROOT, unblockDue } from "./base.ts";
import { updateState } from "./state.ts";
import { run } from "./run.ts";
import { readBacklogOf } from "./facts.ts";
import { accountsNow, requireHere } from "./drain.ts";
import type { pathsOf } from "./state.ts";
import type { FleetDigest } from "./run.ts";
import type { gather } from "./facts.ts";
import type { AccountsNow } from "./drain.ts";
import type { Pick as DispatchPick } from "./dispatch-pick.ts";
import type { Claims, Offer } from "../fleet/fleet-claims.ts";
import type { MachineAccount } from "../config/machine.ts";
import type * as AccountModule from "../config/account.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

// ---- the digest ------------------------------------------------------------------

/**
 * The name of the account new sessions open on (the machine config's account whose key is
 * KEY), else `default`.
 */
export function accountNameOf(key: string | null, env: NodeJS.ProcessEnv) {
  if (key === null) return "default";
  try {
    return accountsOf(loadMachineConfig({ env })).find((x) => accountKey(x.dir, env) === key)?.name ?? key;
  } catch (e) {
    console.error(`lanes: the machine config failed to load: ${(e as Error).message}`);
    return key;
  }
}

/**
 * The release a project runs: its config's risaVersion, else, for a `tool.self` repo,
 * its checkout's package version; null: neither.
 */
function releaseOf(main: string, config: Record<string, any>) {
  if (config.risaVersion) return String(config.risaVersion);
  if (!config.tool?.self) return null;
  try {
    return JSON.parse(readFileSync(join(main, "package.json"), "utf8")).version ?? null;
  } catch (e) {
    console.error(`lanes: ${join(main, "package.json")} unreadable: ${(e as Error).message}`);
    return null;
  }
}

/** The project's id prefix with no dash (`SAMPLE`), or null when its config names none. */
const idPrefixOf = (config: Record<string, any>) => {
  try {
    return backlogIds(config).prefix.replace(/-$/, "");
  } catch {
    // fallback: the config names no prefix (its own check says so), so the digest carries none
    return null;
  }
};

/**
 * The tick's digest step: the project's store and name, and a build that gathers the
 * account, the release, the usage reading, the open items and the charter, only when
 * the step calls it. Writes the step's state (not on a dry run); returns its lines.
 * toolRoot: the dispatcher's own folder, whose release is the digest's `running`
 * caps: the caps the pick used (a project rank's lanes and the account budget lower them), so
 * the digest's cap is the effective one, not the dispatcher's stored one (RISA-2040)
 */
export function fleetStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  {
    fleet,
    env,
    now,
    dryRun,
    machine,
    choice,
    account,
    offer = null,
    toolRoot = OWN_ROOT,
    caps,
  }: {
    fleet: FleetDigest;
    env: NodeJS.ProcessEnv;
    now: number;
    dryRun: boolean;
    machine: string;
    choice: DispatchPick;
    account: string | null;
    offer?: Offer | null;
    toolRoot?: string;
    caps?: typeof g.facts.caps;
  },
) {
  const config = loadConfig({ env }).config;
  const target = fleet.targetOf(config, env);
  if (!target) return [];
  const build = () => {
    // The gather's one backlog read has the digest's items when it knew the step would build
    // (RISA-3734); read here only when it didn't (the home just taken by this machine).
    const read = g.closed ? g : readBacklogOf(p.main, { digest: true });
    const items = read.items ?? [];
    return fleet.digestOf({
      project: target.project,
      machine,
      account: accountNameOf(account, env),
      release: releaseOf(p.main, config),
      // The release the dispatcher itself runs (null from a checkout): `release` is only the
      // checkout's version for a project with no pin (fleet-backlog's move reads this).
      running: runningRelease(toolRoot, env.HOME || homedir()),
      now,
      facts: { ...g.facts, caps: caps ?? g.facts.caps },
      choice,
      usage: p.usage ? readUsage(p.usage, { now, env, account }) : null,
      items,
      // The closed ids too (RISA-1763): the highest id may be an archived one.
      all: [...items, ...(read.closed ?? []).map((id) => ({ id }))],
      charter: fleet.charterOf(p.main, config),
      offer,
      prefix: idPrefixOf(config),
    });
  };
  const r = fleet.digestStep({
    store: target.store,
    project: target.project,
    state: g.state.fleet,
    build,
    now,
    dryRun,
    // Before the digests cutover, the row goes on the hub too, for the console (RISA-2933).
    env,
    mirror: true,
  });
  if (!dryRun && r.state !== g.state.fleet) updateState(p.state, (s) => void (s.fleet = r.state));
  return r.lines;
}

/**
 * The unblock pass (RISA-1268): `backlog unblock --tell --json` from the main checkout,
 * at most once every UNBLOCK_EVERY_MS (`lastUnblock` in the state, stamped on a try, a
 * failed one too); a dry run passes `--dry-run` and stamps nothing. Its lines: each item
 * flipped (or that would be), its warning, its tell; a failure is one line.
 */
export function unblockStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  { dryRun, env, now }: { dryRun: boolean; env: NodeJS.ProcessEnv; now: number },
): string[] {
  if (!unblockDue(g.state, now)) return [];
  if (!dryRun) updateState(p.state, (s) => void (s.lastUnblock = now));
  const r = run(
    "node",
    [
      ...TS_HOOK_ARGS,
      join(HERE, "commands/backlog-front.ts"),
      "unblock",
      "--tell",
      "--json",
      ...(dryRun ? ["--dry-run"] : []),
    ],
    { cwd: p.main, env },
  );
  const last = (t: string) => t.split("\n").filter(Boolean).pop() ?? "";
  if (!r.ok) return [`unblock: failed (exit ${r.code ?? "timeout"}): ${last(r.err || r.out)}`];
  let res: {
    items?: { id: string; flip?: boolean; flipped?: boolean; note?: string | null }[];
    warning?: string | null;
    told?: string | null;
  };
  try {
    res = JSON.parse(r.out);
  } catch {
    return [`unblock: failed: its output isn't JSON: ${last(r.out)}`];
  }
  const verb = dryRun ? "would unblock" : "unblocked";
  return [
    ...(res.items ?? [])
      .filter((i) => (dryRun ? i.note : i.flipped))
      .map((i) => `unblock: ${i.id} ${verb}: ${String(i.note ?? "").replace(/^unblocked: /, "")}`),
    ...(res.warning ? [`unblock: ${res.warning}`] : []),
    ...(res.told ? [`unblock: ${res.told}`] : []),
  ];
}

/**
 * The account facts placement reads (RISA-1194): the machine config's accounts, each one's
 * merged reading over every configured repo's usage folder, its plan's drain line, the live
 * managed lanes on each (a record's `account`, else the current one's) over every configured
 * repo, this repo's own live managed lanes, and from the inbox store's last fetched copy the
 * machine records and the account budgets. Null with RISA_FLEET_PLACEMENT=off, no accounts,
 * or RISA_CLAUDE_CONFIG_DIR set (every claude opens on it).
 */
function accountFactsOf(
  p: ReturnType<typeof pathsOf>,
  {
    fleet,
    env,
    now,
    acct,
  }: { fleet: FleetDigest | null; env: NodeJS.ProcessEnv; now: number; acct: AccountsNow },
) {
  if (env.RISA_FLEET_PLACEMENT === "off" || env[CONFIG_DIR_VAR]) return null;
  const m = loadMachineConfig({ env });
  const accounts = accountsOf(m);
  if (!accounts.length) return null;
  const mod: typeof AccountModule = requireHere("./config/account.ts");
  const dirs = [...new Set([p.usage, ...(m?.repos ?? []).map((r) => join(r.path, ".loops", ".usage"))])];
  // A Codex run's reading (a `codex:` account) is never a Claude account's.
  const all = dirs.flatMap((d) => (d ? readReadings(d) : [])).filter((r) => !isCodexAccount(r.account));
  const staleMs = staleMsOf(env);
  const watch = !drainSettings(env).off;
  const readings: Record<string, any> = {};
  const drains: Record<string, number> = {};
  for (const a of accounts) {
    const key = accountKey(a.dir, env);
    readings[a.name] = mergeReadings(
      all.filter((r) => (r.account ?? null) === key),
      { now, staleMs },
    );
    if (watch) drains[a.name] = drainSettings(env, planOf(key, env)).drain;
  }
  const current = accounts.find((a) => accountKey(a.dir, env) === acct.account)?.name ?? accounts[0].name;
  const lanesByAccount: Record<string, number> = {};
  const lanes: { name: string; account: string }[] = [];
  const sessionDirs = [
    ...new Set([p.sessions, ...(m?.repos ?? []).map((r) => join(r.path, ".loops", ".sessions"))]),
  ];
  for (const dir of sessionDirs)
    for (const { name, record } of readRecords(dir))
      if (record?.managed === true && record.kind === "prd" && recordLive(record, { now })) {
        const own = typeof record.account === "string" ? record.account : null;
        lanesByAccount[own ?? current] = (lanesByAccount[own ?? current] ?? 0) + 1;
        if (own && dir === p.sessions) lanes.push({ name, account: own });
      }
  // A logged-out account's orchestrators and planners (RISA-4269), dead ones too and those with
  // no account of their own: their next open leaves it.
  const loggedOut = acct.logins?.loggedOut;
  if (loggedOut?.size)
    for (const { name, record } of readRecords(p.sessions)) {
      if (record?.managed !== true || (record.kind !== "prd" && record.kind !== "plan")) continue;
      if (!acct.logins?.of(record.kind).follows) continue;
      const account = typeof record.account === "string" ? record.account : current;
      if (loggedOut.has(account) && !lanes.some((l) => l.name === name)) lanes.push({ name, account });
    }
  let fleetRecords = {};
  let budgets = null;
  const target = fleet ? fleet.targetOf(loadConfig({ env }).config, env) : null;
  if (target && fleet?.machinesNow) fleetRecords = fleet.machinesNow({ store: target.store, now });
  if (target && fleet?.budgetsNow) budgets = fleet.budgetsNow({ store: target.store, env });
  return {
    mod,
    accounts,
    readings,
    drains,
    lanesByAccount,
    lanes,
    fleet: fleetRecords,
    budgets,
    loggedOut,
    mode: accountModeOf(m),
    current,
  };
}

/**
 * The account a start opens on (account.ts headroomAccount, RISA-1194), from the account
 * facts (accountFactsOf). Null with none, or no usable account (a logged-out one isn't).
 */
export function startAccountOf(
  p: ReturnType<typeof pathsOf>,
  opts: { fleet: FleetDigest | null; env: NodeJS.ProcessEnv; now: number; acct: AccountsNow },
): { account: MachineAccount; why: string } | null {
  const f = accountFactsOf(p, opts);
  if (!f) return null;
  const { mod, lanes: _lanes, mode, current, ...facts } = f;
  if (mode === "machine-locked") {
    const account = f.accounts.find((a) => a.name === current);
    return account && !f.loggedOut?.has(account.name)
      ? { account, why: "machine-locked: the machine's default account" }
      : null;
  }
  return mod.headroomAccount({ ...facts, now: opts.now });
}

/**
 * The lane's account (account.ts laneAccountStep, RISA-1194): each of this repo's live
 * managed lanes whose record account is at the swap line, stalled or logged out moves to the best other
 * account; each change is written to its record (`account`, `accountAt`; not on a dry run),
 * and the context hook tells the session to hand off. Its lines.
 */
export function laneAccountsTick(
  p: ReturnType<typeof pathsOf>,
  {
    dryRun,
    ...opts
  }: { fleet: FleetDigest | null; env: NodeJS.ProcessEnv; now: number; acct: AccountsNow; dryRun: boolean },
): string[] {
  const f = accountFactsOf(p, opts);
  if (!f || !f.lanes.length) return [];
  const { mod, mode, current, ...facts } = f;
  const step = mod.laneAccountStep({
    ...facts,
    ...(mode === "machine-locked" ? { onto: current } : {}),
    swapLine: mod.swapPercent(opts.env),
    now: opts.now,
  });
  if (dryRun) return step.lines.map((l) => `would move ${l}`);
  for (const c of step.changes)
    writeRecord(p.sessions, c.name, { account: c.account, accountAt: c.accountAt });
  return step.lines;
}

/**
 * The tick's machine step (fleet-machine.ts): the inbox keeper's store, and a build that
 * gathers the load gate, the lane cap and running lanes, each account's merged reading over
 * every configured repo's usage folder, the tags and each repo's readiness (last fetched
 * copy), only when the step calls it. Writes the step's state (not on a dry run).
 */
export function machineTick(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  {
    fleet,
    env,
    now,
    dryRun,
    machine,
  }: { fleet: FleetDigest; env: NodeJS.ProcessEnv; now: number; dryRun: boolean; machine: string },
) {
  const { machineStep, machineRecordOf, runningLanes, readyAll } = fleet;
  if (!machineStep || !machineRecordOf || !runningLanes || !readyAll) return [];
  const target = fleet.targetOf(loadConfig({ env }).config, env);
  if (!target) return [];
  const build = () => {
    const m = loadMachineConfig({ env });
    const dirs = [...new Set([p.usage, ...(m?.repos ?? []).map((r) => join(r.path, ".loops", ".usage"))])];
    const readings = dirs
      .flatMap((d) => (d ? readReadings(d) : []))
      .filter((r) => !isCodexAccount(r.account));
    const merged = (key: string | null) =>
      mergeReadings(
        readings.filter((r) => (r.account ?? null) === key),
        { now, staleMs: staleMsOf(env) },
      );
    const listed = accountsOf(m);
    const accounts = listed.length
      ? listed.map((a) => ({ name: a.name, usage: merged(accountKey(a.dir, env)) }))
      : [{ name: accountNameOf(accountsNow(env).account, env), usage: merged(accountsNow(env).account) }];
    return machineRecordOf({
      machine,
      now,
      load: g.gate,
      lanes: { cap: laneCapOf(m), running: runningLanes(m, { now }) },
      accounts,
      tags: tagsOf(m),
      projects: readyAll({ env, fetch: false, machine: m }).map(({ main: _main, ...r }) => r),
    });
  };
  // Before the machines cutover, the row goes on the hub too, for the console (RISA-2933).
  const r = machineStep({
    store: target.store,
    machine,
    state: g.state.machine,
    build,
    now,
    dryRun,
    env,
    mirror: true,
  });
  if (!dryRun && r.state !== g.state.machine) updateState(p.state, (s) => void (s.machine = r.state));
  return r.lines;
}

/**
 * TOPIC's plan file on origin's trunk (the last fetched copy), or null: not there, or no
 * git to read it. With `inbox.planning`, the plan's home answers (`plans show … --ref
 * origin/<trunk>`): the store's copy for a store topic. What the offer needs before the
 * fleet sees it.
 */
export function publishedPlan(main: string, topic: string, env: NodeJS.ProcessEnv = process.env) {
  try {
    const config = loadConfig({ env }).config;
    const trunk = `origin/${branchKinds(config).trunk}`;
    const opts = {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    } as const;
    if (config.inbox?.planning === true)
      return execFileSync(
        process.execPath,
        [
          ...TS_HOOK_ARGS,
          join(HERE, "commands/backlog-front.ts"),
          "plans",
          "show",
          topic,
          "plan",
          "--ref",
          trunk,
        ],
        { ...opts, cwd: main, env },
      );
    return execFileSync("git", ["-C", main, "show", `${trunk}:${config.paths.plans}/${topic}-plan.md`], opts);
  } catch (e) {
    // fallback: a read that ran and exited non-zero: no plan there
    if (typeof (e as { status?: unknown }).status !== "number")
      console.error(`lanes: ${topic}'s published plan unread: ${(e as Error).message}`);
    return null;
  }
}

/**
 * Whether TOPIC's prd/ branch is merged into origin's trunk (the last fetched copy): a
 * branch still there (origin's, else the local one) by ancestry; a gone one (the land's
 * --delete-branch, rm's merged-branch removal) when DONE (its row reads done) or a trunk
 * commit names it. Never throws.
 */
export function branchMerged(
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
 * The tick's placement (fleet-queue.ts placeTick) on a machine away from the project's home:
 * the store's queue (last fetched copy) and this machine's facts on it (hereOf; this project's
 * plan by publishedPlan, its dispatcher this one), the claim through claimIn on ACCOUNT's
 * account, the trunk checks on the main checkout (clean, on the trunk branch), the trunk
 * fast-forwarded to origin's (`git merge --ff-only`), readinessOf without a fetch, START
 * making the topic the tick's start, and dropIn on a failure after the claim. Its lines go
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
  });
  const trunk = branchKinds(loadConfig({ env }).config).trunk;
  const git = (args: string[]) => run("git", ["-C", p.main, ...args], { timeout: 30_000 });
  const lastLine = (r: { out: string; err: string; code: number | null }) =>
    (r.err || r.out).split("\n").pop() || `exit ${r.code ?? "timeout"}`;
  const ok = { ok: true, why: null };
  if (dryRun) {
    const r = fleet.placeTick({
      project,
      queue,
      here,
      claim: () => ({ ok: true, holder: machine }),
      onTrunk: () => ok,
      fastForward: () => ok,
      ready: () => ok,
      start: () => ok,
      drop: () => {},
      now,
    });
    if (r.placed)
      out(
        `fleet: would place ${project}/${r.placed} here (claim it, fast-forward ${trunk} to origin's, check its readiness, start it)`,
      );
    return null;
  }
  const r = fleet.placeTick({
    project,
    queue,
    here,
    claim: (e, { at }) => {
      const got = fleet.claimIn(store, { project, topic: e.topic, machine, account: account(e.topic), at });
      return { ok: got.holder?.machine === machine, holder: got.holder?.machine ?? null };
    },
    onTrunk: () => {
      const dirty = git(["status", "--porcelain", "--untracked-files=no"]);
      if (!dirty.ok) return { ok: false, why: `git status ${lastLine(dirty)}` };
      if (dirty.out.trim()) return { ok: false, why: "the main checkout has uncommitted changes" };
      const on = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
      const branch = on.ok ? on.out.trim() : "";
      if (branch !== trunk)
        return {
          ok: false,
          why: `the main checkout isn't on ${trunk} (${branch ? `on ${branch}` : "no branch"})`,
        };
      return ok;
    },
    fastForward: () => {
      const ff = git(["merge", "--ff-only", "--quiet", `origin/${trunk}`]);
      return ff.ok ? ok : { ok: false, why: lastLine(ff) };
    },
    ready: () => {
      const r = fleet.readinessOf({ main: p.main, env, fetch: false, machine: m });
      return r.ready ? ok : { ok: false, why: r.why.join("; ") };
    },
    start: (e) => {
      start(e.topic, `placed here from the fleet queue (offered by ${project}'s home)`);
      return ok;
    },
    drop: (e) => void fleet.dropIn(store, { project, topic: e.topic, by: machine }),
    now,
  });
  for (const l of r.lines) out(l);
  return r.placed;
}

/**
 * The tick's lane step (fleet-claims.ts laneStep): this machine's claims on the project's
 * topics, a lane live while its worktree is here (or CLAIMED, this tick's start); at HOME, a
 * landed claim goes once its row reads done. With `claims` on the hub (the re-claim,
 * fleet-state-2-3), a topic this machine runs (runningHere over WORKTREES, the tick's
 * list) with no claim row for the project is claimed again as a start claims; in git mode
 * none is. No store write on a dry run. Its lines.
 */
export function laneTick(
  p: ReturnType<typeof pathsOf>,
  {
    fleet,
    target,
    claims,
    machine,
    home,
    rows,
    claimed,
    env,
    now,
    dryRun,
    worktrees = [],
    account,
  }: {
    fleet: FleetDigest | null;
    target: NonNullable<ReturnType<FleetDigest["targetOf"]>>;
    claims: Claims;
    machine: string;
    home: boolean;
    rows: { topic: string; state: string }[];
    claimed: string | null;
    env: NodeJS.ProcessEnv;
    now: number;
    dryRun: boolean;
    worktrees?: { name: string; branch: string; dir: string }[];
    account?: (topic: string) => string | null;
  },
): string[] {
  if (!fleet?.laneStep || !fleet.renewIn || !fleet.landIn || !fleet.dropIn) return [];
  const { renewIn, landIn, dropIn } = fleet;
  const config = loadConfig({ env }).config;
  const done = rows.filter((r) => r.state === "done").map((r) => r.topic);
  const lanes = claims.claims
    .filter((c) => c.project === target.project && c.machine === machine)
    .map((c) => c.topic)
    .filter((t) => t === claimed || existsSync(join(p.loops, t)));
  const at = new Date(now).toISOString();
  const { project } = target;
  const { claimIn, runningHere, liveBackend } = fleet;
  const onHub = Boolean(claimIn && runningHere && liveBackend?.(target.store, "claims") === "hub");
  const held = new Set(claims.claims.filter((c) => c.project === project).map((c) => c.topic));
  const kinds = branchKinds(config);
  const unclaimed =
    onHub && runningHere
      ? runningHere({ worktrees, rows, prdBranch: (t) => kinds.branch("prd", t) }).filter((t) => !held.has(t))
      : [];
  const r = fleet.laneStep({
    project,
    machine,
    lanes,
    claims,
    renew: (c) => dryRun || renewIn(target.store, { project, topic: c.topic, machine, at }),
    land: (c) => dryRun || landIn(target.store, { project, topic: c.topic, machine, at }),
    drop: (c) => dryRun || dropIn(target.store, { project, topic: c.topic, by: machine }),
    merged: (t) => branchMerged(p.main, t, { config, done: done.includes(t) }),
    done: home ? done : [],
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
  return dryRun ? r.lines.map((l) => l.replace(/^fleet: /, "fleet: would have ")) : r.lines;
}
