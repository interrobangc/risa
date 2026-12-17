// The pickup's post step (message-pickup.ts postDelivered, offload-last-hop-3 slice 5): a row
// the pickup filed for a live session whose record names an `inboxSocket` is claimed, posted
// into that socket and marked shown to the session; anything else is left to the hook and
// `--wait`. A socket server listens in each test's temp dir; the moved checkout's case runs on a
// freshHub. Projects, machines and sessions are fictional.
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publicKeyOf, signEnvelope } from "./envelope.ts";
import { pickup, postDelivered } from "./message-pickup.ts";
import {
  ON_HUB,
  backlogMailbox,
  createMessage,
  isShownTo,
  listMessages,
  mailboxDir,
  markDelivered,
  markShown,
  releaseDelivered,
  sessionMailbox,
} from "./messages.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const SESSION = "prd-tarts";
const FROM = { project: "bakery", machine: "beta", session: "backlog" };
/** This process's start, so a record naming its pid reads live. */
const STARTED = new Date(Date.now() - process.uptime() * 1000).toISOString();
const quiet = () => {};

/** Write MAIN's session record NAME, live (this process) unless MORE says otherwise. */
function record(main, name, more = {}) {
  const dir = join(main, ".loops", ".sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${name}.json`),
    JSON.stringify({ kind: "prd", pid: process.pid, started: STARTED, ...more }),
  );
}

/** A socket server in DIR: its path and the lines each connection sent. */
async function inbox(dir) {
  const sock = join(dir, "in.sock");
  const lines = [];
  const server = createServer((c) => {
    let buf = "";
    c.on("data", (d) => (buf += d));
    c.on("end", () => lines.push(...buf.split("\n").filter(Boolean)));
  });
  await new Promise((res) => server.listen(sock, () => res(undefined)));
  return { sock, lines, close: () => server.close() };
}

/** A post that records its calls and answers ANSWER. */
const spy = (answer = { ok: true }) => {
  const calls = [];
  const post = async (socket, text) => {
    calls.push({ socket, text });
    return answer;
  };
  return { calls, post };
};

/** A message filed in session NAME's mailbox of MAIN, as the pickup files a hub row. */
const filed = (main, name, text) =>
  createMessage(sessionMailbox(main, name), {
    from: FROM,
    to: "sample",
    text,
    sentAt: new Date().toISOString(),
    session: name,
    hubId: `sample-beta-${text}`,
  });

const who = { session: SESSION, started: STARTED };
const shown = (main, name, id) => listMessages(sessionMailbox(main, name)).find((m) => m.id === id);

describe("the pickup's post step", () => {
  it("posts a delivered row once as one line naming it, then it is delivered and shown to that session", async () => {
    const main = testTempDir("pickup-post-");
    const box = await inbox(main);
    record(main, SESSION, { inboxSocket: box.sock });
    const m = filed(main, SESSION, "the tarts are cooling");
    const result = { delivered: [m] };
    await postDelivered({ main, result, out: quiet });
    await postDelivered({ main, result, out: quiet });
    await new Promise((res) => setTimeout(res, 50));
    box.close();
    expect(box.lines).toHaveLength(1);
    expect(JSON.parse(box.lines[0]).message.content).toContain(m.id);
    const after = shown(main, SESSION, m.id);
    expect(after.deliveredAt).toBeTruthy();
    expect(isShownTo(after, who)).toBe(true);
  });

  it("releases its claim with one line when the post fails, so the hook delivers it", async () => {
    const main = testTempDir("pickup-post-");
    record(main, SESSION, { inboxSocket: join(main, "gone.sock") });
    const m = filed(main, SESSION, "the oven is free");
    const lines = [];
    const { calls, post } = spy({ ok: false, reason: "ECONNREFUSED" });
    await postDelivered({ main, result: { delivered: [m] }, out: (l) => lines.push(l), post });
    expect(calls).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(SESSION);
    const after = shown(main, SESSION, m.id);
    expect(after.deliveredAt).toBeFalsy();
    expect(isShownTo(after, who)).toBe(false);
  });

  it("never posts to a record with no socket, an ended record, or the backlog", async () => {
    const main = testTempDir("pickup-post-");
    record(main, SESSION);
    record(main, "prd-scones", { inboxSocket: join(main, "a.sock"), ended: new Date().toISOString() });
    record(main, "backlog", { kind: "backlog", inboxSocket: join(main, "b.sock") });
    const backlog = createMessage(backlogMailbox(main), {
      from: FROM,
      to: "sample",
      text: "for the backlog",
      sentAt: new Date().toISOString(),
      session: "backlog",
    });
    const delivered = [filed(main, SESSION, "no socket"), filed(main, "prd-scones", "ended"), backlog];
    const { calls, post } = spy();
    await postDelivered({ main, result: { delivered }, out: quiet, post });
    expect(calls).toEqual([]);
    expect(shown(main, SESSION, delivered[0].id).deliveredAt).toBeFalsy();
  });

  it("doesn't post a message the hook stamped delivered first", async () => {
    const main = testTempDir("pickup-post-");
    record(main, SESSION, { inboxSocket: join(main, "in.sock") });
    const m = filed(main, SESSION, "seen by the hook");
    markShown(sessionMailbox(main, SESSION), [m], who);
    const { calls, post } = spy();
    await postDelivered({ main, result: { delivered: [m] }, out: quiet, post });
    expect(calls).toEqual([]);
  });
});

