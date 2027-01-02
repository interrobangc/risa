// The usage limits as steps of the tick (RISA-5075), before the pick: the drain each session is judged by and the
// account swap (scheduling's rules, on drain-reading.ts's facts), the account a start takes, and the dead sessions
// that wait for the resume.
import { loadConfig } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import {
  CONFIG_DIR_VAR,
  Refusal,
  accountChoice,
  adapters,
  onOwnAccount,
  recordFirst,
} from "../providers/door.ts";
import { countsAs } from "../roles/door.ts";
import {
  accountNameOf,
  drainSettings,
  ownProgram,
  readAllowance,
  stalledSessions,
  startAccountOf,
  worktreeOf,
} from "../scheduling/door.ts";
import { programFor, readRecord } from "../sessions/door.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { readReadings } from "../usage/door.ts";
import { accountStateAt, accountsNow, autoSwapOf, drainOf, swapOf } from "./drain-reading.ts";
import type { AccountsNow } from "./drain-reading.ts";
import { loginsOf, outWords } from "./login-check.ts";
import type { KeepOpenFacts } from "./keep-alive.ts";
import { limitMet, modelLimitWhere, opensAt } from "./model-limit.ts";
import type { FleetDigest } from "./project-load.ts";
import { choiceConfigs, choiceOf } from "./start-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";

type Paths = StepFacts["p"];
type Gathered = StepFacts["g"];
const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Into FACTS the program with an account of its own that each kind's role runs on, and that of each topic whose
 * orchestrator or planner starts on another one (null: on the accounts), as its launch chooses it (start-door.ts, RISA-5425): judged by that
 * program's drain and login.
 */
function readPrograms(g: Gathered, env: NodeJS.ProcessEnv, say: Say) {
  const { facts } = g;
  const tried = <T>(what: string, read: () => T): T | null => {
    try {
      return read();
    } catch (e) {
      say(`drain: loading the ${what} config failed: ${wordsOf(e)}`);
      return null;
    }
  };
  const machine = tried("machine", () => loadMachineConfig({ env }));
  const config = tried("project", () => loadConfig({ env }).config);
  const refused = new Set<string>();
  /** The program of WHAT's start, as CHOICE says; undefined for a model no program runs: its start says so, and its drain is the default one's. */
  const programOn = (what: string, choice: () => { cli: string }) => {
    try {
      return onOwnAccount(choice().cli)?.id ?? null;
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      // A machine's entry refused for a kind is refused for each of its topics: said once.
      if (!refused.has(e.message)) say(`drain: ${what}: ${e.message}`);
      refused.add(e.message);
      return undefined;
    }
  };
  for (const kind of ["prd", "plan"] as const) {
    const own = programOn(kind, () => programFor({ role: countsAs(kind).machine, machine }));
    if (own) facts.ownKinds[kind] = own;
    for (const row of facts.rows ?? []) {
      const name = `${kind}-${row.topic}`;
      const record = g.records.find((r) => r.name === name)?.record ?? null;
      const its = programOn(name, () => choiceOf(kind, row, record, { config, machine }));
      if (its !== undefined && its !== (own ?? null)) facts.ownTopics = { ...facts.ownTopics, [name]: its };
    }
  }
}

/**
 * The programs whose login a start or a reopen here may need, by FACTS: the kinds', the topics' that start on
 * another, and those recorded for the sessions of a worktree here, which go on there unless their role moved.
 */
export function programsInUse(
  facts: Pick<Gathered["facts"], "ownKinds" | "ownTopics" | "worktrees" | "sessions">,
): (string | null)[] {
  const here = new Set(
    (facts.worktrees ?? []).map((w) => {
      const its = worktreeOf(w);
      return its && `${its.kind}-${its.topic}`;
    }),
  );
  const recorded = (facts.sessions ?? []).filter((s) => here.has(s.name)).map((s) => s.own ?? null);
  return [...Object.values(facts.ownKinds), ...Object.values(facts.ownTopics ?? {}), ...recorded];
}

/** Into FACTS the drain of each program with an account of its own. */
function readOwnDrains(p: Paths, g: Gathered, env: NodeJS.ProcessEnv, acct: AccountsNow) {
  const { facts } = g;
  for (const { id, label } of adapters().filter((a) => !a.can.accounts)) {
    const own = drainOf(p, g, env, acct.account, false, id);
    // One logged out holds its kinds as a drain does (RISA-4269).
    const out = acct.logins?.all.find((l) => l.own === id && l.loggedIn === false);
    facts.ownDrains[id] =
      out && own.state !== "limited"
        ? { state: "draining", why: `${label} ${outWords(out)} (run ${out.line})`, allow: null }
        : { state: own.state, why: own.why, allow: own.allow ?? null };
  }
}

