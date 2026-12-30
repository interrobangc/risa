#!/usr/bin/env node
// Risa's own testDb hook (risa.json's hooks.testDb, `risa test-db …`): a private
// Postgres cluster for the tests that need a real server (RISA_TEST_PG_URL:
// hub-claims-pg.test.mjs), one database per worktree. It uses the Postgres the
// machine already has (its initdb and pg_ctl: on PATH, Homebrew's, Postgres.app's or
// Debian's), never Docker, never a server it didn't start, and never the fleet hub's:
// its own data folder, its own port on 127.0.0.1 only, its own trust-auth role.
//
//   test-db.mjs facts            port=, project=risa-test-pg, running=yes|no and
//                                installed=yes|no (no: no Postgres here, or no cluster
//                                it ever set up; recover then has nothing to bring back)
//   test-db.mjs status           running or not, its port, folder and databases, and whether it runs at
//                                macOS's background priority
//   test-db.mjs up               start it (initdb the first time); port= and running=yes
//   test-db.mjs down             stop it (its databases stay, in its folder)
//   test-db.mjs name NAME        a worktree's database, risa_test_<name>
//   test-db.mjs create NAME      start it if needed and create that database
//   test-db.mjs use [NAME]       the same, then database=, port=, url= and summary=;
//                                with no Postgres on the machine it says so and exits 0,
//                                so `risa new` goes on and the real-Postgres tests skip
//   test-db.mjs drop NAME        drop that database (nothing when it isn't running)
//   test-db.mjs drop-db DB       the same by name (risa_test_…, or a risa_hub_test_p<pid>_…
//                                hub database, which it refuses while its pid is alive), for risa tidy
//   test-db.mjs list             its worktree databases, one a line
//   test-db.mjs orphans [NAME…]  orphan=<database> for each no NAME owns (main's kept), and for
//                                each risa_hub_test_p<pid>_… database whose process is gone
//
// A server that doesn't answer in time isn't stopped: a refused connection says so, any other failure
// while its postmaster (data/postmaster.pid) lives is a loaded machine's (RISA-5853).
//
// On macOS a process keeps the background priority it was started at, nothing lifts it later, and a server
// at it is starved on a busy machine (RISA-5864): it isn't started from a background process, and one that
// runs so is said.
//
// The tests find it themselves: the Vitest global setup (test-global-setup.mjs) calls
// localTestPgUrl, which sets RISA_TEST_PG_URL to this worktree's database when the
// server answers and the variable is unset (set, even empty, it is left alone). One that runs and
// doesn't answer stops the run (RISA-5886).
//
// Env: RISA_TEST_DB_PORT (5438; Caretook's shared test Postgres has 5436),
// RISA_TEST_DB_DIR (~/.risa/test-pg), RISA_PG_BIN (the folder with initdb and pg_ctl).
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROLE = "risa_test";
export const PREFIX = "risa_test_";
export const HUB_PREFIX = "risa_hub_test_";
export const DEFAULT_PORT = 5438;
export const PROJECT = "risa-test-pg";

/**
 * The server's port and data folder, and the folder RISA_PG_BIN names, from ENV.
 * @param {Record<string, string | undefined>} env
 */
export function settings(env) {
  const port = Number(env.RISA_TEST_DB_PORT) || DEFAULT_PORT;
  const dir = env.RISA_TEST_DB_DIR || join(env.HOME || homedir(), ".risa", "test-pg");
  return { port, dir, binDir: env.RISA_PG_BIN || "" };
}

/** A worktree's database: risa_test_<name>, anything but a-z0-9 as _, at most 63 characters. */
export function dbName(/** @type {string} */ worktree) {
  return `${PREFIX}${worktree.toLowerCase().replace(/[^a-z0-9]/g, "_")}`.slice(0, 63);
}

