// `risa db` (fleet-state, RISA-1325): the hub's schema, from this machine.
//
//   node db-cli.ts migrate [--dry-run] [--main <main>]   applies the release's pending
//       migrations (hub-db.ts migrate), one line each, or says nothing is pending;
//       --dry-run lists them and applies nothing; after a real run, the reader's missing
//       line while its role is (readerLine). A contract migration is refused while
//       a project pins an older release: the pins are the releases the inbox store's
//       digests name (fleet's digestsNow, the last fetched copy), none with no store;
//       once the marker lists `digests`, the hub's rows, and a hub that can't serve them is
//       one line, exit 1, nothing migrated.
//   node db-cli.ts migrate --db <url> [--dry-run]   the same against URL, with no pins
//       (RISA-1912: a project's test database): the machine config, RISA_HUB_URL and the
//       staged hub URL (connect's staged: false) are never read. A `pglite:` URL without the PGlite package is one
//       line (PGLITE_MISSING), exit 1.
//   node db-cli.ts status [--main <main>]   the URL (its password masked), reachable or
//       not, the schema, the lowest this release needs and the pending files; with an
//       inbox store, the kinds its marker (fleet-live.json) puts on the hub, then for each
//       listed kind with files left in the store's last fetched copy `leftover files:
//       <kind> <n> (risa db clear <kind>)`; last, the reader's line (readerLine), ready or missing.
//   node db-cli.ts cutover <kind> [--back] [--dry-run] [--main <main>]   moves KIND
//       (claims, digests, machines, answers) to the hub, or back to git (store/db-cutover.ts);
//       any other kind (messages among them) exits 2 naming those. Needs the inbox store
//       (exit 1 without); a dispatcher running in any repo the machine config lists, or
//       MAIN, refuses it.
//   node db-cli.ts clear <kind> [--dry-run] [--main <main>]   removes a kind the marker
//       lists from the store's files, one commit (store/db-cutover.ts clear); needs the inbox
//       store; exit 0 cleared or nothing to clear, 1 refused, 2 usage.
//       On the hub's machine (store/db-dump.ts isHubHost) it adds after the reachable line, read
//       before connecting so they show with the hub down too, `last dump:`, `last drill:`
//       (once recorded) and a line to delete ~/.risa/hub-url while that file is there.
//   node db-cli.ts dump   pg_dump of the hub into ~/.risa/hub-dumps, the newest 7 kept
//       (store/db-dump.ts); the tool's line and exit 1 on a failure.
//   node db-cli.ts drill   on the hub's machine only: a scratch database rebuilt from this
//       machine's state and the newest dump restored into a second, both dropped
//       (store/db-drill.ts); a line per step, exit 1 on any failure.
//   node db-cli.ts setup [--dry-run]   readies this Mac's Homebrew Postgres as the hub
//       (store/db-setup.ts), changing nothing already right; needs no hub URL.
//   node db-cli.ts reader [--dry-run] [--rotate]   on the hub's machine: the read-only role
//       fleet_read, its grants and pg_hba.conf line, its URL in ~/.risa/hub-read-url
//       (store/db-reader.ts); --rotate sets a new password.
//   node db-cli.ts rotate [--wait <seconds>] [--without <machine>]…   on the hub's machine:
//       a new password for the hub's role, staged on every machine through the hub before
//       the role changes (store/db-rotate.ts); --wait (default 120) bounds the wait for the
//       machines, --without leaves a retired one out.
//   node db-cli.ts state [--json]   the machines' facts (hub facts.list) as the fleet's
//       machines, sessions, accounts, shared logins and problems (fleet/state-view.ts), as text
//       or JSON; the text ends with a `watchdog:` line when this machine's autostart job
//       runs another release's watchdog (RISA-1436). A hub down: status's lines, exit 1; a
//       hub without the facts table: a line naming `risa db migrate`, exit 1.
//   node db-cli.ts keys --replace <machine> --key <public key>   sets MACHINE's published
//       public key on the hub (hub-ops.ts keys.replace; replacing one takes the user's word);
//       one line, exit 0; a hub that refuses or can't serve: its line, exit 1; usage: 2.
//
// The hub's URL is machine.ts hubUrlOf's: RISA_HUB_URL, else the machine config's
// `hub.url`. With none, each says so naming both and exits 1; so does a hub that doesn't
// answer, a refused contract or a failed file. A machine config that doesn't load: 2.
import { homedir } from "node:os";
import { join } from "node:path";
import { StoreError } from "./private-store-read.ts";
import { findStoreRepo, storeFor } from "./private-store-write.ts";
import { configIn, inboxStore, loadConfig } from "../config/config.ts";
import { dump, dumpsDir, isHubHost, statusLines } from "./db-dump.ts";
import { digestsNow, otherRelease, otherReleaseLine, renderState, stateView } from "../fleet/door.ts";
import {
  HubDown,
  HubOld,
  LOWEST_SCHEMA,
  connect,
  migrateEnv,
  migrate,
  migrationFiles,
  redact,
  schemaOf,
} from "./hub-db.ts";
import { hubCall } from "./hub.ts";
import { isMain } from "../shared/is-main.mjs";
import { MARKER_FILE, parseMarker, thisMachine } from "./live-backend.ts";
import {
  HUB_VAR,
  MachineConfigError,
  hubUrlOf,
  loadMachineConfig,
  machineConfigPath,
} from "../config/machine.ts";
import { URL_FILE, setup } from "./db-setup.ts";
import { reader } from "./db-reader.ts";
import { readerState } from "./hub-reader.ts";
// db-cutover.ts, db-drill.ts and db-rotate.ts are imported by the verbs
// that use them, not here: at import they load the project's config, which `migrate --db` never reads, so it
// runs in a project whose risa.json isn't a full Risa config (RISA-1944).

