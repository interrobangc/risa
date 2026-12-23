// The state tender (state-tender): one process per machine that scans what runs on it and
// publishes the facts to the hub's machine_facts (state-facts.ts), so a reader sees
// every machine's sessions and accounts as they are, not as git last carried them. Its front,
// loops/commands/state-tender.ts, is the process: it hands in the scanners (tender-facts.ts Scanners).
//
// - tenderStep(state, { now, facts, connected, schema }) (pure): the next state and one
//   action: `publish` when FACTS differ from the last published (compared without their
//   order) or PUBLISH_SEC has passed since; `connect` when not connected and the backoff has
//   passed (it doubles from SCAN_SEC to BACKOFF_MAX_SEC and resets on a publish); else
//   `wait`. With SCHEMA below FACTS_SCHEMA it never publishes. LINE is the hub state's
//   change (publishing, hub down, hub old), once per change, null otherwise.
// - run(scanners, { env, connect, now, collect, sleep, once, rounds }): no hub URL (as hubEnv resolves
//   it for hubCall) is one log line and 0; a held lock (LOCK_FILE, shared/pid-lock.ts: one tender per
//   machine) is 0; else the loop: collect (tender-facts.ts), step,
//   act, sleep SCAN_SEC (SLEEP, by default tender-wake.ts wakeSleep: a session's hook wakes it
//   sooner, never sooner than a second after the scan began; given the scan's start). One hub connection, its URL resolved afresh (hubEnv) at each
//   connect attempt, so a reconnect after a rotation uses the promoted `hub.url`; any hub
//   error closes it and counts as down; a collect error is logged and the last facts kept.
//   Its lasting row, the hub's next password and the turns go through tender-hub.ts, whose faults
//   never stop it or close the hub. SIGTERM and SIGINT remove the lock,
//   close the connection and exit 0. Lines go to `~/.risa/state-tender.log` with a time.
//   Each round, on the hub's host (store/db-dump.ts isHubHost), when nightlyDue says so from
//   the dumps folder's state file, it starts `store/db-dump.ts nightly` detached (START), the
//   try's time written to the state file first, never awaiting it: a restarted tender reads the
//   try from the file and starts no second run.
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { machineName } from "../config/machine-name.ts";
import { HUB_VAR, MACHINE_DIR, loadMachineConfig } from "../config/machine.ts";
import { lockHolder, releaseLock, takeLock } from "../shared/pid-lock.ts";
import { releaseOf } from "../shared/this-release.ts";
import { dumpsDir, isHubHost, nightlyDue, nightlyState, startNightly, writeState } from "../store/db-dump.ts";
import { connect as connectHub, schemaOf } from "../store/hub-db.ts";
import { hubEnv } from "../store/live-backend.ts";
import { FACTS_SCHEMA, TTL_SEC, publishFacts } from "./state-facts.ts";
import type { Fact } from "./state-facts.ts";
import { SCAN_SEC, tenderFacts } from "./tender-facts.ts";
import type { Scanned, Scanners } from "./tender-facts.ts";
import { tenderHub } from "./tender-hub.ts";
import { message } from "./tender-text.ts";
import { wakeFile, wakeSleep } from "./tender-wake.ts";

/** Seconds after which unchanged facts are published again. */
export const PUBLISH_SEC = 20;
/** The longest wait between connect attempts. */
export const BACKOFF_MAX_SEC = 60;
/** The lock and the log, in `~/.risa`. */
export const LOCK_FILE = "state-tender.lock";
export const LOG_FILE = "state-tender.log";

// ---- the step -------------------------------------------------------------------

export type TenderState = {
  last?: string | null;
  publishedAt?: number;
  retryAt?: number;
  backoffSec?: number;
  tried?: boolean;
  hub?: "up" | "down" | "old" | null;
};

/** FACTS as one text, the same whatever their order. Pure. */
export const factsKey = (facts: Fact[]) => JSON.stringify(facts.map((f) => JSON.stringify(f)).sort());

const LINES = {
  up: "publishing this machine's facts to the hub",
  down: `the hub is down: publishing nothing, trying again within ${BACKOFF_MAX_SEC} s`,
  old: `the hub has no facts table (schema below ${FACTS_SCHEMA}): publishing nothing until risa db migrate`,
};