/** The URL of database DB on the server at PORT. */
export function serverUrl(/** @type {number} */ port, db = "postgres") {
  return `postgres://${ROLE}@127.0.0.1:${port}/${db}`;
}

/** The .loops worktree ROOT is (its folder's name), else "main" (the main checkout). */
export function worktreeName(/** @type {string} */ root) {
  return basename(dirname(root)) === ".loops" ? basename(root) : "main";
}

/** A hub test database's name for process PID: risa_hub_test_p<pid>_<12 hex>. */
export function hubDbName(/** @type {number} */ pid) {
  return `${HUB_PREFIX}p${pid}_${randomBytes(6).toString("hex")}`;
}

/** The process id in a hub test database's NAME; null for any other form. */
export function hubDbPid(/** @type {string} */ name) {
  const m = /^risa_hub_test_p(\d+)_[0-9a-f]+$/.exec(name);
  return m ? Number(m[1]) : null;
}

const quote = (/** @type {string} */ id) => `"${id.replace(/"/g, '""')}"`;

/** The folders a machine's Postgres binaries are usually in, after PATH. */
function binCandidates() {
  const out = [];
  for (const base of ["/opt/homebrew/opt", "/usr/local/opt"]) {
    const names = existsSync(base) ? readdirSync(base).filter((n) => /^postgresql(@\d+)?$/.test(n)) : [];
    for (const n of names.sort().reverse()) out.push(join(base, n, "bin"));
  }
  out.push("/Applications/Postgres.app/Contents/Versions/latest/bin");
  if (existsSync("/usr/lib/postgresql"))
    for (const v of readdirSync("/usr/lib/postgresql").sort((a, b) => Number(b) - Number(a)))
      out.push(join("/usr/lib/postgresql", v, "bin"));
  return out;
}

/**
 * The folder with the machine's initdb and pg_ctl: BINDIR when set, else PATH's, else
 * the usual install folders; null when there is none.
 * @param {string} binDir
 * @param {Record<string, string | undefined>} env
 */
export function findPgBin(binDir, env) {
  const has = (/** @type {string} */ d) => existsSync(join(d, "pg_ctl")) && existsSync(join(d, "initdb"));
  if (binDir) return has(binDir) ? binDir : null;
  const path = (env.PATH ?? "").split(":").filter(Boolean);
  return [...path, ...binCandidates()].find(has) ?? null;
}

/** How long a query may take: a server that took the connection may still stop answering, and the driver would wait for ever. */
const QUERY_SECS = 20;

/**
 * A client on URL with the `postgres` package (a dev dependency): query(text, params)
 * gives the rows; end() closes it. A connect waits SECS seconds, a query QUERYSECS.
 * @param {string} url
 * @param {number} [secs]
 * @param {number} [querySecs]
 * @returns {Promise<Client>}
 */
export async function pgClient(url, secs = 3, querySecs = QUERY_SECS) {
  /** @type {any} */
  let postgres;
  try {
    ({ default: postgres } = await import("postgres"));
  } catch {
    throw new Error("the postgres package isn't installed here (pnpm install)");
  }
  const sql = postgres(url, { max: 1, connect_timeout: secs, onnotice: () => {}, idle_timeout: 0 });
  return {
    query: (text, params = []) => {
      /** @type {NodeJS.Timeout | undefined} */
      let timer;
      const late = new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              Object.assign(new Error(`no answer to a query in ${querySecs} s`), { code: "QUERY_TIMEOUT" }),
            ),
          querySecs * 1000,
        );
      });
      return Promise.race([sql.unsafe(text, params), late]).finally(() => clearTimeout(timer));
    },
    end: () => sql.end({ timeout: 1 }),
  };
}

