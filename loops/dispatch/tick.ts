// The tick (moved from loops/dispatch.mjs): one tick of the dispatcher, its asks' answers, the
// pick, the action and tidy.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ARCHIVE_DAYS,
  REPORT_DAYS,
  tidyAsks,
  getAsk,
  listAsks,
  settleDue,
  onHub as asksOnHub,
  RELAY_MIN,
  fallbackPushes,
  handToDispatcher,
  queuePush,
} from "../attention/door.ts";
import type { Ask } from "../attention/door.ts";
import { downSince, check as outageCheck } from "../store/hub-outage.ts";
import {
  MAX_REOPENS,
  coordinatorOrdered,
  coordinatorTells,
  formatPick,
  goUnparks,
  pick,
  planRestartsKept,
  standingRun,
} from "./dispatch-pick.ts";
import { DISPATCH_SESSION, KEEP_SESSION } from "../shared/dispatch-names.ts";
import { drainSettings, stalledSessions } from "./drain-core.ts";
import { laneCapOf, loadMachineConfig } from "../config/machine.ts";
import {
  agentFor,
  cycledEntry,
  cycleSessions,
  inboxDirOf,
  inboxUntrusted,
  isHeadless,
  readRecord,
  recordLive,
  releaseAsk,
  releaseCommand,
  releaseScript,
  runningLanes,
  fromOrchestrator,
  whoIsLive,
  writeRecord,
} from "../sessions/door.ts";
import { belowWave } from "../commands/close-verdict.ts";
import { cycleLandings, cycleTarget } from "../commands/cycle-facts.ts";
import { deadLaneStep } from "./dead-lane.ts";
import { adoptLaunched, removeStart, settleLeft } from "./launch-left.ts";
import { URGENT_TOPIC, loneUrgent } from "./urgent-hotfix.ts";
import { goText, spendGo, writeGo } from "./wave-min.ts";
import {
  keepAliveDecision,
  keepOpenStale,
  TENDER_KIND,
  COORDINATOR_KIND,
  keptKinds,
  hubConfigured,
  workOffWhy,
  MAX_QUICK_DEATHS,
  START_GRACE_MS,
} from "./keep-alive.ts";
import { answerStep, listReleases, tagHere, tagStep } from "../landing/door.ts";
import { signalReport } from "../commands/report-facts.ts";
import { moveStep } from "../landing/machine-move.ts";
import { topicFolder } from "../commands/topic-folder.ts";
import { countsAs, describe, topicOfName } from "../roles/door.ts";
import { orchestratorModel } from "./lander-model.ts";
import "../config/config-or-exit.ts";
import { heldText } from "../../backlog/door.ts";
import { readReadings } from "../usage/door.ts";
import { inboxStore, loadConfig, storeNameOf, toolCmd } from "../config/config.ts";
import { thisMachine } from "../store/live-backend.ts";
import { tenderWaitStep } from "./tender-wait-step.ts";
import {
  HELPER_SESSION,
  OWN_ROOT,
  REOPEN_RESET_MS,
  SETUP_TIMEOUT_MS,
  answerAction,
  launchBin,
  launchHelper,
  sessionLine,
  tidyDue,
} from "./base.ts";
import { countRestart, readState, undeliveredIds, updateState } from "./state.ts";
import { backlog, fleetModule, homeModule, nowOf, run, setOnRun } from "./run.ts";
import {
  doneTopicsFor,
  endSuperseded,
  gather,
  noPushWhy,
  noRowLines,
  pushLineOf,
  withTickMemo,
} from "./facts.ts";
import {
  contextStep,
  inboxReportStep,
  landerStep,
  pushStep,
  mailboxTell,
  requestStep,
  watchStep,
  openHotfix,
  resultOf,
  settleKeepAnswers,
  stuckStep,
  tellOnce,
} from "./steps.ts";
import type { Tell } from "./steps.ts";
import { accountStateAt, holdStep } from "./drain.ts";
import { LOGIN_SESSION, loggedInEnv, loginAsks, startHeld } from "./login-check.ts";
import { removeEndedHelpers } from "./push-helpers.ts";
import { swapReopenStep } from "./swap-reopen.ts";
import { syncPause } from "./dispatch-pause.ts";
import { finishStep, hubPinMarks, landIdleStep, pinStep } from "./resume.ts";
import {
  accountNameOf,
  fleetStep,
  machineTick,
  placeStep,
  publishedPlan,
  startAccountOf,
  unblockStep,
} from "./lanes.ts";
import {
  beatRuns,
  HUB_DOWN_LINE,
  HUB_OLD_LINE,
  backlogOnHubOf,
  backlogOutageLine,
  claimsOf,
  drainJobsStep,
  homeStepOf,
  hubOut,
  knob,
  laneSteps,
  limitsOf,
  moveNoticeStep,
  outageStep,
  outageTick,
  pickupStep,
  queueStep,
  resumeActStep,
  resumeOf,
  watcherStep,
} from "./tick-steps.ts";
import type { DispatchState, pathsOf } from "./state.ts";
import type { FleetDigest } from "./run.ts";
import type { Watcher } from "./watcher.ts";
import type { Release } from "../landing/door.ts";
import type { Ranks } from "../../backlog/door.ts";
import type { Pick as DispatchPick } from "./dispatch-pick.ts";
import type { RotationGates } from "./dispatch-context.ts";
import { onOwnAccount, adapterFor } from "../providers/door.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { isLateCard } from "../planning/door.ts";

