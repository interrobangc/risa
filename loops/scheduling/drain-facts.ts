// The drain's readings (RISA-5075): the lines and the switch from the machine config and the environment,
// an account's plan, the stored allowance, each session's drain on its own account, and the drain now. What
// follows from them is drain-rules.ts's to say.
//
//   node drain-facts.ts [--json]   the drain state, from the readings (RISA_USAGE_DIR), and the
//                             lines ("drain lines 5h 98%, 7d 99%; stop lines 5h 99.5%, 7d 99.5%")
//   node drain-facts.ts check [<topic> [<allow-file>]]
//                             a new slice's gate, as drainCheck: exit 3 with the reason while draining (unless
//                             TOPIC is the allowance in ALLOW-FILE) or limited; else 0 (and 0 on
//                             any error: watching never hurts the work)
import { readFileSync } from "node:fs";
import { toolCmd } from "../config/config.ts";
import { loadMachineConfig, usageLinesOf } from "../config/machine.ts";
import { accountsProgram, isOwnAccount, onOwnAccount, unknownProgram } from "../providers/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { accountReading, envAccount, readUsage, staleMsOf, usageDirOf, usageWord } from "../usage/door.ts";
import { SWAP_GRACE_MIN, drainDecision, sessionAccount } from "./drain-rules.ts";
import type { DrainOpts, Readings, UsageLines, WindowLines } from "./drain-rules.ts";
import { allowableTopic, drainHolds } from "./drain-state.ts";
import type { Drain } from "./drain-state.ts";

const percentOf = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v && Number.isFinite(n) && n > 0 ? n : d;
};

/**
 * A plan's name by its key: the account's rate-limit tier (`.claude.json`
 * `oauthAccount.organizationRateLimitTier`), else its organization type. A key with no
 * entry is named from the key itself (planLabel), so a new tier reads as a plan. The lines no longer follow the plan (RISA-1402): every plan drains and
 * stops at the same lines (drainSettings).
 */
export const PLAN_LABELS: Record<string, string> = {
  default_claude_max_20x: "Max 20x",
  default_claude_max_5x: "Max 5x",
  default_claude_pro: "Pro",
  claude_pro: "Pro",
  claude_max: "Max",
};

/**
 * A plan key's name: PLAN_LABELS', else the key without a leading `default_` and `claude_`,
 * `_` as spaces, first letter capitalised (`default_claude_ultra` is "Ultra"); the key when
 * nothing is left (RISA-1656).
 */