/**
 * @typedef {{ query: (text: string, params?: unknown[]) => Promise<any[]>, end: () => Promise<unknown> }} Client
 * @typedef {{
 *   env: Record<string, string | undefined>,
 *   client: (url: string) => Promise<Client>,
 *   bin: () => string | null,
 *   run: (cmd: string, args: string[], env?: Record<string, string>) => { status: number, out: string },
 *   alive: (pid: number) => boolean,
 *   priority: (pid: number) => number | null, // null: this system hands none on; NaN: unread
 *   root: string,
 *   print: (line: string) => void,
 *   warn: (line: string) => void,
 * }} Deps
 */

/** The line that says there is no Postgres here. */
export function noPostgresLine(/** @type {string} */ binDir) {
  return binDir
    ? `no Postgres in RISA_PG_BIN (${binDir}: no initdb and pg_ctl there): the real-Postgres tests skip`
    : "no Postgres on this machine (no initdb and pg_ctl on PATH or in Homebrew's, Postgres.app's or /usr/lib/postgresql's folders; install one, e.g. brew install postgresql@17, or set RISA_PG_BIN): the real-Postgres tests skip";
}

/** Runs FN on a client of the server's DB, ended after; FN's result. */
async function withClient(
  /** @type {Deps} */ deps,
  /** @type {number} */ port,
  /** @type {(c: Client) => Promise<any>} */ fn,
) {
  const c = await deps.client(serverUrl(port));
  try {
    return await fn(c);
  } finally {
    await c.end().catch(() => {});
  }
}

/** The pid of the postmaster that has the data folder in DIR, null with none. */
function postmaster(/** @type {string} */ dir) {
  try {
    return Number(readFileSync(join(dir, "data", "postmaster.pid"), "utf8").split("\n")[0]) || null;
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return null;
    throw e;
  }
}

/** Whether E, a failed connect or query, leaves the server in DIR running: not refused, and its postmaster lives. */
function onlySlow(
  /** @type {unknown} */ e,
  /** @type {string} */ dir,
  /** @type {(pid: number) => boolean} */ alive,
) {
  if (/** @type {any} */ (e)?.code === "ECONNREFUSED") return false;
  const pid = postmaster(dir);
  return pid !== null && alive(pid);
}

/** Whether the server on PORT runs: it answers, or it is only slow to (onlySlow). */
async function running(/** @type {Deps} */ deps, /** @type {number} */ port) {
  try {
    await withClient(deps, port, (c) => c.query("select 1"));
    return true;
  } catch (e) {
    return onlySlow(e, settings(deps.env).dir, deps.alive);
  }
}

/** macOS's priority for background work: a process at it, or under, started there and stays there. */
const BACKGROUND = 4;
/** What keeps PID's priority from being good for a server: it is that one, or can't be read; "" with nothing. */
const poorPriority = (/** @type {Deps} */ deps, /** @type {number | null} */ pid) => {
  const priority = pid === null ? null : deps.priority(pid);
  if (Number.isNaN(priority)) return "at a priority that ps couldn't read, maybe macOS's background one";
  return priority !== null && priority <= BACKGROUND ? "at macOS's background priority" : "";
};

/** Its databases with PREFIX (the worktree ones, risa_test_…, by default), sorted. */
async function databases(
  /** @type {Deps} */ deps,
  /** @type {number} */ port,
  /** @type {string} */ prefix = PREFIX,
) {
  const rows = await withClient(deps, port, (c) =>
    c.query("select datname from pg_database where datname like $1 order by datname", [`${prefix}%`]),
  );
  return rows.map((r) => String(r.datname));
}

/** Creates database NAME unless it is there. */
async function ensureDatabase(
  /** @type {Deps} */ deps,
  /** @type {number} */ port,
  /** @type {string} */ name,
) {
  await withClient(deps, port, async (c) => {
    const rows = await c.query("select 1 from pg_database where datname = $1", [name]);
    if (rows.length) return;
    await c.query(`create database ${quote(name)}`).catch((/** @type {any} */ e) => {
      if (e?.code !== "42P04") throw e; // made by another run just now
    });
  });
}