const USAGE =
  "usage: risa db migrate [--dry-run] [--db <url>] | risa db status | risa db state [--json] | risa db cutover <kind> [--back] [--dry-run] | risa db clear <kind> [--dry-run] | risa db setup [--dry-run] | risa db dump | risa db drill | risa db reader [--dry-run] [--rotate] | risa db rotate [--wait <seconds>] [--without <machine>]… | risa db keys --replace <machine> --key <public key>";

/** A URL for printing: a password in its user part or its query masked. */
export const maskUrl = (url: string): string => redact(url).replace(/([?&]password=)[^&]*/gi, "$1***");

/** `migrate --db`'s line for a `pglite:` URL in a release without the PGlite package. */
export const PGLITE_MISSING =
  "db migrate: pglite: URLs need @electric-sql/pglite, which a release doesn't install: use a postgres: URL";

/** A migration's file-like name: 001-schema-migrations. */
const fileOf = (m: { n: number; name: string }): string => `${String(m.n).padStart(3, "0")}-${m.name}`;

/** The releases projects pin, from digests by project: each digest's `release`, once. */
export const pinsOf = (digests: Record<string, { release?: string | null }>): string[] =>
  [...new Set(Object.values(digests).flatMap((d) => (d.release ? [d.release] : [])))].sort();

/**
 * The inbox store: MAIN's config's store, else the machine's; null when there is none or
 * it can't be found.
 */
function storeOf(main: string | undefined, env: Record<string, string | undefined>) {
  try {
    const path = main ? configIn(main) : null;
    const own = path ? inboxStore(loadConfig({ path, env }).config) : null;
    const repo = own ? own.repo : findStoreRepo({ env });
    return repo ? storeFor(repo, { env }) : null;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    // fallback: a machine with no inbox store has none to read.
    if (!(e instanceof StoreError && message.startsWith("no inbox store:")))
      console.error(`db-cli: the inbox store could not be found: ${message}`);
    return null;
  }
}

/** Whether E says the hub can't serve: HubDown or HubOld. */
const unserved = (e: unknown): boolean =>
  e instanceof HubDown || e instanceof HubOld || ["HubDown", "HubOld"].includes((e as any)?.name);

/**
 * The pins from the inbox store's digests (digestsNow: the hub's rows once the marker lists
 * `digests`, else the last fetched copy); none when there is no store or it can't be read.
 * A hub that can't serve the digests throws its HubDown or HubOld: never "no pins". LOG
 * takes the hub's line (viaHub's; default: stderr).
 */
