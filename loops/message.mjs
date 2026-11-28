#!/usr/bin/env node
// message | messages: sending a message to another project's backlog, and this
// project's mailbox (the shape and both stores' codecs are messages.mjs's).
//
//   message <project> "<text>" [--session <s>]   send one; prints where it went
//   messages [--json]                             the undone messages, oldest first
//   messages --done <id>                          mark one done
//   messages --wait                               block until an undelivered one is here,
//                                                 print them, mark them delivered, exit 0
//
// prd.sh passes --main (the main checkout). The route is routeFor's, a pure decision
// over the facts the send gathers: this machine's name, the homes file (fetched), the
// machine config's peers (each by its store name: its inbox file's stem, else its
// config's name) and the store's project names. A local send writes the peer's main
// checkout's mailbox, never RISA_MESSAGES_DIR (which names this project's own only);
// a store send appends to `<project>.messages.json` through the store module. --wait
// polls every second (RISA_MESSAGES_POLL_MS overrides).
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { StoreError, findStoreRepo, storeFor, storeProjects } from "../backlog/inbox-store.mjs";
import { age } from "./asks.mjs";
import { ConfigError, inboxStore, loadConfig, toolCmd } from "./config.mjs";
import { HOMES_FILE, INBOX_HOME, homesOf, machineName } from "./home.mjs";
import { MachineConfigError } from "./machine.mjs";
import {
  MessageError,
  appendQueue,
  createMessage,
  listMessages,
  mailboxDir,
  markDelivered,
  markDone,
  newStoreId,
  ownMailbox,
  storeFileFor,
} from "./messages.mjs";
import { peersOf } from "./peers.mjs";

/** The store's poll for --wait, in ms. */
export const POLL_MS = 1000;

/**
 * @typedef {{ name: string, main: string, inbox: boolean }} RoutePeer a machine config
 *   peer by its store name, with whether its config has `inbox`
 * @typedef {{ kind: "local", main: string } | { kind: "store", home: string | null }
 *   | { kind: "refused", why: string }} Route
 */

/**
 * Where a message to PROJECT goes. A home here (or a peer here with no `inbox`): that
 * peer's own mailbox; a home here with no checkout of it in the machine config goes
 * through the store, so the home's dispatcher picks it up once the checkout is
 * configured. Otherwise the store, when it knows the project (an inbox file or a
 * homes entry); else refused. `storeProjects` null: there is no store.
 * @param {string} project the target's store name
 * @param {{ self: string, machine: string, homes: Record<string, { machine: string }>,
 *   peers: RoutePeer[], storeProjects: string[] | null }} facts
 * @returns {Route}
 */
