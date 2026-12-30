// The facts a machine's state tender publishes, and the shape of each. What it can't know (the sessions,
// their activity and records, what a usage reading means) comes from the SCANNERS handed in; the jobs and
// the transcripts come through their doors.
//
// tenderFacts(scanners, { machine, env, now, cache, hubNext, hubNow }), in this order:
// - `tender`: this release, this pid, when it started, SCAN_SEC, and hubNext and hubNow, the staged and
//   current hub passwords' fingerprints, each left out when null (the loop adds scanAgeMs as it publishes);
// - `session`, keyed by pid: each session fact as `sessions` gives it;
// - `account`, keyed by name (state-accounts.ts, its login cache CACHE kept by the caller);
// - `activity`, one per live recorded session of each configured repo, keyed `<project>/<name>`:
//   { project, session, label, role, interactive (whether it talks to the user itself: true or false), state, since, userAt, commands, subagents, jobs, context: { size, limit,
//   hard, over, note } }, a missing reading null. fleet_read.console_activity carries `fact` whole;
// - `session-record` and `job` (recordFacts);
// - `dispatcher`, one per configured checkout, keyed by its path (dispatcherFacts): what `risa db clear` needs of a
//   machine that doesn't lead the project;
// - `presence`, one per activity row, as `presence` gives it;
// - `tail`, one per activity row with a transcript (tender-tails.ts).
// One repo's failed scan drops only that repo's rows, told to LOG (stderr by default); a config that
// doesn't load is told and that repo's limits are published null. ONROWS, when given, is handed the
// scanned rows, the project to main checkout map and the projects whose config failed to load (named by
// their folder), for the turns.
import { homedir } from "node:os";
import { basename } from "node:path";
import { configIn, inboxStore, loadConfig, storeNameOf } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { accountsOf, loadMachineConfig } from "../config/machine.ts";
import type { Machine, MachineAccount } from "../config/machine.ts";
import { readRecords as readJobRecords } from "../jobs/door.ts";
import { releaseOf } from "../shared/this-release.ts";
import { scanAccounts } from "./state-accounts.ts";
import type { AccountScanners } from "./state-accounts.ts";
import { runningRelease } from "./pin.ts";
import type { Fact } from "./state-facts.ts";
import { noteSigns, pruneTails, tailFacts } from "./tender-tails.ts";
import type { Signs } from "./tender-tails.ts";
import { message } from "./tender-text.ts";

type Env = Record<string, string | undefined>;
/** A live session as a scan sees it: its program's process and what it runs. */
type SessionSeen = { pid: number; account?: string | null } & Record<string, any>;
/** One session's activity: `name`, and what the facts below take from it. */
type Row = Record<string, any>;
/**
 * Each project's rows, and the project to main checkout map they came from; CHECKOUTS: every configured one as
 * [project, main checkout], two of one name both there, where the map keeps the last.
 */
export type Scanned = {
  scanned: [string, Row[]][];
  repos: Map<string, string>;
  unread: Set<string>;
  checkouts: [string, string][];
};

/** One of the hub's operations, by name, on an open connection. */
export type HubCall = (db: any, op: string, args: Record<string, unknown>) => Promise<any>;

/** What the state tender is handed, all of it required: fleet reads none of it itself. */
export type Scanners = AccountScanners & {
  /** Every agent process on this machine as a session fact. */
  sessions: (o: {
    machine: Machine | null;
    repos: Map<string, string>;
    now: number;
    home: string;
  }) => SessionSeen[];
  /** One main checkout's live sessions, their context limits under CONFIG (null: none, or not loaded). */
  activity: (repo: { path: string; now: number; config: Record<string, any> | null }) => Row[];
  /** One `presence` fact per row of PROJECT. */
  presence: (
    rows: Row[],
    project: string,
    o: { machine: string; store: string; sessions: SessionSeen[]; accounts: MachineAccount[]; home: string },
  ) => Fact[];
  /** One main checkout's session records, live, rotating or ended, each with its pending start or null. */
  sessionRecords: (path: string) => Iterable<{ name: string; record: object; pending: unknown }>;
  /** The command line of the dispatcher running for a main checkout, null when it can't be read; false: none runs. */
  dispatcher: (path: string) => string | null | false;
  /** Sends the scanned rows' new turns to the hub's turn log. AT: when the rows were scanned. */
  turns: (
    o: Scanned & {
      at: number;
      machine: string;
      call: (op: string, args: Record<string, unknown>) => Promise<any>;
      log: (line: string) => void;
    },
  ) => Promise<unknown>;
  /** One fact per project it can vouch for now, worked out afresh each connected round. Fleet publishes them and doesn't know what they hold. */
  ranked: (o: {
    checkouts: Scanned["checkouts"];
    machine: string;
    now: number;
    env: Env;
    call: (op: string, args: Record<string, unknown>) => Promise<any>;
    log: (line: string) => void;
  }) => Promise<Fact[]>;
  /** The hub's operations. */
  call: HubCall;
  /** Asked each round: starts the nightly dump of the hub at URL when this machine holds it and it is due. */
  nightly: (o: { url: string; env: Env; now: number; log: (line: string) => void }) => Promise<unknown>;
};