/** The project's config, or null when it doesn't load (the orchestrator's model: today's). */
function configOrNull(env: NodeJS.ProcessEnv) {
  try {
    return loadConfig({ env }).config;
  } catch (e) {
    console.error(`tick: the project config didn't load: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** The project's name on the hub, or null: none, or its config doesn't load (its pause stays as it is). */
function pauseProject(env: NodeJS.ProcessEnv) {
  const config = configOrNull(env);
  return config ? (storeNameOf(config) ?? null) : null;
}

/** The machine config, or null when there is none or it doesn't load. */
function machineOrNull(env: NodeJS.ProcessEnv) {
  try {
    return loadMachineConfig({ env });
  } catch (e) {
    console.error(`tick: the machine config didn't load: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/**
 * Files a login question (login-check.ts loginAsks) that waits for its answer; its ask id, or null.
 * With no go-between to relay it, it is the push step's, which tries each tick until it goes out.
 */
function fileLoginAsk(
  p: ReturnType<typeof pathsOf>,
  text: string,
  options: string[],
  { env, out }: { env: NodeJS.ProcessEnv; out: (l: string) => void },
): string | null {
  const args = ["ask", "--topic", "login", "--question", text, "--session", LOGIN_SESSION, "--waits"];
  for (const x of options) args.push("--option", x);
  const r = run("node", [releaseAsk(launchBin({ main: p.main, env })), ...args], {
    cwd: p.main,
    env: { ...env, RISA_ASKS_DIR: p.asks },
  });
  const id = r.ok ? r.out.split("\n")[0].trim() : "";
  if (!/^a\d+$/.test(id)) {
    out(`login: filing the question failed: ${resultOf(r)}`);
    return null;
  }
  if (pushLineOf(r.out) === null) out(`  ${HELPER_SESSION}: ${noPushWhy(r.out)}`);
  else queuePush(p.asks, id);
  return id;
}

// ---- one tick --------------------------------------------------------------------

/**
 * One tick: the answers to its asks, the pick, the action, tidy. Returns the
 * lines it printed, the pick and `mail`: the undelivered message ids it saw in its own
 * mailbox (null: unreadable), which the loop's sleep wakes past. With dryRun it only
 * picks and prints. Its gather, resume and finish read the trunk's landing facts once
 * (withTickMemo, RISA-3585). A hub error thrown out of it writes the heartbeat first: the loop
 * rides it out (state.ts hubOutage), so the dispatcher isn't stuck (RISA-4565).
 * Its commands' heartbeats (beatRuns) end with it.
 */
export const tick = (...args: Parameters<typeof tickOnce>) =>
  withTickMemo(() => {
    try {
      return tickOnce(...args);
    } catch (e) {
      const [p, { dryRun = false, env = process.env } = {}] = args;
      if (!dryRun && hubOut(e)) outageBeat(p, env);
      throw e;
    } finally {
      setOnRun(null);
    }
  });

/**
 * The heartbeat of a tick the outage failed (RISA-4565): without it a dispatcher that ticks all
 * through an outage reads as stuck past the stale limit, and the watchdog or the tender stops it.
 * A gather that fails with the hub up writes none, so one that keeps failing is still restarted,
 * then asked about.
 */
const outageBeat = (p: ReturnType<typeof pathsOf>, env: NodeJS.ProcessEnv) =>
  updateState(p.state, (s) => void (s.lastTickAt = nowOf(env)));

function tickOnce(
  p: ReturnType<typeof pathsOf>,
  {
    dryRun = false,
    env = process.env,
    say = (l: string) => console.log(l),
    every = 60,
    home = homeModule,
    fleet = fleetModule,
    watcher = null as Watcher | null,
    releases = listReleases as (opts: { env: NodeJS.ProcessEnv }) => Release[],
    pinMarks = hubPinMarks,
    hub = null as ((op: string, args?: any) => any) | null,
    outage = outageCheck as typeof outageCheck | null,
    backlogHub = backlogOnHubOf,
    toolRoot = OWN_ROOT,
    // The coordinator's mailbox (RISA-2257): commands/message-send.ts's send to this project's own unless given.
    tell = null as Tell | null,
  } = {},
) {
  const lines: string[] = [];
  const out = (l: string) => lines.push(l);
  // Listed first, so every return hands them back (the wake, runLoop's `woken`).
  const mail = undeliveredIds(p.main, env);
  /** The tick ended early: its lines said, nothing acted. */
  const ended = () => {
    for (const l of lines) say(l);
    return { lines, action: "none", acted: false, mail, laneCare: false };
  };
  /** A hub lost mid-tick (HubDown, HubOld) ends the tick with one line; any other error is thrown. */
  const hubLost = (e: unknown) => {
    if (!hubOut(e)) throw e;
    out(`asks: the hub went down mid-tick (${(e as Error).message}); this tick ends here`);
    return ended();
  };
  // The hub outage check (store/hub-outage.ts, RISA-1460), first, in every checkout: a notice
  // only, its result read for nothing but these lines. A dry run probes nothing.
  if (!dryRun && outage) outageStep(outage, { env, out });
  // The asks queue (RISA-1826): a marked checkout's queued asks filed before the gather, so
  // this tick's pick sees them. A down hub is no line; the gather below says it.
  if (asksOnHub(p.asks)) queueStep(p, { dryRun, env, hub, out });
  // The hub's pause, before the facts are read, the outage tick's too (dispatch-pause.ts).
  if (!dryRun)
    syncPause({
      state: p.state,
      project: pauseProject(env),
      machine: thisMachine(env),
      env,
      opts: hub ? { hub } : {},
    }).forEach(out);
  // Starts cut off at their time limit (RISA-4610), before the facts: one adopted reads as live.
  const maybeLive = dryRun ? new Set<string>() : settleLeft(p, { env, out });
  let g: ReturnType<typeof gather>;
  try {
    // The digest's items come with the one backlog read when its step will build: due, and the
    // home held here at the last tick (RISA-3734). A guess this tick proves wrong costs one read.
    g = gather(p, env, {
      digest: (state, at) =>
        Boolean(fleet && home && state.homeHeld !== false && fleet.digestBuilds?.(state.fleet, at)),
    });
  } catch (e) {
    // A marked checkout's asks, or a moved project's backlog (fleet-backlog), live on the
    // hub alone: with it down or old (the backlog command's exit 69) the outage tick tends
    // running work, said once per outage (`hubDown`, cleared by the next tick that gathers
    // in full).
    const asksHub = hubOut(e) && asksOnHub(p.asks);
    const moved = hubOut(e) && backlogHub(env);
    if (asksHub || moved) {
      const err = e as any;
      if (dryRun || !readState(p.state).hubDown)
        out(
          err.backlog === true
            ? backlogOutageLine(err.message)
            : err.name === "HubOld"
              ? HUB_OLD_LINE
              : HUB_DOWN_LINE,
        );
      if (!dryRun) updateState(p.state, (s) => void (s.hubDown = true));
      const read = { asks: !asksHub, backlog: !moved };
      return outageTick(p, { dryRun, env, home, fleet, watcher, lines, out, ended, say, mail, read });
    }
    if (!dryRun && (hubOut(e) || downSince({ env, now: nowOf(env) }) !== null)) outageBeat(p, env);
    out(`nothing: couldn't gather the facts (${e instanceof Error ? e.message : String(e)})`);
    return ended();
  }
  const { facts, records } = g;
  const now = facts.now;
  const tellTo = () => tell ?? mailboxTell(p, env);
  if (!dryRun && g.state.hubDown) updateState(p.state, (s) => void delete s.hubDown);

  if (!dryRun) {
    // The heartbeat (`status`'s last tick): every tick writes it, paused,
    // limited or not; the stuck watch keeps its own `stuck.lastTickAt`.
    updateState(p.state, (s) => void (s.lastTickAt = now));
    beatRuns(p, env);
    // A stray folder's logged refusal (RISA-2232) is forgotten once the folder is gone.
    const strays = g.state.strayFolders ?? [];
    if (strays.some((d) => !existsSync(d)))
      updateState(p.state, (s) => {
        s.strayFolders = (s.strayFolders ?? []).filter((d) => existsSync(d));
        if (s.strayFolders.length === 0) delete s.strayFolders;
      });
    // The standing memory brought up to this tick's facts (RISA-1569): parked, kept or forgotten.
    if (JSON.stringify(g.standing) !== JSON.stringify(g.state.standing ?? {}))
      updateState(p.state, (s) => void (s.standing = g.standing));
    // So are the self-ended orchestrators' snapshots (RISA-3188).
    if (JSON.stringify(g.selfEnds) !== JSON.stringify(g.state.selfEnds ?? {}))
      updateState(p.state, (s) => void (s.selfEnds = g.selfEnds));
    // The coordinator's messages (RISA-2257): a key whose cause passed goes, and a start it
    // ordered that is parked on another topic's hot files is told to its mailbox once.
    const told = coordinatorTells(g.state.coordinatorTold, facts);
    if (JSON.stringify(told.told) !== JSON.stringify(g.state.coordinatorTold ?? {}))
      updateState(p.state, (s) => {
        s.coordinatorTold = told.told;
        if (Object.keys(told.told).length === 0) delete s.coordinatorTold;
      });
    for (const t of told.due) {
      out(`${t.topic}: parked on a start the coordinator ordered`);
      tellOnce(p, t.key, t.text, { tell: tellTo(), out, now });
    }
    // The pause that lifts when its item ships (--pause --until), before the pick.
    if (facts.paused && g.state.paused?.until)
      holdStep(p, g, { env, out, list: releases, ...(hub ? { hub } : {}) });
    // Due defaults first, so a question whose session died still settles and
    // its reopened session finds the answer (a dry run writes nothing).
    let settled: Ask[] = [];
    try {
      settled = settleDue(p.asks, { now });
    } catch (e) {
      out(`couldn't apply the due defaults (${e instanceof Error ? e.message : String(e)})`);
    }
    for (const a of settled) out(`ask ${a.id} (${a.topic}) defaulted to "${a.answer}": no answer came`);
    if (settled.length)
      try {
        facts.asks = listAsks(p.asks, { owed: isLateCard });
      } catch (e) {
        return hubLost(e);
      }
    // The tidy (asks-relay-2): old reports and those on a done topic expire, unlisted asks
    // move to the archive, and a question overdue for its relay is marked needs-you, on the
    // same RISA_ASK_RELAY_MIN clock as the fallback below (RISA-3086).
    const relayMin = knob(env.RISA_ASK_RELAY_MIN, RELAY_MIN);
    try {
      const { expired, archived } = tidyAsks(p.asks, {
        owed: isLateCard,
        fromOrchestrator,
        now,
        doneTopics: doneTopicsFor(p.main, facts.rows, env),
        reportDays: knob(env.RISA_ASK_REPORT_DAYS, REPORT_DAYS),
        archiveDays: knob(env.RISA_ASK_ARCHIVE_DAYS, ARCHIVE_DAYS),
        relayMin,
      });
      if (expired.length || archived.length) {
        out(`asks: ${expired.length} reports expired, ${archived.length} archived`);
        facts.asks = listAsks(p.asks, { owed: isLateCard });
      }
    } catch (e) {
      out(`couldn't tidy the asks (${e instanceof Error ? e.message : String(e)})`);
    }
    // The go-between's fallback (asks-relay): a question it didn't relay in time, or whose
    // go-between has gone, from an asker that can't push it, goes back to the dispatcher;
    // the push step sends it.
    try {
      const due = fallbackPushes(
        listAsks(p.asks, { owed: isLateCard }),
        {
          sessions: records.map((r) => ({
            name: r.name,
            kind: r.record.kind,
            topic: r.record.topic,
            live: r.live,
            headless: isHeadless(r.record),
          })),
          live: whoIsLive(records.map((r) => ({ name: r.name, kind: r.record.kind, live: r.live }))),
        },
        now,
        { relayMin },
      );
      for (const a of due)
        if (handToDispatcher(p.asks, a.id, { lockWaitMs: 500 }).handed)
          out(`push: ${a.id} (${a.topic}) handed to the dispatcher: the backlog session didn't relay it`);
    } catch (e) {
      out(`push: couldn't hand over the unrelayed questions (${e instanceof Error ? e.message : String(e)})`);
    }
    // The answers to the dispatcher's own asks, from earlier ticks.
    const asked: NonNullable<DispatchState["asked"]> = g.state.asked ?? {};
    for (const [session, { id, topic }] of Object.entries(asked)) {
      let a;
      try {
        a = getAsk(p.asks, id);
      } catch (e) {
        return hubLost(e);
      }
      if (a && !a.answeredAt && !a.doneAt) continue;
      const what = a?.answeredAt ? answerAction(a.answer) : null;
      if (what === "hold" && a) {
        const row = facts.rows.find((r) => r.topic === topic);
        const flags = [...new Set([...(row?.flags ?? []), "hold"])];
        const r = backlog(p.main, ["prd", "set", topic, "flags+=hold"]);
        out(
          r.ok
            ? `ask ${id} answered "${a.answer}": ${topic} flagged hold`
            : `ask ${id} answered "${a.answer}", but flagging ${topic} hold failed (retried next tick): ${r.err || r.out}`,
        );
        if (!r.ok) {
          // Kept for the next tick's retry: the answer and the count stay, and
          // this tick's pick sees the ask as still open, so the topic is skipped.
          facts.asks = [
            ...facts.asks.filter((x) => x.id !== id),
            { ...a, answeredAt: null, doneAt: null, defaulted: false },
          ];
          continue;
        }
        if (row) row.flags = flags;
      } else if (what === "reset" && a)
        out(`ask ${id} answered "${a.answer}": ${session} may be reopened again`);
      else
        out(
          a
            ? `ask ${id} ${a.answeredAt ? `answered "${a.answer}" (unclear)` : "dismissed"}: asking again`
            : `ask ${id} is gone: asking again`,
        );
      // A planner's count is its topic's (rules 2 and 6): the answer resets that too.
      const planTopic = topicOfName(session, "plan");
      updateState(p.state, (s) => {
        delete s.asked?.[session];
        if (what) delete s.reopens?.[session];
        if (what && planTopic) delete s.planRestarts?.[planTopic];
        if (what) delete s.codexFailed?.[session];
      });
      if (what) delete facts.reopens[session];
      if (what && facts.codexFailed) delete facts.codexFailed[session];
      if (what && planTopic && facts.planRestarts) delete facts.planRestarts[planTopic];
    }
    // A planner's restart count resets once its row's draft clears (a finished plan).
    const restarts = facts.planRestarts ?? {};
    const restartsKept = planRestartsKept(restarts, facts.rows);
    const restartsGone = Object.keys(restarts).filter((t) => !(t in restartsKept));
    if (restartsGone.length) {
      updateState(p.state, (s) => {
        for (const t of restartsGone) delete s.planRestarts?.[t];
      });
      for (const t of restartsGone) delete restarts[t];
    }
    // A reopened session live long enough has recovered; a count without a worktree is stale.
    // A detached plan checkout's session is read from its folder's name (plan-<topic>).
    const wtSessions = new Set(
      facts.worktrees.map((w) => (w.detached ? w.name : w.branch.replace(/^(prd|plan)\/(.*)$/, "$1-$2"))),
    );
    // A failed start's count (Claude's or Codex's) has no worktree (its start undid it): it stays (RISA-4035).
    const stale = Object.keys(facts.reopens).filter((name) => {
      if (facts.codexFailed?.[name] !== undefined) return false;
      const r = records.find((x) => x.name === name);
      if (!wtSessions.has(name)) return true;
      return r?.live && now - Date.parse(r.record.started ?? "") >= REOPEN_RESET_MS;
    });
    if (stale.length) {
      updateState(p.state, (s) => {
        for (const n of stale) delete s.reopens?.[n];
      });
      for (const n of stale) delete facts.reopens[n];
    }
    try {
      settleKeepAnswers(p, out);
    } catch (e) {
      return hubLost(e);
    }
    if (g.state.lastTidy === undefined) updateState(p.state, (s) => void (s.lastTidy ??= now));
  }

  // The usage limits: the drain decision and the account swap (limitsOf).
  const { acct, auto, drain, swap, swapError, limited } = limitsOf(p, g, env, out);
  // The logins (login-check.ts, RISA-4269): with no logged-in account to open on, nothing starts.
  const { logins } = acct;
  try {
    const other = () => startAccountOf(p, { fleet, env, now, acct });
    for (const kind of ["prd", "plan", "hotfix"]) {
      if (facts.ownKinds[kind]) continue;
      const why = startHeld(logins, kind, kind === "hotfix" ? undefined : other);
      if (why) facts.loginHeld = { ...facts.loginHeld, [kind]: why };
    }
    // A reopen is judged on its session's own account.
    if (logins)
      for (const s of facts.sessions) {
        const r = records.find((x) => x.name === s.name)?.record;
        const kind = r?.kind;
        if (s.live || (kind !== "prd" && kind !== "plan")) continue;
        s.loginHeld = onOwnAccount(r?.cli) ? null : startHeld(logins, kind, other, r?.account);
      }
    if (logins && !dryRun)
      loginAsks(logins, {
        asks: p.asks,
        env,
        now,
        machine: thisMachine(env),
        sessions: (l) =>
          records
            .filter(({ name, live, record: r }) => {
              if (!live || onOwnAccount(r.cli)?.id !== l.own) return false;
              if (l.own) return true;
              const opens = logins.of(r.kind ?? name.replace(/-.*$/, ""));
              return ((opens.follows && r.account) || opens.name) === l.name;
            })
            .map((r) => r.name),
        file: (text, options) => fileLoginAsk(p, text, options, { env, out }),
        tell: tellTo(),
        out,
      });
  } catch (e) {
    out(`login: ${e instanceof Error ? e.message : String(e)}`);
  }
  // The account state as this tick read it: a keep-alive open checks it again (RISA-2574).
  const keepFacts = { accountAt: accountStateAt(env) };
  // The home (home.ts, a project with `inbox` only): another machine's stops this one.
  const { homeLines, homeBlocked, homeInbox, holds, homeMe, keepsInbox, away, homeRead } = homeStepOf(p, g, {
    home,
    now,
    dryRun,
    env,
  });
  // The machine move (self-healing-3): the link follows the hub's newest release, whatever the
  // work switch and the home gate say (the link is the machine's).
  if (!dryRun) moveStep(p, { env, out, list: releases, now, signal: signalReport });
  // The tag proposal (self-healing-3): Risa's own repo, at its home, with the work switch on;
  // its answer first (a yes goes to the live coordinator, else a ship task request), then a
  // new proposal.
  if (!dryRun && !homeBlocked && !workOffWhy(g.facts.work) && tagHere(env)) {
    const handed = {
      env,
      out,
      asker: DISPATCH_SESSION,
      update: (fn: (s: Record<string, any>) => void) => void updateState(p.state, fn),
    };
    answerStep(p, g, { ...handed, startGraceMs: START_GRACE_MS, signal: signalReport });
    tagStep(p, { ...g, state: readState(p.state) }, handed);
  }
  // The move's notices (fleet-state-3): a checkout still in files, a moved one's strays.
  moveNoticeStep(p, { dryRun, env, now, away, hub, out });
  // The message watcher (messaging's), after the home step and paused or not.
  watcherStep(p, { home, holds, homeRead, watcher, dryRun, env, homeLines });
  // The answers given on other machines (attention's answersStep), only while this machine holds
  // the home: applied before the pick, so this tick's pick sees them.
  if (fleet?.answersStep && home && holds === true)
    try {
      const target = fleet.targetOf(loadConfig({ env }).config, env);
      if (target) {
        const r = fleet.answersStep({
          store: target.store,
          project: target.project,
          asksDir: p.asks,
          now,
          dryRun,
        });
        homeLines.push(...r.lines);
        if (r.applied) facts.asks = listAsks(p.asks, { owed: isLateCard });
      }
    } catch (e) {
      homeLines.push(`fleet: ${e instanceof Error ? e.message : String(e)}`);
    }
  // The ranks (scheduling/rank-overlay.ts), only while this machine holds the home: the pick reads
  // the overlay's facts; the digest step still gets the table's own rows (and this pick), with
  // the pick's caps (RISA-2040).
  let pickFacts = facts;
  /** The ranks the overlay read: the budget's shares (null: none, or unreadable). */
  let ranksRead = null as Ranks | null;
  if (fleet?.applyRanks && fleet.ranksNow && home && holds === true) {
    try {
      const target = fleet.targetOf(loadConfig({ env }).config, env);
      const ranks = target ? fleet.ranksNow({ store: target.store, env }) : null;
      if (target && ranks) {
        ranksRead = ranks;
        const r = fleet.applyRanks(facts, ranks, target.project);
        pickFacts = r.facts;
        if (dryRun) homeLines.push(...r.notes.map((n) => `fleet: ${n}`));
      }
    } catch (e) {
      homeLines.push(`fleet: ${e instanceof Error ? e.message : String(e)}; no rank applied`);
    }
    // The account budget (fleet-budget.ts, RISA-1170), on the overlay's facts: a lower lane
    // cap from the budget and the account's other projects' digests and shares (the store's
    // last fetched copy). An unreadable budgets file is one line and nothing applied.
    if (fleet.applyBudget && fleet.budgetsNow && fleet.digestsNow)
      try {
        const target = fleet.targetOf(loadConfig({ env }).config, env);
        const budgets = target ? fleet.budgetsNow({ store: target.store, env }) : null;
        if (target && budgets) {
          const r = fleet.applyBudget(pickFacts, {
            project: target.project,
            account: accountNameOf(acct.account, env),
            budgets,
            digests: fleet.digestsNow({ store: target.store }),
            ranks: ranksRead,
            now,
          });
          pickFacts = r.facts;
          if (dryRun) homeLines.push(...r.notes.map((n) => `fleet: ${n}`));
        }
      } catch (e) {
        homeLines.push(`fleet: ${e instanceof Error ? e.message : String(e)}; no budget applied`);
      }
  }
  // The claims (fleet-claims.ts, RISA-1194): the store's last fetched copy (claimsOf).
  const { placing, claimsTarget, claimsRead, lanes } = claimsOf({
    fleet,
    home,
    holds,
    away,
    homeMe,
    env,
    homeLines,
  });
  if (claimsTarget && claimsRead && fleet?.applyClaims && holds === true) {
    const r = fleet.applyClaims(pickFacts, claimsRead, { project: claimsTarget.project, machine: homeMe });
    pickFacts = r.facts;
    if (dryRun) homeLines.push(...r.notes.map((n) => `fleet: ${n}`));
  }
  // The resume after a limit: its claims before the pick, so the pick never counts them; after
  // the home step and the claims read, so away from the home it takes this machine's lanes only.
  // Its lines follow the pick's head.
  const { resume, resumeLines } = resumeOf(
    p,
    g,
    { drain, swap, limited },
    { dryRun, env, placing, away, claimsTarget, claimsRead, lanes },
  );
  // A dead session stalled on a limit still ahead (its own account's) waits for the resume;
  // with the usage watch off (RISA_USAGE_WATCH=off) none does: the pick reopens it.
  let stalls: Set<string> = new Set();
  try {
    if (p.usage && !drainSettings(env).off) stalls = stalledSessions(readReadings(p.usage), facts.now);
  } catch (e) {
    out(`tick: the usage readings couldn't be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  for (const s of facts.sessions) if (!s.live && stalls.has(s.name)) s.stalled = true;
  let choice: DispatchPick = pick(pickFacts);
  // The pick's own reasons, before the home gate rewrites them: the dead lanes' (dead-lane.ts).
  const pickReasons = choice.reasons;
  // A resume takes the tick's action: the pick's waits a tick.
  const resumeOpen = resume?.decision.acts.find((a) => a.type === "open");
  if (resumeOpen?.type === "open")
    choice = {
      action: "resume",
      session: resumeOpen.session,
      worktree: resumeOpen.worktree,
      why: resumeOpen.why,
      reasons: [
        ...(choice.topic && choice.action !== "none"
          ? [{ topic: choice.topic, why: `waits a tick: the resume of ${resumeOpen.session} goes first` }]
          : []),
        ...choice.reasons,
      ],
    };
  // Away from the home with claimed lanes (fleet-placement-2): the pick over those lanes alone
  // (awayFacts); its reopen or reopen ask of a claimed topic passes the home gate, as does the
  // resume of a claimed lane's session. laneCare: the tick takes one (placement waits on it).
  let laneCare = false;
  const laneSession = (s: string | undefined) => lanes.some((t) => s === `prd-${t}` || s === `plan-${t}`);
  if (homeBlocked && lanes.length) {
    if (choice.action === "resume" && laneSession(choice.session)) laneCare = true;
    else if (fleet?.awayFacts) {
      const lane = pick(fleet.awayFacts(pickFacts, { lanes }));
      if ((lane.action === "reopen" || lane.action === "ask") && lane.topic && lanes.includes(lane.topic)) {
        laneCare = true;
        const held = choice.action !== "none" && choice.topic && choice.topic !== lane.topic;
        choice = {
          ...lane,
          reasons: [
            ...lane.reasons,
            ...(held ? [{ topic: choice.topic, why: `waits: ${homeBlocked}` }] : []),
          ],
        };
      }
    }
  }
  // Another machine's home: the pick's start, plan, reopen, ask or resume waits.
  if (homeBlocked && !laneCare && choice.action !== "none")
    choice = {
      action: "none",
      why: homeBlocked,
      reasons: [
        ...(choice.topic ? [{ topic: choice.topic, why: `waits: ${homeBlocked}` }] : []),
        ...choice.reasons,
      ],
    };
  // The home's start (fleet-claims.ts homeStep): it claims first, a refused claim skips it
  // naming the holder; one this machine can't run (the gate, the machine's lane cap) is the
  // digest's offer while its plan is on origin's trunk.
  /** The start's account (startAccountOf), picked once for the claim and the record. */
  let opensOn = undefined as ReturnType<typeof startAccountOf> | undefined;
  const accountOfStart = (topic: string) => {
    if (opensOn !== undefined) return opensOn;
    try {
      opensOn = startAccountOf(p, { fleet, env, now, acct });
    } catch (e) {
      opensOn = null;
      out(`  prd-${topic}: no account picked (${e instanceof Error ? e.message : String(e)})`);
    }
    return opensOn;
  };
  let started: ReturnType<NonNullable<FleetDigest["homeStep"]>> | null = null;
  const claimer = claimsTarget;
  if (placing && fleet?.homeStep && fleet.claimIn && claimer && holds === true && !homeBlocked) {
    const { claimIn } = fleet;
    // The gate holds the pick's start: the start it would have chosen is the one offered.
    // A lone urgent item's hotfix is held by the gate and the lane cap as a start is (RISA-1743).
    const candidate =
      choice.action === "start" || choice.action === "hotfix"
        ? choice
        : choice.action === "none" && pickFacts.busy
          ? pick({ ...pickFacts, busy: false })
          : null;
    try {
      const m = loadMachineConfig({ env });
      const at = new Date(now).toISOString();
      started = fleet.homeStep({
        project: claimer.project,
        machine: homeMe,
        choice: candidate,
        offered: g.state.offer ?? null,
        gate: g.gate,
        laneRoom: { cap: laneCapOf(m), running: runningLanes(m, { now }) },
        published: (topic) => publishedPlan(p.main, topic, env),
        claim: (topic) => {
          const account = accountOfStart(topic)?.account.name ?? accountNameOf(acct.account, env);
          if (dryRun)
            return {
              holder: {
                project: claimer.project,
                topic,
                machine: homeMe,
                account,
                at,
                renewedAt: at,
                state: "running" as const,
              },
            };
          return claimIn(claimer.store, { project: claimer.project, topic, machine: homeMe, account, at });
        },
        now,
      });
    } catch (e) {
      homeLines.push(`fleet: ${e instanceof Error ? e.message : String(e)}; no claim or offer`);
    }
    if (started) {
      homeLines.push(
        ...started.lines.map((l) => (dryRun ? l.replace(/^fleet: claimed/, "fleet: would claim") : l)),
      );
      const topic = candidate?.topic;
      if (topic && !started.start && started.why) {
        const why = started.why;
        choice = {
          action: "none",
          why: choice.action === "start" || choice.action === "hotfix" ? `${topic}: ${why}` : choice.why,
          reasons: [{ topic, why }, ...choice.reasons.filter((r) => r.topic !== topic)],
        };
      }
      const offer = started.offer;
      if (!dryRun && JSON.stringify(offer) !== JSON.stringify(g.state.offer ?? null))
        updateState(p.state, (s) => {
          if (offer) s.offer = offer;
          else delete s.offer;
        });
    }
  }
  // The placement (fleet-queue.ts placeTick): away from the home, no brake on and no claimed
  // lane cared for, the queue's first offer this machine can run, when it is this project's.
  /** The topic placed here this tick: its claim this machine's, its start this tick's. */
  let placed = null as string | null;
  const placer = claimsTarget;
  if (
    placing &&
    away &&
    !laneCare &&
    placer &&
    claimsRead &&
    fleet?.placeTick &&
    fleet.queueNow &&
    fleet.hereOf &&
    fleet.claimIn &&
    fleet.dropIn &&
    fleet.readinessOf &&
    !facts.paused &&
    (facts.drain?.state ?? "normal") === "normal" &&
    !facts.loginHeld?.prd
  )
    try {
      placed = placeStep(p, {
        fleet: fleet as Required<FleetDigest>,
        target: placer,
        machine: homeMe,
        gate: g.gate,
        env,
        now,
        dryRun,
        account: (topic) => accountOfStart(topic)?.account.name ?? accountNameOf(acct.account, env),
        start: (topic, why) => {
          choice = {
            action: "start",
            topic,
            why,
            reasons: choice.reasons.filter((r) => r.topic !== topic),
          };
        },
        out: (l) => homeLines.push(l),
      });
    } catch (e) {
      homeLines.push(`fleet: ${e instanceof Error ? e.message : String(e)}; nothing placed`);
    }
  // A dry run names a hold's date and reason beside it (the list rows carry them; a bare hold prints as it was).
  if (dryRun) {
    const since = new Map(
      pickFacts.rows
        .filter((r: { held?: unknown }) => r.held)
        .map((r: { topic: string; held?: { date: string; why: string } }) => [r.topic, heldText(r)]),
    );
    const heldOf = new Map(
      pickFacts.rows
        .filter((r: { held?: unknown }) => r.held)
        .map((r: { topic: string; held: { date: string; why: string } }) => [r.topic, r.held]),
    );
    choice = {
      ...choice,
      reasons: choice.reasons.map((r) =>
        r.topic && since.has(r.topic) && r.why.startsWith("on hold")
          ? {
              ...r,
              why: `on hold since ${since.get(r.topic)}${r.why.slice("on hold".length)}`,
              held: heldOf.get(r.topic),
            }
          : r,
      ),
    };
  }
  // The tick's result as fields (`dispatch --json`): the pick and the facts that shaped it.
  const summary = {
    pick: { action: choice.action, topic: choice.topic, session: choice.session, reasons: choice.reasons },
    caps: { prds: pickFacts.caps?.prds, fixesMin: pickFacts.caps?.fixesMin },
    busy: g.gate.busy ? { load: g.gate.load ?? null, threshold: g.gate.threshold } : null,
    work: facts.work ?? null,
    drain: facts.drain?.state ?? "normal",
    swap: auto?.decision ? { to: auto.decision.swap.name, from: auto.auto.current.name } : null,
  };
  const head = formatPick(choice);
  // A dry run names each triaged item whose topic has no row: nothing picks it up (RISA-1291),
  // from the gather's own backlog read (RISA-3725).
  if (dryRun && g.items) head.push(...noRowLines(g.items, facts.rows));
  if (g.gate.busy)
    head.splice(
      1,
      0,
      `  (the 5-minute load ${Math.round((g.gate.load ?? 0) * 10) / 10} is over ${g.gate.threshold})`,
    );
  lines.push(...head, ...resumeLines, ...homeLines);

  // The digest (fleet-digest.ts): after the pick, only while this machine holds the home.
  if (fleet && home && holds === true)
    try {
      lines.push(
        ...fleetStep(p, g, {
          fleet,
          env,
          now,
          dryRun,
          machine: homeMe,
          choice,
          account: acct.account,
          offer: started?.offer ?? null,
          toolRoot,
          caps: pickFacts.caps,
        }),
      );
    } catch (e) {
      out(`fleet: ${e instanceof Error ? e.message : String(e)}`);
    }
  // The machine record (fleet-machine.ts): the inbox keeper's dispatcher only, home held or not.
  if (fleet?.machineStep && home && keepsInbox)
    try {
      lines.push(...machineTick(p, g, { fleet, env, now, dryRun, machine: homeMe }));
    } catch (e) {
      out(`fleet: ${e instanceof Error ? e.message : String(e)}`);
    }
  // The unblock pass (RISA-1268): only where the digest is written, the home held here, or
  // anywhere for a project with no inbox, so one machine a project flips and tells. With the
  // backlog read finding no blocked item it has nothing to flip: no child (RISA-3725).
  try {
    if (
      g.blocked !== 0 &&
      ((home && holds === true) || (holds === null && !inboxStore(loadConfig({ env }).config)))
    )
      lines.push(...unblockStep(p, g, { dryRun, env, now }));
  } catch (e) {
    out(`unblock: failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The lanes' accounts and claims (laneSteps), home or not.
  laneSteps(p, {
    fleet,
    env,
    now,
    acct,
    dryRun,
    out,
    placing,
    claimsTarget,
    claimsRead,
    homeMe,
    holds,
    rows: facts.rows,
    worktrees: facts.worktrees,
    claimed: placed ?? (started?.start ? (choice.topic ?? null) : null),
    account: (topic) => accountOfStart(topic)?.account.name ?? accountNameOf(acct.account, env),
  });

  // The pickup: beside the pick, never in its way.
  pickupStep(p, g, { dryRun, out, env });

  // The drain's actions and the job tick: beside the pick; a failure is one line each.
  let watched = drainJobsStep(p, g, { drain, swap, swapError, auto, acct }, { dryRun, env, out });
  // The lander tick (fix-lander): right after the job tick, paused or not (a pause stops new topic
  // work, not a wave in flight, RISA-2305); never in the outage tick.
  landerStep(p, drain.state, { dryRun, env, out });

  // The sessions an account swap ended: each logged once live again, a headless slice restarted (RISA-4609).
  try {
    const { rows, paused } = facts;
    const waits = resume?.decision.waits;
    const f = { now, records, rows, paused, drain: facts.drain ?? drain, current: acct.account, waits };
    if (swapReopenStep(p, f, { dryRun, env, out, tell: tellTo() })) watched = true;
  } catch (e) {
    out(`account swap: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The home's gates hold the automatic rotations too: no fresh session on a machine that lost it (RISA-1084).
  // Away from the home, placement on: this machine's claimed lanes here are rotated as at home.
  const gates: RotationGates = { project: homeBlocked, inbox: homeInbox };
  if (placing && away && claimsTarget && claimsRead) gates.lanes = lanes;
  // The context follow-up: apart from the pick, and never in the way of its action.
  // Not while limited: a rotation or its question's helper opens a claude.
  try {
    if (!limited && contextStep(p, g, { dryRun, env, out, gates })) watched = true;
  } catch (e) {
    out(`context: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The stuck orchestrator: apart from the pick, like the context follow-up.
  try {
    if (!limited && stuckStep(p, g, { dryRun, env, out, every, gates })) watched = true;
  } catch (e) {
    out(`stuck: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The push helpers of earlier ticks that have ended leave Claude Code's list (RISA-3266).
  try {
    if (!dryRun) removeEndedHelpers(p.sessions, out);
  } catch (e) {
    out(`push helper: ${e instanceof Error ? e.message : String(e)}`);
  }

  // A headless session's question, pushed for it (RISA-438). Not while limited: the helper is a claude.
  try {
    if (!limited && pushStep(p, g, { dryRun, env: loggedInEnv(env, logins), out })) watched = true;
  } catch (e) {
    out(`push: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The finish of a landed topic: after the pick, one topic a tick.
  try {
    if (finishStep(p, g, drain, { dryRun, env, out })) watched = true;
  } catch (e) {
    out(`finish: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The lanes left with no orchestrator and none coming, after the finish had its ticks (RISA-4392).
  // Paused, the pick gives no reasons: the marks stay as they are.
  try {
    if (!facts.paused) deadLaneStep(p, pickReasons, { dryRun, tell: tellTo(), out, now });
  } catch (e) {
    out(`dead lane: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The land-idle backstop: an orchestrator idle after a landing with no rotation since.
  try {
    if (landIdleStep(p, g, drain, { dryRun, env, out, gates })) watched = true;
  } catch (e) {
    out(`land-idle: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The keep-alive, beside the pick: it takes no slot, so the pick's action still happens.
  // The inbox session waits until its folder is trusted (Claude Code's own files, only read).
  const unready: Record<string, string> = {};
  // The inbox kind reads the inbox home alone, the backlog kind the project's (RISA-1079).
  // The tender tends this project's lanes, so it waits with the backlog kind (queue-tender),
  // and the coordinator reads this project's mailbox, so it waits too (agent-roles).
  if (homeBlocked) unready.backlog = unready[TENDER_KIND] = unready[COORDINATOR_KIND] = homeBlocked;
  if (homeInbox) unready.inbox = homeInbox;
  if (env.RISA_KEEP_SESSIONS !== "off" && !unready.inbox) {
    const why = inboxUntrusted(inboxDirOf(records.find((r) => r.name === "inbox")?.record, env));
    if (why) unready.inbox = why;
    try {
      if (inboxReportStep(p, why, { dryRun, env, out })) watched = true;
    } catch (e) {
      out(`keep-alive inbox: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // The tender's own permission prompt or dialog: it can't raise its own (RISA-2530).
  if (env.RISA_TENDER !== "off")
    try {
      if (tenderWaitStep(p, { dryRun, env, out, now })) watched = true;
    } catch (e) {
      out(`keep-alive tender: ${e instanceof Error ? e.message : String(e)}`);
    }
  const kept = keptKinds(env, { hub: hubConfigured(env) });
  for (const kind of kept) {
    const why = startHeld(logins, kind);
    if (why) unready[kind] ??= why;
  }
  const keepDecisions = keepAliveDecision({
    kinds: kept,
    unready,
    sessions: facts.sessions,
    keep: readState(p.state).keepAlive ?? {},
    // Draining or limited holds it: a kept session is a reopen. A pause doesn't: it stops new
    // topic work, not the standing sessions (RISA-2867).
    held: drain.state === "normal" ? null : `usage is ${drain.state}: ${drain.why}`,
    off: env.RISA_KEEP_SESSIONS === "off",
    now,
    work: facts.work,
  });
  for (const d of keepDecisions)
    if (dryRun || d.action !== "none")
      out(
        `keep-alive ${d.kind}: ${d.action === "none" ? d.why : `${dryRun && (d.kind === TENDER_KIND || d.kind === COORDINATOR_KIND) && d.action === "open" ? "would open" : d.action} (${d.why})`}`,
      );

  // Session requests: after the keep-alive (a kept session it opens counts), before starts.
  const requested = (dry: boolean) => {
    // The start watch first: its confirm and fail run through a usage limit and another
    // machine's home; only its retry (a reopen) waits behind them.
    let watched = false;
    try {
      // Paused: no retry either (a reopen opens a session, RISA-2574).
      watched = watchStep(p, g, { dryRun: dry, env, out, retry: !limited && !homeBlocked && !facts.paused });
    } catch (e) {
      out(`session watch: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Limited: a request waits until the reset (opening it would spend extra usage).
    if (limited) return watched;
    // Another machine's home: a requested session (backlog-kind, the only kind) waits with the rest.
    if (homeBlocked) {
      if (dry) out(`session request: waits (${homeBlocked})`);
      return watched;
    }
    try {
      const starting = keepDecisions.filter((d) => d.action === "open").map((d) => d.kind);
      return requestStep(p, g, { dryRun: dry, env, out, starting }) || watched;
    } catch (e) {
      out(`session request: ${e instanceof Error ? e.message : String(e)}`);
      return watched;
    }
  };

  if (dryRun) {
    requested(true);
    out("(dry run: nothing written, nothing opened)");
    for (const l of lines) say(l);
    return { lines, action: choice.action, acted: false, mail, laneCare, summary };
  }

  // The pinned release's scripts, read now (RISA-1125): a pin this tick's pickup moved counts.
  const bin = launchBin({ main: p.main, env });
  const result = resultOf;
  /**
   * A launch that exited non-zero: the session never started. It counts as a death does
   * (RISA-4117): a reopen's toward MAX_REOPENS, a kept session's as a quick death, so one that
   * keeps failing (an untrusted folder, a daemon down) ends in its ask, not a retry every tick.
   */
  const neverOpened = (r: { ok: boolean; code: number | null; out: string; err: string }, count: string) =>
    `its launch failed (${result(r)}), counted as a death (${count})`;
  /**
   * A failed start or reopen of SESSION (KIND's, TOPIC's), WHY its line: counted as rule 4's failed
   * launches are (RISA-4035, RISA-4117), a prd session's reopens or a planner's restarts, with the
   * line the pick's ask names. Returns the count now.
   */
  const countFailed = (session: string, kind: string, topic: string, why: string): number => {
    const st = updateState(p.state, (s) => {
      s.codexFailed = { ...s.codexFailed, [session]: why };
      if (kind === "plan") countRestart(s, topic);
      else s.reopens = { ...s.reopens, [session]: (s.reopens?.[session] ?? 0) + 1 };
    });
    return (kind === "plan" ? st.planRestarts?.[topic] : st.reopens?.[session]) ?? 0;
  };
  /** A launch of SESSION that came up after failed ones clears their count, before its own (RISA-4035). */
  const clearFailed = (session: string, kind: string, topic: string) => {
    if (facts.codexFailed?.[session] === undefined) return;
    updateState(p.state, (s) => {
      delete s.codexFailed?.[session];
      if (kind === "plan") delete s.planRestarts?.[topic];
      else delete s.reopens?.[session];
    });
    delete facts.codexFailed[session];
  };

  let keptActed = false;
  for (const d of keepDecisions) {
    if (d.reset)
      updateState(p.state, (s) => {
        delete s.keepAlive?.[d.kind];
      });
    if (d.action === "open") {
      // A session that came up since the facts were read keeps its record.
      const current = readRecord(p.sessions, d.kind);
      if (current && recordLive(current)) {
        out(`  ${d.kind}: came up meanwhile, nothing opened`);
        continue;
      }
      // An account swap since the facts were read: nothing opens on stale facts.
      const stale = keepOpenStale(keepFacts, { accountAt: accountStateAt(env) });
      if (stale) {
        out(`  ${d.kind}: nothing opened (${stale})`);
        continue;
      }
      keptActed = true;
      writeRecord(p.sessions, d.kind, {
        kind: d.kind,
        managed: true,
        pid: undefined,
        started: undefined,
        ended: undefined,
        exit: undefined,
        rotating: undefined,
      });
      updateState(p.state, (s) => {
        s.keepAlive = {
          ...s.keepAlive,
          [d.kind]: { deaths: d.deaths ?? 0, openedAt: now },
        };
      });
      const r = run("bash", [releaseScript(bin, "open-session.sh"), d.kind], { cwd: p.main });
      // A launch that failed keeps the entry just written (RISA-4117): past the start grace the
      // next decision counts it as a quick death, so MAX_QUICK_DEATHS of them file the ask.
      out(
        `  ${d.kind}: ${r.ok ? result(r) : neverOpened(r, `quick death ${(d.deaths ?? 0) + 1} of ${MAX_QUICK_DEATHS}, read after the start grace`)}`,
      );
    } else if (d.action === "ask") {
      keptActed = true;
      // It waits, like the reopen question: an open burns usage, so it never defaults.
      const args = [
        "ask",
        "--topic",
        d.kind,
        "--question",
        d.text ?? "",
        "--session",
        KEEP_SESSION,
        "--waits",
      ];
      for (const o of d.options ?? []) args.push("--option", o);
      const r = run("node", [releaseAsk(bin), ...args], {
        cwd: p.main,
        env: { ...env, RISA_ASKS_DIR: p.asks },
      });
      const id = r.ok ? r.out.split("\n")[0].trim() : "";
      if (!/^a\d+$/.test(id)) {
        out(`  filing the keep-alive ask failed: ${result(r)}`);
        continue;
      }
      updateState(p.state, (s) => {
        s.keepAlive = {
          ...s.keepAlive,
          [d.kind]: { ...s.keepAlive?.[d.kind], deaths: d.deaths, asked: { id } },
        };
      });
      out(`  filed ask ${id}`);
      const push = pushLineOf(r.out);
      if (push === null) {
        out(`  ${HELPER_SESSION}: ${noPushWhy(r.out)}`);
        continue;
      }
      const helper = launchHelper({ main: p.main, sessions: p.sessions, line: push, env, run });
      if (!helper.ok) out(`  ${HELPER_SESSION} didn't start (ignored): ${result(helper)}`);
    }
  }

  // A managed tender or coordinator on an older release whose prompt changed is ended and
  // reopened on the release this project launches on (RISA-1559; release-cycle.ts).
  // Not while the work switch is off (facts.work), as the keep-alive opens nothing then.
  if (
    facts.work?.on !== false &&
    !facts.paused &&
    drain.state === "normal" &&
    !homeBlocked &&
    env.RISA_KEEP_SESSIONS !== "off"
  )
    try {
      const kinds = keptKinds(env, { hub: hubConfigured(env) });
      const cycled = cycleSessions({
        main: p.main,
        // An unpinned repo's: the release the link runs, not this dispatcher's own folder.
        root: cycleTarget({ main: p.main, fallback: dirname(bin), env }),
        work: facts.work,
        // The keep-alive's start grace for a reopened kind; put back when its reopen fails.
        opening: (kind) => {
          const before = readState(p.state).keepAlive?.[kind];
          updateState(p.state, (s) => {
            s.keepAlive = cycledEntry(s.keepAlive, kind, now);
          });
          return () =>
            updateState(p.state, (s) => {
              s.keepAlive = { ...s.keepAlive };
              if (before) s.keepAlive[kind] = before;
              else delete s.keepAlive[kind];
            });
        },
        sessions: p.sessions,
        ...cycleLandings({ main: p.main, env, landingDir: p.landing }),
        env,
        kinds,
        out,
        run,
      });
      if (cycled.some((a) => a.action === "cycle")) keptActed = true;
    } catch (e) {
      out(`release-cycle: ${e instanceof Error ? e.message : String(e)}`);
    }

  if (requested(false)) keptActed = true;

  // The resume's acts: ending a live stalled session, or this tick's one resume.
  if (resumeActStep(p, g, resume, { homeBlocked, laneCare, choice, now, out, env })) keptActed = true;

  switch (choice.action) {
    case "start":
    case "plan": {
      const topic = choice.topic as string;
      const kind: "prd" | "plan" = choice.action === "start" ? "prd" : "plan";
      const name = kind === "prd" ? topic : `plan-${topic}`;
      const session = `${kind}-${topic}`;
      const dir = join(p.loops, name);
      // A folder there is the topic's worktree only when git lists it on the kind's branch
      // (RISA-2232); a stray one refuses the start, logged once while the folder stays.
      const prefix = configOrNull(env)?.branches?.prefixes?.[kind];
      const there = topicFolder({
        main: p.main,
        dir,
        prefix: typeof prefix === "string" ? prefix : `${kind}/`,
      });
      if (there.state === "refused") {
        if (!readState(p.state).strayFolders?.includes(dir)) {
          out(`  ${session}: ${there.line}`);
          updateState(p.state, (s) => void (s.strayFolders = [...(s.strayFolders ?? []), dir]));
        }
        break;
      }
      const fresh = there.state !== "worktree";
      // An earlier session of the topic still live (its worktree gone) is ended first (RISA-1249).
      if (!endSuperseded(p, env, session, out, g.processes)) break;
      // Undoes this tick's worktree (commands/rm.sh takes its record too), leaving the
      // registry row alone (--no-registry: a fresh prd/ branch counts as merged,
      // so commands/rm.sh could mark the topic done or clear a standing row's hot files).
      // A placed start that never ran gives its claim back (placeStep's claim).
      const unplace = () => {
        if (placed !== topic || !claimsTarget || !fleet?.dropIn) return "";
        try {
          fleet.dropIn(claimsTarget.store, { project: claimsTarget.project, topic, by: homeMe });
          return `; its claim on ${claimsTarget.project}/${topic} dropped`;
        } catch (e) {
          return `; dropping its claim failed (${e instanceof Error ? e.message : String(e)})`;
        }
      };
      const undo = (force: boolean) => `; ${removeStart(p, { kind, topic, name, force }, { bin, now })}`;
      if (there.state === "stray") out(`  ${session}: ${there.clear()}`);
      // Decided before spendGo (below) takes the go, so a spent go still names the coordinator.
      const ordered = kind === "prd" && coordinatorOrdered(facts, topic);
      if (fresh) {
        const made = run("bash", [releaseCommand(bin, "new.sh"), kind, topic], {
          cwd: p.main,
          timeout: SETUP_TIMEOUT_MS,
        });
        // A commands/new.sh that failed after making the worktree: it goes (forced: it
        // holds nothing but this tick's half setup), so no worktree without a
        // managed record holds a slot as one opened by hand; a later tick retries.
        const partial = !made.ok && existsSync(dir) ? undo(true) : "";
        // A failed one counts as a failed launch does (RISA-4460): at MAX_REOPENS the pick asks.
        const count = made.ok
          ? 0
          : countFailed(session, kind, topic, `new.sh ${kind} ${topic} ${result(made)}`);
        out(
          `  new.sh ${kind} ${topic}: ${result(made)}${partial}${made.ok ? "" : `${unplace()} (failure ${count} of ${MAX_REOPENS})`}`,
        );
        // A start the coordinator ordered is told to its mailbox, once until the topic runs (RISA-2257).
        if (!made.ok && ordered)
          tellOnce(
            p,
            `start:${topic}`,
            [
              `Your order to start ${topic} failed: new.sh ${kind} ${topic} ${result(made)}.`,
              `Clears: fix what new.sh says; the dispatcher retries up to ${MAX_REOPENS} times, then asks to start it once more or hold ${topic}, your go kept (\`${toolCmd.prd} dispatch --wave-go ${topic} --why none\` takes it back).`,
            ].join("\n"),
            { tell: tellTo(), out, now },
          );
        if (!made.ok) break;
      }
      // The account it opens on (headroomAccount): every launch of the session, rotations
      // included, takes the record's (accountChoice). None: today's choice.
      // A plan takes the current account, unless that one is logged out (RISA-4269).
      if (choice.action === "start" || logins?.of(kind).out) accountOfStart(topic);
      // A standing start is remembered (RISA-1569): closed again with nothing runnable, it is parked.
      // A start below the wave minimum is its go's one wave (RISA-1658): spent, and logged with who and why.
      // So is the urgent start a go turned from a lone item's hotfix into a wave (RISA-1659).
      const lone =
        choice.action === "start" && topic === URGENT_TOPIC && !!loneUrgent({ ...facts, waveGo: {} });
      // So is the start of a standing topic parked with nothing runnable (RISA-2630): kept, the
      // go would start it again each time it closes.
      const unparked = choice.action === "start" && goUnparks(facts, topic);
      const go =
        choice.action === "start" && (belowWave(facts, topic) || lone || unparked)
          ? facts.waveGo?.[topic]
          : undefined;
      if (go && spendGo(p.waveGo, topic))
        out(
          lone
            ? `  ${topic}: one urgent item, a wave and not a hotfix on ${goText(go)}; the go is spent`
            : unparked
              ? `  ${topic}: parked with nothing runnable, started on ${goText(go)}; the go is spent`
              : `  ${topic}: below the wave minimum on ${goText(go)}; the go is spent`,
        );
      if (choice.action === "start") {
        const run = standingRun(facts, topic);
        updateState(p.state, (s) => {
          s.standing ??= {};
          if (run) s.standing[topic] = run;
          else delete s.standing[topic];
        });
      }
      if (opensOn) out(`  ${session}: on account ${opensOn.account.name} (${opensOn.why})`);
      // The session's record before this start: a wave handed back (`landerBack`) opens on opus.
      const before = readRecord(p.sessions, session);
      // An earlier headless run's fields go (session.sh's tab path keeps a record's fields, and
      // a headless launch writes its own), so a tab session, the fallback's too, has none.
      writeRecord(p.sessions, session, {
        kind,
        topic,
        managed: true,
        auto: true,
        removing: undefined,
        headless: undefined,
        sessionId: undefined,
        bgId: undefined,
        configDir: undefined,
        settingsFile: undefined,
        account: opensOn?.account.name,
        accountAt: opensOn ? new Date(now).toISOString() : undefined,
      });
      const row = facts.rows.find((r) => r.topic === topic);
      // A planner: its row's model. An orchestrator: dispatch/lander-model.ts's answer for its row
      // (RISA-1884); an unflagged row keeps today's opus, so only the record's `landerBack` goes in.
      const model =
        kind === "plan"
          ? (describe("plan", { when: "open", flags: row?.flags }).model.claude ?? "")
          : orchestratorModel({
              when: "open",
              row,
              config: configOrNull(env),
              machine: machineOrNull(env),
              record: before ? { landerBack: before.landerBack } : null,
            });
      // A plan of a draft row restarts its stopped planner: counted once it opened (rule 6),
      // against the count rule 2's reopens share.
      const restarted = () => {
        if (choice.action === "plan" && facts.rows.find((r) => r.topic === topic)?.state === "draft")
          updateState(p.state, (s) => countRestart(s, topic));
      };
      // The role's CLI and model (the agent adapter); every kind launches in the background.
      const agent = agentFor(countsAs(kind).machine, machineOrNull(env));
      const line = { kind, topic, dir, wrapper: releaseScript(bin, "session.sh"), model, agent };
      const bg = run("bash", ["-c", sessionLine({ ...line, headless: true })], { cwd: p.main });
      if (bg.ok) {
        // A start after failed starts clears their count (RISA-4035), before this one's.
        clearFailed(session, kind, topic);
        restarted();
        out(`  ${session}: started headless (${result(bg)})`);
        break;
      }
      const why = (bg.err || bg.out).split("\n").pop() || `exit ${bg.code ?? "timeout"}`;
      // One cut off at its limit may have started its session first (RISA-4610): never removed under it.
      // An earlier run's process and end go first: the record of a failed launch names no pid.
      writeRecord(p.sessions, session, {
        pid: undefined,
        started: undefined,
        ended: undefined,
        exit: undefined,
      });
      const left = adoptLaunched(p, session, name, out);
      if (left === "live") {
        clearFailed(session, kind, topic);
        restarted();
        break;
      }
      // A failed launch, whatever its program (no record in time, an untrusted folder; RISA-4112),
      // counts as the death check's deaths do (RISA-4035): a prd session's reopens, a planner's
      // restarts; at MAX_REOPENS the pick asks to start it once more or hold the topic, so no
      // tick makes and removes its worktree again.
      const count = countFailed(session, kind, topic, why);
      const { label } = adapterFor(agent.cli);
      const failed =
        agent.cli === DEFAULT_PROGRAM
          ? `its launch failed (${result(bg)})`
          : `its ${label} launch failed (${why})`;
      out(
        `  ${session}: ${failed}, so nothing started (failure ${count} of ${MAX_REOPENS}${count >= MAX_REOPENS ? ": not started again until an ask's answer" : "; a later tick retries"})${fresh && left === "none" ? undo(false) : ""}${left === "none" ? unplace() : ""}`,
      );
      const clears = `the dispatcher retries up to ${MAX_REOPENS} times, then asks to start it once more or hold ${topic}`;
      // A start that never ran closed nothing: no parking on it, and its go stays.
      if (choice.action === "start") updateState(p.state, (s) => void delete s.standing?.[topic]);
      if (go) writeGo(p.waveGo, topic, go);
      if (ordered)
        tellOnce(
          p,
          `start:${topic}`,
          [
            `Your order to start ${topic} failed: its launch failed (${why}).`,
            `Clears: fix what the launch says; ${clears}, your go kept (\`${toolCmd.prd} dispatch --wave-go ${topic} --why none\` takes it back).`,
          ].join("\n"),
          { tell: tellTo(), out, now },
        );
      break;
    }
    case "hotfix": {
      // A lone urgent item (RISA-1659). A failed one logs and changes nothing: the item stays
      // waiting for a later tick, the coordinator told once while it is the lone one.
      const name = choice.name as string;
      const item = choice.item as string;
      openHotfix(
        p,
        { name, item, by: "agent", what: item, key: `hotfix:${name}` },
        { bin, tell: tellTo(), out, now },
      );
      break;
    }
    case "reopen": {
      const session = choice.session as string;
      // Its failed start may have left it running (settleLeft said why): a second one never opens over it.
      if (maybeLive.has(session)) break;
      // A live claude the dead record no longer names is ended first (RISA-1249).
      if (!endSuperseded(p, env, session, out, g.processes)) break;
      // A lander topic's closer (counted: false): marked `opened` as it is taken, managed from now
      // on, so a launch that fails or a session that dies after it is an ordinary death.
      const planned = choice.counted === false;
      if (planned) writeRecord(p.sessions, session, { lander: "opened", managed: true });
      // Every kind comes back in the background (open-session.sh): a dead background record
      // resumes its conversation, any other starts fresh.
      const r = run("bash", [releaseScript(bin, "open-session.sh"), choice.worktree as string], {
        cwd: p.main,
      });
      // Counted, launched or not (RISA-4117): one that never launched counts as a failed start
      // does, so past MAX_REOPENS the pick asks; one that launched after failed ones clears
      // their count first. A planner's reopen counts against its topic's restarts (shared with
      // rule 6's plan of a draft).
      const planTopic = topicOfName(session, "plan");
      const kind = planTopic ? "plan" : "prd";
      const topic = planTopic ?? (choice.topic as string);
      if (planned)
        out(
          `  ${session}: ${r.ok ? result(r) : `its launch failed (${result(r)}); a later tick reopens it`}`,
        );
      else if (!r.ok) {
        const count = countFailed(session, kind, topic, `its reopen failed (${result(r)})`);
        out(`  ${session}: ${neverOpened(r, `${count} of ${MAX_REOPENS}`)}`);
      } else {
        clearFailed(session, kind, topic);
        updateState(p.state, (s) => {
          if (kind === "plan") countRestart(s, topic);
          else s.reopens = { ...s.reopens, [session]: (s.reopens?.[session] ?? 0) + 1 };
        });
        out(`  ${session}: ${result(r)}`);
      }
      break;
    }
    case "ask": {
      const session = choice.session as string;
      const topic = choice.topic as string;
      // Its own question waits: a reopen burns usage (money), so it never defaults.
      const args = [
        "ask",
        "--topic",
        topic,
        "--question",
        choice.text ?? "",
        "--session",
        DISPATCH_SESSION,
        "--waits",
      ];
      for (const o of choice.options ?? []) args.push("--option", o);
      const r = run("node", [releaseAsk(bin), ...args], {
        cwd: p.main,
        env: { ...env, RISA_ASKS_DIR: p.asks },
      });
      const id = r.ok ? r.out.split("\n")[0].trim() : "";
      if (!/^a\d+$/.test(id)) {
        out(`  filing the ask failed: ${result(r)}`);
        break;
      }
      updateState(p.state, (s) => {
        s.asked = { ...s.asked, [session]: { id, topic } };
      });
      const push = pushLineOf(r.out);
      out(`  filed ask ${id}`);
      if (push === null) {
        out(`  ${HELPER_SESSION}: ${noPushWhy(r.out)}`);
        break;
      }
      const helper = launchHelper({ main: p.main, sessions: p.sessions, line: push, env, run });
      out(
        helper.ok
          ? `  ${HELPER_SESSION}: ${result(helper)}`
          : `  ${HELPER_SESSION} didn't start (ignored): ${result(helper)}`,
      );
      break;
    }
    default:
      if (!keptActed && tidyDue(readState(p.state), now, { action: choice.action, paused: facts.paused })) {
        const r = run("node", [releaseCommand(bin, "tidy-cli.ts"), "--yes"], { cwd: p.main });
        updateState(p.state, (s) => void (s.lastTidy = now));
        out(`tidy --yes: ${result(r)}`);
        for (const l of lines) say(l);
        return { lines, action: "tidy", acted: true, mail, laneCare, summary };
      }
  }
  // The pin bump (RISA-1608, RISA-3587), beside the pick and after it: its worktree's setup never
  // delays a start. Only where the home lets work start; a machine with no hub (none configured,
  // nothing injected) has no releases to read.
  if (!homeBlocked && (releases !== listReleases || hubConfigured(env)))
    if (pinStep(p, g, { env, out, list: releases, marks: pinMarks, tell: tellTo() })) keptActed = true;
  for (const l of lines) say(l);
  return {
    lines,
    action: choice.action,
    acted: choice.action !== "none" || watched || keptActed,
    mail,
    laneCare,
    summary,
  };
}
