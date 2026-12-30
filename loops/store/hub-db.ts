// The hub's database (fleet-state, RISA-1325): one small interface over Postgres, and the
// migrator that brings its schema up to date. Everything reaches the hub's database here.
//
// - connect(url): a `postgres:` (or `postgresql:`) URL connects with the `postgres` client,
//   a `pglite:<folder>` URL opens PGlite on that folder (dev and tests; `pglite:` alone is
//   in memory). It resolves once the database answers, to { query, exec, tx, end, listen }:
//   query(text, params) → the rows; exec(script) runs several statements, no params;
//   tx(fn) runs fn({ query, exec }) in one transaction; end() closes; abort() (`postgres` only)
//   cancels every call in flight on the server (waiting at most CANCEL_WAIT_MS for the cancels
//   to go out), then closes the connection at once (RISA-4486);
//   listen(channel, onNotify, onListen) listens on CHANNEL, calling onNotify(payload) for each
//   notification and onListen() each time the listen is (re)established, and resolves to an
//   async stop function. On `postgres` it is the client's sql.listen (4.1.1: a dedicated
//   connection, apart from the one query uses, that reconnects with backoff and calls
//   onlisten on the first listen and on every reconnect; stopping is its unlisten). On PGlite
//   it is pg.listen (0.6.1: returns its unsubscribe function); onListen is called once, as
//   there is no connection to lose. A PGlite folder is one process's: a notification sent by
//   another process's PGlite on the same folder never reaches this one (checked against
//   0.6.1: each process runs its own single-user Postgres in WASM, and NOTIFY goes only to
//   that instance's listeners), so a test that needs the wake-up shares one process.
//   Both packages are imported here, inside connect, never at the top: a release without
//   node_modules loads this module and every module importing it. A client that can't be
//   loaded (HubDown names `risa install <this release's version>`, then shared/optional-peers.ts's npm
//   command for it, the one `risa install` runs; RISA-1678), or a
//   server that doesn't answer within CONNECT_SECONDS (RISA_HUB_CONNECT_SECS in ENV overrides:
//   the tests' setup stretches it with the load, RISA-4997), rejects with HubDown.
//   connect(url, { open, env }): OPEN (tests' seam) opens a `postgres:` URL, the client by
//   default. A `postgres:` URL refused for its password (SQLSTATE 28P01) tries the staged URL
//   (hub-rotate.ts, read with ENV) when it differs and names the same server; on success it
//   promotes it (only when the refused URL is `hub.url`) and returns that connection. Any
//   other failure, or both refused, is HubDown for the first URL. A PGlite URL never looks.
//   STAGED false (`risa db migrate --db`, a URL that isn't the hub's) skips the staged URL
//   and the promote: a refused password is HubDown at once.
//   connect(url, { cache }): tests only (RISA-4398). A `pglite:` URL whose folder is empty or
//   absent (or memory) loads a data dir already initialised and migrated with CACHE's
//   migrations (MIGRATIONS_DIR by default) instead of booting fresh: a boot costs 11-25 s
//   under load, a load ~5 s. The dump is built once (a boot, a migrate, a dump) and kept in
//   CACHE's dir (RISA_PGLITE_CACHE, which the tests' global setup makes per run) as
//   pglite-<key>.tar, the key the migrations' names and content, so a changed migration
//   builds a new one; with no dir, in the process only. One builder per dump: it holds
//   <dump>.lock (its pid) while it builds, and every other connect waits for the dump, then
//   loads it; a lock whose pid is dead is taken over, and past CACHE's wait (RISA_PGLITE_
//   CACHE_WAIT_MS, which the global setup scales for the load; 120 s by default) a waiter
//   builds its own and writes nothing (RISA-4424). The database written is the folder's
//   (or memory's), never the dump. A folder with data opens as before; without CACHE every
//   URL keeps today's behaviour.
//   On `postgres`, a query, exec or tx whose connection is lost mid-call (lostConnection: the
//   driver's closed or destroyed connection, an unanswered cancel, a socket error, a server
//   shutdown's 57P0x) rejects with HubDown "the hub at <url> dropped the connection: …", the
//   driver's error its cause; the client connects again for the next call. Each call is limited
//   to RISA_HUB_QUERY_SECS (ENV; QUERY_SECONDS by default), the driver's query_timeout, which
//   cancels it: past it the call rejects with HubDown "… took over <n> s" (RISA-4349). Every
//   other error (a SQL error, a bad parameter) passes through as the driver threw it.
// - migrate(db, { dir, pins, dryRun }): under an advisory lock, applies each numbered file
//   in dir (NNN-<name>.sql) not yet recorded in schema_migrations, each in a transaction of
//   its own that records it, in number order. A file opening with `-- contract: <version>`
//   (it removes or renames something an older release reads) is refused, with every later
//   file, while any of pins (the releases projects pin) is lower. A failing file rolls back
//   alone and throws, naming it; the earlier ones stay. Returns { applied, refused }.
//   Nothing outside the files is created: 001 makes schema_migrations itself.
// - schemaOf(db): the highest applied number (0 on an empty database).
// - LOWEST_SCHEMA: the lowest schema this release needs; HubOld says the hub is below it.
// - connectFailure, retryConnect, withRetry, sleepSync: a hub call that rides out a brief
//   outage (RISA-3412; here since RISA-3446, so .mjs modules reach it; landing/hub-retry.ts
//   re-exports them, typed, and says what they do). connectFailure takes a failed connect, a
//   connection dropped mid-query and a query past its deadline (RISA-4349).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { peerRepairLine } from "../shared/optional-peers.ts";
import { promote, sameServer, stagedUrl } from "./hub-rotate.ts";