export function storePins(
  main: string | undefined,
  env: Record<string, string | undefined>,
  { log }: { log?: (line: string) => void } = {},
): string[] {
  try {
    const store = storeOf(main, env);
    return store ? pinsOf(digestsNow({ store, env: env as NodeJS.ProcessEnv, log })) : [];
  } catch (e) {
    if (unserved(e)) throw e;
    return [];
  }
}

/**
 * The status lines on the marker: its kinds, then a `leftover files:` line for each listed
 * kind with files still in the store's last fetched copy; none with no store.
 */
async function markerLines(
  main: string | undefined,
  env: Record<string, string | undefined>,
): Promise<string[]> {
  const store = storeOf(main, env);
  if (!store) return [];
  let kinds;
  try {
    kinds = parseMarker(store.read(MARKER_FILE, { fetch: false })).kinds;
  } catch (e) {
    return [`live on the hub: none (${MARKER_FILE} doesn't read: ${e instanceof Error ? e.message : e})`];
  }
  const lines = [`live on the hub: ${kinds.length ? kinds.join(", ") : "none (all on git)"}`];
  if (!kinds.length) return lines;
  const { CLEAR_KINDS } = await import("./db-cutover.ts");
  const table: Record<string, any> = CLEAR_KINDS;
  for (const kind of kinds) {
    if (!Object.hasOwn(table, kind)) continue;
    let n = 0;
    try {
      n = table[kind].files(store).length;
    } catch (e) {
      // A store that can't be read has no line.
      console.error(
        `db-cli: the leftover ${kind} files could not be counted: ${e instanceof Error ? e.message : e}`,
      );
    }
    if (n) lines.push(`leftover files: ${kind} ${n} (risa db clear ${kind})`);
  }
  return lines;
}

/** The main checkouts of the machine config's repos, and MAIN. */
function mainsOf(main: string | undefined, env: Record<string, string | undefined>): string[] {
  let repos: string[] = [];
  try {
    repos = loadMachineConfig({ env })?.repos.map((r) => r.path) ?? [];
  } catch (e) {
    console.error(`db-cli: the machine config did not load: ${e instanceof Error ? e.message : e}`);
  }
  return main ? [...repos, main] : repos;
}

/** The hub's URL, or a NoHub line naming the key and the variable. */
function hubUrl(
  env: Record<string, string | undefined>,
): { url: string; none?: undefined } | { url?: undefined; none: string } {
  const machine = env[HUB_VAR] === undefined ? loadMachineConfig({ env }) : null;
  const url = hubUrlOf(machine, env);
  if (url) return { url };
  const where = machineConfigPath(env) ?? "the machine config";
  return { none: `no hub configured: set "hub": { "url": "postgres://…" } in ${where}, or ${HUB_VAR}` };
}

/** The migration numbers the hub records. */
async function appliedOf(db: Awaited<ReturnType<typeof connect>>): Promise<Set<number>> {
  if (!(await schemaOf(db))) return new Set();
  return new Set((await db.query("select n from schema_migrations")).map((r: { n: unknown }) => Number(r.n)));
}

/** The line while the reader's role is missing or can't use its schema. */
const HELD_BACK = " and every later file: its contract needs ";
/** `db migrate`'s line for a contract step it holds back: every file before FILE is applied. */
export const contractRefusal = (file: string, contract: unknown, below: readonly unknown[]): string =>
  `db migrate: refused ${file}${HELD_BACK}${contract}, and projects pin ${below.join(", ")}`;
/** Whether a failed `db migrate`'s stderr says it held back a contract step (the ship reads it, RISA-5410). */
export const contractHeld = (stderr: string): boolean => stderr.includes(HELD_BACK);
export const READER_MISSING = "reader: missing (run risa db reader on the hub's machine)";

/**
 * The reader's line (hub-readonly) on the hub at URL over DB: `reader: ready` once the role
 * can use the schema, else READER_MISSING; null while the schema is absent (a hub below the
 * views' migration), and null on a PGlite hub, which takes no logins, so has no reader.
 */
