// The tick's sub-steps (moved from loops/dispatch.mjs): the move's notices and a down hub,
// the hub outage check and the asks queue, the steps a full tick and the outage tick share,
// the outage tick, and the number knob.
import { dirname, join } from "node:path";
import { frontDoor } from "../commands/launch.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { agentFor } from "../sessions/door.ts";
import {
  REPORT_DAYS,
  createAsk,
  getAsk,
  asksProjectOf,
  drainQueue,
  queueEntries,
} from "../attention/door.ts";
import { moveNote } from "../attention/asks-import.ts";
import { defaultHub, thisMachine } from "../store/live-backend.ts";
import { formatPick } from "./dispatch-pick.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { onHub as backlogOnHub } from "../../backlog/door.ts";
import { inboxStore, loadConfig, toolCmd } from "../config/config.ts";
import { HERE, HOME_SESSION, PICKUP_TIMEOUT_MS, pickupDue, pickupEvery } from "./base.ts";
import { lockHolder, readState, updateState } from "./state.ts";
import { pause } from "./lock.ts";
import { headlessNames, nowOf, run, setOnRun } from "./run.ts";
import { gather } from "./facts.ts";
import { jobStep } from "./steps.ts";
import { readRecords as readJobRecords } from "../jobs/door.ts";
import { accountsNow, autoSwapOf, drainOf, drainStep, swapOf } from "./drain.ts";
import { resumeActs, resumePrep } from "./resume.ts";
import { inboxKey, recordWatchedInbox, watchLockOf, watchedInbox } from "../messaging/door.ts";
import { watchHolder, watcherAction } from "./watcher.ts";
import { accountNameOf, laneAccountsTick, laneTick } from "./lanes.ts";
import { loginsOf } from "./login-check.ts";
import type { pathsOf } from "./state.ts";
import type { FleetDigest, homeModule } from "./run.ts";
import type { AccountsNow } from "./drain.ts";
import type { Watcher } from "./watcher.ts";
import type { Pick as DispatchPick } from "./dispatch-pick.ts";
import type { Claims } from "../fleet/fleet-claims.ts";
import type { check as outageCheck } from "../store/hub-outage.ts";
import { countsAs } from "../roles/door.ts";
import { adapters, onOwnAccount } from "../providers/door.ts";

// ---- the move's notices and a down hub (fleet-state-3) ----------------------------

/** Whether E is the hub down or too old (hub-db.ts HubDown, HubOld; by name across the bridge). */
export const hubOut = (e: unknown) => {
  const name = (e as any)?.name;
  return name === "HubDown" || name === "HubOld";
};

/** What a marked checkout's tick says, once per outage, when its hub is down (the outage tick). */
export const HUB_DOWN_LINE =
  "asks: the hub is down; running work is tended, nothing starts, plans or reopens";
/** The same, for a hub that answers on an older schema (HubOld). */
export const HUB_OLD_LINE =
  "asks: the hub's schema is older than this release (risa db migrate); running work is tended, nothing starts, plans or reopens";
/** What a moved project's tick says, once per outage, when its backlog command found the hub down (fleet-backlog). */
export const BACKLOG_HUB_DOWN_LINE =
  "backlog: the hub is down; running work is tended, nothing starts, plans or reopens";

/**
 * The outage tick's line for a backlog child's exit 69 (gather's HubDown, `backlog` set):
 * the hub down, BACKLOG_HUB_DOWN_LINE; else (no hub configured here, an old schema) the
 * child's own words, so it names the machine config or the migration, not an outage.
 * said: the child's line
 */
export const backlogOutageLine = (said: string) =>
  /^backlog: the hub is down\b/.test(said)
    ? BACKLOG_HUB_DOWN_LINE
    : `backlog: ${said.replace(/^backlog: /, "")}; running work is tended, nothing starts, plans or reopens`;

/**
 * Whether the project ENV's config names has its backlog on the hub (storage/homes.ts
 * onHub, the switch in the store's clone, no fetch); an unreadable config or store: not.
 */
