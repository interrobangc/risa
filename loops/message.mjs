#!/usr/bin/env node
// message | messages: sending a message to a project's backlog (another's, or this
// project's own: RISA-1139, so its inbox session reaches its backlog session), and
// this project's mailbox (the shape and both stores' codecs are messages.mjs's).
//
//   message <project> "<text>" [--session <s>]   send one; prints where it went
//   message --console                             file one signed console message, the
//                                                 JSON object { id, to, text, sentAt, sig }
//                                                 on stdin, in this project's own mailbox
//   messages [--json]                             the undone messages, oldest first
//   messages --done <id>                          mark one done
//   messages --wait                               block until an undelivered one is here,
//                                                 print them, mark them delivered, exit 0
//
// prd.sh passes --main (the main checkout). The route is routeFor's, a pure decision
// over the facts the send gathers: this machine's name, the homes file (fetched), the
// machine config's peers (peers.mjs's with a checkout here, each by its store name, with
// whether its main checkout has a backlog session record), this checkout's own (its
// main, whether it has a backlog session record) and the store's project names. A
// local send writes the peer's main checkout's mailbox, never RISA_MESSAGES_DIR (which
// names this project's own only, and so is where a local send to itself goes: the
// mailbox its backlog session's hook and `messages --wait` read, never an inbox
// session's);
// a store send appends to `<project>.messages.json` through the store module, or with
// `messages` on the hub (live-backend.mjs) goes into the outbox and is drained to the hub
// (outbox.mjs; queued, exit 0, while the hub can't serve). --wait
// watches the mailbox folder and reads it on each change and every 15 s; where the
// watch throws or errors, every second (RISA_MESSAGES_POLL_MS overrides either).
// While a coordinator is live (coordinator.mjs coordinatorLiveIn) it is the mailbox's
// one reader: `messages --wait` run as the main backlog session (RISA_SESSION_NAME
// `backlog`, its record of kind `backlog`, in RISA_SESSIONS_DIR, else the main
// checkout's .loops/.sessions) prints YIELD_LINE and exits 0, marking nothing delivered,
// at its start and again before it takes each batch (agent-roles).
import { mkdirSync, readFileSync, watch } from "node:fs";
import { join } from "node:path";
import { isMain } from "./is-main.mjs";
import { StoreError, findStoreRepo, storeFor, storeProjects } from "../backlog/inbox-store.mjs";
import { age } from "./asks.mjs";
import { ConfigError, inboxStore, loadConfig, toolCmd } from "./config.mjs";
import { HOMES_FILE, INBOX_HOME, homesOf, machineName } from "./home.mjs";
import { liveBackend } from "./live-backend.mjs";
import { MachineConfigError } from "./machine.mjs";
import {
  MAX_TEXT,
  MessageError,
  appendQueue,
  createMessage,
  listMessages,
  mailboxDir,
  markDelivered,
  markDone,
  newStoreId,
  ownMailbox,
  readConsoleKey,
  renderQueue,
  speakerOf,
  storeFileFor,
} from "./messages.mjs";
import { drain, entries, outboxDir, put } from "./outbox.mjs";
import { peersOf, storeNameOf } from "./peers.mjs";
import { readRecord, readRecords } from "./sessions.mjs";
import { coordinatorLiveIn } from "./coordinator.mjs";

/** --wait's poll, in ms, when the mailbox folder can't be watched. */
export const POLL_MS = 1000;
/** --wait's fallback read, in ms, while the mailbox folder is watched. */
export const WATCH_POLL_MS = 15_000;

/**
 * @typedef {{ name: string, main: string, inbox: boolean, backlog: boolean }} RoutePeer a
 *   machine config peer by its store name, with whether its config has `inbox` and
 *   whether its main checkout has a backlog session record (live or ended)
 * @typedef {{ main: string, backlog: boolean }} RouteOwn this checkout: its main, and
 *   whether that has a backlog session record (live or ended)
 * @typedef {{ kind: "local", main: string } | { kind: "store", home: string | null }
 *   | { kind: "refused", why: string }} Route
 */