/** A locale name as `locale -a` lists it, folded: en_US.UTF-8 and en_US.utf8 are one. */
const foldLocale = (/** @type {string} */ name) => name.toLowerCase().replace(/utf-?8/, "utf8");

/**
 * The locale initdb and pg_ctl run under: the caller's LC_ALL (else LANG) when
 * `locale -a` lists it, else en_US.UTF-8 when it lists that, else C. A locale the
 * machine lacks (Codex's C.UTF-8 on macOS) or none at all stops the postmaster at
 * startup ("postmaster became multithreaded during startup", RISA-4353).
 * @param {Deps} deps
 */
export function serverLocale(deps) {
  const listed = deps.run("locale", ["-a"]);
  const installed = new Set(
    listed.status === 0
      ? listed.out
          .split("\n")
          .map((l) => foldLocale(l.trim()))
          .filter(Boolean)
      : [],
  );
  const caller = deps.env.LC_ALL || deps.env.LANG || "";
  if (caller && installed.has(foldLocale(caller))) return caller;
  const fallback = [...installed].find((l) => l === foldLocale("en_US.UTF-8"));
  return fallback ? "en_US.UTF-8" : "C";
}

/** The last FATAL line in the server log at LOG, trimmed; "" when there is none. */
function lastFatal(/** @type {string} */ log) {
  if (!existsSync(log)) return "";
  const lines = readFileSync(log, "utf8")
    .split("\n")
    .filter((l) => /\bFATAL:/.test(l));
  return lines.length ? lines[lines.length - 1].trim() : "";
}

/**
 * Starts the server unless it answers: initdb the first time (trust auth for ROLE,
 * 127.0.0.1 only, no socket), then pg_ctl start. An Error when it can't.
 * @param {Deps} deps
 */
async function startServer(deps) {
  const { port, dir, binDir } = settings(deps.env);
  if (await running(deps, port)) return "already running";
  const bin = deps.bin();
  if (!bin) throw new Error(noPostgresLine(binDir));
  const poor = poorPriority(deps, process.pid);
  if (poor)
    throw new Error(
      `the test Postgres isn't started from here: this process runs ${poor}, which the server would keep, starved on a busy machine; run risa test-db up in a terminal`,
    );
  const data = join(dir, "data");
  const locale = serverLocale(deps);
  const env = { LC_ALL: locale, LANG: locale };
  if (!existsSync(join(data, "PG_VERSION"))) {
    mkdirSync(dir, { recursive: true });
    const init = deps.run(
      join(bin, "initdb"),
      ["-D", data, "-U", ROLE, "-A", "trust", "-E", "UTF8", "--no-locale"],
      env,
    );
    if (init.status !== 0) throw new Error(`initdb failed in ${data}: ${init.out.trim().split("\n").pop()}`);
    appendFileSync(
      join(data, "postgresql.conf"),
      "\n# Risa's test Postgres (loops/test-support/test-db.mjs)\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = ''\nfsync = off\n",
    );
  }
  const log = join(dir, "server.log");
  const start = deps.run(
    join(bin, "pg_ctl"),
    ["-D", data, "-l", log, "-w", "-t", "30", "-o", `-p ${port}`, "start"],
    env,
  );
  if (start.status !== 0 || !(await running(deps, port))) {
    const fatal = lastFatal(log);
    throw new Error(
      `the test Postgres didn't start on :${port} (${log}, LC_ALL=${locale}): ${start.out.trim().split("\n").pop()}${fatal ? `; the log: ${fatal}` : ""}`,
    );
  }
  return "started";
}

/**
 * The hook: VERB and its ARGs (the header). Returns the exit status.
 * @param {string[]} argv
 * @param {Deps} deps
 */