export async function readerLine(
  url: string,
  db: { query: (text: string, params?: unknown[]) => Promise<any[]> },
): Promise<string | null> {
  if (!/^postgres(ql)?:/i.test(url)) return null;
  const s = await readerState(db);
  if (!s.schema) return null;
  return s.role && s.usable ? "reader: ready" : READER_MISSING;
}

/**
 * Runs one `db` verb; returns the exit code. OUT and ERR take one line each. CONNECT,
 * HUBHOST, SETUP: for tests.
 */
export async function dbMain(
  argv: string[],
  {
    env = process.env,
    out = console.log,
    err = console.error,
    connect: open = connect,
    hubHost = isHubHost,
    setup: runSetup = setup,
  }: {
    env?: Record<string, string | undefined>;
    out?: (l: string) => void;
    err?: (l: string) => void;
    connect?: typeof connect;
    hubHost?: (url: string) => Promise<boolean>;
    setup?: typeof setup;
  } = {},
): Promise<number> {
  const [verb, ...rest] = argv;
  if (verb === "setup") {
    // Before the hub's URL: setup makes the hub, and needs none. As reader: `--main <main>`
    // (prd.sh's) is dropped first (RISA-1539).
    const flags = rest.filter((a, i) => a !== "--main" && rest[i - 1] !== "--main");
    const bad = flags.find((a) => a !== "--dry-run");
    if (bad !== undefined) {
      err(`db setup: unknown argument ${bad}\n${USAGE}`);
      return 2;
    }
    return runSetup({ dryRun: flags.includes("--dry-run"), env, out, err });
  }
  if (verb === "reader") {
    // prd.sh adds `--main <main>` to every db verb; the reader needs none.
    const flags = rest.filter((a, i) => a !== "--main" && rest[i - 1] !== "--main");
    const bad = flags.find((a) => a !== "--dry-run" && a !== "--rotate");
    if (bad !== undefined) {
      err(`db reader: unknown argument ${bad}\n${USAGE}`);
      return 2;
    }
    return reader({
      dryRun: flags.includes("--dry-run"),
      rotate: flags.includes("--rotate"),
      env,
      out,
      err,
      hubHost,
    });
  }
  if (verb === "rotate") {
    // As reader: `--main <main>` (prd.sh's) is dropped first; no hub URL is required here.
    const flags = rest.filter((a, i) => a !== "--main" && rest[i - 1] !== "--main");
    let wait = 120;
    const without: string[] = [];
    for (let i = 0; i < flags.length; i++) {
      const value = flags[i + 1];
      if (flags[i] === "--wait" && value !== undefined && /^\d+$/.test(value)) {
        wait = Number(value);
        i++;
      } else if (flags[i] === "--without" && value !== undefined && !value.startsWith("-")) {
        without.push(value);
        i++;
      } else {
        err(`db rotate: unknown argument ${flags[i]}\n${USAGE}`);
        return 2;
      }
    }
    const { rotate } = await import("./db-rotate.ts");
    return rotate({ env, out, err, hubHost, connect: open, wait, without });
  }
  if (verb === "keys") return replaceKey(rest, env, out, err);
  if (!["migrate", "status", "state", "cutover", "clear", "dump", "drill"].includes(verb)) {
    err(USAGE);
    return 2;
  }
  let main: string | undefined;
  let kind: string | undefined;
  let dryRun = false;
  let back = false;
  let json = false;
  let given: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--main" && i + 1 < rest.length) main = rest[++i];
    else if (rest[i] === "--dry-run" && !["status", "state", "dump", "drill"].includes(verb)) dryRun = true;
    else if (rest[i] === "--json" && verb === "state") json = true;
    else if (rest[i] === "--db" && verb === "migrate" && rest[i + 1])
      given = rest[++i]; // a URL, never empty
    else if (rest[i] === "--back" && verb === "cutover") back = true;
    else if ((verb === "cutover" || verb === "clear") && kind === undefined && !rest[i].startsWith("-"))
      kind = rest[i];
    else {
      err(`db ${verb}: unknown argument ${rest[i]}\n${USAGE}`);
      return 2;
    }
  }
  if ((verb === "cutover" || verb === "clear") && kind === undefined) {
    err(`db ${verb}: name a kind\n${USAGE}`);
    return 2;
  }
  if (verb === "cutover" || verb === "clear") {
    const { CLEAR_KINDS, KINDS } = await import("./db-cutover.ts");
    const table = verb === "clear" ? CLEAR_KINDS : KINDS;
    if (!Object.hasOwn(table, kind as string)) {
      err(`db ${verb}: no kind ${JSON.stringify(kind)} (${Object.keys(table).join(", ")})\n${USAGE}`);
      return 2;
    }
  }
  let hub;
  try {
    // --db: that URL alone; the machine config and RISA_HUB_URL are never read.
    hub = given === undefined ? hubUrl(env) : { url: given };
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    err(`db ${verb}: the machine config doesn't load: ${e.problems.join("; ")}`);
    return 2;
  }
  if (!hub.url) {
    err(`db ${verb}: ${hub.none}`);
    return 1;
  }
  const shown = maskUrl(hub.url);
  if (verb === "dump") {
    const got = dump({ url: hub.url, dir: dumpsDir(env), env });
    if (!got.ok) {
      err(`db dump: ${maskUrl(got.line)}`);
      return 1;
    }
    out(got.line);
    return 0;
  }
  if (verb === "drill") {
    const { drill } = await import("./db-drill.ts");
    return drill({ url: hub.url, env, out, hubHost });
  }
  if (verb === "state") return state({ ...env, [HUB_VAR]: hub.url }, shown, json, out, err);
  if (verb === "cutover") {
    const store = storeOf(main, env);
    if (!store) {
      err("db cutover: no inbox store: the switch lives in the store (inbox.repo)");
      return 1;
    }
    const url = hub.url;
    const { cutover, dispatchersHere } = await import("./db-cutover.ts");
    return cutover({
      store,
      kind: kind as string,
      back,
      dryRun,
      hub: () => connect(url),
      hubShown: shown,
      dispatcherLive: dispatchersHere(mainsOf(main, env)),
      machine: thisMachine(env),
      records: { env },
      out,
      err,
    });
  }
  if (verb === "clear") {
    const { clear } = await import("./db-cutover.ts");
    const store = storeOf(main, env);
    if (!store) {
      err("db clear: no inbox store: the files and the switch live in the store (inbox.repo)");
      return 1;
    }
    const url = hub.url;
    return clear({
      store,
      kind: kind as string,
      dryRun,
      hub: () => connect(url),
      records: { env: env as NodeJS.ProcessEnv },
      out,
      err,
    });
  }
  let pins: string[] = [];
  // Read before connecting: the pins may be a hub call of their own.
  if (verb === "migrate" && given === undefined) {
    const said: string[] = [];
    try {
      pins = storePins(main, env, { log: (l) => void said.push(l) });
    } catch (e) {
      // One line: the hub's own line's why, when it logged one.
      const why =
        said.at(-1)?.match(/^fleet: the hub can't serve the \w+ \((.*)\): [^()]*$/)?.[1] ??
        (e instanceof Error ? e.message : String(e));
      err(
        `db migrate: the hub is down or too old, so the pins (the digests' releases) could not be read: nothing migrated (${maskUrl(why)})`,
      );
      return 1;
    }
  }
  // Read before connecting, and printed after the reachable line either way: they are read
  // when the hub is down.
  const hubLines =
    verb === "status" && (await hubHost(hub.url))
      ? statusLines({ dir: dumpsDir(env), urlFile: join(env.HOME || homedir(), URL_FILE) })
      : [];
  let db;
  try {
    // --db: staged false, so a refused password never tries this machine's staged hub URL
    // (its machine credentials, unpinned) nor promotes one.
    db = await open(hub.url, {
      ...(given === undefined ? {} : { staged: false }),
      ...(verb === "migrate" ? { env: migrateEnv(env) } : {}),
    });
  } catch (e) {
    if (!(e instanceof HubDown)) throw e;
    if (given !== undefined && hub.url.startsWith("pglite:") && e.message.includes("@electric-sql/pglite")) {
      err(PGLITE_MISSING);
      return 1;
    }
    if (verb === "status") {
      out(`hub: ${shown}\nreachable: no (${maskUrl(e.message)})`);
      for (const l of hubLines) out(l);
    } else err(`db migrate: ${maskUrl(e.message)}`);
    return 1;
  }
  try {
    if (verb === "status") {
      const done = await appliedOf(db);
      const pending = migrationFiles().filter((f: { n: number }) => !done.has(f.n));
      out(`hub: ${shown}`);
      out("reachable: yes");
      for (const l of hubLines) out(l);
      out(`schema: ${await schemaOf(db)}`);
      out(`lowest needed: ${LOWEST_SCHEMA}`);
      out(`pending: ${pending.length}${pending.length ? ` (${pending.map(fileOf).join(", ")})` : ""}`);
      for (const l of await markerLines(main, env)) out(l);
      const said = await readerLine(hub.url, db);
      if (said) out(said);
      return 0;
    }
    let got;
    try {
      got = await migrate(db, { pins, dryRun });
    } catch (e) {
      err(`db migrate: ${e instanceof Error ? e.message : e}`);
      return 1;
    }
    for (const m of got.applied) out(`${dryRun ? "would apply" : "applied"} ${fileOf(m)}`);
    if (got.refused) {
      const r = got.refused;
      err(contractRefusal(fileOf(r), r.contract, r.below));
      return 1;
    }
    if (!got.applied.length) out(`nothing pending: schema ${await schemaOf(db)}`);
    if (!dryRun && (await readerLine(hub.url, db)) === READER_MISSING) out(READER_MISSING);
    return 0;
  } finally {
    await db.end();
  }
}