export function backlogOnHubOf(env: NodeJS.ProcessEnv) {
  try {
    return backlogOnHub(loadConfig({ env }).config, { fetch: false, env });
  } catch (e) {
    console.error(
      `tick-steps: reading whether the backlog is on the hub failed: ${e instanceof Error ? e.message : String(e)}`,
    );
    return false;
  }
}

const DAY_MS = 86_400_000;

/**
 * The move's notices (attention/asks-import.ts moveNote): a checkout with a hub whose asks are still in
 * files, or a moved one holding ask files nobody sends (strays). Each condition's line is said
 * once (`moveNotice` in the state: its kind, its key, the report filed) and filed as a report
 * (topic `dispatch`) through the store; one done (expired or dismissed) while the condition
 * holds is filed again, at most once per REPORT_DAYS. Away from home an unmarked folder's files
 * reach nobody: its report goes to the hub directly (HUB, default defaultHub), once home has
 * moved (`asks.state`), under this machine's name; before that, or with the hub down, nothing
 * is filed and the next tick tries again. A dry run prints the line and records nothing. It
 * moves nothing.
 */
export function moveNoticeStep(
  p: ReturnType<typeof pathsOf>,
  {
    dryRun,
    env,
    now,
    away,
    hub,
    out,
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    now: number;
    away: boolean;
    hub: ((op: string, args?: any) => any) | null;
    out: (l: string) => void;
  },
) {
  let note;
  try {
    note = moveNote(p.asks, { env });
  } catch (e) {
    out(`asks: couldn't read the asks folder (${e instanceof Error ? e.message : String(e)})`);
    return;
  }
  const prev = readState(p.state).moveNotice ?? null;
  if (!note) {
    if (prev && !dryRun) updateState(p.state, (s) => void delete s.moveNotice);
    return;
  }
  const kind = "strays" in note ? "strays" : "unmoved";
  const key = "strays" in note ? note.strays.join(", ") : "unmoved";
  const line =
    kind === "unmoved"
      ? `asks: still in files; run ${toolCmd.prd} asks --move in this checkout`
      : `asks: ${key} filed as files after the move, unseen; run ${toolCmd.prd} asks --move`;
  if (dryRun) {
    out(line);
    return;
  }
  const same = prev?.kind === kind && prev?.key === key;
  if (!same) out(line);
  const entry: { kind: string; key: string; report?: { id: string; at: number; hub?: boolean } } = same
    ? prev
    : { kind, key };
  const save = () => updateState(p.state, (s) => void (s.moveNotice = entry));
  const toHub = kind === "unmoved" && away;
  const call = () => hub ?? defaultHub(env);
  const filed = entry.report;
  if (filed) {
    // One report at a time: another only once this one is done and REPORT_DAYS have passed.
    if (now - filed.at < REPORT_DAYS * DAY_MS) return void (same || save());
    let done = false;
    try {
      const a = filed.hub
        ? call()("asks.get", { project: asksProjectOf(p.asks, env), id: filed.id })
        : getAsk(p.asks, filed.id);
      const ask = filed.hub ? a?.ask : a;
      done = !a || Boolean(a.archived) || Boolean(ask?.doneAt);
    } catch (e) {
      // read again next tick
      out(`tick-steps: reading report ${filed.id} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!done) return void (same || save());
  }
  const text =
    kind === "unmoved"
      ? `The asks of ${p.main} are still in files while a hub is configured: run ${toolCmd.prd} asks --move in that checkout to move them to the hub.`
      : `The asks folder of ${p.main} holds ask files filed after its move to the hub, unseen there (${key}): run ${toolCmd.prd} asks --move in that checkout to send them.`;
  try {
    if (toHub) {
      const project = asksProjectOf(p.asks, env);
      const hubCall = call();
      if (!hubCall("asks.state", { project })?.home) return void save();
      const at = new Date(now).toISOString();
      const ask = {
        kind: "report",
        session: DISPATCH_SESSION,
        topic: "dispatch",
        text,
        options: [],
        recommended: null,
        defaults: false,
        defaultAt: null,
        askedAt: at,
        answer: null,
        answeredAt: null,
        defaulted: false,
        doneAt: null,
      };
      const r = hubCall("asks.create", { project, machine: thisMachine(env), ask });
      entry.report = { id: r.id, at: now, hub: true };
    } else {
      const a = createAsk(p.asks, {
        kind: "report",
        topic: "dispatch",
        session: DISPATCH_SESSION,
        text,
        now,
      });
      entry.report = { id: a.id, at: now };
    }
  } catch (e) {
    // The hub down while filing on it: nothing filed, the next tick tries again.
    if (!(toHub && hubOut(e)))
      out(
        `asks: couldn't file the report (${e instanceof Error ? e.message : String(e)}); the next tick tries again`,
      );
  }
  save();
}

// ---- the hub outage check and the asks queue (fleet-state-3-2) ----------------------

/**
 * The hub outage check (store/hub-outage.ts check): a raise or a clear is one line, as the
 * watchdog says it; an error is one line and the tick goes on.
 */
export function outageStep(
  check: typeof outageCheck,
  { env, out }: { env: NodeJS.ProcessEnv; out: (l: string) => void },
) {
  try {
    const o = check({ env, now: nowOf(env) });
    if (o.raised)
      out(`hub: down since ${o.state?.since}, ${o.state?.failures} checks failed: starts and landings wait`);
    if (o.cleared) out("hub: back");
  } catch (e) {
    out(`hub: couldn't check (${e instanceof Error ? e.message : String(e)})`);
  }
}

/**
 * File a marked checkout's queued asks (asks-store.ts drainQueue, through HUB or the store's
 * own hub), one line naming each q<n> and its a<n>, one per refusal. Nothing queued: no hub
 * call. A down or old hub: no line. A dry run files nothing and says what it would.
 */
export function queueStep(
  p: ReturnType<typeof pathsOf>,
  {
    dryRun,
    env,
    hub,
    out,
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    out: (l: string) => void;
    hub: ((op: string, args?: any) => any) | null;
  },
) {
  try {
    if (dryRun) {
      const waiting = queueEntries(p.asks).filter((q) => !q.hubId && q.refused == null);
      if (waiting.length)
        out(`asks: would file ${waiting.length} queued (${waiting.map((q) => q.id).join(", ")})`);
      return;
    }
    // A test's fixed clock pins every entry; otherwise the drain reads the clock per entry (RISA-1867).
    const r = drainQueue(p.asks, {
      env,
      hub: hub ?? undefined,
      ...(env.RISA_CLOCK_FILE ? { now: nowOf(env) } : {}),
    });
    if (r.filed.length)
      out(`asks: filed ${r.filed.length} queued (${r.filed.map((f) => `${f.from} as ${f.to}`).join(", ")})`);
    for (const x of r.refused) out(`asks: ${x.id} refused by the hub (${x.message})`);
  } catch (e) {
    out(`asks: couldn't file the queued asks (${e instanceof Error ? e.message : String(e)})`);
  }
}

// ---- the steps a full tick and the outage tick share ----------------------------------

/**
 * The usage limits: the drain decision (drain-core.ts; near a limit nothing new opens, past it
 * nothing opens a claude), into G's `facts.drain`, and the account swap.
 */
export function limitsOf(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  env: NodeJS.ProcessEnv,
  out: (l: string) => void,
) {
  const facts = g.facts;
  // With the machine config's `accounts`, judged by the current account (the one new sessions open on).
  const acct = accountsNow(env);
  try {
    acct.logins = loginsOf(p.main, { env, now: facts.now });
  } catch (e) {
    out(`login: ${e instanceof Error ? e.message : String(e)}`);
  }
  // The automatic swap (autoSwapDecision): a usable backup makes the stop line drain.
  let auto: ReturnType<typeof autoSwapOf> = null;
  try {
    auto = autoSwapOf(p, g, env, acct);
  } catch (e) {
    out(`account swap: ${e instanceof Error ? e.message : String(e)}`);
  }
  const drain = drainOf(p, g, env, acct.account, auto?.backup.has(acct.account) ?? false);
  facts.drain = { state: drain.state, why: drain.why, allow: drain.allow ?? null };
  // The drain of each program with an account of its own, and the kinds whose role runs on one: judged by it.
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
    out(`drain: loading the machine config failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  for (const kind of ["prd", "plan"]) {
    const own = onOwnAccount(agentFor(countsAs(kind).machine, machine).cli);
    if (own) facts.ownKinds[kind] = own.id;
  }
  // The account swap (drain-core.ts swapActions): a managed session still on the old account holds
  // the pick as draining (no start, plan or reopen; no allowance past it).
  let swap: ReturnType<typeof swapOf> = null;
  let swapError: string | null = null;
  try {
    swap = swapOf(p, g, env, acct);
  } catch (e) {
    swapError = `account swap: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (swap?.step.holding && drain.state !== "limited")
    facts.drain = {
      state: "draining",
      why: drain.state === "normal" ? swap.step.why : `${drain.why}; ${swap.step.why}`,
      allow: null,
    };
  return { acct, auto, drain, swap, swapError, limited: drain.state === "limited" };
}

/**
 * The home step (home.ts, a project with `inbox` only): another machine's stops this one.
 * Its lines are the caller's to print.
 */
export function homeStepOf(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  {
    home,
    now,
    dryRun,
    env,
  }: { home: typeof homeModule; now: number; dryRun: boolean; env: NodeJS.ProcessEnv },
) {
  const homeLines: string[] = [];
  let homeBlocked: string | null = null;
  let homeInbox: string | null = null;
  /** Whether this machine holds the project's home (null: no home step ran). */
  let holds: boolean | null = null;
  /** This machine's name, as the home step has it. */
  let homeMe = "unknown";
  /** Whether this repo is the machine's inbox keeper (the machine record's writer). */
  let keepsInbox = false;
  /** Whether the homes file, read, names another machine as the project's home (fleet-placement-2). */
  let away = false;
  /** Whether the home step read the home (away or unknown included): the message watcher may run. */
  let homeRead = false;
  if (home)
    try {
      const h = home.homeTick({
        main: p.main,
        state: g.state.home,
        now,
        dryRun,
        env,
        report: (text) => {
          const r = run(
            "node",
            [
              join(HERE, "commands", "ask-front.ts"),
              "ask",
              "--topic",
              "dispatch",
              "--report",
              text,
              "--session",
              HOME_SESSION,
            ],
            { cwd: p.main, env: { ...env, RISA_ASKS_DIR: p.asks } },
          );
          if (!r.ok) homeLines.push(`home: filing the report failed: ${(r.err || r.out).split("\n").pop()}`);
          return r.ok;
        },
      });
      if (h) {
        homeLines.push(...h.lines);
        homeBlocked = h.blocked;
        homeInbox = h.inboxWhy;
        holds = !h.away?.[h.name] && !(h.unknown ?? []).includes(h.name);
        homeMe = h.me ?? homeMe;
        keepsInbox = h.keepsInbox === true;
        away = Boolean(h.away?.[h.name]);
        homeRead = true;
        if (!dryRun)
          updateState(p.state, (s) => {
            s.home = h.state;
            s.homeHeld = holds === true;
          });
      }
    } catch (e) {
      homeBlocked = `the home couldn't be read (${e instanceof Error ? e.message : String(e)})`;
      homeInbox = homeBlocked;
      homeLines.push(`home: ${homeBlocked}: nothing starts, plans, reopens or is kept alive here`);
      holds = false;
    }
  return { homeLines, homeBlocked, homeInbox, holds, homeMe, keepsInbox, away, homeRead };
}

/**
 * The message watcher (messaging's), after the home step and paused or not: a
 * message is not work. Only the long-running loop passes a real one; a dry run prints.
 * Home mode where this machine holds the home, away mode where the home is elsewhere or
 * unknown. A live one is stopped only for RISA_MESSAGES_WATCH=off: one whose project has no
 * inbox any more (no home step), or whose home couldn't be read, is left running (it stays up
 * while any session is live, offload-last-hop-4); one whose inbox store or mode changed since its
 * start (its record beside the lock) is restarted. Its lines go to HOMELINES.
 */
export function watcherStep(
  p: ReturnType<typeof pathsOf>,
  {
    home,
    holds,
    homeRead,
    watcher,
    dryRun,
    env,
    homeLines,
  }: {
    home: typeof homeModule;
    holds: boolean | null;
    homeRead: boolean;
    watcher: Watcher | null;
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    homeLines: string[];
  },
) {
  const lockFile = watchLockOf(p.main);
  const holder = watchHolder(p);
  const live = holder?.watcher ? holder.pid : null;
  if (!((home && holds !== null) || (holds === null && live && (watcher || dryRun)))) return;
  /** The inbox store as the config is now (inboxKey); undefined: the config didn't load. */
  let inbox: ReturnType<typeof inboxKey> | undefined;
  const awayMode = holds === false;
  if (holds !== null)
    try {
      inbox = inboxKey(inboxStore(loadConfig({ env }).config), awayMode);
    } catch (e) {
      homeLines.push(`tick-steps: the config failed to load: ${e instanceof Error ? e.message : String(e)}`);
      inbox = undefined;
    }
  const off = env.RISA_MESSAGES_WATCH === "off";
  const on = holds !== null && !off && (holds === true || homeRead);
  const was = live !== null ? watchedInbox(p) : null;
  const changed = live !== null && inbox !== undefined && inbox !== was;
  const a = watcherAction({ holds: on, alive: live !== null, changed, off });
  const why = "RISA_MESSAGES_WATCH is off";
  /** Why a restart: the mode moved, or the store. */
  const moved =
    was !== null && inbox != null && inboxKey(JSON.parse(was), false) === inboxKey(JSON.parse(inbox), false)
      ? `it moves to ${awayMode ? "away" : "home"} mode`
      : "its inbox store changed";
  const mode = awayMode ? " in away mode" : "";
  /** Starts one and records its inbox store and mode; its pid. */
  const start = () => {
    const pid = watcher?.spawn(p.main, env, { away: awayMode });
    recordWatchedInbox(p, inbox ?? null);
    return pid;
  };
  /** Waits a little for the lock to be freed; whether it was. */
  const freed = () => {
    for (const until = Date.now() + 2000; lockHolder(lockFile) && Date.now() < until;) pause(50);
    return !lockHolder(lockFile);
  };
  try {
    if (a !== "none" && dryRun)
      homeLines.push(
        `messages: would ${a} the watcher${a === "stop" ? "" : mode}${live ? ` (pid ${live})` : ""}`,
      );
    else if (a === "start" && watcher && holder && !freed())
      homeLines.push(
        `messages: no watcher started: pid ${holder.pid} holds its lock and isn't one (a reader's pickup pass, or a mailbox move); the next tick starts one`,
      );
    else if (a === "start" && watcher) {
      const pid = start();
      homeLines.push(`messages: started the watcher${mode}${pid ? ` (pid ${pid})` : ""}`);
    } else if (a === "stop" && watcher && live) {
      watcher.kill(live);
      recordWatchedInbox(p, null);
      homeLines.push(`messages: stopped the watcher (pid ${live}): ${why}`);
    } else if (a === "restart" && watcher && live) {
      watcher.kill(live);
      recordWatchedInbox(p, null);
      // The new one takes the lock only once the old one's exit frees it: wait a little.
      if (!freed())
        homeLines.push(`messages: stopped the watcher (pid ${live}): ${moved}; the next tick starts one`);
      else {
        const pid = start();
        homeLines.push(`messages: restarted the watcher${mode} (pid ${live} -> ${pid ?? "?"}): ${moved}`);
      }
    }
  } catch (e) {
    homeLines.push(`messages: couldn't ${a} the watcher (${e instanceof Error ? e.message : String(e)})`);
  }
}

/**
 * The claims read (fleet-claims.ts, RISA-1194): the store's last fetched copy, read wherever
 * the project has a store (the lane step's too); and away from the home, placement on, the
 * topics this machine holds a running claim for here (`lanes`).
 */
export function claimsOf({
  fleet,
  home,
  holds,
  away,
  homeMe,
  env,
  homeLines,
}: {
  fleet: FleetDigest | null;
  home: typeof homeModule;
  holds: boolean | null;
  away: boolean;
  homeMe: string;
  env: NodeJS.ProcessEnv;
  homeLines: string[];
}) {
  const placing = env.RISA_FLEET_PLACEMENT !== "off";
  let claimsTarget: ReturnType<FleetDigest["targetOf"]> = null;
  let claimsRead: Claims | null = null;
  if (placing && fleet?.claimsNow && home && holds !== null)
    try {
      claimsTarget = fleet.targetOf(loadConfig({ env }).config, env);
      claimsRead = claimsTarget ? fleet.claimsNow({ store: claimsTarget.store }) : null;
    } catch (e) {
      homeLines.push(`fleet: ${e instanceof Error ? e.message : String(e)}; no claim read`);
    }
  const target = claimsTarget;
  const lanes: string[] =
    placing && away && target && claimsRead
      ? claimsRead.claims
          .filter((c) => c.state === "running" && c.machine === homeMe && c.project === target.project)
          .map((c) => c.topic)
      : [];
  return { placing, claimsTarget, claimsRead, lanes };
}

/**
 * The resume after a limit (resumePrep): its claims, its lines (RESUMELINES, the caller's to
 * print) and each session it takes marked `resuming` in G's facts. A failure: whatever was
 * claimed before stays the resume's.
 */
export function resumeOf(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  { drain, swap, limited }: Pick<ReturnType<typeof limitsOf>, "drain" | "swap" | "limited">,
  {
    dryRun,
    env,
    placing,
    away,
    claimsTarget,
    claimsRead,
    lanes,
  }: { dryRun: boolean; env: NodeJS.ProcessEnv } & Pick<
    ReturnType<typeof claimsOf>,
    "placing" | "claimsTarget" | "claimsRead" | "lanes"
  > & { away: boolean },
) {
  let resume: ReturnType<typeof resumePrep>;
  const resumeLines: string[] = [];
  const resumeOut = (l: string) => void resumeLines.push(l);
  try {
    // The swap's hold reaches the resume too: nothing reopens while old-account sessions hand off (RISA-1146).
    resume = resumePrep(p, g, swap?.step.holding && !limited ? { ...drain, ...g.facts.drain } : drain, {
      dryRun,
      env,
      out: resumeOut,
      lanes: placing && away && claimsTarget && claimsRead ? lanes : undefined,
    });
  } catch (e) {
    resumeOut(`resume: ${e instanceof Error ? e.message : String(e)}`);
    resume = {
      decision: { claim: [], clear: [], report: null, drop: [], acts: [], waits: [], reports: [] },
      resuming: new Set(Object.keys(readState(p.state).resume?.claimed ?? {})),
    };
  }
  for (const s of g.facts.sessions) if (resume?.resuming.has(s.name)) s.resuming = true;
  return { resume, resumeLines };
}

/**
 * The resume's acts: ending a live stalled session, or this tick's one resume. Another
 * machine's home: only a claimed lane's resume (laneCare), its open alone. Whether it acted.
 */
export function resumeActStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  resume: ReturnType<typeof resumePrep> | undefined,
  {
    homeBlocked,
    laneCare,
    choice,
    now,
    out,
    env,
  }: {
    homeBlocked: string | null;
    laneCare: boolean;
    choice: DispatchPick;
    now: number;
    out: (l: string) => void;
    env: NodeJS.ProcessEnv;
  },
) {
  const resumeHere = !resume
    ? null
    : !homeBlocked
      ? resume.decision
      : laneCare && choice.action === "resume"
        ? {
            ...resume.decision,
            acts: resume.decision.acts.filter((a) => a.type === "open" && a.session === choice.session),
          }
        : null;
  if (!resumeHere?.acts.length) return false;
  try {
    return resumeActs(p, resumeHere, { now, out, env, headless: headlessNames(g) });
  } catch (e) {
    out(`resume: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/**
 * The lanes' accounts (laneAccountStep: a lane whose own account runs dry moves)
 * and the lane step (fleet-claims.ts laneStep), home or not: this machine's lanes' claims.
 * Each failure is one line.
 */
export function laneSteps(
  p: ReturnType<typeof pathsOf>,
  opts: {
    fleet: FleetDigest | null;
    env: NodeJS.ProcessEnv;
    now: number;
    acct: AccountsNow;
    dryRun: boolean;
    out: (l: string) => void;
    placing: boolean;
    claimsTarget: ReturnType<FleetDigest["targetOf"]>;
    claimsRead: Claims | null;
    homeMe: string;
    holds: boolean | null;
    rows: any[];
    worktrees: any[];
    claimed: string | null;
    account: (topic: string) => string | null;
  },
) {
  const { fleet, env, now, acct, dryRun, out, placing, claimsTarget, claimsRead } = opts;
  try {
    for (const l of laneAccountsTick(p, { fleet, env, now, acct, dryRun })) out(l);
  } catch (e) {
    out(`lane account: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (placing && claimsTarget && claimsRead)
    try {
      const said = laneTick(p, {
        fleet,
        target: claimsTarget,
        claims: claimsRead,
        machine: opts.homeMe,
        home: opts.holds === true,
        rows: opts.rows,
        claimed: opts.claimed,
        env,
        now,
        dryRun,
        worktrees: opts.worktrees,
        account: opts.account,
      });
      for (const l of said) out(l);
    } catch (e) {
      out(`fleet: the lane step: ${e instanceof Error ? e.message : String(e)}`);
    }
}

/**
 * The pickup: lines pushed to origin/dev reach the main checkout. Beside the pick, never in
 * its way: a failure is one line.
 */
export function pickupStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  { dryRun, out, env }: { dryRun: boolean; out: (l: string) => void; env: NodeJS.ProcessEnv },
) {
  const now = g.facts.now;
  const everyMs = pickupEvery(env.RISA_PICKUP_EVERY);
  if (!pickupDue(g.state, now, { paused: g.facts.paused, everyMs })) return;
  if (dryRun) return void out(`pickup: would run ${toolCmd.prd} dev-sync`);
  updateState(p.state, (s) => void (s.lastPickup = now));
  // This release's front door (HERE is its loops folder).
  const [door, ...doorArgs] = frontDoor(dirname(HERE));
  const r = run(door as string, [...doorArgs, "dev-sync", "the dispatcher's pickup"], {
    cwd: p.main,
    timeout: PICKUP_TIMEOUT_MS,
  });
  const last = (r.err || r.out).split("\n").pop() || "";
  if (!r.ok) out(`pickup: failed (exit ${r.code ?? "timeout"}): ${last}`);
  else if (!/already has/.test(last)) out(`pickup: ${last}`);
}

/**
 * The drain's actions (drainStep), then the job tick (jobs/tick.ts: a job's re-arm or
 * report); a failure is one line each. Whether the drain acted.
 */
export function drainJobsStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  { drain, swap, swapError, auto, acct }: Omit<ReturnType<typeof limitsOf>, "limited">,
  { dryRun, env, out }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void },
) {
  let watched = false;
  try {
    if (swapError) out(swapError);
    watched = drainStep(p, g, drain, { dryRun, env, out, account: acct.account, swap, auto });
  } catch (e) {
    out(`usage: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    if (jobsToTick(p, env))
      jobStep(p, {
        dryRun,
        env,
        out,
      });
  } catch (e) {
    out(`jobs: ${e instanceof Error ? e.message : String(e)}`);
  }
  return watched;
}

/**
 * Whether the job tick has a job to look at (RISA-3725): with none in the jobs folder
 * (jobs/door.ts readRecords) it acts on nothing and prints nothing, so no child starts, as the
 * lander's (RISA-3006). A folder that can't be read is true: the child runs and says what failed.
 */
export function jobsToTick(p: ReturnType<typeof pathsOf>, env: NodeJS.ProcessEnv) {
  try {
    return readJobRecords({ env, main: p.main }).length > 0;
  } catch {
    // fallback: the job tick's child reads it again and reports the failure
    return true;
  }
}

/**
 * The outage tick (fleet-state-3-2): a marked checkout whose gather failed on a down or old
 * hub. It gathers again without what lives on the hub: the asks when they are marked
 * (READ.asks false), the backlog when it is moved (READ.backlog false, fleet-backlog: no
 * rows, the standing memory left as it is); a failure there ends it as any gather failure
 * does. It runs only the steps that tend running work and read no ask: the heartbeat, the
 * usage limits, the home step and the message watcher, the claims read, the resume after a
 * limit, the lanes' accounts and claims, the pickup, the drain's actions and the job tick.
 * Nothing starts, plans, reopens or asks. Its action is `resume` or `none`.
 */
export function outageTick(
  p: ReturnType<typeof pathsOf>,
  {
    dryRun,
    env,
    home,
    fleet,
    watcher,
    lines,
    out,
    ended,
    say,
    mail,
    read,
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    home: typeof homeModule;
    fleet: FleetDigest | null;
    watcher: Watcher | null;
    lines: string[];
    out: (l: string) => void;
    ended: () => any;
    say: (l: string) => void;
    mail: any;
    read: { asks: boolean; backlog: boolean };
  },
) {
  // The heartbeat (`status`'s last tick), before a gather that may fail in the outage (RISA-4565).
  if (!dryRun) updateState(p.state, (s) => void (s.lastTickAt = nowOf(env)));
  let g;
  try {
    g = gather(p, env, read);
  } catch (e) {
    out(`nothing: couldn't gather the facts (${e instanceof Error ? e.message : String(e)})`);
    return ended();
  }
  if (!dryRun) beatRuns(p, env);
  const { facts } = g;
  const now = facts.now;
  const lim = limitsOf(p, g, env, out);
  const hs = homeStepOf(p, g, { home, now, dryRun, env });
  const { homeLines, homeBlocked, holds, homeMe, away } = hs;
  watcherStep(p, { home, holds, homeRead: hs.homeRead, watcher, dryRun, env, homeLines });
  const claims = claimsOf({ fleet, home, holds, away, homeMe, env, homeLines });
  const { resume, resumeLines } = resumeOf(p, g, lim, { dryRun, env, away, ...claims });
  // The resume's open, the tick's one action; another machine's home passes only a claimed lane's.
  const open = resume?.decision.acts.find((a) => a.type === "open");
  const laneCare =
    open?.type === "open" &&
    Boolean(homeBlocked) &&
    claims.lanes.some((t) => open.session === `prd-${t}` || open.session === `plan-${t}`);
  const choice: DispatchPick =
    open?.type === "open" && (!homeBlocked || laneCare)
      ? { action: "resume", session: open.session, worktree: open.worktree, why: open.why, reasons: [] }
      : { action: "none", why: "the hub is out", reasons: [] };
  if (choice.action === "resume") lines.push(...formatPick(choice));
  lines.push(...resumeLines, ...homeLines);
  // With no backlog read the rows are none: the resume and the lanes take their topics from
  // the worktrees and session records, and no claim is dropped as done.
  laneSteps(p, {
    fleet,
    env,
    now,
    acct: lim.acct,
    dryRun,
    out,
    ...claims,
    homeMe,
    holds,
    rows: facts.rows,
    worktrees: facts.worktrees,
    claimed: null,
    account: () => accountNameOf(lim.acct.account, env),
  });
  pickupStep(p, g, { dryRun, out, env });
  let acted = drainJobsStep(p, g, lim, { dryRun, env, out });
  if (dryRun) {
    out("(dry run: nothing written, nothing opened)");
    for (const l of lines) say(l);
    return { lines, action: choice.action, acted: false, mail, laneCare: false };
  }
  if (resumeActStep(p, g, resume, { homeBlocked, laneCare, choice, now, out, env })) acted = true;
  for (const l of lines) say(l);
  return { lines, action: choice.action, acted: choice.action !== "none" || acted, mail, laneCare };
}

/**
 * Until this tick ends, each command it waits on is a heartbeat (RISA-4618): the state's `busy`
 * names it and its limit while it runs, and its end moves `lastTickAt` on. Set only once the
 * facts are gathered, so a gather that keeps failing still reads as stuck.
 */
export const beatRuns = (p: ReturnType<typeof pathsOf>, env: NodeJS.ProcessEnv) =>
  setOnRun((busy) =>
    updateState(p.state, (s) => {
      const at = nowOf(env);
      if (busy) s.busy = { what: busy.what, at, until: at + busy.limitMs };
      else {
        delete s.busy;
        s.lastTickAt = at;
      }
    }),
  );

/** A number knob from the environment: unset, not a number or negative, the default. */
export const knob = (v: string | undefined, dflt: number) => {
  const n = Number(v);
  return v && n >= 0 ? n : dflt;
};