export async function main(argv, deps) {
  const [verb = "status", ...args] = argv;
  const { port, dir, binDir } = settings(deps.env);
  const fail = (/** @type {string} */ line) => {
    deps.warn(`test-db: ${line}`);
    return 1;
  };
  try {
    switch (verb) {
      case "facts": {
        deps.print(`port=${port}`);
        deps.print(`project=${PROJECT}`);
        const up = await running(deps, port);
        deps.print(`running=${up ? "yes" : "no"}`);
        const installed = up || (!!deps.bin() && existsSync(join(dir, "data", "PG_VERSION")));
        deps.print(`installed=${installed ? "yes" : "no"}`);
        return 0;
      }
      case "status": {
        if (await running(deps, port)) {
          const at = `risa test Postgres: running on 127.0.0.1:${port} (${dir})`;
          try {
            const dbs = await databases(deps, port);
            deps.print(`${at}, ${dbs.length} worktree database(s)`);
            for (const db of dbs) deps.print(`  ${db}`);
          } catch (e) {
            if (!onlySlow(e, dir, deps.alive)) throw e;
            deps.print(`${at}, but it didn't answer in time: ${/** @type {Error} */ (e).message}`);
          }
          const poor = poorPriority(deps, postmaster(dir));
          if (poor)
            deps.print(
              `  ${poor}, starved on a busy machine: with no test running, risa test-db down, then risa test-db up in a terminal`,
            );
          return 0;
        }
        if (!deps.bin()) return fail(noPostgresLine(binDir));
        deps.print(`risa test Postgres: stopped (${dir}; risa test-db up starts it on :${port})`);
        return 0;
      }
      case "up": {
        const how = await startServer(deps);
        deps.print(`port=${port}`);
        deps.print("running=yes");
        deps.print(`summary=risa test Postgres ${how} on 127.0.0.1:${port}`);
        return 0;
      }
      case "down": {
        const bin = deps.bin();
        const data = join(dir, "data");
        if (!bin || !existsSync(join(data, "PG_VERSION"))) return 0;
        if (deps.run(join(bin, "pg_ctl"), ["-D", data, "status"]).status !== 0) return 0; // not running
        const r = deps.run(join(bin, "pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"]);
        return r.status === 0 ? 0 : fail(`pg_ctl stop failed: ${r.out.trim()}`);
      }
      case "name":
        if (!args[0]) return fail("name needs a worktree");
        deps.print(dbName(args[0]));
        return 0;
      case "create":
      case "use": {
        if (verb === "create" && !args[0]) return fail("create needs a worktree");
        const name = dbName(args[0] || worktreeName(deps.root));
        if (verb === "use" && !(await running(deps, port)) && !deps.bin()) {
          deps.warn(`test-db: ${noPostgresLine(binDir)}`);
          deps.print(`summary=no test Postgres here: the real-Postgres tests skip`);
          return 0;
        }
        await startServer(deps);
        await ensureDatabase(deps, port, name);
        if (verb === "use") {
          deps.print(`database=${name}`);
          deps.print(`port=${port}`);
          deps.print(`url=${serverUrl(port, name)}`);
          deps.print(`summary=risa test Postgres ${name} on 127.0.0.1:${port}`);
        }
        return 0;
      }
      case "drop":
      case "drop-db": {
        if (!args[0]) return fail(`${verb} needs a ${verb === "drop" ? "worktree" : "database"}`);
        const name = verb === "drop" ? dbName(args[0]) : args[0];
        const hubPid = verb === "drop-db" ? hubDbPid(name) : null;
        if (hubPid === null && !name.startsWith(PREFIX))
          return fail(`${name} isn't a test database (${PREFIX}…): left alone`);
        if (hubPid !== null && deps.alive(hubPid))
          return fail(`${name} is in use: its process ${hubPid} is alive, left alone`);
        if (!(await running(deps, port))) return 0;
        await withClient(deps, port, (c) => c.query(`drop database if exists ${quote(name)} with (force)`));
        return 0;
      }
      case "list": {
        if (!(await running(deps, port))) return 0;
        for (const db of await databases(deps, port)) deps.print(db);
        return 0;
      }
      case "orphans": {
        if (!(await running(deps, port))) return 0;
        const owned = new Set([...args, "main"].map(dbName));
        for (const db of await databases(deps, port)) if (!owned.has(db)) deps.print(`orphan=${db}`);
        for (const db of await databases(deps, port, HUB_PREFIX)) {
          const pid = hubDbPid(db);
          if (pid !== null && !deps.alive(pid)) deps.print(`orphan=${db}`);
        }
        return 0;
      }
      default:
        return fail(`unknown verb ${verb} (facts|status|up|down|name|create|use|drop|drop-db|list|orphans)`);
    }
  } catch (e) {
    return fail(/** @type {Error} */ (e).message);
  }
}

