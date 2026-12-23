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
// (`machine.ts check` names its problems); an unreadable homes file leaves every home
// null, with one warning.
//
//   node peers.ts --main <m>   one `<name>\t<main>\t<backlog>\t<home>\t<store>` line per
//                               peer, an empty field as `-` (bash's read merges runs of
//                               tabs), <store> `store` or `-`; warnings on stderr; exit 0
//                               (2 on a usage error)
//
// The backlog prompt (sessions/standing-prompt.ts) renders its peer rule from peersOf.
//
// fleetOf (fleet.ts re-exports it, and documents it) is here too, so backlog unblock
// reads the fleet without loading fleet.ts, whose brief reaches a .ts module a project's
// node_modules copy can't load (RISA-3573).
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { StoreError } from "../store/private-store-read.ts";
import { findStoreRepo, storeFor, storeProjects } from "../store/private-store-write.ts";
import { CONFIG_NAME, ConfigError, configIn, inboxStore, loadConfig, storeNameOf } from "../config/config.ts";
import { HOMES_FILE, INBOX_HOME, homesOf } from "./home.ts";
import { MachineConfigError, loadMachineConfig, repoEntry } from "../config/machine.ts";
import { FleetError as AnswerError, onHubAnswers, parseAnswers } from "./fleet-asks.ts";
import type { Answers } from "./fleet-asks.ts";
import { BUDGET_FILE, parseBudgets } from "./fleet-budget.ts";
import type { Budgets } from "./fleet-budget.ts";
import { DigestError, STATUS_SUFFIX, digestsFromRows, parseDigest } from "./fleet-digest.ts";
import type { Digest } from "./fleet-digest.ts";
import { LEDGER_FILE, FleetError as RecordError, parseLedger } from "./fleet-records.ts";
import type { Ledger } from "./fleet-records.ts";
import type { Ranks } from "../../backlog/door.ts";
import { HubDown, HubOld } from "../store/hub-db.ts";
import { listRecords } from "../store/hub-records.ts";
import { liveBackend } from "../store/live-backend.ts";