/**
 * Into FACTS the drain of the account the repo pins for each kind's role (RISA-5403): what its start or reopen
 * opens on, whatever the current account's use and with no swap to wait for. None under a fleet lock, which wins
 * over a pin, or with RISA_CLAUDE_CONFIG_DIR, which the current account's drain is already judged on.
 */
function readPinDrains(p: Paths, g: Gathered, env: NodeJS.ProcessEnv, acct: AccountsNow, say: Say) {
  if (acct.lock || env[CONFIG_DIR_VAR]) return;
  for (const kind of ["prd", "plan"] as const) {
    try {
      const choice = accountChoice({ main: p.main, pin: countsAs(kind).login, env });
      if (!choice || recordFirst(choice)) continue;
      const { state, why, allow = null } = drainOf(p, g, env, choice.dir);
      g.facts.pinDrains[kind] = { state, why, allow };
    } catch (e) {
      say(`drain: the account pinned for ${kind} couldn't be read: ${wordsOf(e)}`);
    }
  }
}

/** Whether this outage's unread fleet lock was said: once, not each tick, till it is read. */
let lockSaid = false;

/**
 * The usage limits: the drain decision (scheduling's; near a limit nothing new opens, past it
 * nothing opens a claude), into G's `facts.drain`, and the account swap: a managed session still on the
 * old account holds the pick as draining (no start, plan or reopen; no allowance past it). LOCK "unread": the
 * fleet's lock isn't read here (a dry run); unset: it is read now.
 */
export function limitsOf(
  p: Paths,
  g: Gathered,
  env: NodeJS.ProcessEnv,
  say: Say,
  fleet: FleetDigest | null = null,
  lock?: "unread",
) {
  const facts = g.facts;
  // With the machine config's `accounts`, judged by the current account (the one new sessions open on).
  const acct = accountsNow(env, lock);
  readPrograms(g, env, say);
  try {
    acct.logins = loginsOf(p.main, { env, now: facts.now, used: programsInUse(facts) });
  } catch (e) {
    say(`login: ${wordsOf(e)}`);
  }
  // The automatic swap (autoSwapDecision): a usable backup makes the stop line drain.
  let auto: ReturnType<typeof autoSwapOf> = null;
  try {
    auto = autoSwapOf(p, g, env, acct, fleet);
  } catch (e) {
    say(`account swap: ${wordsOf(e)}`);
  }
  const drain = drainOf(p, g, env, acct.account, auto?.backup.has(acct.account) ?? false);
  facts.drain = { state: drain.state, why: drain.why, allow: drain.allow ?? null };
  // The fleet locked to an account this machine doesn't list (RISA-2660): nothing opens here, as near a limit,
  // whatever this machine's own account reads (RISA-5374).
  // A machine that lists it picks the start for itself: nothing is offered.
  if (acct.lock && !acct.lock.listed) {
    const why = `the fleet is locked to the account ${acct.lock.name}, which this machine doesn't list`;
    facts.drain =
      drain.state === "normal"
        ? { state: "draining", why, allow: null, unlisted: why }
        : { ...facts.drain, why: `${drain.why}; ${why}`, unlisted: why };
  }
  readOwnDrains(p, g, env, acct);
  readPinDrains(p, g, env, acct, say);
  let swap: ReturnType<typeof swapOf> = null;
  let swapError: string | null = null;
  try {
    swap = swapOf(p, g, env, acct);
  } catch (e) {
    swapError = `account swap: ${wordsOf(e)}`;
  }
  if (!acct.lockUnread) lockSaid = false;
  else if (!lockSaid && (auto?.held || swap)) {
    lockSaid = true;
    say(
      `account swap: ${swap ? "nothing is ended for it" : "none is made"}: whether the fleet is locked to an account isn't known (${lock ? "a dry run doesn't read it" : "the hub couldn't be read"})`,
    );
  }
  const limited = drain.state === "limited";
  const holding = Boolean(swap?.step.holding) && !limited;
  if (swap && holding)
    facts.drain = {
      ...facts.drain,
      state: "draining",
      why: drain.state === "normal" ? swap.step.why : `${drain.why}; ${swap.step.why}`,
      allow: null,
    };
  /** The drain a resume waits for: the swap's hold too, so nothing reopens while old-account sessions hand off (RISA-1146). */
  const resumeDrain = holding ? { ...drain, ...facts.drain } : drain;
  return { acct, auto, drain, swap, swapError, limited, resumeDrain };
}