/** The release's own migration files. */
export const MIGRATIONS_DIR = fileURLToPath(new URL("../../db/migrations/", import.meta.url));
/** The lowest schema (migration number) this release needs. */
export const LOWEST_SCHEMA = 3;
/** Seconds a `postgres:` connect waits for the server (RISA_HUB_CONNECT_SECS overrides). */
export const CONNECT_SECONDS = 5;
/** Seconds a `postgres:` query, exec or transaction may take (RISA_HUB_QUERY_SECS overrides). */
export const QUERY_SECONDS = 60;
/** Seconds one step of `db migrate` may take, its wait for another migrator's lock included (RISA-4408). */
export const MIGRATE_SECONDS = 1800;
/** The most abort() waits for its cancels to reach the server before it closes the connection. */
export const CANCEL_WAIT_MS = 500;
// pg_advisory_lock's key for migrate: one migrator at a time, across machines.
const MIGRATE_LOCK = 1325_0001;
const FILE = /^(\d+)-(.+)\.sql$/;
const CONTRACT = /^--\s*contract:\s*v?(\S+)\s*$/;

/** The hub can't be reached: no client package, no server, or no answer. */
export class HubDown extends Error {
  name = "HubDown";
}

/** The hub's schema is below the lowest this release needs. */
export class HubOld extends Error {
  name = "HubOld";
  schema: number;
  lowest: number;
  constructor(schema: number, lowest = LOWEST_SCHEMA) {
    super(`the hub's schema is ${schema}, below the ${lowest} this release needs: run risa db migrate`);
    this.schema = schema;
    this.lowest = lowest;
  }
}

/** Whether E says the hub can't serve: HubDown or HubOld. */
export const unserved = (e: unknown) =>
  e instanceof HubDown || e instanceof HubOld || ["HubDown", "HubOld"].includes((e as any)?.name);

/** A timestamp column's value as an ISO string. */
export const iso = (v: any) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
/** The same, null when unset. */
export const isoOrNull = (v: unknown) => (v == null ? null : iso(v));

/** The waits between a connect retry's tries, in seconds. */
export const RETRY_DELAYS = [5, 10, 20, 40];
/** The whole connect retry's bound, in ms: no try starts past it. */
export const RETRY_BUDGET_MS = 120_000;

const CONNECT_FAILED =
  /CONNECT_TIMEOUT|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|took over \d+ s|dropped the connection/;

