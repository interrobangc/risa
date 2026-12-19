// The state tender (state-tender): one process per machine that scans what runs on it and
// publishes the facts to the hub's machine_facts (loops/fleet/state-facts.ts), so a reader sees
// every machine's sessions and accounts as they are, not as git last carried them.
//
// - tenderStep(state, { now, facts, connected, schema }) (pure): the next state and one
//   action: `publish` when FACTS differ from the last published (compared without their
//   order) or PUBLISH_SEC has passed since; `connect` when not connected and the backoff has
//   passed (it doubles from SCAN_SEC to BACKOFF_MAX_SEC and resets on a publish); else
//   `wait`. With SCHEMA below FACTS_SCHEMA it never publishes. LINE is the hub state's
//   change (publishing, hub down, hub old), once per change, null otherwise.
// - tenderFacts({ machine, env, now, cache, hubNext, hubNow }): the facts: the `tender` fact
//   (this release, this pid, when it started, SCAN_SEC, and hubNext and hubNow, the staged
//   and current hub passwords' fingerprints, each left out when null), the sessions (state-scan.ts scanSessions) and the
//   accounts (state-accounts.ts scanAccounts, its login cache CACHE kept by the caller),
//   then one `activity` fact per live recorded session in each configured repo, keyed
//   `<project>/<name>`: { project, session, label, state, since, userAt, commands, subagents,
//   jobs, context: { size, limit, hard, over, note } } (sessions/activity.ts activityRows over
//   the repo's .loops/.sessions, .loops/.jobs and .loops/.context, its limits under the repo's
//   own config); a missing reading is null. fleet_read.console_activity carries `fact` whole.
//   One repo's scan failing drops only that repo's rows and logs it (LOG, stderr by default);
//   its config failing to load logs it and publishes that repo's limits null. Then one `tail`
//   fact per row with a transcript (tailFacts), after one `presence` fact per row (presence-facts.ts), keyed `<project>/<name>`: { project, session,
//   turns } (sessions/transcript-tail.ts transcriptTail, at its own limits), CACHE
//   keeping each file's turns by size and mtime so an unchanged transcript isn't reread; a
//   file no row of any project names this pass is dropped from it, a removed repo's or a
//   failed scan's too (RISA-3858). The same reads give each Claude account's login signs
//   (transcript-tail.ts loginSigns), noted in cost/login-refusals.ts each scan: the backstop for
//   a StopFailure hook that never ran (RISA-4276). ONROWS, when given, is handed the scanned rows
//   ([project, rows][]), the project to main checkout map and the projects whose config failed
//   to load (named by their folder), for the turn publisher.
// - takeLock(file, { release, pid, now }), lockHolder(file): the one-per-machine lock,
//   `~/.risa/state-tender.lock` as JSON { pid, release, startedAt }, written whole then
//   renamed under a guard folder (`<lock>.takeover`) so of two takers one wins; a dead
//   holder's lock is taken over, a live one's is not (message-pickup.ts takeWatchLock).
// - run({ env, connect, now, collect, sleep, once, rounds }): no hub URL (as hubEnv resolves
//   it for hubCall) is one log line and 0; a held lock is 0; else the loop: collect, step,
//   act, sleep SCAN_SEC (SLEEP, by default tender-wake.ts wakeSleep: a session's hook wakes it
//   sooner, never sooner than a second after the scan began; given the scan's start). One hub connection, its URL resolved afresh (hubEnv) at each
//   connect attempt, so a reconnect after a rotation uses the promoted `hub.url`; any hub
//   error closes it and counts as down; a collect error is logged and the last facts kept.
//   At each connect it puts its lasting row (records kind TENDER_KIND, key the machine's
//   name, { release }); a put that fails (a transient fault, a hub without the records
//   table) is tried again each scan while connected until one succeeds (RISA-1621); each scan while connected, unless its start-up ENV sets RISA_HUB_URL,
//   it lists the hub's NEXT_KIND rows and hands them to stageFromHub (hub-rotate.ts) with
//   `hub.url` read at that scan, and its tender fact carries the hubNext and hubNow returned.
//   Either failing is logged (URLs redacted) and never stops it. SIGTERM and SIGINT remove the lock,
//   close the connection and exit 0. Lines go to `~/.risa/state-tender.log` with a time.
//   Each round, on the hub's host (store/db-dump.ts isHubHost), when nightlyDue says so from
//   the dumps folder's state file, it starts `store/db-dump.ts nightly` detached (START), the
//   try's time written to the state file first, never awaiting it: a restarted tender reads the
//   try from the file and starts no second run.
//   Each round while connected, after the facts publish step, the default GATHER's rows go to
//   the turn publisher (turn-publish.ts publishTurns, its cursors kept for the tender's life);
//   a failure is logged once per change and never stops the tender or closes the hub.
//
//   node loops/fleet/state-tender.ts run
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
  appendFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { dumpsDir, isHubHost, nightlyDue, nightlyState, startNightly, writeState } from "../store/db-dump.ts";
