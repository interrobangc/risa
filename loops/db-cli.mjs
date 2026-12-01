// `risa db` (fleet-state, RISA-1325): the hub's schema, from this machine.
//
//   node db-cli.mjs migrate [--dry-run] [--main <main>]   applies the release's pending
//       migrations (hub-db.mjs migrate), one line each, or says nothing is pending;
//       --dry-run lists them and applies nothing. A contract migration is refused while
//       a project pins an older release: the pins are the releases the inbox store's
//       digests name (fleet-budget.mjs digestsNow, the last fetched copy), none with no store.
//   node db-cli.mjs status [--main <main>]   the URL (its password masked), reachable or
//       not, the schema, the lowest this release needs and the pending files.
//
// The hub's URL is machine.mjs hubUrlOf's: RISA_HUB_URL, else the machine config's
// `hub.url`. With none, each says so naming both and exits 1; so does a hub that doesn't
// answer, a refused contract or a failed file. A machine config that doesn't load: 2.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { findStoreRepo, storeFor } from "../backlog/inbox-store.mjs";
import { configIn, inboxStore, loadConfig } from "./config.mjs";
import { digestsNow } from "./fleet-budget.mjs";
import { HubDown, LOWEST_SCHEMA, connect, migrate, migrationFiles, redact, schemaOf } from "./hub-db.mjs";
import { HUB_VAR, MachineConfigError, hubUrlOf, loadMachineConfig, machineConfigPath } from "./machine.mjs";

const USAGE = "usage: risa db migrate [--dry-run] | risa db status";

/** A URL for printing: a password in its user part or its query masked. @param {string} url */
export const maskUrl = (url) => redact(url).replace(/([?&]password=)[^&]*/gi, "$1***");

/** A migration's file-like name: 001-schema-migrations. @param {{ n: number, name: string }} m */
const fileOf = (m) => `${String(m.n).padStart(3, "0")}-${m.name}`;

/**
 * The releases projects pin, from digests by project: each digest's `release`, once.
 * @param {Record<string, { release?: string | null }>} digests
 * @returns {string[]}
 */
export const pinsOf = (digests) =>
  [...new Set(Object.values(digests).flatMap((d) => (d.release ? [d.release] : [])))].sort();

/**
 * The pins from the inbox store's last fetched copy: MAIN's config's store, else the
 * machine's; none when there is no store or it can't be read.
 * @param {string | undefined} main @param {Record<string, string | undefined>} env
 */
function storePins(main, env) {
  try {
    const path = main ? configIn(main) : null;
    const own = path ? inboxStore(loadConfig({ path, env }).config) : null;
    const repo = own ? own.repo : findStoreRepo({ env });
    return repo ? pinsOf(digestsNow({ store: storeFor(repo, { env }) })) : [];
  } catch {
    return [];
  }
}

/** The hub's URL, or a NoHub line naming the key and the variable. */
function hubUrl(/** @type {Record<string, string | undefined>} */ env) {
  const machine = env[HUB_VAR] === undefined ? loadMachineConfig({ env }) : null;
  const url = hubUrlOf(machine, env);
  if (url) return { url };
  const where = machineConfigPath(env) ?? "the machine config";
  return { none: `no hub configured: set "hub": { "url": "postgres://…" } in ${where}, or ${HUB_VAR}` };
}

/** The migration numbers the hub records. */
async function appliedOf(/** @type {Awaited<ReturnType<typeof connect>>} */ db) {
  if (!(await schemaOf(db))) return new Set();
  return new Set((await db.query("select n from schema_migrations")).map((r) => Number(r.n)));
}

/**
 * Runs one `db` verb; returns the exit code. OUT and ERR take one line each.
 * @param {string[]} argv
 * @param {{ env?: Record<string, string | undefined>, out?: (l: string) => void,
 *   err?: (l: string) => void }} [io]
 */
export async function dbMain(argv, { env = process.env, out = console.log, err = console.error } = {}) {
  const [verb, ...rest] = argv;
  if (verb !== "migrate" && verb !== "status") {
    err(USAGE);
    return 2;
  }
  /** @type {string | undefined} */
  let main;
  let dryRun = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--main" && i + 1 < rest.length) main = rest[++i];
    else if (rest[i] === "--dry-run" && verb === "migrate") dryRun = true;
    else {
      err(`db ${verb}: unknown argument ${rest[i]}\n${USAGE}`);
      return 2;
    }
  }
  let hub;
  try {
    hub = hubUrl(env);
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
  let db;
  try {
    db = await connect(hub.url);
  } catch (e) {
    if (!(e instanceof HubDown)) throw e;
    if (verb === "status") out(`hub: ${shown}\nreachable: no (${maskUrl(e.message)})`);
    else err(`db migrate: ${maskUrl(e.message)}`);
    return 1;
  }
  try {
    if (verb === "status") {
      const done = await appliedOf(db);
      const pending = migrationFiles().filter((f) => !done.has(f.n));
      out(`hub: ${shown}`);
      out("reachable: yes");
      out(`schema: ${await schemaOf(db)}`);
      out(`lowest needed: ${LOWEST_SCHEMA}`);
      out(`pending: ${pending.length}${pending.length ? ` (${pending.map(fileOf).join(", ")})` : ""}`);
      return 0;
    }
    const pins = storePins(main, env);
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
      err(
        `db migrate: refused ${fileOf(r)} and every later file: its contract needs ${r.contract}, and projects pin ${r.below.join(", ")}`,
      );
      return 1;
    }
    if (!got.applied.length) out(`nothing pending: schema ${await schemaOf(db)}`);
    return 0;
  } finally {
    await db.end();
  }
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isMain()) process.exitCode = await dbMain(process.argv.slice(2));