/**
 * Whether E is a failure to reach the hub (never a query error or an old schema); by its
 * name, as store/hub.ts rethrows a child's HubDown.
 */
export const connectFailure = (e: unknown) =>
  (e as any)?.name === "HubDown" && CONNECT_FAILED.test(String((e as any)?.message ?? ""));

/** Waits MS, blocking: the callers are one-shot commands. */
export const sleepSync = (ms: number) => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

export type RetryOpts = {
  what?: string;
  log?: (line: string) => void;
  sleep?: (ms: number) => void;
  now?: () => number;
  delays?: number[];
  budgetMs?: number;
};

/**
 * FN's answer, FN tried again after each delay while it fails to connect and the budget isn't
 * spent; a promise's rejection retries the same way.
 */
export function retryConnect<T>(fn: () => T, opts: RetryOpts = {}): T {
  const {
    what = "the hub",
    log = (line: string) => void process.stderr.write(`${line}\n`),
    sleep = sleepSync,
    now = Date.now,
    delays = RETRY_DELAYS,
    budgetMs = RETRY_BUDGET_MS,
  } = opts;
  const start = now();
  /** The wait before try I+1 after E, or null to give up. */
  const next = (e: unknown, i: number) => {
    if (!connectFailure(e) || i >= delays.length) return null;
    const ms = delays[i] * 1000;
    if (now() - start + ms > budgetMs) return null;
    const why = e instanceof Error ? e.message : String(e);
    log(
      `${what} didn't answer (${why}): trying again in ${delays[i]} s (retry ${i + 1} of ${delays.length})`,
    );
    return ms;
  };
  const attempt = (i: number): T => {
    let r: T;
    try {
      r = fn();
    } catch (e) {
      const ms = next(e, i);
      if (ms == null) throw e;
      sleep(ms);
      return attempt(i + 1);
    }
    if (r && typeof (r as any).then === "function")
      return (r as any).then(undefined, (e: unknown) => {
        const ms = next(e, i);
        if (ms == null) throw e;
        sleep(ms);
        return attempt(i + 1);
      });
    return r;
  };
  return attempt(0);
}

/** CALL with each call retried while it fails to connect. */
export const withRetry =
  <A extends any[], R>(call: (...args: A) => R, opts: RetryOpts = {}) =>
  (...args: A): R =>
    retryConnect(() => call(...args), opts);

/** The URL without its password, for messages. */
export const redact = (url: unknown) => String(url).replace(/^([a-z]+:\/\/[^:/@]*):[^@]*@/i, "$1:***@");

// The release folder (above loops/), for the install command a missing package names.
const RELEASE_DIR = fileURLToPath(new URL("../..", import.meta.url));

/**
 * PKG imported. "Isn't installed" only when the import says PKG itself is missing; any
 * other failure (a broken file, a missing dependency of PKG's) names its code and message,
 * as the hub child protocol prints only the message (RISA-3731). FIX is what to run, as "run …".
 */