/**
 * Where a message to PROJECT goes. Local (that peer's own mailbox) only when the
 * peer's backlog runs on this machine: its home is here, or, with no homes entry and
 * no `inbox`, its main checkout has a backlog session record (RISA-1126: a checkout
 * here whose backlog runs elsewhere never reads its mailbox). A home here with no
 * checkout of it in the machine config goes through the store, so the home's
 * dispatcher picks it up once the checkout is configured; so does a peer whose home
 * is elsewhere, though it has a checkout here. Otherwise the store, when it knows the
 * project (an inbox file, a homes entry, or a peer here); else refused, saying why.
 * `storeProjects` null: there is no store. PROJECT this one's own (RISA-1139): local
 * (its own main) when its backlog runs here (its home is here, or with no homes entry
 * its main has a backlog session record), else the store, else refused.
 * @param {string} project the target's store name
 * @param {{ self: string, machine: string, homes: Record<string, { machine: string }>,
 *   peers: RoutePeer[], own: RouteOwn, storeProjects: string[] | null }} facts
 * @returns {Route}
 */
export function routeFor(project, { self, machine, homes, peers, own, storeProjects }) {
  if (project === self) return ownRoute(project, { machine, homes, own, storeProjects });
  const peer = peers.find((p) => p.name === project) ?? null;
  const home = project === INBOX_HOME ? null : (homes[project]?.machine ?? null);
  const backlogHere = home === machine || (!home && !!peer && !peer.inbox && peer.backlog);
  if (peer && backlogHere) return { kind: "local", main: peer.main };
  const known = !!home || (storeProjects ?? []).includes(project) || !!peer;
  if (known && storeProjects !== null) return { kind: "store", home };
  if (peer && !peer.inbox)
    return {
      kind: "refused",
      why: `${project}'s backlog doesn't run on this machine and there is no inbox store: a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    };
  if (known)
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

/**
 * A send to this project's own backlog: routeFor's own case.
 * @param {string} project
 * @param {{ machine: string, homes: Record<string, { machine: string }>, own: RouteOwn,
 *   storeProjects: string[] | null }} facts
 * @returns {Route}
 */
function ownRoute(project, { machine, homes, own, storeProjects }) {
  const home = homes[project]?.machine ?? null;
  if (home === machine || (!home && own.backlog)) return { kind: "local", main: own.main };
  if (storeProjects !== null) return { kind: "store", home };
  return {
    kind: "refused",
    why: `${project}'s backlog ${home ? `runs on ${home}` : "has no session on this machine"} and there is no inbox store: a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
  };
}

// ---- gathering ---------------------------------------------------------------

const stem = (/** @type {string} */ file) => file.replace(/\.md$/, "");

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

/** Whether MAIN's records' folder has a backlog session record, live or ended. */
const hasBacklog = (/** @type {string} */ main) =>
  readRecords(join(main, ".loops", ".sessions")).some(({ record }) => record?.kind === "backlog");

/** The facts a send routes on, and the store (null: none); ship's notify reads them too. */
export function gather(main, env) {
  const { config } = loadConfig({ env });
  const self = storeNameOf(config);
  const machine = machineName(env);
  const repo = storeRepoFor(config, env);
  const store = repo ? storeFor(repo, { env }) : null;
  const homes = store ? homesOf(store.read(HOMES_FILE)) : {};
  const names = store ? store.files({ fetch: false }).map(stem) : null;
  const peers = peersOf(main, env).flatMap((p) =>
    p.main ? [{ name: p.name, main: p.main, inbox: p.store, backlog: hasBacklog(p.main) }] : [],
  );
  const storeNames = names && [...new Set([...names, ...Object.keys(homes).filter((n) => n !== INBOX_HOME)])];
  const own = { main, backlog: hasBacklog(main) };
  return { self, machine, homes, peers, own, storeProjects: storeNames, store };
}

/**
 * Sends TEXT to PROJECT; returns the one line saying where it went. Throws a
 * MessageError when refused. A store send with `messages` on the hub goes through the
 * outbox (loops/outbox.mjs) instead of the store's queue file: put, then drained; the
 * hub down, it stays queued there. HUB, LOG, OUTBOX (the folder), STATEDIR and NOW
 * inject the drain's hub call, logger, folders and clock, as the claims' wrappers do.
 * @param {{ main: string, project: string, text: string, session?: string | null,
 *   env?: Record<string, string | undefined>, hub?: (op: string, args?: any) => any,
 *   log?: (line: string) => void, outbox?: string, stateDir?: string, now?: number }} args
 */
