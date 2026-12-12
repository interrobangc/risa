// A backlog session's peers (RISA-984): the other projects it can reach. First each
// repo in the machine config other than the one asked from, with its main checkout and
// its backlog command (`tool.backlog`, for the inbox fallback); then the inbox store's
// projects no repo here is (its inbox files' stems and the homes file's names, `inbox`
// itself left out), with no checkout. Each is named by its store name (its inbox
// file's stem, else its config's name: the name `message` takes and homes.json keys),
// with its home machine from the homes file (null: none yet, or no store) and whether
// it is reached through the store (has `inbox`). The store is the asking repo's own
// `inbox` repo, else the machine config's first repo's with one; it is read with no
// fetch (the last fetched copy), so rendering a prompt never waits on the network.
// None without a machine config. A repo whose config won't load is left out with one
// warning line; so is every peer when the machine config itself doesn't load
// (`machine.mjs check` names its problems); an unreadable homes file leaves every home
// null, with one warning.
//
//   node peers.mjs --main <m>   one `<name>\t<main>\t<backlog>\t<home>\t<store>` line per
//                               peer, an empty field as `-` (bash's read merges runs of
//                               tabs), <store> `store` or `-`; warnings on stderr; exit 0
//                               (2 on a usage error)
//
// The backlog prompt (prompts/backlog.sh) renders its peer rule from these lines.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { StoreError, storeFor, storeProjects } from "../../backlog/inbox-store.mjs";
import {
  CONFIG_NAME,
  ConfigError,
  configIn,
  inboxStore,
  loadConfig,
  storeNameOf,
} from "../config/config.mjs";
import { HOMES_FILE, INBOX_HOME, homesOf } from "./home.mjs";
import { MachineConfigError, loadMachineConfig, repoEntry } from "../config/machine.mjs";

/**
 * @typedef {{ name: string, main: string | null, backlog: string | null,
 *   home: string | null, store: boolean }} Peer
 */

const stem = (/** @type {string} */ file) => file.replace(/\.md$/, "");

/**
 * The config of the repo at DIR, in either form (configIn); with neither, risa.json's
 * path, so the load's error says there is none (RISA-1106).
 * @param {string} dir
 * @param {Record<string, string | undefined>} env
 */
const configOf = (dir, env) => loadConfig({ path: configIn(dir) ?? join(dir, CONFIG_NAME), env }).config;

/** A config's store name: its inbox file's stem, else its name (config.mjs storeNameOf). */
export { storeNameOf };

/**
 * The machine config's repos other than MAIN's, each with its config's facts (peersOf's
 * first part, no store read), and MAIN's own config (null: it doesn't load); null with no
 * machine config, or one that doesn't load (one warning line).
 * @param {string} main @param {Record<string, string | undefined>} env @param {(line: string) => void} warn
 * @returns {{ here: { name: string, configName: string, main: string, backlog: string, store: boolean }[],
 *   ownConfig: Record<string, any> | null } | null}
 */
function machinePeers(main, env, warn) {
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    warn(`peers: the machine config doesn't load, so no peers (${e.problems.join("; ")})`);
    return null;
  }
  if (!machine) return null;
  const own = repoEntry(machine, main);
  /** @type {Record<string, any> | null} */
  let ownConfig = null;
  try {
    ownConfig = configOf(own?.path ?? main, env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
  }
  /** @type {{ name: string, configName: string, main: string, backlog: string, store: boolean }[]} */
  const here = [];
  for (const repo of machine.repos) {
    if (repo === own) continue;
    try {
      const config = configOf(repo.path, env);
      here.push({
        name: storeNameOf(config),
        configName: config.name,
        main: repo.path,
        backlog: config.tool.backlog,
        store: !!inboxStore(config),
      });
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      warn(`peers: ${repo.path} left out: its project config doesn't load (${e.problems.join("; ")})`);
    }
  }
  return { here, ownConfig };
}

/**
 * The machine config's peers alone (peersOf's with a checkout here, without their homes, with
 * their config's name: a send by it reaches the peer, RISA-2429):
 * no store read, so a send's facts (message.mjs gather) take them in no git call (RISA-2598).
 * @param {string} main @param {Record<string, string | undefined>} [env]
 * @param {(line: string) => void} [warn]
 */
export const repoPeers = (main, env = process.env, warn = (line) => void process.stderr.write(`${line}\n`)) =>
  machinePeers(main, env, warn)?.here ?? [];

/**
 * The peers of the repo whose main checkout is MAIN: the machine config's, in its
 * order, then the store's others, sorted.
 * @param {string} main
 * @param {Record<string, string | undefined>} [env] where the machine config is
 *   (RISA_MACHINE_CONFIG) and the store's clones (RISA_INBOX_STORE)
 * @param {(line: string) => void} [warn] gets one line per repo left out
 * @returns {Peer[]}
 */
export function peersOf(main, env = process.env, warn = (line) => void process.stderr.write(`${line}\n`)) {
  const repos = machinePeers(main, env, warn);
  if (!repos) return [];
  const { here, ownConfig } = repos;
  const repo = (ownConfig && inboxStore(ownConfig)?.repo) ?? storeProjects({ env })[0]?.repo ?? null;
  const store = repo ? storeFor(repo, { env }) : null;
  /** @type {Record<string, { machine: string }> | null} */
  let homes = {};
  try {
    if (store) homes = homesOf(store.read(HOMES_FILE, { fetch: false }));
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    warn(`peers: the inbox store's ${HOMES_FILE} can't be read, so no homes (${e.message})`);
    homes = null;
  }
  const homeOf = (/** @type {string} */ name) => homes?.[name]?.machine ?? null;
  /** @type {Peer[]} */
  const peers = here.map((p) => ({
    name: p.name,
    main: p.main,
    backlog: p.backlog,
    store: p.store,
    home: homeOf(p.name),
  }));
  if (!store) return peers;
  const taken = new Set([
    ...here.map((p) => p.name),
    ...(ownConfig ? [storeNameOf(ownConfig)] : []),
    INBOX_HOME,
  ]);
  const names = new Set([...store.files({ fetch: false }).map(stem), ...Object.keys(homes ?? {})]);
  for (const name of [...names].sort())
    if (!taken.has(name)) peers.push({ name, main: null, backlog: null, home: homeOf(name), store: true });
  return peers;
}

/** A peer's CLI line: fixed columns, an empty field as `-`. @param {Peer} p */
export const peerLine = (p) =>
  [p.name, p.main, p.backlog, p.home, p.store ? "store" : null].map((f) => f || "-").join("\t");

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isMain()) {
  const args = process.argv.slice(2);
  const main = args[0] === "--main" && args.length === 2 ? args[1] : undefined;
  if (!main) {
    console.error("usage: peers.mjs --main <main>");
    process.exit(2);
  }
  for (const p of peersOf(main)) console.log(peerLine(p));
}