import { connect as connectHub, redact, schemaOf } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { NEXT_KIND, TENDER_KIND, stageFromHub } from "../store/hub-rotate.ts";
import { machineName } from "./home.ts";
import { isMain } from "../shared/is-main.mjs";
import { hubEnv } from "../store/live-backend.ts";
import { HUB_VAR, MACHINE_DIR, accountsOf, loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { scanAccounts } from "./state-accounts.ts";
import { FACTS_SCHEMA, publishFacts } from "./state-facts.ts";
import { scanSessions } from "./state-scan.ts";
import { activityRows } from "../sessions/activity.ts";
import { loginSigns, transcriptTail } from "../sessions/transcript-tail.ts";
import type { LoginSigns } from "../sessions/transcript-tail.ts";
import { isCodex } from "../sessions/headless.ts";
import { accountKey } from "../config/host.ts";
import { noteLogin } from "../cost/login-refusals.ts";
import { readPending, readRecords as readSessionRecords, sessionsDirOf } from "../sessions/sessions.ts";
import { readRecords as readJobRecords } from "../dispatch/job.ts";
import { wakeFile, wakeSleep } from "./tender-wake.ts";
import { presenceFacts } from "./presence-facts.ts";
import { publishTurns } from "./turn-publish.ts";
import type { Cursor } from "./turn-publish.ts";

/** Seconds between scans. */
export const SCAN_SEC = 5;
/** Seconds after which unchanged facts are published again. */
export const PUBLISH_SEC = 20;
/** Seconds a published fact lives on the hub. */
export const TTL_SEC = 60;
/** The longest wait between connect attempts. */
export const BACKOFF_MAX_SEC = 60;
/** The lock and the log, in `~/.risa`. */
export const LOCK_FILE = "state-tender.lock";
export const LOG_FILE = "state-tender.log";

/** This release's version, from its package.json; null when unreadable. */
export function releaseOf() {
  try {
    return (
      JSON.parse(readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8"))
        .version ?? null
    );
  } catch {
    return null;
  }
}

const STARTED_AT = new Date().toISOString();

// ---- the step -------------------------------------------------------------------

export type TenderState = {
  last?: string | null;
  publishedAt?: number;
  retryAt?: number;
  backoffSec?: number;
  tried?: boolean;
  hub?: "up" | "down" | "old" | null;
};
export type Fact = { kind: string; key: string; fact: any };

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

// ---- the facts ------------------------------------------------------------------

/** One repo's project config, as the tender loads it each pass: with the tender's env. */
type ConfigLoad = (path: string, env: Record<string, string | undefined>) => Record<string, any>;

const loadRepoConfig: ConfigLoad = (path, env) => loadConfig({ path, env }).config;

/**
 * The project name to main checkout map for the machine config's repos (each repo's
 * project config's name, else its folder's name), and each project's config, loaded once
 * (LOAD, with ENV) for the pass: null with none, false when the load threw (logged once).
 */
function reposOf(
  machine: Machine | null,
  env: Record<string, string | undefined>,
  log: (line: string) => void,
  load: ConfigLoad = loadRepoConfig,
) {
  const repos = new Map<string, string>();
  const configs = new Map<string, Record<string, any> | null | false>();
  for (const r of machine?.repos ?? []) {
    let config: Record<string, any> | null | false = null;
    let name: string | null = null;
    try {
      const path = configIn(r.path);
      if (path) {
        config = load(path, env);
        name = config?.name ?? null;
      }
    } catch (e) {
      config = false;
      log(
        `config of ${basename(r.path)} (${r.path}) failed to load, its context limits published null and its presence facts publish store ${basename(r.path)}: ${message(e)}`,
      );
    }
    const project = name || basename(r.path);
    repos.set(project, r.path);
    configs.set(project, config);
  }
  return { repos, configs };
}

/** FACTS with the tender fact carrying HUBNEXT and HUBNOW, each left out when null. Pure. */
export function withHubFacts(
  facts: Fact[],
  { hubNext = null, hubNow = null }: { hubNext?: string | null; hubNow?: string | null } = {},
): Fact[] {
  return facts.map((f) => {
    if (f.kind !== "tender") return f;
    const { hubNext: _n, hubNow: _w, ...fact } = f.fact ?? {};
    return {
      ...f,
      fact: { ...fact, ...(hubNext ? { hubNext } : {}), ...(hubNow ? { hubNow } : {}) },
    };
  });
}

type RepoScan = {
  project: string;
  path: string;
  now: number;
  log: (line: string) => void;
  /** The repo's config as the tender loaded it this pass; null when none or unreadable. */
  config: Record<string, any> | null;
  /** The load threw: limits publish null. No config file is not a failure. */
  failed?: boolean;
};

/**
 * One repo's activity rows (ROWS, activityRows, over its main checkout's sessions and jobs),
 * its context limits from the repo's own config. A config that doesn't load is told to LOG
 * and its rows' limits published null (with over and note, which read them), never defaults.
 */
export function repoActivity(
  { path, now, config, failed = false }: RepoScan,
  rows: typeof activityRows = activityRows,
) {
  const scan = rows(sessionsDirOf(path), { jobsDir: join(path, ".loops", ".jobs"), now, config });
  if (!failed) return scan;
  return scan.map((r: any) => ({
    ...r,
    context: { ...r.context, limit: null, hard: null, over: null, note: null },
  }));
}

/**
 * A row's context use as published: { size, limit, hard, over, note }, each missing
 * reading null, never a guess.
 */
const contextFact = (c: any) => {
  const of = (k: string) => (c && typeof c === "object" && c[k] !== undefined ? c[k] : null);
  return { size: of("size"), limit: of("limit"), hard: of("hard"), over: of("over"), note: of("note") };
};

/** Each repo's ACTIVITY rows; a repo whose scan throws gives none, LOG told why. */
function repoRows(
  repos: Map<string, string>,
  now: number,
  configs: Map<string, Record<string, any> | null | false>,
  activity: (repo: RepoScan) => any[],
  log: (line: string) => void,
): [string, any[]][] {
  const out: [string, any[]][] = [];
  for (const [project, path] of repos) {
    try {
      out.push([
        project,
        activity({
          project,
          path,
          now,
          log,
          config: configs.get(project) || null,
          failed: configs.get(project) === false,
        }),
      ]);
    } catch (e) {
      log(`activity scan of ${project} (${path}) failed, its sessions left out: ${message(e)}`);
    }
  }
  return out;
}

/** One `activity` fact per row of PROJECT's ROWS, keyed `<project>/<name>`. */
function activityFacts(rows: any[], project: string): Fact[] {
  return rows.map((r) => {
    const { name, label, state, since, userAt, commands, subagents, jobs, context } = r;
    return {
      kind: "activity",
      key: `${project}/${name}`,
      fact: {
        project,
        session: name,
        label: label ?? null,
        state,
        since,
        userAt: userAt ?? null,
        commands,
        subagents,
        jobs,
        context: contextFact(context),
      },
    };
  });
}

/**
 * One `session-record` fact per record in PROJECT's sessions folder (live, rotating or ended),
 * keyed `<project>/<name>`: the record's fields without `command` (the whole prompt), its
 * project and name, and its pending start claim (or null); one `job` fact per job record,
 * keyed `<project>/<id>`, with every field of the record (the log is a file beside it).
 * A folder that can't be read gives none, LOG told.
 */
export function recordFacts(
  { project, path, log }: { project: string; path: string; log: (line: string) => void },
  readSessions: typeof readSessionRecords = readSessionRecords,
  readJobs: typeof readJobRecords = readJobRecords,
): Fact[] {
  const facts: Fact[] = [];
  const dir = sessionsDirOf(path);
  try {
    for (const { name, record } of readSessions(dir)) {
      const { command: _command, ...rest } = record as Record<string, unknown>;
      facts.push({
        kind: "session-record",
        key: `${project}/${name}`,
        fact: { ...rest, project, name, pending: readPending(dir, name) },
      });
    }
  } catch (e) {
    log(`session records of ${project} (${path}) failed to read, left out: ${message(e)}`);
  }
  try {
    for (const record of readJobs(join(path, ".loops", ".jobs"))) {
      facts.push({ kind: "job", key: `${project}/${record.id}`, fact: { ...record, project } });
    }
  } catch (e) {
    log(`job records of ${project} (${path}) failed to read, left out: ${message(e)}`);
  }
  return facts;
}

/** CACHE's key for PROJECT's FILE: its own prefix, so no other scan's entry is met. */
const TAIL_PREFIX = "tail\u0000";
const tailKey = (project: string, file: string) => `${TAIL_PREFIX}${project}\u0000${file}`;

/** The config folder a Claude transcript lies in (`<folder>/projects/<slug>/<id>.jsonl`): its session's account; null for any other file. */
const transcriptHome = (file: string) => /^(.+)\/projects\/[^/]+\/[^/]+\.jsonl$/.exec(file)?.[1] ?? null;

/** FILE's login signs, or null, LOG told, when it can't be read. */
function signsOf(file: string, log: (line: string) => void): LoginSigns | null {
  try {
    return loginSigns(file);
  } catch (e) {
    log(`login signs of ${file} failed to read: ${message(e)}`);
    return null;
  }
}

/** Notes SIGNS, [config folder, its transcript's signs] pairs, the latest of each account's together. */
function noteSigns(signs: [string, LoginSigns][], env: NodeJS.ProcessEnv, log: (line: string) => void) {
  const seen = new Map<string | null, { refusedAt: number; goodAt: number }>();
  for (const [dir, { refusedAt, goodAt }] of signs) {
    const account = accountKey(dir, env);
    const was = seen.get(account);
    seen.set(account, {
      refusedAt: Math.max(was?.refusedAt ?? 0, refusedAt ?? 0),
      goodAt: Math.max(was?.goodAt ?? 0, goodAt ?? 0),
    });
  }
  for (const [account, s] of seen)
    try {
      noteLogin(env, account, { ...s, error: "authentication_failed" });
    } catch (e) {
      log(`the login of ${account ?? "the default account"} wasn't noted: ${message(e)}`);
    }
}

/**
 * One `tail` fact per row of PROJECT's ROWS with a transcript, keyed `<project>/<name>`:
 * { project, session, turns }. CACHE keeps each file's turns by its size and mtime, so an
 * unchanged file isn't reread (READ, transcriptTail); each file's key goes into SEEN, and
 * the caller drops the entries not in it (pruneTails). A Claude row's login signs, cached with
 * its turns, go into SIGNS with its account's folder. A file that can't be stat'ed is read
 * anyway (READ gives [] and logs).
 */
export function tailFacts(
  rows: any[],
  project: string,
  cache: Map<string, any>,
  log: (line: string) => void,
  read: typeof transcriptTail = transcriptTail,
  seen: Set<string> = new Set(),
  signs: [string, LoginSigns][] = [],
): Fact[] {
  const facts: Fact[] = [];
  for (const r of rows) {
    if (typeof r?.transcript !== "string" || !r.transcript) continue;
    const key = tailKey(project, r.transcript);
    seen.add(key);
    let stamp: { size: number; mtimeMs: number } | null = null;
    try {
      const { size, mtimeMs } = statSync(r.transcript);
      stamp = { size, mtimeMs };
    } catch {
      // fallback: no stat, no cache: the read says why (a missing file is no turns)
    }
    const hit = cache.get(key);
    const home = isCodex(r) ? null : transcriptHome(r.transcript);
    let turns;
    let login: LoginSigns | null = null;
    if (stamp && hit && hit.size === stamp.size && hit.mtimeMs === stamp.mtimeMs) ({ turns, login } = hit);
    else {
      turns = read(r.transcript, { log });
      if (stamp && home) login = signsOf(r.transcript, log);
      if (stamp) cache.set(key, { ...stamp, turns, login });
      else cache.delete(key);
    }
    if (home && login) signs.push([home, login]);
    facts.push({ kind: "tail", key: `${project}/${r.name}`, fact: { project, session: r.name, turns } });
  }
  return facts;
}

/** Drops CACHE's tail entries not in SEEN, whatever their project (RISA-3858). */
export function pruneTails(cache: Map<string, any>, seen: Set<string>) {
  for (const key of [...cache.keys()]) if (key.startsWith(TAIL_PREFIX) && !seen.has(key)) cache.delete(key);
}

/**
 * This machine's facts: the tender's, then one per session, then one per account, then
 * one per live recorded session's activity, then one `presence` per activity row (presence-facts.ts), then one per live session's transcript tail.
 *   sessions, accounts, activity: the scans (scanSessions, scanAccounts, one repo's
 *   activityRows), for tests; log: where a repo's failed activity scan or config load is told;
 *   loadConfig: one repo's config load (tests count it), once per repo per pass, its config
 *   feeding both the activity limits and the presence store
 */
export function tenderFacts({
  env = process.env,
  machine = loadMachineConfig({ env }),
  now = Date.now(),
  cache = new Map(),
  pid = process.pid,
  startedAt = STARTED_AT,
  sessions = scanSessions,
  accounts = scanAccounts,
  activity = repoActivity,
  log = (line) => console.error(line),
  hubNext = null,
  hubNow = null,
  onRows,
  loadConfig: load = loadRepoConfig,
}: {
  machine?: Machine | null;
  env?: Record<string, string | undefined>;
  now?: number;
  cache?: Map<string, any>;
  pid?: number;
  startedAt?: string;
  sessions?: (opts: any) => any[];
  accounts?: (opts: any) => any[];
  activity?: (repo: RepoScan) => any[];
  log?: (line: string) => void;
  hubNext?: string | null;
  hubNow?: string | null;
  onRows?: (scanned: [string, any[]][], repos: Map<string, string>, unread: Set<string>) => void;
  loadConfig?: ConfigLoad;
} = {}): Fact[] {
  const { repos, configs } = reposOf(machine, env, log, load);
  const found = sessions({ machine, repos, now, home: env.HOME || homedir() });
  const held = accounts({ machine, sessions: found, now, cache, env });
  const scanned = repoRows(repos, now, configs, activity, log);
  onRows?.(scanned, repos, new Set([...repos.keys()].filter((project) => configs.get(project) === false)));
  const seen = new Set<string>();
  const name = machineName(env);
  const presence = scanned.flatMap(([project, rows]) => {
    const config = configs.get(project);
    const store = config ? storeNameOf(config) : project;
    return presenceFacts(rows, project, {
      machine: name,
      store,
      sessions: found,
      accounts: accountsOf(machine),
      home: env.HOME || homedir(),
    });
  });
  const signs: [string, LoginSigns][] = [];
  const tails = scanned.flatMap(([project, rows]) =>
    tailFacts(rows, project, cache, log, transcriptTail, seen, signs),
  );
  noteSigns(signs, env as NodeJS.ProcessEnv, log);
  pruneTails(cache, seen);
  return withHubFacts(
    [
      { kind: "tender", key: "tender", fact: { release: releaseOf(), pid, startedAt, scanSec: SCAN_SEC } },
      ...found.map((f) => ({ kind: "session", key: String(f.pid), fact: f })),
      ...held.map((f) => ({ kind: "account", key: f.name, fact: f })),
      ...scanned.flatMap(([project, rows]) => activityFacts(rows, project)),
      ...[...repos].flatMap(([project, path]) => recordFacts({ project, path, log })),
      ...presence,
      ...tails,
    ],
    { hubNext, hubNow },
  );
}

// ---- the lock -------------------------------------------------------------------

/** Whether PID is a live process. */
const alive = (pid: unknown) => {
  if (!Number.isInteger(pid) || (pid as number) <= 0) return false;
  try {
    process.kill(pid as number, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * The lock's holder when its pid is alive: { pid, release, startedAt }; else null
 * (no file, not JSON, a dead pid).
 */
export function lockHolder(
  file: string,
): { pid: number; release: string | null; startedAt: string | null } | null {
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    const pid = Number(j?.pid);
    return alive(pid) ? { pid, release: j.release ?? null, startedAt: j.startedAt ?? null } : null;
  } catch {
    return null;
  }
}

/**
 * Take FILE for PID: true, or false when another live pid holds it. Under a guard folder
 * (made atomically, one taker at a time), the holder is read and, when dead or absent, the
 * lock is written whole to a temp file and renamed over it.
 */
export function takeLock(
  file: string,
  {
    release = releaseOf(),
    pid = process.pid,
    now = Date.now(),
  }: { release?: string | null; pid?: number; now?: number } = {},
) {
  const guard = `${file}.takeover`;
  for (let tries = 0; tries < 50; tries++) {
    try {
      mkdirSync(guard);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(guard).mtimeMs > 10_000) rmdirSync(guard);
      } catch {
        /* its taker just finished */
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      continue;
    }
    try {
      const holder = lockHolder(file);
      if (holder && holder.pid !== pid) return false;
      const tmp = `${file}.${pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ pid, release, startedAt: new Date(now).toISOString() })}\n`);
      renameSync(tmp, file);
      return true;
    } finally {
      try {
        rmdirSync(guard);
      } catch {
        /* gone */
      }
    }
  }
  return false;
}

/** Remove FILE when PID holds it. */
export function releaseLock(file: string, pid = process.pid) {
  try {
    if (Number(JSON.parse(readFileSync(file, "utf8"))?.pid) === pid) unlinkSync(file);
  } catch {
    /* gone */
  }
}

// ---- the loop -------------------------------------------------------------------

/** TEXT with every URL's password masked (redact, anywhere in it). */
const scrub = (text: string) => String(text).replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'`]*@/gi, (u) => redact(u));

/** An error's message for the log, every URL in it redacted: a driver's may name one whole. */
const message = (e: unknown) => scrub(e instanceof Error ? e.message : String(e));

/**
 * The tender: returns its exit code (0) once ROUNDS are done (ONCE: one); for ever otherwise.
 *   start: the nightly run's starter (startNightly; its pid); hubHost: isHubHost, for tests
 */
export async function run({
  env = process.env,
  connect = connectHub,
  now = Date.now,
  collect,
  sleep = (ms, since) => wakeSleep({ file: wakeFile(env), ms, since }),
  once = false,
  rounds = once ? 1 : Infinity,
  start = startNightly,
  hubHost = isHubHost,
  publish = publishTurns,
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
  publish?: typeof publishTurns;
} = {}) {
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
  // The default gather's last rows, for the turn publisher: null until a scan made them.
  // `at`, the rows' time: a turns file written after it may be a session the rows missed (RISA-4387).
  let rows: {
    scanned: [string, any[]][];
    dirs: Map<string, string>;
    unread: Set<string>;
    at: number;
  } | null = null;
  const keepRows = (
    scanned: [string, any[]][],
    repos: Map<string, string>,
    unread: Set<string>,
    at: number,
  ) => {
    rows = {
      scanned,
      dirs: new Map([...repos].map(([project, path]) => [project, sessionsDirOf(path)])),
      unread,
      at,
    };
  };
  const gather =
    collect ??
    (() => {
      const at = now();
      return tenderFacts({
        env,
        machine: loadMachineConfig({ env }),
        now: at,
        cache,
        log,
        onRows: (scanned, repos, unread) => keepRows(scanned, repos, unread, at),
      });
    });
  const machine = machineName(env);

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

  let hub: { hubNext: string | null; hubNow: string | null } = { hubNext: null, hubNow: null };
  let hubFault = "";
  /** The hub's NEXT_KIND rows staged and promoted from, `hub.url` read now; never throws. */
  const scanHub = async () => {
    if (pinned || !db) return;
    let secret = "";
    try {
      const rows = await OPS["records.list"](db, { kind: NEXT_KIND });
      const row = rows.find((r: any) => typeof r?.record?.password === "string");
      secret = row?.record?.password ?? "";
      let current = null;
      try {
        current = loadMachineConfig({ env })?.hub?.url ?? null;
      } catch {
        current = null;
      }
      const next = stageFromHub({ rows, url: current, env });
      if (next.hubNext && next.hubNext !== hub.hubNext)
        log(`staged the hub's next password (fingerprint ${next.hubNext})`);
      if (next.hubNow && hub.hubNow && next.hubNow !== hub.hubNow)
        log(`switched hub.url to the staged password (fingerprint ${next.hubNow})`);
      hub = next;
      hubFault = "";
    } catch (e) {
      const text = message(e);
      const line = `the hub's next password couldn't be read or staged: ${secret ? text.split(secret).join("***") : text}`;
      // Once per change: a hub below the records migration would say it every scan.
      if (line !== hubFault) log(line);
      hubFault = line;
    }
  };
  // Owed at each connect until a put succeeds: a failed one is tried again each scan.
  let tenderOwed = false;
  let tenderFault = "";
  /** The lasting row saying this machine's tender holds the hub URL; never throws. */
  const putTender = async () => {
    if (!db || !tenderOwed) return;
    try {
      await OPS["records.put"](db, { kind: TENDER_KIND, key: machine, record: { release: releaseOf() } });
      tenderOwed = false;
      tenderFault = "";
    } catch (e) {
      const line = `the tender's row couldn't be put on the hub, trying again each scan: ${message(e)}`;
      // Once per change: a hub below the records migration would say it every scan.
      if (line !== tenderFault) log(line);
      tenderFault = line;
    }
  };
  const cursors = new Map<string, Cursor>();
  const refused = new Set<string>();
  let turnsFault = "";
  /** The scanned rows' new turns to the hub's turn log; never throws, never closes the hub. */
  const sendTurns = async () => {
    if (!db || !rows) return;
    const hubDb = db;
    const faults: string[] = [];
    try {
      await publish({
        ...rows,
        machine,
        cursors,
        refused,
        call: (op, args) => (OPS as Record<string, any>)[op](hubDb, args),
        log: (line) => faults.push(line),
      });
    } catch (e) {
      faults.push(`the turn publisher failed: ${message(e)}`);
    }
    // Once per change: a hub down or below the turns migration would say it every scan.
    const line = faults.map(scrub).join("; ");
    if (line && line !== turnsFault) log(line);
    turnsFault = line;
  };
  /** The facts published: the tender fact carrying the hub's fingerprints. */
  const shown = (f: Fact[] | null) => (f && !pinned ? withHubFacts(f, hub) : f);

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
      if (db && tenderOwed) await putTender();
      if (db && schema !== null && schema >= FACTS_SCHEMA) await scanHub();
      let step = tenderStep(state, { now: now(), facts: shown(facts), connected: !!db, schema });
      state = step.state;
      if (step.line) log(state.hub === "down" && why ? `${step.line}: ${why}` : step.line);
      if (step.action === "connect") {
        try {
          db = await connect(hubUrl(), { env });
          schema = await schemaOf(db);
          why = "";
          tenderOwed = true;
          await putTender();
          await scanHub();
          // Connected: publish in this round, not the next.
          step = tenderStep(state, { now: now(), facts: shown(facts), connected: true, schema });
          state = step.state;
          if (step.line) log(step.line);
        } catch (e) {
          why = message(e);
          await close();
        }
      }
      if (step.action === "publish" && db && facts) {
        try {
          await publishFacts(db, { machine, facts: shown(facts) as Fact[], ttlSec: TTL_SEC });
        } catch (e) {
          why = message(e);
          await close();
        }
      }
      await sendTurns();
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

if (isMain(import.meta.url)) {
  const [cmd] = process.argv.slice(2);
  if (cmd !== "run") {
    process.stderr.write("usage: node loops/fleet/state-tender.ts run\n");
    process.exit(2);
  }
  run().then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`state-tender: ${message(e)}\n`);
      process.exit(1);
    },
  );
}
