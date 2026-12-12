// Mail for a mailbox of this machine (message.mjs deliverLocal, outbox.mjs fileExpiryNotice;
// direct-messaging-3 slice 5): in a checkout whose project mailbox holds `.on-hub` each kind is
// one signed hub row and no file; in one without it, a file. One freshHub reached through
// hubCall's child, one machine key (the hub holds one per machine); each test has a checkout, an
// outbox and a hub state of its own. Projects, machines and sessions are fictional.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { machineKey, verifyEnvelope } from "./envelope.mjs";
import { consoleTo, send } from "./message.mjs";
import {
  ON_HUB,
  backlogMailbox,
  consoleSig,
  listMessages,
  localId,
  mailboxDir,
  sessionMailbox,
  verifyConsole,
} from "./messages.mjs";
import { EXPIRY, KEEP_MS, drain, entries, outboxDir, put } from "./outbox.mjs";
import { connect } from "../store/hub-db.mjs";
import { OPS } from "../store/hub-ops.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const CONSOLE_KEY = Buffer.alloc(32, 7);

/** @type {string} */ let root;
/** @type {{ url: string, drop: () => Promise<void> }} */ let hub;
/** @type {string} */ let project;
/** @type {string} */ let main;
/** @type {Record<string, string | undefined>} */ let env;
let n = 0;

