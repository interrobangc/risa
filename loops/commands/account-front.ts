// `risa account`: the accounts, their readings and drain lines, put together from providers (what an
// account is), scheduling (which to move to), usage (the readings), dispatch (the lines) and sessions
// (the records a swap unpins).
//
// A swap or `use` unpins the lanes of this repo and of every repo the machine config
// lists but one pinned by its own claudeConfigDir (clearLaneAccounts, RISA-1508; unpinFolders,
// RISA-1639).
//
//   node account-front.ts [status] [--json]   the account mode in force and whose setting it is; each
//                                        account (the current one marked), its plan and drain
//                                        line, its lanes across the fleet, its merged usage
//                                        reading, and each repo pinned by its own claudeConfigDir
//   node account-front.ts setup <name>        link backup account NAME's folder to the main
//                                        one's shared entries; prints
//                                        every row that isn't already linked
//   node account-front.ts use <name>          make NAME current with no swap step (no `from`): the
//                                        running sessions stay where they are
//   node account-front.ts swap [<name>] [--why <text>]
//                                        make NAME current (no name: the other account with
//                                        the lowest reading, swapTarget); the sessions still
//                                        on the old one are told to hand off by the context
//                                        hook (sessions/handoff-line.ts), and a rotation or a
//                                        new start opens on the new one
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";
import { toolCmd } from "../config/config.ts";
import { MachineConfigError, accountModeOf, accountsOf, loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import {
  accountKey,
  accountStatePath,
  currentAccount,
  fleetModeNow,
  readAccountState,
  setUpAccount,
  writeAccountState,
} from "../providers/door.ts";
import type { Account, AccountState, FleetModeRead } from "../providers/door.ts";
import {
  claimsNow,
  clearLaneAccounts,
  drainSettings,
  fleetLanesOf,
  modeInForce,
  modeText,
  planOf,
  swapGraceMs,
  swapTarget,
  swapText,
} from "../scheduling/door.ts";
import type { AccountReading } from "../scheduling/door.ts";
import { isMain } from "../shared/is-main.mjs";

type Env = Record<string, string | undefined>;
/** An account's plan (scheduling's planOf). */
type Plan = { key: string; label: string };

/**
 * `status`'s facts: each account, the current one, and the repos pinned to a folder. An
 * account's drain line is the one the gates enforce (DRAINSETTINGS with ENV and its plan:
 * RISA_USAGE_DRAIN over the plan's, capped at the stop line), and `drainWhy` names it.
 * USAGE: an account's merged reading (usage's readUsage); PLANOF and DRAINSETTINGS:
 * scheduling's. `mode`: the account mode in force here (modeInForce over FLEETMODE, the fleet's row as read,
 * and the machine's own setting). FLEETLANES: each account's lanes across the fleet by name, as a start's
 * pick counts them (scheduling's fleetLanesOf), or null where none is counted; with the fleet's row unread
 * every account's `fleetLanes` is null.
 */
export function accountStatus({
  machine,
  env = process.env,
  usage,
  planOf,
  drainSettings,
  fleetMode = null,
  fleetLanes,
}: {
  machine: Machine | null;
  env?: Env;
  usage: (account: string | null) => AccountReading;
  planOf: (account: string | null) => Plan | null;
  drainSettings: (env: Env, plan: Plan | null) => { drain: number; line: string | null };
  fleetMode?: FleetModeRead;
  fleetLanes?: Record<string, number> | null;
}) {
  const accounts = accountsOf(machine);
  const mode = modeInForce({ fleet: fleetMode, machine: accountModeOf(machine) });
  const lanes = mode.unread ? null : (fleetLanes ?? null);
  const file = accountStatePath(env);
  const state = readAccountState(file);
  const current = currentAccount(accounts, state);
  return {
    machine: machine?.path ?? null,
    stateFile: file,
    state,
    current: current?.name ?? null,
    mode,
    accounts: accounts.map((a) => {
      const key = accountKey(a.dir, env);
      const plan = planOf(key);
      const { drain, line } = drainSettings(env, plan);
      return {
        name: a.name,
        dir: a.dir,
        account: key,
        current: a.name === current?.name,
        plan,
        drainLine: drain,
        drainWhy: line,
        fleetLanes: lanes ? (lanes[a.name] ?? 0) : null,
        usage: usage(key),
      };
    }),
    pinned: (machine?.repos ?? [])
      .filter((r) => r.claudeConfigDir)
      .map((r) => ({ path: r.path, claudeConfigDir: r.claudeConfigDir })),
  };
}

/**
 * `status`'s lines, USAGELINE giving an account's merged reading in words. Pure.
 */
export function statusText(
  s: ReturnType<typeof accountStatus>,
  usageLine: (u: AccountReading) => string,
): string {
  const mode = `Account mode: ${modeText(s.mode)}`;
  if (!s.accounts.length)
    return `No accounts: ${s.machine ?? "the machine config"} names none (its "accounts" key), so sessions open on the folder each repo or risa.json names.\n${mode}\n`;
  const lines = [`Accounts (current: ${s.current}; ${s.stateFile ?? "no state file"}):`];
  for (const a of s.accounts) {
    // "Max 5x: drain line 95%"; an override or an unknown plan after the plan's name.
    const label = a.plan?.label ?? "plan unknown";
    const why = a.drainWhy ?? `drain line ${a.drainLine}%`;
    const plan = why.startsWith(`${label}:`) ? why : `${label}, ${why}`;
    const lanes =
      a.fleetLanes !== null
        ? `, ${a.fleetLanes} lane${a.fleetLanes === 1 ? "" : "s"} across the fleet`
        : s.mode.unread
          ? ", lanes across the fleet unread (the hub can't serve)"
          : "";
    lines.push(`${a.current ? "*" : " "} ${a.name}  ${a.dir}  ${plan}${lanes}`, `    ${usageLine(a.usage)}`);
  }
  lines.push(mode);
  if (s.pinned.length) {
    lines.push("Pinned repos (their own claudeConfigDir, above the current account):");
    for (const p of s.pinned) {
      const c = p.claudeConfigDir;
      const dirs =
        typeof c === "string"
          ? c
          : Object.entries(c ?? {})
              .map(([r, d]) => `${r}: ${d}`)
              .join(", ");
      lines.push(`  ${p.path}  ${dirs}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** `setup <name>`: its rows, or exit 2 on a refusal. */
function setupAccount(machine: Machine | null, name: string): void {
  const r = setUpAccount(machine, name);
  if ("error" in r) {
    console.error(`account setup: ${r.error}`);
    return process.exit(2);
  }
  process.stdout.write(r.text);
}

/**
 * `use <name>`'s state: NAME current, `auto: false` and no `from`, so no swap step runs (the
 * running sessions stay where they are). Refused: no accounts, an unknown name, the current
 * one. Pure.
 */
export function useState(
  accounts: Account[],
  current: Account | null,
  name: string,
  now: number,
): { account: Account; state: AccountState & { at: string } } | { error: string } {
  const r = swapTarget(accounts, current, {}, { name, now });
  if ("error" in r) return r;
  return {
    account: r.account,
    state: { account: r.account.name, at: new Date(now).toISOString(), why: "use", auto: false },
  };
}

/**
 * `use`'s lines: the move, how to verify it, and what it leaves. Pure but for the configured names.
 */
export function useText(from: Account | null, to: Account): string {
  const prd = toolCmd.prd;
  return [
    `Now using ${to.name} (${to.dir})${from ? ` instead of ${from.name}` : ""}: new sessions, and each rotation, open on its folder (a repo's own claudeConfigDir still wins).`,
    `Verify one new session before more: \`${prd} account status\` marks ${to.name} current, and a fresh session's /status shows ${to.name}'s login and the folder ${to.dir}.`,
    `Running sessions stay where they are${from ? `, on ${from.name}` : ""}: nothing tells them to hand off and nothing is ended (\`${prd} account swap\` does that).`,
    "Sessions on different accounts can't message each other: rotate the backlog session with the inbox, together, then the rest as they rotate.",
    "",
  ].join("\n");
}

/** A records' folder, and the repo the machine config lists it under (null: it lists none). */
type UnpinFolder = { repo: string | null; dir: string };

/**
 * The records' folders a swap or `use` unpins (RISA-1639): this repo's (DIR, sessions.ts
 * defaultDir) first, then each repo the machine config lists (its main checkout's
 * `.loops/.sessions`, record.ts sessionsDirOf), the account being machine-wide. A repo
 * whose own claudeConfigDir pins it doesn't follow the swap, and one with no records' folder
 * has nothing to unpin: both skipped. Under Vitest (ENV.VITEST, the signal sessions.ts
 * liveDirRefusal reads) only a listed repo inside its temp dir (RISA_TEST_TEMP, else the OS one) joins; RISA_SESSIONS_DIR,
 * which every Risa session exports (session.sh), changes nothing here. Each `{ repo, dir }`, REPO the listed path (null for this
 * repo's folder when the machine config doesn't list it). Pure but for the folders' existence.
 */
export function unpinFolders({
  dir,
  machine,
  dirOf,
  env = process.env,
  tmp = env.RISA_TEST_TEMP || tmpdir(),
}: {
  dir: string;
  machine: Machine | null;
  dirOf: (main: string) => string;
  env?: Env;
  tmp?: string;
}): UnpinFolder[] {
  const key = (d: string): string => {
    try {
      return realpathSync(d);
    } catch {
      return resolve(d);
    }
  };
  const t = key(tmp);
  const inTemp = (d: string) => key(d).startsWith(t.endsWith(sep) ? t : t + sep);
  const out: UnpinFolder[] = [{ repo: null, dir }];
  for (const r of machine?.repos ?? []) {
    const d = dirOf(r.path);
    if (key(d) === key(dir)) {
      out[0].repo = r.path;
      continue;
    }
    if (r.claudeConfigDir || !existsSync(d)) continue;
    if (env.VITEST && !inTemp(d)) continue;
    if (out.some((o) => key(o.dir) === key(d))) continue;
    out.push({ repo: r.path, dir: d });
  }
  return out;
}

/**
 * The CLI's clearLaneAccounts over each folder unpinFolders names, and a line per repo naming
 * the lanes it unpinned. No records' folder: nothing. Under Vitest a real checkout's
 * `.loops/.sessions` (record.ts liveDirRefusal) is refused, each folder checked before any
 * is cleared: nothing is cleared, the refusal goes to stderr and the exit is 1, so a test that
 * forgets RISA_SESSIONS_DIR fails rather than unpinning live lanes.
 */
async function unpinLanes(account: string, at: string, machine: Machine | null): Promise<void> {
  let folders: UnpinFolder[];
  let refusals: string[];
  try {
    const sessions = await import("../sessions/door.ts");
    folders = unpinFolders({ dir: sessions.defaultDir(), machine, dirOf: sessions.sessionsDirOf });
    refusals = folders.flatMap((f) => sessions.liveDirRefusal(f.dir) || []);
  } catch (e) {
    console.error(`account-front: the lanes stay pinned to ${account}: ${(e as Error).message}`);
    return;
  }
  if (refusals.length) {
    process.stderr.write(`${refusals.join("\n")}\n`);
    process.exitCode = 1;
    return;
  }
  for (const { repo, dir } of folders) {
    const names = clearLaneAccounts(dir, account, at);
    if (names.length)
      process.stdout.write(
        `Lanes unpinned from their old account, to reopen on ${account}${repo ? ` (${repo})` : ""}: ${names.join(", ")}.\n`,
      );
  }
}

/**
 * Each account's lanes across the fleet, as a start's pick counts them (scheduling's fleetLanesOf): this
 * machine's live lanes and the other machines' running claims. Null where none is counted, or when it
 * can't be (said).
 */
async function fleetLanesHere(
  machine: Machine | null,
  usage: string,
  now: number,
): Promise<Record<string, number> | null> {
  try {
    const env = process.env;
    const accounts = accountsOf(machine);
    const current = currentAccount(accounts, readAccountState(accountStatePath(env)));
    const sessions = await import("../sessions/door.ts");
    const { targetOf } = await import("../fleet/door.ts");
    return fleetLanesOf(
      { usage, sessions: sessions.defaultDir() },
      {
        fleet: { targetOf, claimsNow },
        env,
        now,
        acct: { account: current ? accountKey(current.dir, env) : null },
      },
    );
  } catch (e) {
    console.error(`account status: the fleet's lanes couldn't be counted: ${(e as Error).message}`);
    return null;
  }
}

/** The CLI: `status` (the default), as text or --json; `setup <name>`; `use <name>`; `swap [<name>] [--why <text>]`. */
async function main(): Promise<void> {
  const args: string[] = process.argv.slice(2);
  const verb = args[0] && !args[0].startsWith("--") ? args[0] : "status";
  const usage = () => {
    console.error(
      `usage: ${toolCmd.prd} account [status] [--json] | account setup <name> | account use <name> | account swap [<name>] [--why <text>]`,
    );
    process.exit(2);
  };
  const swap: { name: string | null; why: string | null } = { name: null, why: null };
  if (verb === "swap") {
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--why") {
        const why = args[++i]?.trim();
        if (!why) usage();
        swap.why = why ?? null;
      } else if (!args[i].startsWith("--") && !swap.name) swap.name = args[i];
      else usage();
    }
  } else if (verb === "setup" || verb === "use") {
    if (args.length !== 2 || args[1].startsWith("--")) usage();
  } else if (verb !== "status" || args.some((a) => !["status", "--json"].includes(a))) usage();
  let machine: Machine | null;
  try {
    machine = loadMachineConfig();
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    console.error(`machine config: ${e.problems.join("; ")}`);
    return process.exit(2);
  }
  if (verb === "setup") return setupAccount(machine, args[1]);
  if (verb === "use") {
    const accounts = accountsOf(machine);
    const file = accountStatePath();
    if (!file) {
      console.error("account use: RISA_ACCOUNT_STATE is set empty, so there is no state file to write");
      return process.exit(1);
    }
    const current = currentAccount(accounts, readAccountState(file));
    const r = useState(accounts, current, args[1], Date.now());
    if ("error" in r) {
      console.error(`account use: ${r.error}`);
      return process.exit(1);
    }
    writeAccountState(file, r.state);
    process.stdout.write(useText(current, r.account));
    await unpinLanes(r.account.name, r.state.at, machine);
    return;
  }
  const { readAccounts, readUsage, statusLine, staleMsOf, usageDirOf } = await import("../usage/door.ts");
  const now = Date.now();
  const dir = usageDirOf();
  if (verb === "swap") {
    const accounts = accountsOf(machine);
    const file = accountStatePath();
    if (!accounts.length || !file) {
      console.error(
        !file
          ? "account swap: RISA_ACCOUNT_STATE is set empty, so there is no state file to write"
          : `account swap: ${machine?.path ?? "the machine config"} names no accounts (its "accounts" key)`,
      );
      return process.exit(1);
    }
    const current = currentAccount(accounts, readAccountState(file)) as Account;
    const readings = Object.fromEntries(
      accounts.map((a) => [a.name, readUsage(dir, { now, account: accountKey(a.dir) })]),
    );
    // An account with no fresh reading counts at its last figure (RISA-5155).
    const read = readAccounts({
      folders: [dir],
      accounts: accounts.map((a) => accountKey(a.dir)),
      now,
      staleMs: staleMsOf(),
    });
    const lasts = Object.fromEntries(accounts.map((a) => [a.name, read.get(accountKey(a.dir))?.last]));
    const r = swapTarget(accounts, current, readings, { name: swap.name, now, lasts });
    if ("error" in r) {
      console.error(`account swap: ${r.error}`);
      return process.exit(1);
    }
    const why = swap.why ?? "by hand";
    const at = new Date(now).toISOString();
    writeAccountState(file, { account: r.account.name, from: current.name, at, why, auto: false });
    process.stdout.write(swapText(current, r.account, why, { graceMin: swapGraceMs() / 60_000 }));
    await unpinLanes(r.account.name, at, machine);
    return;
  }
  let fleetMode: FleetModeRead;
  try {
    fleetMode = fleetModeNow(process.env);
  } catch (e) {
    console.error(`account status: ${(e as Error).message}`);
    fleetMode = "unread";
  }
  const s = accountStatus({
    machine,
    usage: (account) => readUsage(dir, { now, account }),
    planOf: (account) => planOf(account, process.env),
    drainSettings,
    fleetMode,
    fleetLanes: fleetMode === "unread" ? null : await fleetLanesHere(machine, dir, now),
  });
  if (args.includes("--json")) process.stdout.write(`${JSON.stringify(s, null, 2)}\n`);
  else process.stdout.write(statusText(s, (u) => statusLine(u, { now, staleMs: staleMsOf() })));
}

if (isMain(import.meta.url)) await main();