/** The tender's next state and action. Pure. */
export function tenderStep(
  state: TenderState,
  {
    now,
    facts,
    connected,
    schema = null,
  }: { now: number; facts: Fact[] | null; connected: boolean; schema?: number | null },
): { state: TenderState; action: "publish" | "connect" | "wait"; line: string | null } {
  const s = { backoffSec: SCAN_SEC, hub: null, last: null, ...state };
  const said = (hub: "up" | "down" | "old") => (s.hub === hub ? null : LINES[hub]);
  if (!connected) {
    // Nothing is known to be on the hub: publish at once when connected again.
    const line = s.tried ? said("down") : null;
    const hub = s.tried ? "down" : s.hub;
    if (s.retryAt === undefined || now >= s.retryAt) {
      const wait = s.backoffSec ?? SCAN_SEC;
      return {
        state: {
          ...s,
          hub,
          last: null,
          tried: true,
          retryAt: now + wait * 1000,
          backoffSec: Math.min(wait * 2, BACKOFF_MAX_SEC),
        },
        action: "connect",
        line,
      };
    }
    return { state: { ...s, hub, last: null }, action: "wait", line };
  }
  if (schema !== null && schema < FACTS_SCHEMA)
    return { state: { ...s, hub: "old", last: null }, action: "wait", line: said("old") };
  if (!facts) return { state: s, action: "wait", line: null };
  const key = factsKey(facts);
  const due = key !== s.last || s.publishedAt === undefined || now - s.publishedAt >= PUBLISH_SEC * 1000;
  if (!due) return { state: s, action: "wait", line: null };
  return {
    state: { ...s, hub: "up", last: key, publishedAt: now, backoffSec: SCAN_SEC, retryAt: now },
    action: "publish",
    line: said("up"),
  };
}

// ---- the loop -------------------------------------------------------------------

/**
 * The tender, on SCANNERS: returns its exit code (0) once ROUNDS are done (ONCE: one); for ever otherwise.
 *   collect: the round's facts (tenderFacts on SCANNERS), for tests: with it no rows go to `turns`;
 *   start: the nightly run's starter (startNightly; its pid); hubHost: isHubHost, for tests
 */