/** `db state`: facts.list on the hub at ENV's URL, as the view; the exit code. */
async function state(
  env: Record<string, string | undefined>,
  shown: string,
  json: boolean,
  out: (l: string) => void,
  err: (l: string) => void,
): Promise<number> {
  let got: { ready: boolean; rows: any[] };
  try {
    got = hubCall("facts.list", {}, { env: env as NodeJS.ProcessEnv });
  } catch (e) {
    const why = maskUrl(e instanceof Error ? e.message : String(e));
    err(e instanceof HubDown ? `hub: ${shown}\nreachable: no (${why})` : `db state: ${why}`);
    return 1;
  }
  if (!got.ready) {
    err("db state: the hub has no facts table yet: run `risa db migrate`");
    return 1;
  }
  const view = stateView(got.rows, Date.now());
  out(json ? JSON.stringify(view, null, 2) : renderState(view));
  // The tender publishes from this machine's watchdog: one on another release stops (RISA-1436).
  const other = json ? null : otherRelease({ env: env as NodeJS.ProcessEnv });
  if (other) out(otherReleaseLine(other));
  return 0;
}

/**
 * `db keys --replace <machine> --key <public key>`: keys.replace on the hub at ENV's URL; the
 * exit code. prd.sh's `--main <main>` is dropped first.
 */