export function planLabel(key: string): string {
  if (Object.hasOwn(PLAN_LABELS, key)) return PLAN_LABELS[key];
  const words = key
    .replace(/^default_/, "")
    .replace(/^claude_/, "")
    .replace(/_/g, " ")
    .trim();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

/** An account's plan (planOf). */
export type Plan = { key: string; label: string };

/**
 * The lower drain line of the two windows (drainSettings' `drain`), now, whatever PLAN: what
 * fleet/state-accounts.ts takes its headroom from (it reads the machine config, as drainSettings).
 */
export const drainLineFor = (_plan?: Plan | null, env: Record<string, string | undefined> = process.env) =>
  drainSettings(env).drain;

/**
 * ACCOUNT's plan (its folder, absolute or `~/…`; null for the default one) and its label here.
 * Null when its program doesn't say.
 */
export function planOf(
  account: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): Plan | null {
  const key = accountsProgram().account.plan(account, env);
  return key === null ? null : { key, label: planLabel(key) };
}

/**
 * The usage lines the machine config sets (`usage`: machine.ts usageLinesOf), read now, so
 * an edit counts at the next call; the defaults (machine.ts USAGE_LINES) with none, or with
 * one that doesn't load (`machine.ts check` names its problems). ENV names the file
 * (RISA_MACHINE_CONFIG, HOME) over the process's own.
 */
export function configuredLines(env: Record<string, string | undefined> = process.env): UsageLines {
  try {
    return usageLinesOf(loadMachineConfig({ env: { ...process.env, ...env } }));
  } catch {
    return usageLinesOf(null);
  }
}

/** "5h 98%, 7d 99%", or "98%" when both windows' lines are the same. */
const sayLines = (w: WindowLines) =>
  w.fiveHour === w.weekly ? `${w.fiveHour}%` : `5h ${w.fiveHour}%, 7d ${w.weekly}%`;

/**
 * The lines and the switch, from the environment and LINES (default: the machine config's,
 * read now: configuredLines). Each window has its own drain and stop line; RISA_USAGE_DRAIN
 * and RISA_USAGE_STOP, when set, are both windows' and win over the config. A drain line is
 * never above its window's stop line. `drain` and `stop` are the lower of the two windows'
 * (what a caller with one number reads); `lines` each window's; `line` names a line that isn't
 * the default ("RISA_USAGE_DRAIN: drain line 80%", "machine config: drain lines 5h 97%, 7d
 * 99%"), else null. The plan no longer moves the lines (RISA-1402): PLAN is ignored.
 */
export function drainSettings(
  env: Record<string, string | undefined> = process.env,
  _plan: Plan | null = null,
  lines: UsageLines = configuredLines(env),
) {
  const set = percentOf(env.RISA_USAGE_DRAIN, 0);
  const setStop = percentOf(env.RISA_USAGE_STOP, 0);
  const stop = {
    fiveHour: setStop || lines.stop.fiveHour,
    weekly: setStop || lines.stop.weekly,
  };
  const drain = {
    fiveHour: Math.min(set || lines.drain.fiveHour, stop.fiveHour),
    weekly: Math.min(set || lines.drain.weekly, stop.weekly),
  };
  const preset = usageLinesOf(null);
  const moved = (a: WindowLines, b: WindowLines) => a.fiveHour !== b.fiveHour || a.weekly !== b.weekly;
  const by = set
    ? "RISA_USAGE_DRAIN"
    : moved(drain, preset.drain) || moved(stop, preset.stop)
      ? setStop
        ? "RISA_USAGE_STOP"
        : "machine config"
      : null;
  const word = drain.fiveHour === drain.weekly ? "drain line" : "drain lines";
  return {
    drain: Math.min(drain.fiveHour, drain.weekly),
    stop: Math.min(stop.fiveHour, stop.weekly),
    lines: { drain, stop },
    off: env.RISA_USAGE_WATCH === "off",
    line: by && `${by}: ${word} ${sayLines(drain)}`,
  };
}

/** The files whose failed read was said: once per process. */
const said = new Set<string>();

/** The stored allowance (`dispatch --allow`, .loops/.drain-allow): its topic, or null when none. */
export function readAllowance(file: string | null | undefined) {
  if (!file) return null;
  let text;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR" && !said.has(file)) {
      said.add(file);
      console.error(`drain-facts: reading ${file} failed: ${message}`);
    }
    return null;
  }
  return allowableTopic(text) ? text : null;
}

/**
 * The account a session with no reading is judged by: its program's own, for one
 * whose record's CLI has one, else ACCOUNT (the dispatcher's own). Pure but for ENV.
 */
export function fallbackAccount(
  cli: string | null | undefined,
  account: string | null,
  env: Record<string, string | undefined> = process.env,
) {
  return onOwnAccount(cli)?.account.key(env) ?? account;
}

/**
 * Each session's drain, from its own account's readings only. A session's account is its
 * reading's (`account`, absent for Claude Code's default); one with no reading takes ACCOUNT
 * (the dispatcher's own: envAccount), or its program's own (CLIS, its
 * record's `cli`: fallbackAccount). With PLANOF, each account's lines are
 * drainSettings' over ENV (the same on every plan since RISA-1402). Pure but for what PLANOF
 * and drainSettings read. READINGS: every session's (usage's readReadings); NAMES: the sessions.
 * BACKUP: whether a session on an account has a usable backup (drainDecision's `backup`): the
 * current one with a usable target, the one a swap left, for a session whose folder follows
 * the current account (a pinned one never moves).
 */