export async function load(
  pkg: string,
  fix: string,
  { importer = (p: string): Promise<any> => import(p) }: { importer?: (p: string) => Promise<any> } = {},
) {
  try {
    return await importer(pkg);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    const code = err?.code;
    const message = err instanceof Error ? err.message : String(e);
    const missing =
      (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") &&
      new RegExp(`['"]${pkg.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}['"/]`).test(message);
    if (missing) throw new HubDown(`the ${pkg} package isn't installed: ${fix}`, { cause: e });
    throw new HubDown(`could not load ${pkg}: ${code ? `${code}: ` : ""}${message}`, { cause: e });
  }
}

type Env = Record<string, string | undefined>;
type Query = (text: string, params?: unknown[]) => Promise<any[]>;
type Exec = (script: string) => Promise<void>;
/** What a transaction's function gets. */
export type Tx = { query: Query; exec: Exec };
/** The interface connect resolves to (the module's rule above). */
export type Db = Tx & {
  tx: <T>(fn: (t: Tx) => Promise<T>) => Promise<T>;
  end: () => Promise<void>;
  /** Cancel what runs and close now; absent where a call can't be cancelled (PGlite). */
  abort?: () => Promise<void>;
  listen: (
    channel: string,
    onNotify: (payload: string) => void,
    onListen?: () => void,
  ) => Promise<() => Promise<void>>;
};

/** Connect to the hub's database at URL: `postgres://…`, `postgresql://…` or `pglite:<folder>`. */
export async function connect(
  url: string,
  {
    open = openPostgres,
    env = process.env,
    staged = true,
    cache,
  }: {
    open?: (url: string, env?: Env) => Promise<any>;
    env?: Env;
    staged?: boolean;
    cache?: PgliteCache;
  } = {},
): Promise<Db> {
  const u = String(url ?? "");
  if (/^postgres(ql)?:/.test(u)) return connectPostgres(u, open, env, staged);
  if (u.startsWith("pglite:")) return connectPglite(u.slice("pglite:".length), cache, env);
  throw new HubDown(`not a hub URL: ${redact(u) || "(none)"} (postgres://… or pglite:<folder>)`);
}

// The password-refused SQLSTATE, the one failure that tries the staged URL.
const BAD_PASSWORD = "28P01";

async function connectPostgres(
  url: string,
  open: (url: string, env?: Env) => Promise<any>,
  env: Env,
  staged: boolean,
): Promise<Db> {
  try {
    return await open(url, env);
  } catch (err) {
    if (err instanceof HubDown) throw err;
    const e = err as any;
    const next = staged && e?.code === BAD_PASSWORD ? stagedUrl({ env }) : null;
    if (next && next !== url && sameServer(url, next)) {
      const db = await open(next, env).catch(() => null);
      if (db) {
        try {
          promote({ env, refused: url });
        } catch {
          // fallback: the switch holds for this call; the tender promotes on its next scan
        }
        return db;
      }
    }
    throw new HubDown(`the hub at ${redact(url)} doesn't answer: ${e?.message ?? e}`, { cause: e });
  }
}

// The driver's codes for a connection lost or abandoned mid-call (postgres 4.1.1: CONNECTION_CLOSED
// on a socket closed under it, CONNECTION_DESTROYED with CANCEL_UNANSWERED when a cancel got no
// answer), the socket's own errors, and the server's shutdowns (57P01 on pg_terminate_backend or
// a fast shutdown, 57P02 a crash, 57P03 still starting). CONNECTION_ENDED is our own end(): not lost.
const LOST =
  /^(CONNECTION_CLOSED|CONNECTION_DESTROYED|CANCEL_UNANSWERED|CONNECT_TIMEOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EAI_AGAIN|ENOTFOUND|57P0[123])$/;

/** Whether E, the driver's error, says the connection was lost mid-call (never a SQL error). */
export const lostConnection = (e: unknown) => LOST.test(String((e as any)?.code ?? ""));

const positive = (text: string | undefined, or: number) => {
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : or;
};

/** The query deadline in seconds: ENV's RISA_HUB_QUERY_SECS when a positive number, else QUERY_SECONDS. */
export const querySeconds = (env: Env = process.env) => positive(env.RISA_HUB_QUERY_SECS, QUERY_SECONDS);

/** ENV for a migrator's connection: MIGRATE_SECONDS as its query deadline unless ENV sets one. */
export const migrateEnv = (env: Env = process.env): Env => ({
  ...env,
  RISA_HUB_QUERY_SECS: String(positive(env.RISA_HUB_QUERY_SECS, MIGRATE_SECONDS)),
});

/** The connect's wait in seconds: ENV's RISA_HUB_CONNECT_SECS when a positive number, else CONNECT_SECONDS. */
export const connectSeconds = (env: Env = process.env) =>
  positive(env.RISA_HUB_CONNECT_SECS, CONNECT_SECONDS);

/** How long one call may take, connect included. */
export const HUB_TIMEOUT_MS = 30_000;

/**
 * MS, a call's limit, with what ENV's connect wait (RISA_HUB_CONNECT_SECS) is past the usual one
 * added: a call that may wait longer for its connect isn't cut off for having done so (RISA-5401).
 */
export const callLimit = (ms: number, env: NodeJS.ProcessEnv): number =>
  ms + Math.max(0, connectSeconds(env) - CONNECT_SECONDS) * 1000;

/**
 * CALL's answer; the driver's lost connection or query timeout as HubDown (the driver's error its
 * cause), any other error unchanged. URL names the hub, SECS the deadline.
 */
async function hubCall<T>(url: string, secs: number, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    const code = (e as any)?.code;
    if (code === "QUERY_TIMEOUT")
      throw new HubDown(`the hub at ${redact(url)} didn't answer: the call took over ${secs} s`, {
        cause: e,
      });
    if (lostConnection(e))
      throw new HubDown(`the hub at ${redact(url)} dropped the connection: ${(e as Error).message}`, {
        cause: e,
      });
    throw e;
  }
}