beforeAll(async () => {
  root = tempDir("message-deliver-local");
  hub = await freshHub(join(root, "hub"));
});
afterAll(async () => {
  await hub?.drop();
  removeTemp(root);
});
beforeEach(() => {
  project = `studio-${n++}`;
  main = join(root, project);
  mkdirSync(join(main, ".loops", ".sessions"), { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...fixture, name: project }));
  writeFileSync(join(main, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
  const ended = { pid: 1, started: "2026-12-01T08:00:00.000Z", ended: "2026-12-01T09:00:00.000Z" };
  // A backlog record: the project's backlog runs here, so `--to` names its sessions here.
  record("backlog", { ...ended, kind: "backlog" });
  record("slice-menu-4", { ...ended, kind: "slice", topic: "menu", headless: "true" });
  env = {
    ...process.env,
    HOME: join(main, "home"),
    RISA_CONFIG: join(main, "risa.json"),
    RISA_MACHINE_CONFIG: join(main, "machine.json"),
    RISA_MACHINE_NAME: "alpha",
    RISA_MACHINE_KEY: join(root, "alpha.key"),
    RISA_INBOX_STORE: join(main, "clones"),
    RISA_HUB_URL: hub.url,
    RISA_MESSAGES_DIR: undefined,
    RISA_SESSIONS_DIR: undefined,
  };
});

const record = (/** @type {string} */ name, /** @type {object} */ value) =>
  writeFileSync(join(main, ".loops", ".sessions", `${name}.json`), JSON.stringify(value));

/** Put the mailboxes on the hub: the project mailbox's marker. */
function move(machine = "alpha") {
  mkdirSync(mailboxDir(main), { recursive: true });
  writeFileSync(
    join(mailboxDir(main), ON_HUB),
    JSON.stringify({ v: 1, project, machine, at: "2026-12-01T08:00:00.000Z" }),
  );
}

/** A console message for the session TO, signed as the console signs. */
function fromConsole(/** @type {string} */ to, id = `c/${to}`) {
  const fields = { id, to, text: `a fictional note for ${to}`, sentAt: "2026-12-01T10:00:00.000Z" };
  return JSON.stringify({ ...fields, sig: consoleSig(CONSOLE_KEY, fields) });
}
const toConsole = (/** @type {string} */ raw, opts = {}) => consoleTo(main, raw, { env, ...opts });
const toEnded = (opts = {}) =>
  send({
    main,
    project,
    text: "fix the lint",
    session: "prd-menu",
    to: "slice-menu-4",
    resolve: true,
    env,
    ...opts,
  });

/** Put an outbox entry over 7 days old, from this project's prd-menu session; its id. */
function putStale(machine = "alpha") {
  const id = `${machine}-1-${project}`;
  const sentAt = new Date(Date.now() - KEEP_MS - 60_000).toISOString();
  const from = { project, machine, session: "prd-menu" };
  put({ id, from, to: "bakery", text: "the proofer is fixed", sentAt }, { dir: outboxDir(env) });
  return id;
}
const drainHere = () => drain({ env, log: () => {}, checkoutOf: () => main });

/** The project's rows on the hub, as their records. */
async function rows() {
  const db = await connect(hub.url);
  try {
    const found = await db.query("select record from messages where to_project = $1 order by seq", [project]);
    return found.map((r) => (typeof r.record === "string" ? JSON.parse(r.record) : r.record));
  } finally {
    await db.end();
  }
}
/** The message files in the checkout's mailboxes. */
const files = () =>
  readdirSync(join(main, ".loops"), { recursive: true }).filter((f) => /(^|\/)m\d+\.json$/.test(String(f)));
const signedHere = (/** @type {any} */ r) => verifyEnvelope(r, machineKey(env).publicKey);

describe("a message for a mailbox of this machine, in a moved checkout", () => {
  it("is one signed hub row kept for its session, and no file: a console message, one for an ended slice", async () => {
    move();
    expect(toConsole(fromConsole("coordinator"))).toBe(
      "sent console message c/coordinator to the hub for coordinator",
    );
    toConsole(fromConsole("coordinator"));
    toConsole(fromConsole("backlog"));
    expect(() => toEnded()).toThrow(/has ended.*is kept in its mailbox.*slice menu 4 --restart/);

    const found = await rows();
    expect(found).toMatchObject([
      {
        id: localId({ project, machine: "alpha" }, "c/coordinator"),
        to: project,
        keep: true,
        via: "console",
      },
      {
        id: localId({ project, machine: "alpha" }, "c/backlog"),
        to: project,
        keep: true,
        via: "console",
        session: "backlog",
      },
      {
        to: project,
        keep: true,
        session: "slice-menu-4",
        text: "fix the lint",
        from: { session: "prd-menu" },
      },
    ]);
    expect(found).toHaveLength(3);
    expect(found[0]).not.toHaveProperty("session");
    expect(found.map(signedHere)).toEqual([true, true, true]);
    expect(found.slice(0, 2).map((r) => verifyConsole(r, CONSOLE_KEY))).toEqual([true, true]);
    expect(files()).toEqual([]);
  });

  it("waits in the outbox with the hub down, saying so", () => {
    move();
    env.RISA_HUB_URL = DEAD;
    const log = () => {};
    expect(toConsole(fromConsole("coordinator"), { log })).toMatch(
      /^queued console message c\/coordinator .*outbox/,
    );
    expect(() => toEnded({ log })).toThrow(/waits in this machine's outbox/);
    expect(entries({ dir: outboxDir(env) })).toMatchObject([
      { keep: true, via: "console" },
      { keep: true, session: "slice-menu-4" },
    ]);
    expect(files()).toEqual([]);
  });

  it("an expired entry's notice is queued by the drain that drops it and sent by the next", async () => {
    move();
    const id = putStale();
    expect(drainHere()).toEqual({ sent: true });
    const queued = entries({ dir: outboxDir(env) });
    expect(queued).toMatchObject([{ to: project, session: "prd-menu", inReplyTo: id, keep: true }]);
    expect(queued).toHaveLength(1);
    expect(await rows()).toEqual([]);
    drainHere();
    const sent = await rows();
    expect(sent).toEqual(queued);
    expect(sent[0].text).toContain(EXPIRY.unconfirmed);
    expect(signedHere(sent[0])).toBe(true);
    expect(files()).toEqual([]);
  });
});

it("an expired entry's notice publishes this machine's key to a hub lacking it", async () => {
  env.RISA_MACHINE_NAME = "beta";
  env.RISA_MACHINE_KEY = join(main, "beta.key");
  move("beta");
  putStale("beta");
  drainHere();
  const db = await connect(hub.url);
  try {
    const keys = await OPS["keys.get"](db, { machines: ["beta"] });
    expect(keys).toEqual({ keys: { beta: machineKey(env).publicKey } });
  } finally {
    await db.end();
  }
});

it("a local id keeps ids apart that differ only in a replaced character, and fits a file name", () => {
  const at = { project: "studio", machine: "alpha" };
  expect(localId(at, "c-1")).toBe("studio-alpha-c-1");
  expect(new Set(["c/1", "c:1", "c-1"].map((id) => localId(at, id))).size).toBe(3);
  const [x, y] = ["x", "y"].map((end) => localId(at, `${"c".repeat(400)}${end}`));
  expect(x).not.toBe(y);
  expect(`${x}-dropped.json`.length).toBeLessThanOrEqual(255);
});

it("in a checkout not moved each is a file, and nothing is sent", async () => {
  toConsole(fromConsole("backlog"));
  expect(() => toEnded()).toThrow(/; m1 is kept in its mailbox/);
  const id = putStale();
  drainHere();
  expect(listMessages(backlogMailbox(main))).toMatchObject([{ id: "m1", console: { id: "c/backlog" } }]);
  expect(listMessages(sessionMailbox(main, "slice-menu-4", {}))).toMatchObject([{ text: "fix the lint" }]);
  expect(listMessages(sessionMailbox(main, "prd-menu", {}))).toMatchObject([{ inReplyTo: id }]);
  expect(entries({ dir: outboxDir(env) })).toEqual([]);
  expect(await rows()).toEqual([]);
});