/** Seconds between scans. */
export const SCAN_SEC = 5;

const STARTED_AT = new Date().toISOString();

/** One repo's project config, as the tender loads it each pass: with the tender's env. */
type ConfigLoad = (path: string, env: Env) => Record<string, any>;

const loadRepoConfig: ConfigLoad = (path, env) => loadConfig({ path, env }).config;

/**
 * The project name to main checkout map for the machine config's repos (each repo's
 * project config's name, else its folder's name), and each project's config, loaded once
 * (LOAD, with ENV) for the pass: null with none, false when the load threw (logged once).
 */
function reposOf(
  machine: Machine | null,
  env: Env,
  log: (line: string) => void,
  load: ConfigLoad = loadRepoConfig,
) {
  const repos = new Map<string, string>();
  const configs = new Map<string, Record<string, any> | null | false>();
  const byPath = new Map<string, string>();
  const configsByPath: typeof configs = new Map();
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
    byPath.set(r.path, project);
    configs.set(project, config);
    configsByPath.set(r.path, config);
  }
  const checkouts = [...byPath].map(([path, project]): [string, string] => [project, path]);
  return { repos, configs, configsByPath, checkouts };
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

/**
 * A row's context use as published: { size, limit, hard, over, note }, each missing
 * reading null, never a guess.
 */
const contextFact = (c: any) => {
  const of = (k: string) => (c && typeof c === "object" && c[k] !== undefined ? c[k] : null);
  return { size: of("size"), limit: of("limit"), hard: of("hard"), over: of("over"), note: of("note") };
};

/**
 * Each repo's ACTIVITY rows, its config's limits null when the config didn't load (with over and note,
 * which read them), never defaults; a repo whose scan throws gives none, LOG told why.
 */
function repoRows(
  repos: Map<string, string>,
  now: number,
  configs: Map<string, Record<string, any> | null | false>,
  activity: Scanners["activity"],
  log: (line: string) => void,
): [string, Row[]][] {
  const out: [string, Row[]][] = [];
  for (const [project, path] of repos) {
    const config = configs.get(project);
    try {
      const rows = activity({ path, now, config: config || null });
      out.push([
        project,
        config === false
          ? rows.map((r) => ({
              ...r,
              context: { ...r.context, limit: null, hard: null, over: null, note: null },
            }))
          : rows,
      ]);
    } catch (e) {
      log(`activity scan of ${project} (${path}) failed, its sessions left out: ${message(e)}`);
    }
  }
  return out;
}