describe("the post step in a moved checkout", () => {
  const KEY = generateKeyPairSync("ed25519").privateKey;
  /** @type {string} */ let root;
  /** @type {any} */ let fresh;
  /** @type {any} */ let db;
  const hub = (op, args) => OPS[op](db, args);

  beforeAll(async () => {
    root = tempDir("pickup-post-hub-");
    fresh = await freshHub(join(root, "hub"));
    db = await connect(fresh.url);
    await OPS["keys.publish"](db, { machine: "beta", publicKey: publicKeyOf(KEY) });
  }, scaledWait(60_000));
  afterAll(async () => {
    await db?.end();
    await fresh?.drop();
    removeTemp(root);
  });

  let n = 0;
  /** A moved checkout with a live session record and one row picked up for it: its pickup's result. */
  async function moved(text) {
    const project = `pantry-${n++}`;
    const main = join(root, project);
    const box = mailboxDir(main);
    mkdirSync(box, { recursive: true });
    writeFileSync(
      join(box, ON_HUB),
      JSON.stringify({ v: 1, project, machine: "alpha", at: new Date().toISOString() }),
    );
    record(main, SESSION, { inboxSocket: join(main, "in.sock") });
    const env = {
      ...process.env,
      HOME: join(main, "home"),
      RISA_MACHINE_NAME: "alpha",
      RISA_HUB_URL: "",
      RISA_MESSAGES_DIR: "",
    };
    const row = signEnvelope(
      {
        id: `${project}-beta-1`,
        from: FROM,
        to: project,
        text,
        sentAt: new Date(Date.now() - 60_000).toISOString(),
        session: SESSION,
      },
      KEY,
    );
    await OPS["messages.sync"](db, { entries: [row] });
    const stateDir = join(main, "state");
    const r = await pickup({ main, project, env, hub, stateDir, out: quiet, live: new Set([SESSION]) });
    const list = async () => (await OPS["mailbox.list"](db, { project, machine: "alpha", box: SESSION }))[0];
    return { main, env, stateDir, r, list, dir: sessionMailbox(main, SESSION) };
  }

  it("gives a hub-filed entry its session and posts it the same way", async () => {
    const { main, env, stateDir, r, list } = await moved("the scones are out");
    expect(r.delivered).toHaveLength(1);
    expect(r.delivered[0].session).toBe(SESSION);
    const { calls, post } = spy();
    await postDelivered({ main, result: r, env, out: quiet, post, hub, stateDir });
    await postDelivered({ main, result: r, env, out: quiet, post, hub, stateDir });
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toContain(r.delivered[0].id);
    const m = await list();
    expect(m.deliveredAt).toBeTruthy();
    expect(isShownTo(m, who)).toBe(true);
  });

  it("releases its claim on the hub when the post fails", async () => {
    const { main, env, stateDir, r, list } = await moved("the jam is set");
    const lines = [];
    const { calls, post } = spy({ ok: false, reason: "ECONNREFUSED" });
    await postDelivered({ main, result: r, env, out: (l) => lines.push(l), post, hub, stateDir });
    expect(calls).toHaveLength(1);
    expect(lines).toHaveLength(1);
    const m = await list();
    expect(m.deliveredAt).toBeFalsy();
    expect(isShownTo(m, who)).toBe(false);
  });

  it("releaseDelivered undoes a hub claim no session was shown, and leaves one shown since", async () => {
    const { dir, r, list } = await moved("the bread is proving");
    const opts = { hub, timeoutMs: 10_000 };
    const [claimed] = await markDelivered(dir, r.delivered, Date.now(), opts);
    expect(claimed.deliveredAt).toBeTruthy();
    const [released] = await releaseDelivered(dir, [claimed], Date.now(), opts);
    expect(released.deliveredAt).toBeFalsy();
    expect((await list()).deliveredAt).toBeFalsy();
    // A claim a reader showed to its session since is that reader's: the release leaves it.
    const [again] = await markDelivered(dir, [released], Date.now(), opts);
    await markShown(dir, [again], who, Date.now(), opts);
    expect(await releaseDelivered(dir, [again], Date.now(), opts)).toEqual([]);
    expect(isShownTo(await list(), who)).toBe(true);
  });
});