export function send({ main, project, text, session = null, env = process.env, ...hubOpts }) {
  const facts = gather(main, env);
  const route = routeFor(project, facts);
  if (route.kind === "refused") throw new MessageError(`not sent: ${route.why}`);
  const from = { project: facts.self, machine: facts.machine, session };
  if (route.kind === "local") {
    // Its own: the mailbox every reader of its own reads (RISA_MESSAGES_DIR included).
    const dir = project === facts.self ? ownMailbox(route.main, env) : mailboxDir(route.main);
    const m = createMessage(dir, { from, to: project, text });
    return `sent ${m.id} to ${project} (this machine)`;
  }
  const file = storeFileFor(project);
  const now = hubOpts.now ?? Date.now();
  const message = {
    id: newStoreId(facts.machine, now),
    from,
    to: project,
    text,
    sentAt: new Date(now).toISOString(),
  };
  if (liveBackend(facts.store ?? {}, "messages") === "hub")
    return sendViaHub(message, route.home, { ...hubOpts, now, env });
  /** @type {NonNullable<typeof facts.store>} */ (facts.store).write(
    file,
    (t) => appendQueue(t, message, file),
    `message: ${facts.self} to ${project}`,
  );
  return `sent to ${project} through the inbox store (home: ${route.home ?? "no home yet"})`;
}

/**
 * A store send with `messages` on the hub: MESSAGE into the outbox (refused past
 * MAX_QUEUED entries there for its project, or a bad text), then the outbox drained.
 * @param {{ id: string, to: string, text: string, sentAt: string } & Record<string, any>} message
 * @param {string | null} home
 * @param {{ hub?: (op: string, args?: any) => any, log?: (line: string) => void,
 *   outbox?: string, stateDir?: string, now: number, env: Record<string, string | undefined> }} opts
 */
function sendViaHub(message, home, { outbox, ...opts }) {
  const dir = outbox ?? outboxDir(opts.env);
  const queued = entries({ dir }).filter((e) => e.to === message.to);
  // appendQueue's checks (the text, the shape, MAX_QUEUED) over the outbox's queue.
  appendQueue(renderQueue(queued), message, `the outbox for ${message.to}`);
  put(message, { dir });
  const r = drain({ dir, ...opts });
  const where = `(home: ${home ?? "no home yet"})`;
  return r.sent
    ? `sent to ${message.to} through the inbox store ${where}`
    : `queued to ${message.to} in this machine's outbox: the hub isn't answering, and it is sent when it does ${where}`;
}

const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
/** The longest console id taken. */
export const MAX_CONSOLE_ID = 200;

/**
 * A console message's signed fields from stdin's text, its shape checked (it is not
 * verified: the reader does that); throws a one-line MessageError.
 * @param {string} raw @returns {{ id: string, to: string, text: string, sentAt: string, sig: string }}
 */
export function parseConsole(raw) {
  let m;
  try {
    m = JSON.parse(raw);
  } catch {
    throw new MessageError("not filed: --console reads one JSON object on stdin, and this is not JSON");
  }
  if (!m || typeof m !== "object" || Array.isArray(m))
    throw new MessageError("not filed: --console reads one JSON object { id, to, text, sentAt, sig }");
  const { id, to, text, sentAt, sig } = m;
  if (typeof id !== "string" || !id || id.length > MAX_CONSOLE_ID)
    throw new MessageError(`not filed: id must be a string of 1 to ${MAX_CONSOLE_ID} characters`);
  if (to !== "backlog") throw new MessageError('not filed: to must be "backlog"');
  if (typeof text !== "string" || !text.trim()) throw new MessageError("not filed: a message needs its text");
  if (text.length > MAX_TEXT)
    throw new MessageError(
      `not filed: a message is at most ${MAX_TEXT} characters (this one has ${text.length})`,
    );
  if (typeof sentAt !== "string" || !ISO_8601.test(sentAt) || Number.isNaN(Date.parse(sentAt)))
    throw new MessageError("not filed: sentAt must be an ISO 8601 time");
  if (typeof sig !== "string" || !/^[0-9a-f]{64}$/.test(sig))
    throw new MessageError("not filed: sig must be 64 lowercase hex characters");
  return { id, to, text, sentAt, sig };
}

/**
 * Files a console message (stdin's RAW) in DIR, this project's own mailbox; returns
 * the one line saying so. A console id already there files nothing. Throws a
 * MessageError for a bad shape.
 * @param {string} dir @param {string} raw
 * @param {{ project: string, machine: string, now?: number }} self
 */
export function fileConsole(dir, raw, { project, machine, now }) {
  const signed = parseConsole(raw);
  const m = createMessage(dir, {
    from: { project, machine, session: "console" },
    to: project,
    text: signed.text,
    via: "console",
    console: signed,
    now,
  });
  return m
    ? `filed console message ${signed.id} as ${m.id}`
    : `console message ${signed.id} is already in the mailbox: nothing filed`;
}