/** One `activity` fact per row of PROJECT's ROWS, keyed `<project>/<name>`. */
function activityFacts(rows: Row[], project: string): Fact[] {
  return rows.map((r) => {
    const { name, label, role, interactive, state, since, userAt, commands, subagents, jobs, context } = r;
    return {
      kind: "activity",
      key: `${project}/${name}`,
      fact: {
        project,
        session: name,
        label: label ?? null,
        role: role ?? null,
        interactive: interactive === true,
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
 * One `session-record` fact per record of PROJECT's (SESSIONRECORDS), keyed `<project>/<name>`: the
 * record's fields without `command` (the whole prompt), its project and name, and its pending start
 * claim (or null); one `job` fact per job record, keyed `<project>/<id>`, with every field of the record
 * (the log is a file beside it). A folder that can't be read gives none, LOG told.
 */
export function recordFacts(
  { project, path, log }: { project: string; path: string; log: (line: string) => void },
  sessionRecords: Scanners["sessionRecords"],
  readJobs: typeof readJobRecords = readJobRecords,
): Fact[] {
  const facts: Fact[] = [];
  try {
    for (const { name, record, pending } of sessionRecords(path)) {
      const { command: _command, ...rest } = record as Record<string, unknown>;
      facts.push({
        kind: "session-record",
        key: `${project}/${name}`,
        fact: { ...rest, project, name, pending },
      });
    }
  } catch (e) {
    log(`session records of ${project} (${path}) failed to read, left out: ${message(e)}`);
  }
  try {
    for (const record of readJobs({ main: path })) {
      facts.push({ kind: "job", key: `${project}/${record.id}`, fact: { ...record, project } });
    }
  } catch (e) {
    log(`job records of ${project} (${path}) failed to read, left out: ${message(e)}`);
  }
  return facts;
}

/** The release the dispatcher with command line ARGS runs, null when it doesn't run from a release's own folder. */
export function dispatcherRelease(args: string | null, home: string): string | null {
  const root = /(\/\S.*?)\/loops\/dispatch(?:\.mjs|\/main\.ts)(?:\s|$)/.exec(
    args?.replace(/^\S+\s+/, "") ?? "",
  )?.[1];
  // A folder named by its version alone: a link's target may have moved since the dispatcher started.
  return root && /^v?\d+\.\d+\.\d+/.test(basename(root)) ? runningRelease(root, home) : null;
}

/**
 * One `dispatcher` fact per checkout of CHECKOUTS, whoever leads its project: { project (its store name, else
 * CHECKOUTS'), store (whether it has a private store; null: its config doesn't load), pin (its config's
 * risaVersion), up, release (the running dispatcher's; null when it can't be told) }.
 */
export function dispatcherFacts(
  checkouts: Scanned["checkouts"],
  configs: Map<string, Record<string, any> | null | false>,
  dispatcher: Scanners["dispatcher"],
  { home, log }: { home: string; log: (line: string) => void },
): Fact[] {
  return checkouts.map(([project, path]) => {
    const config = configs.get(path);
    let args: string | null | false;
    try {
      args = dispatcher(path);
    } catch (e) {
      log(
        `the dispatcher of ${project} (${path}) couldn't be read, published as one of no known release: ${message(e)}`,
      );
      args = null;
    }
    return {
      kind: "dispatcher",
      key: path,
      fact: {
        project: config ? storeNameOf(config) : project,
        store: config === false ? null : Boolean(config && inboxStore(config)),
        pin: (config && config.risaVersion) || null,
        up: args !== false,
        release: args === false ? null : dispatcherRelease(args, home),
      },
    };
  });
}

/**
 * This machine's facts, from SCANNERS.
 *   accounts: the account facts (scanAccounts), for tests; loadConfig: one repo's config load (tests
 *   count it), once per repo per pass, its config feeding both the activity limits and the presence store
 */
export function tenderFacts(
  scanners: Scanners,
  {
    env = process.env,
    machine = loadMachineConfig({ env }),
    now = Date.now(),
    cache = new Map(),
    pid = process.pid,
    startedAt = STARTED_AT,
    accounts = scanAccounts,
    log = (line) => console.error(line),
    hubNext = null,
    hubNow = null,
    onRows,
    loadConfig: load = loadRepoConfig,
  }: {
    machine?: Machine | null;
    env?: Env;
    now?: number;
    cache?: Map<string, any>;
    pid?: number;
    startedAt?: string;
    accounts?: (opts: Parameters<typeof scanAccounts>[0]) => { name: string }[];
    log?: (line: string) => void;
    hubNext?: string | null;
    hubNow?: string | null;
    onRows?: (rows: Scanned) => void;
    loadConfig?: ConfigLoad;
  } = {},
): Fact[] {
  const { repos, configs, configsByPath, checkouts } = reposOf(machine, env, log, load);
  const home = env.HOME || homedir();
  const found = scanners.sessions({ machine, repos, now, home });
  const held = accounts({ machine, sessions: found, now, cache, env, scanners });
  const scanned = repoRows(repos, now, configs, scanners.activity, log);
  const unread = new Set([...repos.keys()].filter((project) => configs.get(project) === false));
  onRows?.({ scanned, repos, unread, checkouts });
  const name = machineName(env);
  const presence = scanned.flatMap(([project, rows]) => {
    const config = configs.get(project);
    return scanners.presence(rows, project, {
      machine: name,
      store: config ? storeNameOf(config) : project,
      sessions: found,
      accounts: accountsOf(machine),
      home,
    });
  });
  const seen = new Set<string>();
  const signs: Signs[] = [];
  const tails = scanned.flatMap(([project, rows]) =>
    tailFacts(rows, project, cache, log, undefined, seen, signs),
  );
  noteSigns(signs, env as NodeJS.ProcessEnv, log);
  pruneTails(cache, seen);
  return withHubFacts(
    [
      { kind: "tender", key: "tender", fact: { release: releaseOf(), pid, startedAt, scanSec: SCAN_SEC } },
      ...found.map((f) => ({ kind: "session", key: String(f.pid), fact: f })),
      ...held.map((f) => ({ kind: "account", key: f.name, fact: f })),
      ...scanned.flatMap(([project, rows]) => activityFacts(rows, project)),
      ...[...repos].flatMap(([project, path]) =>
        recordFacts({ project, path, log }, scanners.sessionRecords),
      ),
      ...dispatcherFacts(checkouts, configsByPath, scanners.dispatcher, { home, log }),
      ...presence,
      ...tails,
    ],
    { hubNext, hubNow },
  );
}
