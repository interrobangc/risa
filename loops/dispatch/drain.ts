// The dispatcher's drain (moved from loops/dispatch.mjs): the account it judges by, the
// automatic swap, the drain and the swap steps, and the pause until an item ships.
import { join } from "node:path";
import { createRequire } from "node:module";
import { span } from "../asks/asks.ts";
import {
  LIMITED_ERROR,
  SWAP_ERROR,
  drainDecision,
  fallbackAccount,
  drainSettings,
  landingUnder,
  limitActions,
  sessionAccount,
  readAllowance,
  planOf,
  sessionDrains,
  swapActions,
  swapGraceMs,
} from "./drain-core.ts";
import { accountsOf, loadMachineConfig } from "../config/machine.ts";
import { type Journal, JournalDown, journalOf, landingPids } from "../landing/journal-store.ts";
import { holdLifts } from "./dispatch-hold.ts";
import { liftPause, projectOf } from "./dispatch-pause.ts";
import type { HubOpts } from "./dispatch-pause.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { CONFIG_DIR_VAR, accountKey, claudeAccount, claudeChoiceFor } from "../config/host.ts";
import { codexAccount, markStalled, readReadings, readUsage, staleMsOf } from "../cost/usage.ts";
import { toolCmd } from "../config/config.ts";
import { HERE, HOLD_SESSION } from "./base.ts";
import { readState, updateState } from "./state.ts";
import { endSession, headlessNames, run } from "./run.ts";
import { markSwapEnded } from "./swap-reopen.ts";
import { thisMachine } from "../store/live-backend.ts";
import type { DispatchState, pathsOf } from "./state.ts";
import type { gather } from "./facts.ts";
import type { Drain, SwapState } from "./drain-core.ts";
import type { MachineAccount } from "../config/machine.ts";
import type { Release } from "../landing/releases.ts";
import type * as AccountModule from "../config/account.ts";
import type { AccountDrain } from "../config/account.ts";
import type { Logins } from "./login-check.ts";
import { countsAs, kindOfName } from "../roles/door.ts";

// ---- the drain -------------------------------------------------------------------

/** The `session` of the drain's own reports. */
export const DRAIN_SESSION = "dispatch-usage";

export const requireHere = createRequire(join(HERE, "dispatch.mjs"));

/**
 * account: the account the dispatcher judges by; swap: the state file's swap, while its
 * account is the current one; auto: what the automatic swap needs (none without accounts,
 * a state file, or with RISA_CLAUDE_CONFIG_DIR naming the folder every claude opens on)
 */
export type AccountsNow = {
  account: string | null;
  swap: SwapState | null;
  auto?: {
    accounts: MachineAccount[];
    current: MachineAccount;
    state: any;
    file: string;
    mod: typeof AccountModule;
  } | null;
  /** The logins read this tick (login-check.ts loginsOf); none: unread. */
  logins?: Logins | null;
};

/**
 * The account the dispatcher's drain judges by: with the machine config's `accounts`, the
 * current one (account.ts currentAccountOf, through host.ts accountKey), the one new
 * sessions open on; else its own environment's (claudeAccount). And the swap the state file
 * names, if any. account.ts is loaded when first used (a copy of loops/ without it: none).
 */