export type Peer = {
  name: string;
  main: string | null;
  backlog: string | null;
  home: string | null;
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
  loadConfig({ path: configIn(dir) ?? join(dir, CONFIG_NAME), env }).config;

/** A config's store name: its inbox file's stem, else its name (config.ts storeNameOf). */
export { storeNameOf };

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
 * The machine config's peers alone (peersOf's with a checkout here, without their homes, with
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
  let homes: Record<string, { machine: string }> | null = {};
  try {
    if (store) homes = homesOf(store.read(HOMES_FILE, { fetch: false }));
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    warn(`peers: the inbox store's ${HOMES_FILE} can't be read, so no homes (${e.message})`);
    homes = null;
  }
  const homeOf = (name: string) => homes?.[name]?.machine ?? null;
  const peers: Peer[] = here.map((p) => ({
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

/** A peer's CLI line: fixed columns, an empty field as `-`. */
export const peerLine = (p: Peer) =>
  [p.name, p.main, p.backlog, p.home, p.store ? "store" : null].map((f) => f || "-").join("\t");

// ---- the fleet (fleetOf: see the header) -------------------------------------

/** A refusal the fleet command prints as one line, exit 1. */
export class FleetError extends Error {}

/** The records' files, read into the fleet when the store has them (read when called: an import cycle). */
const recordFiles = (ranks: string) => [ranks, LEDGER_FILE, BUDGET_FILE];
const require = createRequire(import.meta.url);
/** The backlog's door, loaded on a call: a prompt or a hook asks for peers where no backlog/ is beside loops/. */
const backlogDoor = (): typeof import("../../backlog/door.ts") => require("../../backlog/door.ts");
/** An answers file's suffix: `<project>.answers.json` (fleet-asks.ts). */
export const ANSWERS_SUFFIX = ".answers.json";

/** The checkout's config, in either form; with neither, the tool's own (RISA_CONFIG). */
export const configAt = (main: string, env: Env) => {
  const path = configIn(main);
  return loadConfig(path ? { path, env } : { env }).config;
};

/** The store's repo for CONFIG: its own `inbox`, else the machine's, else null. */
export function storeRepoFor(config: Record<string, any> | null, env: any) {
  const own = config && inboxStore(config);
  if (own) return own.repo;
  try {
    return findStoreRepo({ env });
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    return storeProjects({ env })[0]?.repo ?? null;
  }
}

/** The machine config's repos with no inbox store, by their store names. */
function outsideOf(env: Env, problems: string[]) {
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    problems.push(`the machine config doesn't load (${e.problems.join("; ")})`);
    return [];
  }
  const out: string[] = [];
  for (const repo of machine?.repos ?? []) {
    try {
      const config = loadConfig({ path: configIn(repo.path) ?? join(repo.path, CONFIG_NAME), env }).config;
      if (!inboxStore(config)) out.push(storeNameOf(config));
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
    }
  }
  return [...new Set(out)].sort();
}

/** Whether E says the hub can't serve: HubDown or HubOld. */
export const unserved = (e: unknown) =>
  e instanceof HubDown || e instanceof HubOld || ["HubDown", "HubOld"].includes((e as any)?.name);

/**
 * The hub's lines (live-backend.ts viaHub's, on a change of its state), kept rather than
 * printed: the one line a command fails with carries the last one's why.
 */
const hubLines: string[] = [];
export const hubLog = (line: string) => void hubLines.push(line);

/** Why the hub can't serve: its last line's text, else E's message. */
export const hubWhy = (e: unknown) => {
  const last = hubLines.at(-1);
  const why = last?.match(/^fleet: the hub can't serve the \w+ \((.*)\): [^()]*$/)?.[1];
  return why ?? (e instanceof Error ? e.message : String(e));
};

/** The one line for a hub that can't serve the digests. */
const digestsDown = (e: unknown) =>
  new FleetError(`the hub is down, and the digests are read from it (${hubWhy(e)})`);

/** The one line for a hub that can't serve the answers. */
const answersDown = (e: unknown) =>
  new FleetError(`the hub is down, and the answers are read from it (${hubWhy(e)})`);

/**
 * Every project's answers from the hub when the store's marker lists `answers`, else null
 * (the store's files are read). A hub that can't serve them: the FleetError answersDown gives.
 */
function hubAnswers(store: ReturnType<typeof storeFor>, env: Env): Record<string, Answers> | null {
  if (liveBackend(store, "answers") !== "hub") return null;
  try {
    return onHubAnswers("answers.list", {}, { env: env as NodeJS.ProcessEnv, log: hubLog });
  } catch (e) {
    if (unserved(e)) throw answersDown(e);
    throw e;
  }
}

/**
 * The digests' hub rows when the store's marker lists `digests`, else null (the store's
 * files are read). A hub that can't serve them: the FleetError digestsDown gives.
 */
export function hubDigests(store: ReturnType<typeof storeFor>, env: Env) {
  try {
    const listed = listRecords({
      store,
      markerKind: "digests",
      kind: "digest",
      env: env as NodeJS.ProcessEnv,
      log: hubLog,
    });
    return "backend" in listed ? null : digestsFromRows(listed.rows);
  } catch (e) {
    if (unserved(e)) throw digestsDown(e);
    throw e;
  }
}

export type { Digest };
export type Fleet = {
  store: string | null;
  projects: Record<string, Digest>;
  problems: string[];
  outside: string[];
  answers?: Record<string, Answers>;
  ranks?: Ranks;
  ledger?: Ledger;
  budgets?: Budgets;
};

/**
 * The fleet: the store's digests by project, a line per file that doesn't read, and the
 * machine config's repos with no inbox store. `store` null: there is none. With `digests`
 * on the hub, the digests are its rows (a bad one a line under its file's name), and a hub
 * that can't serve them throws a FleetError of one line.
 */
export function fleetOf({
  main,
  env = process.env,
  fetch = true,
}: {
  main: string;
  env?: Env;
  fetch?: boolean;
}): Fleet {
  let config: Record<string, any> | null = null;
  try {
    config = configAt(main, env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
  }
  const problems: string[] = [];
  const outside = outsideOf(env, problems);
  const repo = storeRepoFor(config, env);
  const projects: Record<string, Digest> = {};
  const answers: Record<string, Answers> = {};
  if (!repo) return { store: null, projects, problems, outside, answers };
  const store = storeFor(repo, { env });
  const names = store.names({ fetch });
  const answersOnHub = hubAnswers(store, env);
  if (answersOnHub) Object.assign(answers, answersOnHub);
  for (const file of answersOnHub ? [] : names.filter((n) => n.endsWith(ANSWERS_SUFFIX))) {
    try {
      answers[file.slice(0, -ANSWERS_SUFFIX.length)] = parseAnswers(store.read(file, { fetch: false }), file);
    } catch (e) {
      if (!(e instanceof AnswerError)) throw e;
      problems.push(e.message);
    }
  }
  const onHub = hubDigests(store, env);
  if (onHub) {
    Object.assign(projects, onHub.digests);
    problems.push(...onHub.problems);
  }
  for (const file of onHub ? [] : names.filter((n) => n.endsWith(STATUS_SUFFIX))) {
    const text = store.read(file, { fetch: false });
    if (text === null) continue;
    try {
      projects[file.slice(0, -STATUS_SUFFIX.length)] = parseDigest(text, file);
    } catch (e) {
      if (!(e instanceof DigestError)) throw e;
      problems.push(e.message);
    }
  }
  const records: Pick<Fleet, "ranks" | "ledger" | "budgets"> = {};
  const { BacklogError, RANKS_FILE, parseRanks } = backlogDoor();
  for (const file of recordFiles(RANKS_FILE).filter((n) => names.includes(n))) {
    try {
      const text = store.read(file, { fetch: false });
      if (file === RANKS_FILE) records.ranks = parseRanks(text, file);
      else if (file === BUDGET_FILE) records.budgets = parseBudgets(text, file);
      else records.ledger = parseLedger(text, file);
    } catch (e) {
      if (!(e instanceof RecordError || e instanceof BacklogError)) throw e;
      problems.push(e.message);
    }
  }
  return { store: repo, projects, problems, outside, answers, ...records };
}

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
    console.error("usage: peers.ts --main <main>");
    process.exit(2);
  }
  for (const p of peersOf(main)) console.log(peerLine(p));
}