function replaceKey(
  rest: string[],
  env: Record<string, string | undefined>,
  out: (l: string) => void,
  err: (l: string) => void,
): number {
  const flags = rest.filter((a, i) => a !== "--main" && rest[i - 1] !== "--main");
  const got: Record<string, string> = {};
  for (let i = 0; i < flags.length; i += 2) {
    const [flag, value] = [flags[i], flags[i + 1]];
    if (!["--replace", "--key"].includes(flag) || value === undefined || value.startsWith("-")) {
      err(`db keys: unknown argument ${flag}\n${USAGE}`);
      return 2;
    }
    got[flag] = value;
  }
  if (!got["--replace"] || !got["--key"]) {
    err(`db keys: needs --replace <machine> and --key <public key>\n${USAGE}`);
    return 2;
  }
  const machine = got["--replace"];
  try {
    const { replaced } = hubCall(
      "keys.replace",
      { machine, publicKey: got["--key"] },
      { env: env as NodeJS.ProcessEnv },
    );
    out(
      replaced ? `keys: replaced ${machine}'s public key` : `keys: set ${machine}'s public key (none before)`,
    );
    return 0;
  } catch (e) {
    err(`db keys: ${maskUrl(e instanceof Error ? e.message : String(e))}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await dbMain(process.argv.slice(2));