export function accountsNow(env: NodeJS.ProcessEnv): AccountsNow {
  // RISA_CLAUDE_CONFIG_DIR: the folder every claude opens on (host.ts claudeChoiceFor), so
  // the drain judges it, and no automatic swap moves anything (RISA-1148).
  const forced = env[CONFIG_DIR_VAR] ? accountKey(env[CONFIG_DIR_VAR], env) : undefined;
  const own = { account: forced === undefined ? claudeAccount(env) : forced, swap: null, auto: null };
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    console.error(`drain: loading the machine config failed: ${(e as Error).message}`);
    return own;
  }
  const accounts = accountsOf(machine);
  if (!accounts.length) return own;
  let mod: typeof AccountModule;
  try {
    mod = requireHere("./config/account.ts");
  } catch (e) {
    // fallback: a copy of loops/ without account.ts has no accounts
    if ((e as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND")
      console.error(`drain: loading account.ts failed: ${(e as Error).message}`);
    return own;
  }
  const file = mod.accountStatePath(env);
  const state = mod.readAccountState(file);
  const current = mod.currentAccount(accounts, state) as MachineAccount;
  const swap =
    state && state.account === current.name && state.from && state.from !== state.account
      ? { account: state.account, from: state.from, at: state.at ?? null }
      : null;
  if (forced !== undefined) return { ...own, swap };
  return {
    account: accountKey(current.dir, env),
    swap,
    auto: file ? { accounts, current, state, file, mod } : null,
  };
}

/**
 * The account state file's `at` (account.ts), read now: null with none, or no account.ts. The
 * keep-alive compares it before an open (keep-alive.ts keepOpenStale, RISA-2574).
 */
export function accountStateAt(env: NodeJS.ProcessEnv): string | number | null {
  try {
    const mod: typeof AccountModule = requireHere("./config/account.ts");
    return mod.readAccountState(mod.accountStatePath(env))?.at ?? null;
  } catch (e) {
    // fallback: a copy of loops/ without account.ts has no state
    if ((e as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND")
      console.error(`drain: reading the account state failed: ${(e as Error).message}`);
    return null;
  }
}

/**
 * The automatic swap's facts and decision (account.ts autoSwapDecision): each account's
 * merged reading (through host.ts accountKey) and its own plan's drain line; null without
 * ACCT's `auto` or with the usage watch off. `backup`: the account keys with a usable backup
 * (drain-core.ts drainDecision's `backup`): the current one when a target is usable, and the one a
 * swap in progress left (its sessions move to the current one). `moving`: the live sessions
 * whose folder choice follows the current account (host.ts claudeChoiceFor), so a swap moves
 * them; only these take the backup (RISA-1155): one pinned to a folder stops at the stop line.
 */
export function autoSwapOf(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  env: NodeJS.ProcessEnv,
  acct: AccountsNow,
) {
  const a = acct.auto;
  if (!a || !p.usage || drainSettings(env).off) return null;
  const now = g.facts.now;
  const drains: Record<string, AccountDrain> = {};
  for (const x of a.accounts) {
    const key = accountKey(x.dir, env);
    drains[x.name] = {
      usage: readUsage(p.usage, { now, env, account: key }),
      line: drainSettings(env, planOf(key, env)).drain,
    };
  }
  const loggedOut = acct.logins?.loggedOut;
  const facts = { accounts: a.accounts, current: a.current, drains, state: a.state, now, loggedOut };
  const target = a.mod.usableTarget(facts);
  const decision = a.mod.autoSwapDecision({ ...facts, swapLine: a.mod.swapPercent(env) });
  const backup: Set<string | null> = new Set();
  if (target) backup.add(acct.account);
  const from = acct.swap?.from ? a.accounts.find((x) => x.name === acct.swap?.from) : null;
  if (from) backup.add(accountKey(from.dir, env));
  const moving: Set<string> = new Set();
  const byRole: Map<string, boolean> = new Map();
  for (const r of g.records) {
    if (!r.live) continue;
    const role = countsAs(r.record.kind ?? kindOfName(r.name) ?? r.name).project;
    // A record naming its own account (RISA-1194) is judged alone: its own choice.
    const own = typeof r.record.account === "string";
    const key = own ? `session:${r.name}` : role;
    if (!byRole.has(key)) {
      let follows = true;
      try {
        const choice = claudeChoiceFor({ main: p.main, role, session: own ? r.name : undefined, env });
        follows = !choice || choice.from.startsWith("the current account");
      } catch (e) {
        // the current account's, as swapOf takes it
        console.error(`drain: reading ${r.name}'s account choice failed: ${(e as Error).message}`);
      }
      byRole.set(key, follows);
    }
    if (byRole.get(key)) moving.add(r.name);
  }
  return { decision, target, backup, moving, auto: a };
}

/**
 * The drain decision from ACCOUNT's usage readings (an unreadable one is unknown: never drains).
 * CLI `codex` judges Codex's account (usage.ts codexAccount) at the same lines, with no backup
 * and no swap: ACCOUNT and BACKUP are ignored.
 */
export function drainOf(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  env: NodeJS.ProcessEnv,
  account: string | null = claudeAccount(env),
  backup = false,
  cli: "claude" | "codex" = "claude",
) {
  if (cli === "codex") {
    account = codexAccount(env);
    backup = false;
  }
  const now = g.facts.now;
  return drainDecision(readUsage(p.usage, { now, env, account }), {
    ...drainSettings(env, planOf(account, env)),
    now,
    staleMs: staleMsOf(env),
    sessions: g.records.map((r) => ({ live: r.live, startedMs: Date.parse(r.record.started ?? "") })),
    allow: readAllowance(p.allow),
    backup,
  });
}

/**
 * The names of the live SESSIONS running a landing: a land.sh (or the land command) under one in
 * TABLE, or a pid JOURNAL's records name (journal-store.ts landingPids). A journal that can't be
 * read (JournalDown) can't rule a landing out: every live session counts as landing, so none is
 * stopped, and one line (WHAT's) says why. No TABLE: none (the callers end nothing then).
 */
export function landingSessions({
  sessions,
  table,
  journal,
  out,
  what,
}: {
  sessions: { name: string; pid: number; live: boolean }[];
  table: Map<number, { ppid: number; args: string }> | null;
  journal: () => Journal;
  out: (l: string) => void;
  what: string;
}): Set<string> {
  let pids: Set<number>;
  try {
    pids = landingPids(journal().list());
  } catch (e) {
    if (!(e instanceof JournalDown)) throw e;
    out(
      `${what}: the landing journal couldn't be read (${e.message}), so every live session counts as landing: none is stopped this tick`,
    );
    return new Set(sessions.filter((s) => s.live).map((s) => s.name));
  }
  return new Set(
    sessions.filter((s) => s.live && table && landingUnder(s.pid, table, pids)).map((s) => s.name),
  );
}

/**
 * The swap step's decision (drain-core.ts swapActions) while the state file names a swap (ACCT,
 * accountsNow), from the sessions' readings and the process table (a landing under one); null
 * with no swap. Its `table`: whether the process table was read (unread, nothing is ended).
 */
export function swapOf(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  env: NodeJS.ProcessEnv,
  acct: AccountsNow,
  journal?: Journal,
) {
  if (!acct.swap || !p.usage) return null;
  const now = g.facts.now;
  const readings = readReadings(p.usage);
  const sessions = g.records.map((r) => ({
    name: r.name,
    pid: r.record.pid ?? 0,
    live: r.live,
    managed: r.record.managed === true,
    kind: r.record.kind,
  }));
  let table: Map<number, { ppid: number; args: string }> | null = null;
  try {
    table = g.processes();
  } catch (e) {
    // nothing ended below
    console.error(`drain: reading the process list failed: ${(e as Error).message}`);
  }
  const landing = landingSessions({
    sessions,
    table,
    journal: () => journal ?? journalOf({ env, root: p.loops }),
    out: (l) => console.error(l),
    what: "account swap",
  });
  const stalls: Record<string, any> = {};
  for (const r of readings) if (r?.stalled) stalls[String(r.session)] = r.stalled;
  const prev = readState(p.state).swap;
  const reported: string[] = prev && prev.at === acct.swap.at ? (prev.reported ?? []) : [];
  // Each live session's expected account: the one its own folder choice picks now (a repo's or
  // role's pin first, host.ts claudeChoiceFor), so a pinned session is never on the old one.
  const expected: Record<string, string | null> = {};
  const byRole: Map<string, string | null> = new Map();
  for (const s of sessions) {
    if (!s.live) continue;
    const role = countsAs(s.kind ?? kindOfName(s.name) ?? s.name).project;
    // A record naming its own account (RISA-1194) expects that one, not the machine's.
    const own = typeof g.records.find((r) => r.name === s.name)?.record.account === "string";
    const by = own ? `session:${s.name}` : role;
    if (!byRole.has(by)) {
      let key = acct.account;
      try {
        const choice = claudeChoiceFor({ main: p.main, role, session: own ? s.name : undefined, env });
        if (choice) key = accountKey(choice.dir, env);
      } catch (e) {
        // the current account
        console.error(`drain: reading ${s.name}'s account choice failed: ${(e as Error).message}`);
      }
      byRole.set(by, key);
    }
    expected[s.name] = byRole.get(by) as string | null;
  }
  const step = swapActions({
    sessions,
    landing,
    stalls,
    readings,
    current: acct.account,
    expected,
    swap: acct.swap,
    reported,
    now,
    graceMs: swapGraceMs(env),
  });
  return { step, swap: acct.swap, reported, table: table !== null, stored: prev?.at === acct.swap.at };
}

/**
 * The drain's actions: first the automatic swap (AUTO, autoSwapOf: the state file written with
 * `auto: true` and the old account's reset, and one report; the swap step moves the sessions
 * from the next tick), then one report for an unknown reading, and each managed prd or plan session whose
 * own account is limited (sessionDrains: its reading's account) ended (marked stalled first)
 * unless it runs a landing, and one report naming the hand-opened, backlog and inbox ones
 * (never ended). Returns whether it
 * did anything.
 */
export function drainStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  drain: Drain,
  {
    dryRun,
    env,
    out,
    account = claudeAccount(env),
    swap = null,
    auto = null,
    journal,
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    out: (l: string) => void;
    account?: string | null;
    swap?: ReturnType<typeof swapOf>;
    auto?: ReturnType<typeof autoSwapOf>;
    /** the landing journal (journal-store.ts); default this project's */
    journal?: Journal;
  },
) {
  const now = g.facts.now;
  const prev = readState(p.state).drain ?? {};
  const report = (text: string) => {
    const r = run(
      "node",
      [
        join(HERE, "asks", "ask.ts"),
        "ask",
        "--topic",
        "dispatch",
        "--report",
        text,
        "--session",
        DRAIN_SESSION,
      ],
      { cwd: p.main, env: { ...env, RISA_ASKS_DIR: p.asks } },
    );
    if (!r.ok) out(`usage: filing the report failed: ${(r.err || r.out).split("\n").pop()}`);
    return r.ok;
  };
  let acted = false;
  // Whether this tick's automatic swap moved the machine off ACCOUNT (its sessions are marked swap).
  let swappedNow = false;
  const d = auto?.decision;
  if (auto && d) {
    const from = auto.auto.current;
    if (dryRun) out(`account swap: would swap to ${d.swap.name} from ${from.name}: ${d.why}`);
    else {
      // Every unexpired exclusion kept, by account (RISA-1154).
      auto.auto.mod.writeAccountState(auto.auto.file, auto.auto.mod.autoSwapState(auto.auto.state, d, now));
      swappedNow = true;
      acted = true;
      out(`account swap: swapped to ${d.swap.name} from ${from.name}: ${d.why}`);
      const until = d.resetsAt === null ? "its reset" : `its reset (${new Date(d.resetsAt).toISOString()})`;
      const cause =
        d.window === null
          ? `${from.name} stopped on a rate limit`
          : `${from.name}'s ${d.window} window reached ${d.percent}%`;
      report(
        `Automatic account swap: ${cause}, so the machine moved to ${d.swap.name}. New sessions and rotations open on ${d.swap.name}; orchestrators and planners still on ${from.name} hand off, and are ended past the ${span(swapGraceMs(env))} grace and reopened on ${d.swap.name}; backlog, inbox and hand-opened sessions are told, never ended. No automatic swap moves back to ${from.name} before ${until}.`,
      );
    }
  }
  let unknownReported = drain.unknown ? prev.unknownReported === true : false;
  if (drain.unknown && !unknownReported) {
    if (dryRun) out("usage: would report an unknown reading");
    else if (
      report(
        `The usage reading is unknown (${drain.why}) while sessions are live: the dispatcher can't drain before a limit. Check the sessions' status lines (${toolCmd.prd} usage).`,
      )
    ) {
      unknownReported = true;
      acted = true;
      out("usage: reported an unknown reading");
    }
  }
  const readings = readReadings(p.usage);
  // Each session's CLI (its record's): a Codex one with no reading is judged by Codex's account.
  const clis: Record<string, string | undefined> = {};
  for (const r of g.records) if (typeof r.record.cli === "string") clis[r.name] = r.record.cli;
  const ownAccount = (name: string) =>
    sessionAccount(readings, name, fallbackAccount(clis[name], account, env));
  const drains = sessionDrains(
    readings,
    g.records.map((r) => r.name),
    {
      ...drainSettings(env),
      now,
      staleMs: staleMsOf(env),
      account,
      clis,
      planOf: (a) => planOf(a, env),
      env,
      backup: (a, name) => (auto?.backup.has(a) && auto.moving.has(name)) ?? false,
    },
  );
  const limited =
    drain.state === "limited" || g.records.some((r) => r.live && drains[r.name]?.state === "limited");
  let reported: string[] = limited ? (prev.reported ?? []) : [];
  const headless = headlessNames(g);
  if (limited) {
    let table: Map<number, { ppid: number; args: string }> | null = null;
    try {
      table = g.processes();
    } catch (e) {
      // held below
      out(`drain: reading the process list failed: ${(e as Error).message}`);
    }
    const sessions = g.records.map((r) => ({
      name: r.name,
      pid: r.record.pid ?? 0,
      live: r.live,
      managed: r.record.managed === true,
      kind: r.record.kind,
    }));
    if (!table && sessions.some((s) => s.live && s.managed))
      // A landing can't be told apart: none is ever stopped, so nothing is ended.
      out("usage limited: the process table can't be read, so nothing is ended this tick");
    else {
      const landing = landingSessions({
        sessions,
        table,
        journal: () => journal ?? journalOf({ env, root: p.loops }),
        out,
        what: "usage limited",
      });
      const stalls: Record<string, any> = {};
      for (const r of readings) if (r?.stalled) stalls[String(r.session)] = r.stalled;
      for (const a of limitActions({ sessions, landing, stalls, reported, drain, drains, now })) {
        if (a.type === "wait") {
          out(`usage limited: ${a.session} left running (${a.why})`);
          continue;
        }
        if (dryRun) {
          out(`usage limited: would ${a.type} ${a.type === "report" ? a.sessions.join(", ") : a.session}`);
          continue;
        }
        acted = true;
        // An end or a kill: later steps read ps again (RISA-3046).
        if (a.type !== "report") g.processes.stale();
        if (a.type === "report") {
          if (report(a.text)) {
            reported = [...reported, ...a.sessions];
            out(
              `usage limited: reported ${a.sessions.join(", ")} (opened by hand, or backlog or inbox: never ended)`,
            );
          }
          continue;
        }
        if (a.type === "end") {
          // Marked first: the resume (after the reset) finds it by its mark. One on a swap's
          // old account is marked `swap`: resumed at once on the current one (RISA-1147), and so
          // is one this tick's automatic swap moves off its account (RISA-1152).
          const moved =
            (swap ? Object.hasOwn(swap.step.old, a.session) : false) ||
            (swappedNow && (auto?.moving.has(a.session) ?? false) && ownAccount(a.session) === account);
          let marked = moved ? "marked swap" : "marked stalled";
          try {
            markStalled(p.usage, a.session, {
              error: moved ? SWAP_ERROR : LIMITED_ERROR,
              resetsAt: moved ? now : (drains[a.session] ?? drain).resetsAt,
              pid: a.pid,
              now,
              // A default-account session's null is kept: never the dispatcher's account.
              account: ownAccount(a.session),
            });
          } catch (e) {
            marked = `its stall mark failed: ${e instanceof Error ? e.message : String(e)}`;
          }
          const to = swap?.swap.account ?? auto?.decision?.swap.name;
          if (moved && to)
            markSwapEnded(p, a.session, { at: now, pid: a.pid, from: ownAccount(a.session), to });
          const sent = endSession(p, env, {
            name: a.session,
            pid: a.pid,
            headless: headless.has(a.session),
            signal: "SIGTERM",
          });
          out(`usage limited: ended ${a.session} (pid ${a.pid}, ${sent}; ${marked})`);
        } else if (headless.has(a.session)) {
          const sent = endSession(p, env, { name: a.session, pid: a.pid, headless: true, signal: "SIGKILL" });
          out(`usage limited: ${a.session} outlived its stop: stopped it again (pid ${a.pid}, ${sent})`);
        } else {
          endSession(p, env, { name: a.session, pid: a.pid, headless: false, signal: "SIGKILL" });
          out(`usage limited: ${a.session} ignored TERM: killed it (pid ${a.pid})`);
        }
      }
    }
  }
  if (swap) acted = swapStep(p, swap, { dryRun, env, headless, now, out, report }) || acted;
  const allow = drain.allow ?? null;
  const allowChanged = (prev.allow ?? null) !== allow;
  if (
    !dryRun &&
    (prev.state !== drain.state || prev.unknownReported !== unknownReported || acted || allowChanged)
  )
    updateState(p.state, (s) => {
      s.drain = { state: drain.state, unknownReported, reported, allow };
    });
  if (
    (prev.state !== drain.state && (prev.state !== undefined || drain.state !== "normal")) ||
    (allowChanged && drain.state === "draining")
  )
    out(`usage: now ${drain.state}: ${drain.why}`);
  if (dryRun) {
    const stored = readAllowance(p.allow);
    if (stored)
      out(
        `usage: allowance: ${stored} (${toolCmd.prd} dispatch --allow) ${
          drain.state === "draining"
            ? "starts, plans, reopens and resumes past the drain line"
            : drain.state === "limited"
              ? "ended at the stop: nothing starts"
              : "not in use: under the drain line"
        }`,
      );
  }
  return acted;
}

/**
 * The swap step's actions (swapOf's decision): each managed session still on the old account
 * past the grace ended (marked stalled, error `swap`, with its old account, so the resume
 * reopens it at once on the current one), one that ignores TERM killed, and one report
 * naming the backlog, inbox and hand-opened ones. Returns whether it did anything.
 */
function swapStep(
  p: ReturnType<typeof pathsOf>,
  swap: NonNullable<ReturnType<typeof swapOf>>,
  {
    dryRun,
    env,
    headless,
    now,
    out,
    report,
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    headless: Set<string>;
    now: number;
    out: (l: string) => void;
    report: (text: string) => boolean;
  },
) {
  let acted = false;
  let reported = swap.reported;
  const ending = swap.step.actions.some((a) => a.type === "end" || a.type === "kill");
  if (!swap.table && ending)
    // A landing can't be told apart: none is ever stopped, so nothing is ended.
    out("account swap: the process table can't be read, so nothing is ended this tick");
  for (const a of swap.step.actions) {
    if (a.type === "wait") {
      out(`account swap: ${a.session} left running (${a.why})`);
      continue;
    }
    if (!swap.table && a.type !== "report") continue;
    if (dryRun) {
      out(`account swap: would ${a.type} ${a.type === "report" ? a.sessions.join(", ") : a.session}`);
      continue;
    }
    acted = true;
    if (a.type === "report") {
      if (report(a.text)) {
        reported = [...reported, ...a.sessions];
        out(
          `account swap: reported ${a.sessions.join(", ")} (backlog, inbox or opened by hand: never ended)`,
        );
      }
    } else if (a.type === "end") {
      // Marked first: the resume finds it by its mark, and reopens it on the current account.
      let marked = "marked swap";
      try {
        markStalled(p.usage as string, a.session, {
          error: SWAP_ERROR,
          resetsAt: now,
          pid: a.pid,
          now,
          account: swap.step.old[a.session] ?? null,
        });
      } catch (e) {
        marked = `its stall mark failed: ${e instanceof Error ? e.message : String(e)}`;
      }
      // A kept coordinator or tender: its keep-alive entry says the swap ended it, so its end
      // is no quick death and the keep-alive reopens it on the current account (RISA-2574).
      if (swap.step.kept.includes(a.session))
        updateState(p.state, (s) => {
          s.keepAlive = { ...s.keepAlive, [a.session]: { ...s.keepAlive?.[a.session], swapped: now } };
        });
      // Its reopening is logged once it is live, a slice's done there (swap-reopen.ts, RISA-4609).
      markSwapEnded(p, a.session, {
        at: now,
        pid: a.pid,
        from: swap.step.old[a.session] ?? null,
        to: swap.swap.account,
      });
      const sent = endSession(p, env, {
        name: a.session,
        pid: a.pid,
        headless: headless.has(a.session),
        signal: "SIGTERM",
      });
      out(
        `account swap: ended ${a.session} (pid ${a.pid}, ${sent}; ${marked}): to be reopened on ${swap.swap.account}`,
      );
    } else if (headless.has(a.session)) {
      const sent = endSession(p, env, { name: a.session, pid: a.pid, headless: true, signal: "SIGKILL" });
      out(`account swap: ${a.session} outlived its stop: stopped it again (pid ${a.pid}, ${sent})`);
    } else {
      endSession(p, env, { name: a.session, pid: a.pid, headless: false, signal: "SIGKILL" });
      out(`account swap: ${a.session} ignored TERM: killed it (pid ${a.pid})`);
    }
  }
  if (!dryRun && (!swap.stored || reported !== swap.reported))
    updateState(p.state, (s) => {
      s.swap = { at: swap.swap.at, reported };
    });
  return acted;
}

// ---- the pause until an item ships ---------------------------------------------------

/**
 * A pause with `until`: the hub's releases read once; one carrying the item clears the pause
 * (only the one this tick read: a --pause written since stays), logs it and files a report.
 * A down hub (or any failed read) logs one line and keeps the pause. A pause marked `hub` is
 * lifted on the hub first (HUB: the injected call), and only while its row is no newer: a newer
 * one keeps the pause, and one already gone clears it with no report (the machine that lifted it
 * files that), unless this machine had begun that lift (`pauseLifting`, its answer lost). With no
 * hub to lift it on, the hub's pause is kept. A pause set here in an outage (`pending`) then stands
 * as the copy, unsent.
 */
export function holdStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  {
    env,
    out,
    list,
    hub,
  }: {
    env: NodeJS.ProcessEnv;
    out: (l: string) => void;
    list: (opts: { env: NodeJS.ProcessEnv }) => Release[];
    hub?: HubOpts["hub"];
  },
) {
  const paused = g.state.paused as { at: string; why: string; until: string; hub?: boolean };
  let release;
  try {
    release = holdLifts(paused, list({ env }));
  } catch (e) {
    out(
      `pause kept: couldn't read the releases for ${paused.until} (${e instanceof Error ? e.message : String(e)})`,
    );
    return;
  }
  if (!release) return;
  let lifted: ReturnType<typeof liftPause> = "lifted";
  // This machine's lift got no answer, and the row is gone now: lifted, maybe elsewhere first.
  let unanswered = false;
  if (paused.hub)
    try {
      const project = projectOf(env);
      if (!project || !(hub || hubConfigured(env))) {
        out(
          `pause kept: it is the hub's, and ${project ? "this machine has no hub configured" : "this project has no name"} to lift it`,
        );
        return;
      }
      // Noted first: a lift that commits but whose answer is lost still files its report.
      const begun = g.state.pauseLifting === paused.at;
      if (!begun)
        updateState(p.state, (s) => {
          if (s.paused?.at === paused.at) s.pauseLifting = paused.at;
        });
      lifted = liftPause(project, { notAfter: paused.at }, { env, ...(hub ? { hub } : {}) });
      if (lifted === "none" && begun) {
        lifted = "lifted";
        unanswered = true;
      }
    } catch (e) {
      out(
        `pause kept: couldn't lift it on the hub for ${paused.until} (${e instanceof Error ? e.message : String(e)})`,
      );
      return;
    }
  if (lifted === "newer") {
    out(`pause kept: the hub holds a newer one than that for ${paused.until}`);
    return;
  }
  let cleared = false;
  let next: DispatchState["paused"] = null;
  updateState(p.state, (s) => {
    if (s.paused?.until !== paused.until || s.paused?.at !== paused.at) return;
    next = s.paused.pending ? { ...s.paused.pending, machine: thisMachine(env) } : null;
    s.paused = next;
    delete s.pauseLifting;
    cleared = true;
  });
  if (!cleared) return;
  g.state.paused = next;
  g.facts.paused = next !== null;
  const version = `v${String(release.version).replace(/^v/, "")}`;
  const still = next ? "; the pause set here in the outage stands" : "";
  if (lifted === "none") {
    out(`pause cleared: the hub's, for ${paused.until} (in ${version}), was lifted already${still}`);
    return;
  }
  const maybe = unanswered
    ? " (this machine's lift got no answer: it may have been lifted elsewhere first)"
    : "";
  out(`pause lifted: ${paused.until} is in ${version}${maybe}${still}`);
  const text = unanswered
    ? `The dispatcher's pause (${paused.why}) is lifted: ${paused.until} is in ${release.project} ${version}${maybe}.`
    : `The dispatcher's pause (${paused.why}) lifted itself: ${paused.until} is in ${release.project} ${version}.`;
  const r = run(
    "node",
    [join(HERE, "asks", "ask.ts"), "ask", "--topic", "dispatch", "--report", text, "--session", HOLD_SESSION],
    { cwd: p.main, env: { ...env, RISA_ASKS_DIR: p.asks } },
  );
  if (!r.ok) out(`pause lifted, but filing its report failed: ${(r.err || r.out).split("\n").pop()}`);
}
