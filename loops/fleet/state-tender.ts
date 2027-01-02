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
//   error closes it and counts as down; a collect error is logged and the last facts kept, but never
//   the ranking (tender-hub.ts rank), worked out afresh each connected round.
//   Its lasting row, the hub's next password and the turns go through tender-hub.ts, whose faults
//   never stop it or close the hub. SIGTERM and SIGINT remove the lock,
//   close the connection and exit 0. Lines go to `~/.risa/state-tender.log` with a time.
//   All a round's readers share one listing of each account's background sessions, made in it (shared/tick-memo.ts, RISA-5652).
//   Right after each scan the thread that beats for this machine's seats (seat-beat.ts) is told who works in them.
//   Each round it asks for the hub's nightly dump (the scanners' `nightly`), whose fault is logged.
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { machineName } from "../config/machine-name.ts";
import { HUB_VAR, MACHINE_DIR, loadMachineConfig } from "../config/machine.ts";
import { lockHolder, releaseLock, takeLock } from "../shared/pid-lock.ts";
import { endRound, startRound } from "../shared/tick-memo.ts";
import { releaseOf } from "../shared/this-release.ts";
import { connect as connectHub, schemaOf } from "../store/hub-db.ts";
import { hubEnv } from "../store/live-backend.ts";
import { FACTS_SCHEMA, TTL_SEC, publishFacts } from "./state-facts.ts";
import type { Fact } from "./state-facts.ts";
import { startBeats } from "./seat-beat.ts";
import { LOCK_FILE } from "./seat-beat-mark.ts";
import { SCAN_SEC, tenderFacts } from "./tender-facts.ts";
import type { Scanned, Scanners } from "./tender-facts.ts";
import { tenderHub } from "./tender-hub.ts";
import { message, toldOnce } from "./tender-text.ts";
import { wakeFile, wakeSleep } from "./tender-wake.ts";

/** Seconds after which unchanged facts are published again. */
export const PUBLISH_SEC = 20;
/** The longest wait between connect attempts. */
export const BACKOFF_MAX_SEC = 60;
/** The log, in `~/.risa`, beside the lock (LOCK_FILE). */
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

/**
 * FACTS with the tender fact saying how long before its publish the scan behind them began: facts kept over a failed
 * scan are published again too. Added as they are published, so that it makes no facts differ. Pure.
 */
export const withScanAge = (facts: Fact[], scanAgeMs: number): Fact[] =>
  facts.map((f) => (f.kind === "tender" ? { ...f, fact: { ...f.fact, scanAgeMs } } : f));

// ---- the loop -------------------------------------------------------------------

/**
 * The tender, on SCANNERS: returns its exit code (0) once ROUNDS are done (ONCE: one); for ever otherwise.
 *   collect: the round's facts (tenderFacts on SCANNERS), for tests: with it no rows go to `turns`, and no seat is beaten for
 */
export async function run(
  scanners: Scanners,
  {
    env = process.env,
    connect = connectHub,
    now = Date.now,
    collect,
    beat = startBeats,
    sleep = (ms, since) => wakeSleep({ file: wakeFile(env), ms, since }),
    once = false,
    rounds = once ? 1 : Infinity,
  }: {
    env?: Record<string, string | undefined>;
    connect?: (url: string, opts?: { env?: Record<string, string | undefined> }) => Promise<any>;
    now?: () => number;
    collect?: () => Fact[] | Promise<Fact[]>;
    beat?: typeof startBeats;
    sleep?: (ms: number, since: number) => Promise<any>;
    once?: boolean;
    rounds?: number;
  } = {},
) {
  const dir = join(env.HOME || homedir(), MACHINE_DIR);
  const logFile = join(dir, LOG_FILE);
  let logSaid = false;
  const log = (line: string) => {
    try {
      mkdirSync(dir, { recursive: true });
      appendFileSync(logFile, `${new Date(now()).toISOString()} ${line}\n`);
    } catch (e) {
      // The log is best effort, its failure said once.
      if (!logSaid) console.error(`state-tender: writing ${logFile} failed: ${(e as Error).message}`);
      logSaid = true;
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
  const beats = collect ? null : beat({ env, machine, log });
  const tellSeats = toldOnce(log);
  /** The beat told who works in the seats here; a scan that fails tells it nothing, and its last answer grows old. */
  const giveSeats = () => {
    if (!beats || !rows) return;
    const at = now();
    const faults: string[] = [];
    try {
      const { checkouts } = rows;
      beats.give({ at, working: scanners.seats({ checkouts, now: at, env, log: (l) => faults.push(l) }) });
    } catch (e) {
      faults.push(`who works in the seats here isn't known: ${message(e)}`);
    }
    tellSeats(faults);
  };
  const onHub = tenderHub({ ...scanners, machine, env, pinned, now, log });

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
      // fallback: already gone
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

  let facts: Fact[] | null = null;
  // When the scan that made FACTS began.
  let scannedAt = 0;
  let state: TenderState = {};
  try {
    for (let round = 0; round < rounds; round++) {
      const began = now();
      startRound();
      try {
        facts = await gather();
        scannedAt = began;
      } catch (e) {
        log(`the scan failed, keeping the last facts: ${message(e)}`);
      }
      giveSeats();
      try {
        await scanners.nightly({ url: hubUrl(), env, now: now(), log });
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
      const ready = db && schema !== null && schema >= FACTS_SCHEMA;
      if (ready) await onHub.scan(db);
      await onHub.rank(ready ? db : null, rows);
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
          await onHub.rank(db, rows);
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
          await publishFacts(db, {
            machine,
            facts: withScanAge(onHub.shown(facts) as Fact[], now() - scannedAt),
            ttlSec: TTL_SEC,
          });
        } catch (e) {
          why = message(e);
          await close();
        }
      }
      await onHub.send(db, rows);
      if (db && schema !== null && schema >= FACTS_SCHEMA) await onHub.usage(db, facts);
      endRound();
      if (round + 1 < rounds) await sleep(SCAN_SEC * 1000, began);
    }
  } finally {
    endRound();
    process.off("SIGTERM", onTerm);
    process.off("SIGINT", onInt);
    await close();
    await beats?.end();
    releaseLock(lock);
  }
  return 0;
}