/** How often localTestPgUrl asks a server that runs, in all. */
const TRIES = 3;

/**
 * For the Vitest global setup: this worktree's database URL on the test Postgres (made
 * on first use) when RISA_TEST_PG_URL is unset and the server answers; null when there is none,
 * so the real-Postgres tests skip. A server that runs is asked TRIES times; not answering, it throws, as the
 * hub tests on PGlite in its place take many times longer or fail on its one process (RISA-5886).
 * @param {{ env?: Record<string, string | undefined>, root: string, client?: (url: string) => Promise<Client>,
 *   alive?: (pid: number) => boolean }} opts
 */
export async function localTestPgUrl({ env = process.env, root, client = pgClient, alive = pidAlive }) {
  if (env.RISA_TEST_PG_URL !== undefined) return null;
  const { port, dir } = settings(env);
  const name = dbName(worktreeName(root));
  /** @type {Deps} */
  const deps = /** @type {any} */ ({ env, client });
  for (let left = TRIES - 1; ; left--)
    try {
      await ensureDatabase(deps, port, name);
      return serverUrl(port, name);
    } catch (e) {
      if (!onlySlow(e, dir, alive)) {
        // A refused connection: no test Postgres runs here, and the real-Postgres tests skip.
        if (/** @type {any} */ (e)?.code !== "ECONNREFUSED")
          console.error(
            `test-db: no test database, the real-Postgres tests skip: ${/** @type {Error} */ (e).message}`,
          );
        return null;
      }
      if (left) continue;
      throw new Error(
        `the test Postgres on 127.0.0.1:${port} runs but didn't answer in ${TRIES} tries (${/** @type {Error} */ (e).message}), so no test was run: run again once the machine is quieter, or with RISA_TEST_PG_URL= to do without it`,
        { cause: e },
      );
    }
}

/** Whether PID is a live process. */
function pidAlive(/** @type {number} */ pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {any} */ (e)?.code !== "ESRCH";
  }
}

/** PID's priority as macOS's ps gives it, NaN when it doesn't; null elsewhere, where a start hands none on. */
function macPriority(/** @type {number} */ pid) {
  if (process.platform !== "darwin") return null;
  const r = spawnSync("/bin/ps", ["-o", "pri=", "-p", String(pid)], { encoding: "utf8" });
  return r.status === 0 ? Number.parseInt(r.stdout, 10) : NaN;
}

/** @returns {Deps} */
function realDeps() {
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  return {
    env: process.env,
    client: pgClient,
    bin: () => findPgBin(settings(process.env).binDir, process.env),
    run: (cmd, args, env) => {
      const r = spawnSync(cmd, args, {
        encoding: "utf8",
        env: env ? { ...process.env, ...env } : process.env,
      });
      return { status: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error?.message ?? ""}` };
    },
    alive: pidAlive,
    priority: macPriority,
    root: top.status === 0 ? top.stdout.trim() : process.cwd(),
    print: (line) => console.log(line),
    warn: (line) => console.error(line),
  };
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path, or one that is gone: not run as the script
    return false;
  }
};

if (isMain()) process.exitCode = await main(process.argv.slice(2), realDeps());
