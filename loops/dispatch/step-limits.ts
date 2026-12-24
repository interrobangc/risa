// The usage limits as steps of the tick (RISA-5075), before the pick: the drain each session is judged by and the
// account swap (scheduling's rules, on drain-reading.ts's facts), the account a start takes, and the dead sessions
// that wait for the resume.
import { loadMachineConfig } from "../config/machine.ts";
import { adapters, onOwnAccount } from "../providers/door.ts";
import { countsAs } from "../roles/door.ts";
import { accountNameOf, drainSettings, stalledSessions, startAccountOf } from "../scheduling/door.ts";
import { agentFor } from "../sessions/door.ts";
import { readReadings } from "../usage/door.ts";
import { accountStateAt, accountsNow, autoSwapOf, drainOf, swapOf } from "./drain-reading.ts";
import type { AccountsNow } from "./drain-reading.ts";
import { loginsOf } from "./login-check.ts";
import type { KeepOpenFacts } from "./keep-alive.ts";
import type { FleetDigest } from "./project-load.ts";
import type { Say, Step, StepFacts } from "./step.ts";

type Paths = StepFacts["p"];
type Gathered = StepFacts["g"];
const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Into FACTS the drain of each program with an account of its own, and the kinds whose role runs on one: judged by it. */
function readOwnDrains(p: Paths, g: Gathered, env: NodeJS.ProcessEnv, acct: AccountsNow, say: Say) {
  const { facts } = g;
  for (const { id, label } of adapters().filter((a) => !a.can.accounts)) {
    const own = drainOf(p, g, env, acct.account, false, id);
    // One logged out holds its kinds as a drain does (RISA-4269).
    const out = acct.logins?.all.find((l) => l.own === id && l.loggedIn === false);
    facts.ownDrains[id] =
      out && own.state !== "limited"
        ? { state: "draining", why: `${label} is logged out (run ${out.line})`, allow: null }
        : { state: own.state, why: own.why, allow: own.allow ?? null };
  }
  let machine = null;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    say(`drain: loading the machine config failed: ${wordsOf(e)}`);
  }
  for (const kind of ["prd", "plan"]) {
    const own = onOwnAccount(agentFor(countsAs(kind).machine, machine).cli);
    if (own) facts.ownKinds[kind] = own.id;
  }
}

/**
 * The usage limits: the drain decision (scheduling's; near a limit nothing new opens, past it
 * nothing opens a claude), into G's `facts.drain`, and the account swap: a managed session still on the
 * old account holds the pick as draining (no start, plan or reopen; no allowance past it).
 */
export function limitsOf(p: Paths, g: Gathered, env: NodeJS.ProcessEnv, say: Say) {
  const facts = g.facts;
  // With the machine config's `accounts`, judged by the current account (the one new sessions open on).
  const acct = accountsNow(env);
  try {
    acct.logins = loginsOf(p.main, { env, now: facts.now });
  } catch (e) {
    say(`login: ${wordsOf(e)}`);
  }
  // The automatic swap (autoSwapDecision): a usable backup makes the stop line drain.
  let auto: ReturnType<typeof autoSwapOf> = null;
  try {
    auto = autoSwapOf(p, g, env, acct);
  } catch (e) {
    say(`account swap: ${wordsOf(e)}`);
  }
  const drain = drainOf(p, g, env, acct.account, auto?.backup.has(acct.account) ?? false);
  facts.drain = { state: drain.state, why: drain.why, allow: drain.allow ?? null };
  readOwnDrains(p, g, env, acct, say);
  let swap: ReturnType<typeof swapOf> = null;
  let swapError: string | null = null;
  try {
    swap = swapOf(p, g, env, acct);
  } catch (e) {
    swapError = `account swap: ${wordsOf(e)}`;
  }
  const limited = drain.state === "limited";
  const holding = Boolean(swap?.step.holding) && !limited;
  if (swap && holding)
    facts.drain = {
      state: "draining",
      why: drain.state === "normal" ? swap.step.why : `${drain.why}; ${swap.step.why}`,
      allow: null,
    };
  /** The drain a resume waits for: the swap's hold too, so nothing reopens while old-account sessions hand off (RISA-1146). */
  const resumeDrain = holding ? { ...drain, ...facts.drain } : drain;
  return { acct, auto, drain, swap, swapError, limited, resumeDrain };
}

export const limitsStep: Step<object, ReturnType<typeof limitsOf>> = {
  name: "usage",
  runs: () => true,
  fails: "throws",
  step: ({ p, g, env }, _earlier, say) => limitsOf(p, g, env, say),
};

type Picked = ReturnType<typeof startAccountOf>;
/** The account a start opens on, picked once a tick, when it is first asked for: for the claim and for the record. */
export type StartAccount = {
  /** The account TOPIC's start opens on; null: none, or none could be picked (said once). */
  of: (topic: string) => Picked;
  /** Its name, else the current account's. */
  nameOf: (topic: string) => string;
  /** The one picked so far, none asked for now. */
  picked: () => Picked | undefined;
  /** The pick itself, read anew and thrown on: what the login's question asks. */
  other: () => Picked;
};

/** Picks nothing itself. Its failure's line is said when an account is first asked for. */
export const startAccountStep: Step<{ fleet: FleetDigest | null; acct: AccountsNow }, StartAccount> = {
  name: "start account",
  runs: ({ hubDown }) => !hubDown,
  fails: "throws",
  step({ p, g, env }, { fleet, acct }, say) {
    let opensOn: Picked | undefined;
    const other = () => startAccountOf(p, { fleet, env, now: g.facts.now, acct });
    const of = (topic: string) => {
      if (opensOn !== undefined) return opensOn;
      try {
        opensOn = other();
      } catch (e) {
        opensOn = null;
        say(`  prd-${topic}: no account picked (${wordsOf(e)})`);
      }
      return opensOn;
    };
    return {
      of,
      nameOf: (topic) => of(topic)?.account.name ?? accountNameOf(acct.account, env),
      picked: () => opensOn,
      other,
    };
  },
};

/** The account state as this tick read it: a keep-alive open checks it again (RISA-2574). */
export const accountStateStep: Step<object, KeepOpenFacts> = {
  name: "account state",
  runs: ({ hubDown }) => !hubDown,
  fails: "throws",
  step: ({ env }) => ({ accountAt: accountStateAt(env) }),
};

/**
 * A dead session stalled on a limit still ahead (its own account's) waits for the resume, marked in the facts;
 * with the usage watch off (RISA_USAGE_WATCH=off) none does: the pick reopens it.
 */
export const stalledStep: Step<object, void> = {
  name: "tick",
  runs: ({ hubDown }) => !hubDown,
  fails: "throws",
  step({ p, g, env }, _earlier, say) {
    let stalls: Set<string> = new Set();
    try {
      if (p.usage && !drainSettings(env).off) stalls = stalledSessions(readReadings(p.usage), g.facts.now);
    } catch (e) {
      say(`tick: the usage readings couldn't be read: ${wordsOf(e)}`);
    }
    for (const s of g.facts.sessions) if (!s.live && stalls.has(s.name)) s.stalled = true;
  },
};