/** The options the client is opened with: ENV's connect wait and query deadline. */
export const clientOptions = (env: Env = process.env) => ({
  max: 1,
  connect_timeout: connectSeconds(env),
  query_timeout: querySeconds(env),
  onnotice: false,
  idle_timeout: 0,
});

/** Open a `postgres:` URL with the client; the driver's error as it threw it. */
async function openPostgres(url: string, env: Env = process.env): Promise<Db> {
  const { default: postgres } = await load("postgres", peerRepairLine(RELEASE_DIR, "postgres"));
  const secs = querySeconds(env);
  const sql = postgres(url, clientOptions(env));
  // The calls in flight, for abort to cancel.
  const live = new Set<any>();
  const run = (q: any) => {
    live.add(q);
    return Promise.resolve(q).finally(() => live.delete(q));
  };
  // The client is loaded by name, so its connections and transactions are untyped here.
  const face = (s: any): Tx => ({
    query: (text, params = []) => hubCall(url, secs, async () => [...(await run(s.unsafe(text, params)))]),
    exec: (script) => hubCall(url, secs, async () => void (await run(s.unsafe(script).simple()))),
  });
  try {
    await sql.unsafe("select 1");
  } catch (e) {
    await sql.end({ timeout: 0 }).catch(() => {});
    throw e;
  }
  return {
    ...face(sql),
    tx: (fn) => hubCall(url, secs, () => sql.begin((t: unknown) => fn(face(t)))),
    end: () => sql.end({ timeout: CONNECT_SECONDS }),
    abort: async () => {
      let timer: NodeJS.Timeout | undefined;
      const wait = new Promise((done) => (timer = setTimeout(done, CANCEL_WAIT_MS)));
      await Promise.race([Promise.all([...live].map((q) => q.cancel().catch(() => {}))), wait]);
      clearTimeout(timer);
      await sql.end({ timeout: 0 });
    },
    listen: async (channel, onNotify, onListen) => {
      const { unlisten } = await sql.listen(
        channel,
        (payload: string) => onNotify(payload),
        onListen && (() => onListen()),
      );
      return () => unlisten();
    },
  };
}

/**
 * Open FOLDER (memory when empty) with the PGlite class's `create`, trying up to TRIES times in all and
 * pausing PAUSEMS times the attempt number between; the last error when every try throws. A
 * loaded runner's first start of a fresh folder sometimes fails to initialize (RISA-1726). A
 * `create` that threw leaves no instance to close, and the `postmaster.pid` PGlite writes
 * doesn't block a later open (PGlite 0.6.1 opens a folder whose file is still there).
 */
export async function openPglite(
  PGlite: { create: (folder?: any) => Promise<any> },
  folder?: string,
  { tries = 3, pauseMs = 200, load }: { tries?: number; pauseMs?: number; load?: Blob } = {},
) {
  for (let attempt = 1; ; attempt++) {
    try {
      // PGlite.create takes its options only as the first argument when there is no folder.
      return await (load
        ? PGlite.create({ dataDir: folder || undefined, loadDataDir: load })
        : PGlite.create(folder || undefined));
    } catch (e) {
      if (attempt >= tries) throw e;
      await new Promise((done) => setTimeout(done, pauseMs * attempt));
    }
  }
}