export const limitsStep: Step<{ fleet?: FleetDigest | null }, ReturnType<typeof limitsOf>> = {
  name: "usage",
  runs: () => true,
  fails: "throws",
  // A dry run reads no fleet lock, and with no hub there is none (RISA-5607).
  step: ({ p, g, env, mode }, { fleet }, say) =>
    limitsOf(p, g, env, say, fleet ?? null, mode.dryRun && hubConfigured(env) ? "unread" : undefined),
};

type Picked = ReturnType<typeof startAccountOf>;
/** A pick that names an account: never the answer that none has room. */
export type Opened = Extract<NonNullable<Picked>, { account: unknown }>;
/** PICKED when it names an account. */
export const openedOf = (picked: Picked | undefined): Opened | null =>
  picked && "account" in picked ? picked : null;

/** The account a start opens on, picked once a tick for each kind and allowance, when it is first asked for: for the claim and for the record. */
export type StartAccount = {
  /**
   * The account TOPIC's start opens on, a wave's unless KIND says a plan's; `{ none }`: accounts are in use and none
   * has room; `{ unlisted }`: the repo pins one this machine doesn't list; null: none is chosen here, or the pick failed (said once).
   */
  of: (topic: string, kind?: "prd" | "plan") => Picked;
  /** Whether TOPIC's planner leaves the account it would open on: that is logged out (RISA-4269), or its model's own limit is spent there (RISA-5612). */
  planMoves: (topic: string) => boolean;
  /** Why TOPIC's start or plan has no account its model's own limit leaves room on; null: it has one, or its model met no limit. */
  modelHeld: (topic: string, kind: "prd" | "plan") => string | null;
  /** Its name, a planner's own where KIND says a plan; null when no account has room, or for a pinned one without a name here; where accounts aren't chosen, the current account's. */
  nameOf: (topic: string, kind?: "prd" | "plan") => string | null;
  /** The name of the account a session of TOPIC's that is reopened launches on: its record's, else the one any launch takes. */
  backOn: (topic: string) => string;
  /** Whether TOPIC's start has an account with room here, and why not. */
  room: (topic: string) => { ok: boolean; why: string | null };
  /** The one picked so far, none asked for now. */
  picked: () => Picked | undefined;
  /** The pick itself, read anew and thrown on: what the login's question asks. Null with none usable. */
  other: () => Opened | null;
};