export function sessionDrains(
  readings: Readings,
  names: string[],
  {
    account = null,
    clis = {},
    planOf: planFor,
    env = {},
    backup: backupFor,
    ...opts
  }: Omit<DrainOpts, "backup"> & {
    account?: string | null;
    /** Each session's CLI, its record's `cli` (the default program when absent). */
    clis?: Record<string, string | null | undefined>;
    planOf?: (account: string | null) => Plan | null;
    env?: Record<string, string | undefined>;
    backup?: (account: string | null, session: string) => boolean;
  },
): Record<string, Drain> {
  const byAccount = new Map<string, Drain>();
  const out: Record<string, Drain> = {};
  for (const name of names) {
    const a = sessionAccount(readings, name, fallbackAccount(clis[name], account, env));
    const backup = backupFor?.(a, name) === true;
    const key = JSON.stringify([a, backup]);
    let d = byAccount.get(key);
    if (!d) {
      // A program's own account has no plan (the lines are the same on every plan).
      const own = planFor ? drainSettings(env, isOwnAccount(a) ? null : planFor(a)) : null;
      const { usage } = accountReading(readings, a, { now: opts.now, staleMs: opts.staleMs });
      d = drainDecision(usage, {
        ...opts,
        ...(own ? { drain: own.drain, stop: own.stop, lines: own.lines, line: own.line } : {}),
        ...(backup ? { backup: true } : {}),
      });
      byAccount.set(key, d);
    }
    out[name] = d;
  }
  return out;
}

/** The swap's grace from ENV (RISA_SWAP_GRACE_MIN, minutes), in ms. */
export const swapGraceMs = (env: Record<string, string | undefined> = process.env) =>
  percentOf(env.RISA_SWAP_GRACE_MIN, SWAP_GRACE_MIN) * 60_000;

/** The drain state from the readings in DIR, for scripts, at the lines read now (drainSettings). */
export function readDrain(
  dir: string | null,
  {
    now = Date.now(),
    env = process.env,
    allow = null,
    cli = null,
  }: {
    now?: number;
    env?: Record<string, string | undefined>;
    allow?: string | null;
    cli?: string | null;
  } = {},
) {
  const staleMs = staleMsOf(env);
  const settings = drainSettings(env);
  const reading = readUsage(dir, { now, env, account: fallbackAccount(cli, envAccount(env), env) });
  return drainDecision(reading, { ...settings, now, staleMs, allow });
}

/** Why a held drain refuses a new slice worktree (`check`'s line, drainCheck's). */
const drainRefusal = (d: Drain, cli: string | null) =>
  `${usageWord(cli)} is ${d.state}: ${d.why}; no new slice worktree until it resets (RISA_USAGE_WATCH=off overrides; while draining, ${toolCmd.prd} dispatch --allow <topic> lets one topic past)`;

/**
 * `check`'s refusal of a new slice worktree of TOPIC, judged by CLI's usage with the allowance in
 * ALLOW_FILE, or null: no drain holds it, or no reading can be had (watching never hurts the work).
 */
export function drainCheck(topic: string, allowFile: string | null, cli: string | null) {
  let d: Drain;
  try {
    d = readDrain(usageDirOf(), { allow: readAllowance(allowFile), cli });
  } catch {
    // fallback: a reading that can't be had never refuses (watching never hurts the work)
    return null;
  }
  return drainHolds(d, topic) ? drainRefusal(d, cli) : null;
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--cli");
  const cliArg = at >= 0 ? argv.splice(at, 2)[1] : null;
  const [cmd = "", topic = "", allowFile = ""] = argv;
  if ((at >= 0 && !cliArg) || unknownProgram(cliArg)) {
    console.error("usage: drain-facts.ts check [--cli <program>] [<topic> [<allow-file>]]");
    process.exit(2);
  }
  if (cmd === "check") {
    const why = drainCheck(topic, allowFile, cliArg);
    if (why === null) process.exit(0);
    process.stdout.write(`${why}\n`);
    process.exit(3);
  }
  const plan = planOf(envAccount(process.env));
  const { lines, line } = drainSettings(process.env, plan);
  const d = readDrain(usageDirOf());
  const said = `${line ? `${line}; ` : ""}drain lines ${sayLines(lines.drain)}; stop lines ${sayLines(lines.stop)}`;
  if (cmd === "--json")
    process.stdout.write(`${JSON.stringify({ ...d, plan, lines, line: said }, null, 2)}\n`);
  else if (cmd === "") process.stdout.write(`Drain: ${d.state}: ${d.why}\nLine: ${said}\n`);
  else {
    console.error("usage: drain-facts.ts [--json] | check [<topic> [<allow-file>]]");
    process.exit(2);
  }
}