/** connect's `cache` (tests only): true, or the dump's folder and the migrations it holds. */
export type PgliteCache = boolean | { dir?: string; migrations?: string; waitMs?: number };

/** The dump's file in DIR for the migrations in MIGRATIONS: keyed by their names and content. */
export function pgliteCacheFile(dir: string, migrations = MIGRATIONS_DIR) {
  const hash = createHash("sha256");
  for (const f of migrationFiles(migrations)) hash.update(`${f.file}\0${f.sql}\0`);
  return join(dir, `pglite-${hash.digest("hex").slice(0, 16)}.tar`);
}

// Dumps built in this process with no cache folder, by key.
const dumps = new Map<string, Promise<Blob>>();

/** A fresh in-memory PGlite migrated with MIGRATIONS, dumped as a tar. */
async function buildDump(PGlite: any, migrations: string): Promise<Blob> {
  const pg = await openPglite(PGlite);
  try {
    await migrate(pgliteFace(pg), { dir: migrations });
    return await pg.dumpDataDir("none");
  } finally {
    await pg.close();
  }
}

/**
 * CACHE's dump for MIGRATIONS: read from the folder, else built and written there (temp file,
 * then rename) by the one connect holding its lock while the rest wait for it.
 */
async function cachedDump(PGlite: any, cache: Exclude<PgliteCache, false>, env: Env): Promise<Blob> {
  const {
    dir = env.RISA_PGLITE_CACHE ?? "",
    migrations = MIGRATIONS_DIR,
    waitMs = Number(env.RISA_PGLITE_CACHE_WAIT_MS) || CACHE_WAIT_MS,
  } = cache === true ? {} : cache;
  const file = pgliteCacheFile(dir || "/", migrations);
  if (!dir) {
    if (!dumps.has(file)) dumps.set(file, buildDump(PGlite, migrations));
    return dumps.get(file)!;
  }
  mkdirSync(dir, { recursive: true });
  const lock = `${file}.lock`;
  const deadline = Date.now() + waitMs;
  let held = false;
  while (!existsSync(file) && !(held = takeLock(lock))) {
    // A hung builder: this connect builds its own and leaves the folder to the lock's holder.
    if (Date.now() > deadline) return buildDump(PGlite, migrations);
    if (!lockHeld(lock)) rmSync(lock, { force: true });
    await new Promise((r) => setTimeout(r, 200));
  }
  try {
    // Present, or built between this connect's look and its lock.
    if (existsSync(file)) return new Blob([readFileSync(file)]);
    const dump = await buildDump(PGlite, migrations);
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, Buffer.from(await dump.arrayBuffer()));
    renameSync(temp, file);
    return dump;
  } finally {
    if (held) rmSync(lock, { force: true });
  }
}

/** A waiter's limit on another connect's build of a dump, unscaled. */
const CACHE_WAIT_MS = 120_000;

