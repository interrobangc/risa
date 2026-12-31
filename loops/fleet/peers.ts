// A backlog session's peers (RISA-984): the other projects it can reach. First each
// repo in the machine config other than the one asked from, with its main checkout and
// its backlog command (`tool.backlog`, for the inbox fallback); then the inbox store's
// projects no repo here is (its inbox files' stems and the leases' names, `inbox`
// itself left out), with no checkout. Each is named by its store name (its inbox
// file's stem, else its config's name: the name `message` takes and a lease's),
// with the machine that leads it (lead.ts leadsNow; null: nobody yet, no store, or no
// lease in use) and whether it is reached through the store (has `inbox`). The store is
// the asking repo's own `inbox` repo, else the machine config's first repo's with one; it
// is read with no fetch (the last fetched copy), and the leases in one hub call.
// None without a machine config. A repo whose config won't load is left out with one
// warning line; so is every peer when the machine config itself doesn't load
// (`machine.ts check` names its problems); leases that can't be read leave every lead
// null, with one warning.
//
//   node peers.ts --main <m>   one `<name>\t<main>\t<backlog>\t<lead>\t<store>` line per
//                               peer, an empty field as `-` (bash's read merges runs of
//                               tabs), <store> `store` or `-`; warnings on stderr; exit 0
//                               (2 on a usage error)
//
// The backlog prompt renders its peer rule from peersOf.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { StoreError } from "../store/private-store-read.ts";
import { storeFor, storeProjects } from "../store/private-store-write.ts";
import { CONFIG_NAME, ConfigError, configIn, inboxStore, loadConfig, storeNameOf } from "../config/config.ts";
import { leadsNow } from "./lead.ts";
import { INBOX_LEAD } from "./lead-rules.ts";
import { MachineConfigError, loadMachineConfig, repoEntry } from "../config/machine.ts";

export type Peer = {
  name: string;
  main: string | null;
  backlog: string | null;
  /** The machine that leads it; null: nobody yet, or no lease in use. */
  lead: string | null;
  store: boolean;
};

type Env = Record<string, string | undefined>;
type HerePeer = { name: string; configName: string; main: string; backlog: string; store: boolean };

const stem = (file: string) => file.replace(/\.md$/, "");

/**
 * The config of the repo at DIR, in either form (configIn); with neither, risa.json's
 * path, so the load's error says there is none (RISA-1106).
 */
const configOf = (dir: string, env: Env) =>
  loadConfig({ path: configIn(dir) ?? join(dir, CONFIG_NAME), env, peer: true }).config;

/**
 * The machine config's repos other than MAIN's, each with its config's facts (peersOf's
 * first part, no store read), and MAIN's own config (null: it doesn't load); null with no
 * machine config, or one that doesn't load (one warning line).
 */
function machinePeers(
  main: string,
  env: Env,
  warn: (line: string) => void,
): { here: HerePeer[]; ownConfig: Record<string, any> | null } | null {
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
  let ownConfig: Record<string, any> | null = null;
  try {
    ownConfig = configOf(own?.path ?? main, env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
  }
  const here: HerePeer[] = [];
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
 * The machine config's peers alone (peersOf's with a checkout here, without their leads, with
 * their config's name: a send by it reaches the peer, RISA-2429):
 * no store read, so a send's facts (commands/message-facts.ts) take them in no git call (RISA-2598).
 */
export const repoPeers = (
  main: string,
  env: Env = process.env,
  warn: (line: string) => void = (line) => void process.stderr.write(`${line}\n`),
) => machinePeers(main, env, warn)?.here ?? [];

/**
 * The peers of the repo whose main checkout is MAIN: the machine config's, in its
 * order, then the store's others, sorted.
 * ENV: where the machine config is (RISA_MACHINE_CONFIG) and the store's clones
 * (RISA_INBOX_STORE); WARN gets one line per repo left out.
 */
export function peersOf(
  main: string,
  env: Env = process.env,
  warn: (line: string) => void = (line) => void process.stderr.write(`${line}\n`),
): Peer[] {
  const repos = machinePeers(main, env, warn);
  if (!repos) return [];
  const { here, ownConfig } = repos;
  const repo = (ownConfig && inboxStore(ownConfig)?.repo) ?? storeProjects({ env })[0]?.repo ?? null;
  const store = repo ? storeFor(repo, { env }) : null;
  let leads: Record<string, { machine: string }> | null = {};
  try {
    if (store) leads = leadsNow({ store, env, log: () => {} });
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    warn(`peers: the leases can't be read, so no leads (${e.message})`);
    leads = null;
  }
  const leadOf = (name: string) => leads?.[name]?.machine ?? null;
  const peers: Peer[] = here.map((p) => ({
    name: p.name,
    main: p.main,
    backlog: p.backlog,
    store: p.store,
    lead: leadOf(p.name),
  }));
  if (!store) return peers;
  const taken = new Set([
    ...here.map((p) => p.name),
    ...(ownConfig ? [storeNameOf(ownConfig)] : []),
    INBOX_LEAD,
  ]);
  const names = new Set([...store.files({ fetch: false }).map(stem), ...Object.keys(leads ?? {})]);
  for (const name of [...names].sort())
    if (!taken.has(name)) peers.push({ name, main: null, backlog: null, lead: leadOf(name), store: true });
  return peers;
}

/** A peer's CLI line: fixed columns, an empty field as `-`. */
export const peerLine = (p: Peer) =>
  [p.name, p.main, p.backlog, p.lead, p.store ? "store" : null].map((f) => f || "-").join("\t");

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path, or one that is gone: not run as the script
    return false;
  }
};

if (isMain()) {
  const args = process.argv.slice(2);
  const main = args[0] === "--main" && args.length === 2 ? args[1] : undefined;
  if (!main) {
    console.error("usage: peers.ts --main <main>");
    process.exit(2);
  }
  for (const p of peersOf(main)) console.log(peerLine(p));
}