/** Picks nothing itself. Its failure's line is said when an account is first asked for. */
export const startAccountStep: Step<{ fleet: FleetDigest | null; acct: AccountsNow }, StartAccount> = {
  name: "start account",
  runs: ({ hubDown }) => !hubDown,
  fails: "throws",
  step({ p, g, env }, { fleet, acct }, say) {
    let opensOn: Picked | undefined;
    const picks = new Map<string, Picked>();
    const { now } = g.facts;
    const read = (ask: { role?: string; allowed?: boolean; model?: string } = {}) =>
      startAccountOf(p, { fleet, env, now, acct, ...ask });
    const watched = !drainSettings(env).off;
    /** The model TOPIC's start runs on, as its launch chooses it; undefined on a program with an account of its own, or with the usage watch off: no model's limit counts. */
    const modelFor = (topic: string, kind: "prd" | "plan") => {
      if (!watched || ownProgram(g.facts, kind, topic) !== null) return undefined;
      const row = (g.facts.rows ?? []).find((r) => r.topic === topic);
      const record = (g.records ?? []).find((r) => r.name === `${kind}-${topic}`)?.record ?? null;
      try {
        return choiceOf(kind, row, record, choiceConfigs(env)).model;
      } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        // fallback: a model no program runs has no limit, and its start says so (readPrograms did, too)
        return undefined;
      }
    };
    /** The limit of MODEL on the account a session of KIND opens on where none is picked for it. */
    const spentAt = (kind: "prd" | "plan", model: string | undefined) =>
      model ? modelLimitWhere({ p, kind, model, current: acct.account, env, now }) : null;
    /** The same for TOPIC's start; one that can't be read is said, and holds nothing. */
    const spentSaid = (topic: string, kind: "prd" | "plan", model: string | undefined) => {
      try {
        return spentAt(kind, model);
      } catch (e) {
        say(`  ${kind}-${topic}: its model's limit wasn't read (${wordsOf(e)})`);
        return null;
      }
    };
    /** Whether the account a planner opens on is logged out. */
    const planOut = Boolean(acct.logins?.of("plan").out);
    let met: ReturnType<typeof limitMet> | undefined;
    const pickFor = (topic: string, kind: "prd" | "plan"): Picked => {
      // The topic the user let past the drain line (`dispatch --allow`): a wave's alone. The stored one, as
      // the facts' says nothing while the current account, not always the one judged here, is under its line.
      const allowed = kind === "prd" && readAllowance(p.allow) === topic;
      // An orchestrator on a program with an account of its own (ownProgram) isn't held by these accounts:
      // with none of them usable, none is chosen and its start goes on, judged by its own drain.
      const own = ownProgram(g.facts, kind, topic) !== null;
      let key = `${kind}:${topic}`;
      let picked: Picked;
      let model: string | undefined;
      try {
        model = modelFor(topic, kind);
        key = `${kind}:${allowed}:${own}:${model ?? ""}`;
        const before = picks.get(key);
        if (before !== undefined) return before;
        picked = read({ role: countsAs(kind).project, allowed, model });
        if (own && picked && "none" in picked) picked = null;
      } catch (e) {
        // A planner that must leave its logged-out account has none then: never opened there.
        picked = kind === "plan" && planOut && !own ? { none: `none could be picked (${wordsOf(e)})` } : null;
        say(`  ${kind}-${topic}: no account picked (${wordsOf(e)})`);
      }
      // Where no account is chosen, the pick failed or an unlisted one is pinned, the launch's own is judged.
      const spent = picked === null || "unlisted" in picked ? spentSaid(topic, kind, model) : null;
      if (spent) picked = { none: `its own ${spent.model} limit is spent` };
      picks.set(key, picked);
      return picked;
    };
    const of = (topic: string, kind: "prd" | "plan" = "prd") => (opensOn = pickFor(topic, kind));
    // Read once a tick: the claim and the launch go by the same answer, whatever a session meets between them.
    const moves = new Map<string, boolean>();
    let planFrom: { account: string | null } | undefined;
    const planMoves = (topic: string) => {
      planFrom ??= { account: opensAt({ main: p.main, kind: "plan", current: acct.account, env }) };
      const known =
        moves.get(topic) ?? (planOut || spentSaid(topic, "plan", modelFor(topic, "plan")) !== null);
      moves.set(topic, known);
      return known;
    };
    return {
      of,
      planMoves,
      modelHeld(topic, kind) {
        const model = modelFor(topic, kind);
        met ??= limitMet({ p, env, now });
        // A logged-out planner's other account is always looked for: the login check knows no model.
        const asks = kind === "plan" && planOut && ownProgram(g.facts, kind, topic) === null;
        if (!asks && !(model && met(model))) return null;
        if (kind === "plan" && !planMoves(topic)) return null;
        const on = pickFor(topic, kind);
        return on && "none" in on ? `no account has room for ${model ?? "it"}: ${on.none}` : null;
      },
      nameOf(topic, kind = "prd") {
        if (kind === "plan" && !planMoves(topic)) return accountNameOf(planFrom?.account ?? null, env);
        const on = of(topic, kind);
        if (on && ("none" in on || "unlisted" in on)) return null;
        return openedOf(on)?.account.name ?? accountNameOf(acct.account, env);
      },
      backOn(topic) {
        // Read now: the lane accounts' step may have moved it this tick.
        const recorded = readRecord(p.sessions, `prd-${topic}`)?.account;
        const at = { main: p.main, kind: "prd" as const, current: acct.account, env };
        return accountNameOf(opensAt({ ...at, recorded: recorded ? String(recorded) : null }), env);
      },
      room(topic) {
        const on = of(topic);
        return on && "none" in on ? { ok: false, why: on.none } : { ok: true, why: null };
      },
      picked: () => opensOn,
      other: () => openedOf(read()),
    };
  },
};

/**
 * Into the facts, the topics waiting for a start or a plan whose model's own limit is spent on every account it may
 * open on (RISA-5612): the pick passes them over and goes on to the next.
 */
export const modelHoldStep: Step<{ opens: Pick<StartAccount, "modelHeld"> }, void> = {
  name: "model limits",
  runs: ({ hubDown }) => !hubDown,
  fails: "said",
  step({ g: { facts } }, { opens }) {
    for (const { topic, state } of facts.rows ?? []) {
      if (state === "done" || state === "hold") continue;
      for (const kind of ["prd", "plan"] as const) {
        const why = opens.modelHeld(topic, kind);
        if (why) facts.modelHeld[kind] = { ...facts.modelHeld[kind], [topic]: why };
      }
    }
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