/** True when LOCK was created here, holding this process's pid; false when it exists. */
function takeLock(lock: string) {
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

/** False only when LOCK's pid is a process that no longer runs (or LOCK is gone). */
function lockHeld(lock: string) {
  let pid;
  try {
    pid = Number(readFileSync(lock, "utf8"));
  } catch {
    // fallback: the lock is gone, so no builder holds it
    return false;
  }
  // Created but its pid not yet written.
  if (!pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

const emptyFolder = (folder: string) => !folder || !existsSync(folder) || readdirSync(folder).length === 0;

/** The query and exec of a PGlite instance or transaction. */
const pgliteFace = (s: any): Tx & Pick<Db, "tx"> => ({
  query: async (text, params = []) => (await s.query(text, params)).rows,
  exec: async (script) => void (await s.exec(script)),
  tx: (fn) => s.transaction((t: unknown) => fn(pgliteFace(t))),
});

async function connectPglite(folder: string, cache: PgliteCache | undefined, env: Env): Promise<Db> {
  const { PGlite } = await load(
    "@electric-sql/pglite",
    `run \`pnpm install --frozen-lockfile\` in ${RELEASE_DIR}`,
  );
  let pg;
  try {
    const dump = cache && emptyFolder(folder) ? await cachedDump(PGlite, cache, env) : undefined;
    pg = await openPglite(PGlite, folder, { load: dump });
  } catch (e) {
    throw new HubDown(`PGlite can't open ${folder || "(memory)"}: ${(e as Error).message}`, { cause: e });
  }
  return {
    ...pgliteFace(pg),
    end: () => pg.close(),
    listen: async (channel, onNotify, onListen) => {
      const stop = await pg.listen(channel, (payload: string) => onNotify(payload));
      onListen?.();
      return () => stop();
    },
  };
}

/** The highest applied migration number; 0 with none. */
export async function schemaOf(db: Pick<Tx, "query">) {
  const [{ t }] = await db.query("select to_regclass('schema_migrations') is not null as t");
  if (!t) return 0;
  const [{ n }] = await db.query("select coalesce(max(n), 0)::int as n from schema_migrations");
  return Number(n);
}

/**
 * The migration files in DIR, in number order: { n, name, file, sql, contract }.
 */
export function migrationFiles(dir = MIGRATIONS_DIR) {
  const names: string[] = readdirSync(dir);
  const files = names
    .map((file) => ({ file, m: file.match(FILE) }))
    .filter((f): f is { file: string; m: RegExpMatchArray } => f.m !== null)
    .map(({ file, m }) => {
      const sql = readFileSync(join(dir, file), "utf8");
      const contract = sql.split("\n", 1)[0].match(CONTRACT)?.[1] ?? null;
      return { n: Number(m[1]), name: m[2], file, sql, contract };
    })
    .sort((a, b) => a.n - b.n);
  for (let i = 1; i < files.length; i++)
    if (files[i].n === files[i - 1].n)
      throw new Error(`two migrations numbered ${files[i].n}: ${files[i - 1].file}, ${files[i].file}`);
  return files;
}

const parts = (v: unknown) => {
  const m = String(v).match(/^v?(\d+)\.(\d+)\.(\d+)/);
  return m ? m.slice(1).map(Number) : null;
};

/** Whether version A is lower than B (an unreadable A counts as lower). */
export function versionBelow(a: unknown, b: unknown) {
  const x = parts(a);
  const y = parts(b);
  if (!y) throw new Error(`not a version: ${b}`);
  if (!x) return true;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

/**
 * Apply the pending migrations. Returns { applied: [{ n, name }], refused: null |
 * { n, name, contract, below } } (below: the pins lower than its contract); with dryRun,
 * applied lists what would be, and nothing is written.
 */
export async function migrate(
  db: Pick<Db, "query" | "tx">,
  {
    dir = MIGRATIONS_DIR,
    pins = [],
    dryRun = false,
  }: { dir?: string; pins?: string[]; dryRun?: boolean } = {},
) {
  const files = migrationFiles(dir);
  await db.query("select pg_advisory_lock($1)", [MIGRATE_LOCK]);
  try {
    const done = new Set<number>();
    if (await schemaOf(db))
      for (const r of await db.query("select n from schema_migrations")) done.add(Number(r.n));
    const applied: { n: number; name: string }[] = [];
    for (const f of files) {
      if (done.has(f.n)) continue;
      if (f.contract) {
        const below = pins.filter((p) => versionBelow(p, f.contract));
        if (below.length) return { applied, refused: { n: f.n, name: f.name, contract: f.contract, below } };
      }
      if (!dryRun) await applyOne(db, f);
      applied.push({ n: f.n, name: f.name });
    }
    return { applied, refused: null };
  } finally {
    await db.query("select pg_advisory_unlock($1)", [MIGRATE_LOCK]);
  }
}

async function applyOne(db: Pick<Db, "tx">, f: ReturnType<typeof migrationFiles>[number]) {
  try {
    await db.tx(async (t) => {
      await t.exec(f.sql);
      await t.query("insert into schema_migrations (n, name) values ($1, $2)", [f.n, f.name]);
    });
  } catch (e) {
    throw Object.assign(new Error(`migration ${f.file} failed: ${(e as Error).message}`, { cause: e }), {
      file: f.file,
    });
  }
}