/**
 * The listing's lines: a console message that verifies under KEY from the user, one
 * that doesn't marked an unverified claim.
 * @param {any[]} list @param {number} [now] @param {Buffer | null} [key]
 */
export function formatMessages(list, now = Date.now(), key = null) {
  if (!list.length) return "no messages";
  return list
    .map((m) => {
      const who = speakerOf(m, key);
      const from =
        who === "user"
          ? "from the user (console)"
          : `${m.from.project}@${m.from.machine}${who === "claim" ? " (unverified console claim)" : ""}`;
      return `${m.id}  ${from}  ${age(m.sentAt, now)} ago  ${m.text}`;
    })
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

/** What `messages --wait` prints, as the main backlog session, while a coordinator is live. */
export const YIELD_LINE = "the coordinator reads this mailbox (coordinator: live)";

/**
 * The caller's yield test: for the main backlog session, a check of whether a coordinator
 * is live now; for any other caller null (it never yields).
 * @param {string} main @param {NodeJS.ProcessEnv} env
 */
function yieldTest(main, env) {
  const sessions = env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions");
  if (env.RISA_SESSION_NAME !== "backlog" || readRecord(sessions, "backlog")?.kind !== "backlog") return null;
  return () => coordinatorLiveIn(sessions);
}

/**
 * Blocks until DIR holds an undelivered message, then prints them and marks them
 * delivered; with YIELDS true before a batch, prints YIELD_LINE instead, marking nothing. Reads on each change in the folder (one watch, closed on return) and
 * every WATCH_POLL_MS; a watch that throws or errors leaves the read every POLL_MS.
 * RISA_MESSAGES_POLL_MS sets the interval either way.
 * @param {string} dir @param {NodeJS.ProcessEnv} env @param {(() => boolean) | null} [yields]
 */
async function waitForMessages(dir, env, yields = null) {
  const set = Number(env.RISA_MESSAGES_POLL_MS) || 0;
  /** @type {(() => void) | null} */
  let wake = null;
  /** @type {import("node:fs").FSWatcher | null} */
  let watcher = null;
  const unwatch = () => {
    watcher?.close();
    watcher = null;
  };
  try {
    mkdirSync(dir, { recursive: true });
    // A change during a read wakes the wait after it: the event comes on a later turn.
    watcher = watch(dir, () => wake?.());
    watcher.on("error", () => {
      unwatch();
      wake?.();
    });
  } catch {
    unwatch();
  }
  try {
    for (;;) {
      const waiting = listMessages(dir).filter((m) => !m.deliveredAt);
      if (waiting.length) {
        if (yields?.()) {
          console.log(YIELD_LINE);
          return;
        }
        console.log(formatMessages(waiting, Date.now(), readConsoleKey()));
        markDelivered(
          dir,
          waiting.map((m) => m.id),
        );
        return;
      }
      const poll = set || (watcher ? WATCH_POLL_MS : POLL_MS);
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wake = null;
          resolve(undefined);
        };
        const timer = setTimeout(done, poll);
        wake = done;
      });
    }
  } finally {
    unwatch();
  }
}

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
    const yields = yieldTest(main, process.env);
    if (yields?.()) {
      console.log(YIELD_LINE);
      return;
    }
    await waitForMessages(dir, process.env, yields);
    return;
  }
  const list = listMessages(dir);
  console.log(opts.json ? JSON.stringify(list, null, 2) : formatMessages(list, Date.now(), readConsoleKey()));
}

function message(argv, main) {
  const { opts, rest } = parse(argv, ["session", "main"], ["console"]);
  if (opts.console) {
    if (rest.length) fail(`usage: ${toolCmd.prd} message --console (the signed JSON object on stdin)`);
    // The shape first, so a bad one exits 1 before the config is read.
    const raw = readFileSync(0, "utf8");
    parseConsole(raw);
    const { config } = loadConfig();
    console.log(fileConsole(ownMailbox(main), raw, { project: storeNameOf(config), machine: machineName() }));
    return;
  }
  if (rest.length !== 2) fail(`usage: ${toolCmd.prd} message <project> "<text>" (quote the text)`);
  const [project, text] = rest;
  const session = String(opts.session || process.env.RISA_SESSION || "") || null;
  console.log(send({ main, project, text, session }));
}

if (isMain(import.meta.url)) {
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