export function routeFor(project, { self, machine, homes, peers, storeProjects }) {
  if (project === self) return { kind: "refused", why: `${project} is this project` };
  const peer = peers.find((p) => p.name === project) ?? null;
  const home = project === INBOX_HOME ? null : (homes[project]?.machine ?? null);
  if (peer && (home === machine || !peer.inbox)) return { kind: "local", main: peer.main };
  const known = !!home || (storeProjects ?? []).includes(project) || !!peer?.inbox;
  if (known && storeProjects !== null) return { kind: "store", home };
  if (known || peer)
    return {
      kind: "refused",
      why: `${project} is reached through the inbox store, and there is none: a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    };
  const names = [...new Set([...peers.map((p) => p.name), ...(storeProjects ?? [])])].filter(
    (n) => n !== self,
  );
  return {
    kind: "refused",
    why:
      `no project ${project} on this machine or in the inbox store` +
      (names.length ? ` (known: ${names.sort().join(", ")})` : "") +
      (storeProjects === null
        ? `; there is no inbox store: a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`
        : ""),
  };
}

// ---- gathering ---------------------------------------------------------------

const real = (/** @type {string} */ p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
const stem = (/** @type {string} */ file) => file.replace(/\.md$/, "");

/** A config's store name: its inbox file's stem, else its name. @param {Record<string, any>} config */
export const storeNameOf = (config) => {
  const s = inboxStore(config);
  return s ? stem(s.file) : config.name;
};

/**
 * The store this project uses: its own config's `inbox` repo, else the machine's
 * (findStoreRepo's; two differing: the machine config's first), else null.
 */
function storeRepoFor(config, env) {
  const own = inboxStore(config);
  if (own) return own.repo;
  try {
    return findStoreRepo({ env });
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    return storeProjects({ env })[0]?.repo ?? null;
  }
}

/** The facts a send routes on, and the store (null: none). */
function gather(main, env) {
  const { config } = loadConfig({ env });
  const self = storeNameOf(config);
  const machine = machineName(env);
  const repo = storeRepoFor(config, env);
  const store = repo ? storeFor(repo, { env }) : null;
  const homes = store ? homesOf(store.read(HOMES_FILE)) : {};
  const names = store ? store.files({ fetch: false }).map(stem) : null;
  const inboxed = storeProjects({ env });
  const peers = peersOf(main, env).map((p) => {
    const sp = inboxed.find((s) => real(s.main) === real(p.main));
    return { name: sp ? stem(sp.file) : p.name, main: p.main, inbox: !!sp };
  });
  const storeNames = names && [...new Set([...names, ...Object.keys(homes).filter((n) => n !== INBOX_HOME)])];
  return { self, machine, homes, peers, storeProjects: storeNames, store };
}

/**
 * Sends TEXT to PROJECT; returns the one line saying where it went. Throws a
 * MessageError when refused.
 * @param {{ main: string, project: string, text: string, session?: string | null,
 *   env?: Record<string, string | undefined> }} args
 */
export function send({ main, project, text, session = null, env = process.env }) {
  const facts = gather(main, env);
  const route = routeFor(project, facts);
  if (route.kind === "refused") throw new MessageError(`not sent: ${route.why}`);
  const from = { project: facts.self, machine: facts.machine, session };
  if (route.kind === "local") {
    const m = createMessage(mailboxDir(route.main), { from, to: project, text });
    return `sent ${m.id} to ${project} (this machine)`;
  }
  const file = storeFileFor(project);
  const message = {
    id: newStoreId(facts.machine),
    from,
    to: project,
    text,
    sentAt: new Date().toISOString(),
  };
  /** @type {NonNullable<typeof facts.store>} */ (facts.store).write(
    file,
    (t) => appendQueue(t, message, file),
    `message: ${facts.self} to ${project}`,
  );
  return `sent to ${project} through the inbox store (home: ${route.home ?? "no home yet"})`;
}

/** The listing's lines. @param {object[]} list @param {number} [now] */
export function formatMessages(list, now = Date.now()) {
  if (!list.length) return "no messages";
  return list
    .map((m) => `${m.id}  ${m.from.project}@${m.from.machine}  ${age(m.sentAt, now)} ago  ${m.text}`)
    .join("\n");
}

// ---- CLI ---------------------------------------------------------------------

const fail = (/** @type {string} */ msg, code = 1) => {
  console.error(`${toolCmd.prd}: ${msg}`);
  process.exit(code);
};

function parse(argv, valued, flags = []) {
  /** @type {Record<string, string | boolean>} */
  const opts = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = a.startsWith("--") ? a.slice(2) : null;
    if (name && valued.includes(name)) {
      const v = argv[++i];
      if (v == null) fail(`--${name} needs a value`);
      opts[name] = v;
    } else if (name && flags.includes(name)) opts[name] = true;
    else if (name) fail(`unknown option ${a}`);
    else rest.push(a);
  }
  return { opts, rest };
}

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

async function messages(argv, main) {
  const { opts, rest } = parse(argv, ["done", "main"], ["json", "wait"]);
  if (rest.length) fail(`messages: unexpected ${rest.join(" ")}`);
  const dir = ownMailbox(main);
  if (opts.done != null) {
    const m = markDone(dir, String(opts.done));
    console.log(`${m.id} done`);
    return;
  }
  if (opts.wait) {
    const poll = Number(process.env.RISA_MESSAGES_POLL_MS) || POLL_MS;
    for (;;) {
      const waiting = listMessages(dir).filter((m) => !m.deliveredAt);
      if (waiting.length) {
        console.log(formatMessages(waiting));
        markDelivered(
          dir,
          waiting.map((m) => m.id),
        );
        return;
      }
      await sleep(poll);
    }
  }
  const list = listMessages(dir);
  console.log(opts.json ? JSON.stringify(list, null, 2) : formatMessages(list));
}

function message(argv, main) {
  const { opts, rest } = parse(argv, ["session", "main"]);
  if (rest.length !== 2) fail(`usage: ${toolCmd.prd} message <project> "<text>" (quote the text)`);
  const [project, text] = rest;
  const session = String(opts.session || process.env.RISA_SESSION || "") || null;
  console.log(send({ main, project, text, session }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [cmd, ...argv] = process.argv.slice(2);
  const i = argv.indexOf("--main");
  const main = i >= 0 ? argv[i + 1] : undefined;
  try {
    if (!main) fail(`message.mjs: --main <main checkout> is required (run this through ${toolCmd.prd})`);
    else if (cmd === "message") message(argv, main);
    else if (cmd === "messages") await messages(argv, main);
    else fail(`message.mjs: unknown command ${cmd ?? ""} (message, messages)`);
  } catch (e) {
    if (
      e instanceof MessageError ||
      e instanceof StoreError ||
      e instanceof MachineConfigError ||
      e instanceof ConfigError
    )
      fail(/** @type {Error} */ (e).message.replace(/\n/g, "; "));
    throw e;
  }
}