export async function run(
  scanners: Scanners,
  {
    env = process.env,
    connect = connectHub,
    now = Date.now,
    collect,
    sleep = (ms, since) => wakeSleep({ file: wakeFile(env), ms, since }),
    once = false,
    rounds = once ? 1 : Infinity,
    start = startNightly,
    hubHost = isHubHost,
  }: {
    env?: Record<string, string | undefined>;
    connect?: (url: string, opts?: { env?: Record<string, string | undefined> }) => Promise<any>;
    now?: () => number;
    collect?: () => Fact[] | Promise<Fact[]>;
    sleep?: (ms: number, since: number) => Promise<any>;
    once?: boolean;
    rounds?: number;
    start?: (env: Record<string, string | undefined>) => number;
    hubHost?: (url: string) => Promise<boolean>;
  } = {},
) {
  const dir = join(env.HOME || homedir(), MACHINE_DIR);
  const logFile = join(dir, LOG_FILE);
  const log = (line: string) => {
    try {
      mkdirSync(dir, { recursive: true });
      appendFileSync(logFile, `${new Date(now()).toISOString()} ${line}\n`);
    } catch {
      /* the log is best effort */
    }
  };
  // The hub URL as hub calls get it, read afresh at each use: a rotation changes `hub.url`.
  const hubUrl = () => String(hubEnv(env as NodeJS.ProcessEnv)[HUB_VAR] ?? "");
  // Set by hand at start-up: never staged or promoted (the tool can't rewrite it).
  const pinned = env[HUB_VAR] !== undefined;
  if (!hubUrl()) {
    log("no hub URL on this machine: the state tender has nothing to publish to");
    return 0;
  }
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, LOCK_FILE);
  if (!takeLock(lock, { now: now() })) {
    log(`another state tender (pid ${lockHolder(lock)?.pid ?? "?"}) holds ${lock}: leaving it`);
    return 0;
  }
  const cache = new Map();
  // The last scan's rows, for the turn publisher: null until a scan made them.
  // `at`, the rows' time: a turns file written after it may be a session the rows missed (RISA-4387).
  let rows: (Scanned & { at: number }) | null = null;
  const gather =
    collect ??
    (() => {
      const at = now();
      return tenderFacts(scanners, {
        env,
        machine: loadMachineConfig({ env }),
        now: at,
        cache,
        log,
        onRows: (scanned) => (rows = { ...scanned, at }),
      });
    });
  const machine = machineName(env);
  const onHub = tenderHub({ ...scanners, machine, env, pinned, log });

  let db: any = null;
  let schema: number | null = null;
  let why = "";
  const close = async () => {
    const d = db;
    db = null;
    schema = null;
    try {
      await d?.end();
    } catch {
      /* already gone */
    }
  };
  const stop = (sig: string) => {
    log(`stopped (${sig}), pid ${process.pid}`);
    releaseLock(lock);
    Promise.race([close(), new Promise((r) => setTimeout(r, 2000))]).finally(() => process.exit(0));
  };
  const onTerm = () => stop("TERM");
  const onInt = () => stop("INT");
  process.on("SIGTERM", onTerm);
  process.on("SIGINT", onInt);
  log(`started, pid ${process.pid}, release ${releaseOf() ?? "unknown"}, as ${machine}`);

  // The try's time is the state file's, never this loop's: a restarted tender starts none.
  const nightlyIfDue = async () => {
    if (!(await hubHost(hubUrl()))) return;
    const dumps = dumpsDir(env);
    const s = nightlyState(dumps);
    const at = now();
    if (!nightlyDue({ now: at, host: true, files: s.files, lastTry: s.lastTry, toReport: s.toReport }))
      return;
    // The try's time first (the run writes its own pid over it): a round or a restarted
    // tender after this one finds it, whatever the run has done by then.
    writeState(dumps, { ...s.state, try: { at: new Date(at).toISOString(), pid: 0 } });
    log(`started the nightly dump (pid ${start(env)})`);
  };

  let facts: Fact[] | null = null;
  let state: TenderState = {};
  try {
    for (let round = 0; round < rounds; round++) {
      const began = now();
      try {
        facts = await gather();
      } catch (e) {
        log(`the scan failed, keeping the last facts: ${message(e)}`);
      }
      try {
        await nightlyIfDue();
      } catch (e) {
        log(`the nightly run's check failed: ${message(e)}`);
      }
      if (db && (schema === null || schema < FACTS_SCHEMA)) {
        try {
          schema = await schemaOf(db);
        } catch (e) {
          why = message(e);
          await close();
        }
      }
      await onHub.put(db);
      if (db && schema !== null && schema >= FACTS_SCHEMA) await onHub.scan(db);
      let step = tenderStep(state, { now: now(), facts: onHub.shown(facts), connected: !!db, schema });
      state = step.state;
      if (step.line) log(state.hub === "down" && why ? `${step.line}: ${why}` : step.line);
      if (step.action === "connect") {
        try {
          db = await connect(hubUrl(), { env });
          schema = await schemaOf(db);
          why = "";
          onHub.owe();
          await onHub.put(db);
          await onHub.scan(db);
          // Connected: publish in this round, not the next.
          step = tenderStep(state, { now: now(), facts: onHub.shown(facts), connected: true, schema });
          state = step.state;
          if (step.line) log(step.line);
        } catch (e) {
          why = message(e);
          await close();
        }
      }
      if (step.action === "publish" && db && facts) {
        try {
          await publishFacts(db, { machine, facts: onHub.shown(facts) as Fact[], ttlSec: TTL_SEC });
        } catch (e) {
          why = message(e);
          await close();
        }
      }
      await onHub.send(db, rows);
      if (round + 1 < rounds) await sleep(SCAN_SEC * 1000, began);
    }
  } finally {
    process.off("SIGTERM", onTerm);
    process.off("SIGINT", onInt);
    await close();
    releaseLock(lock);
  }
  return 0;
}
