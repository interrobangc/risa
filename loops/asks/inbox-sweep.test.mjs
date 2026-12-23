// The inbox sweep (inbox-sweep.ts sweepInboxes, offload-last-hop-4): each live session whose
// record names an `inboxSocket` is posted the mail it reads and was never delivered, once, by
// the hook's reader rules; a failed post is released and tried again after a back-off, and a
// claim left by a killed process is released by the next sweep. A socket server listens in a
// test's temp dir; the moved checkout's cases run on a freshHub. Projects, machines and
// sessions are fictional.
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publicKeyOf, signEnvelope } from "../messaging/envelope.ts";
import { BACKOFF_FIRST_MS, claimsDirOf, sweepInboxes } from "./inbox-sweep.ts";
import { pickup } from "../messaging/pickup.ts";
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
  ownMailbox,
  sessionMailbox,
  writeNote,
} from "../messaging/messages.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { alive, removeTemp, runShort, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const SESSION = "prd-tarts";
const FROM = { project: "bakery", machine: "beta", session: "backlog" };
/** This process's start, so a record naming its pid reads live. */
const STARTED = new Date(Date.now() - process.uptime() * 1000).toISOString();
const quiet = () => {};
// The mailboxes are the checkout's own, whatever the shell running the tests names.
const ENV = { ...process.env, RISA_MESSAGES_DIR: "", RISA_SESSIONS_DIR: "", RISA_JOBS_DIR: "" };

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

/** A message filed in DIR from FROM (MORE over it), as a pickup or a local send files one. */
const filed = (dir, text, more = {}) =>
  createMessage(dir, { from: FROM, to: "sample", text, sentAt: new Date().toISOString(), ...more });

const sweep = (main, more = {}) => sweepInboxes({ main, env: ENV, out: quiet, ...more });
const find = (dir, id) => listMessages(dir, { done: true }).find((m) => m.id === id);
const who = (session) => ({ session, started: STARTED });

describe("the inbox sweep", () => {
  it("posts mail filed with no pickup once, as one line naming it, then shown to that session", async () => {
    const main = testTempDir("inbox-sweep-");
    const box = await inbox(main);
    record(main, SESSION, { inboxSocket: box.sock });
    const dir = sessionMailbox(main, SESSION);
    const m = filed(dir, "the tarts are cooling", { session: SESSION });
    await sweep(main);
    await sweep(main);
    await new Promise((res) => setTimeout(res, 50));
    box.close();
    expect(box.lines).toHaveLength(1);
    expect(JSON.parse(box.lines[0]).message.content).toContain(m.id);
    expect(isShownTo(find(dir, m.id), who(SESSION))).toBe(true);
  });

  it("releases a failed post and tries it again after the back-off, not before", async () => {
    const main = testTempDir("inbox-sweep-");
    record(main, SESSION, { inboxSocket: join(main, "gone.sock") });
    const dir = sessionMailbox(main, SESSION);
    const m = filed(dir, "the oven is free", { session: SESSION });
    const backoff = new Map();
    const now = Date.now();
    const lines = [];
    const failed = spy({ ok: false, reason: "ECONNREFUSED" });
    await sweep(main, { post: failed.post, backoff, now, out: (l) => lines.push(l) });
    expect(failed.calls).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect(find(dir, m.id).deliveredAt).toBeFalsy();
    const ok = spy();
    await sweep(main, { post: ok.post, backoff, now: now + BACKOFF_FIRST_MS - 1000 });
    expect(ok.calls).toEqual([]);
    await sweep(main, { post: ok.post, backoff, now: now + BACKOFF_FIRST_MS + 1000 });
    expect(ok.calls).toHaveLength(1);
    expect(ok.calls[0].text).toContain(m.id);
    expect(readdirSync(claimsDirOf(main))).toEqual([]);
  });

  it("posts the backlog's folder, marked done, and the project mailbox to its one reader", async () => {
    const main = testTempDir("inbox-sweep-");
    record(main, "backlog", { kind: "backlog", inboxSocket: join(main, "backlog.sock") });
    const own = filed(backlogMailbox(main), "a wait has ended", { session: "backlog" });
    const first = filed(ownMailbox(main, ENV), "the flour order is in");
    const { calls, post } = spy();
    await sweep(main, { post });
    expect(calls.map((c) => c.socket)).toEqual([join(main, "backlog.sock"), join(main, "backlog.sock")]);
    expect(calls[0].text).toContain(own.id);
    expect(find(backlogMailbox(main), own.id).doneAt).toBeTruthy();
    expect(calls[1].text).toContain(first.id);
    // A live coordinator reads the project mailbox: the backlog session gets none of it.
    record(main, "coordinator", { kind: "coordinator", inboxSocket: join(main, "coord.sock") });
    const second = filed(ownMailbox(main, ENV), "the sugar order is late");
    calls.length = 0;
    await sweep(main, { post });
    expect(calls).toHaveLength(1);
    expect(calls[0].socket).toBe(join(main, "coord.sock"));
    expect(calls[0].text).toContain(second.id);
  });

  it("leaves the coordinator a report the tender holds until its window ends, and never posts a session its own send", async () => {
    const main = testTempDir("inbox-sweep-");
    record(main, "coordinator", { kind: "coordinator", inboxSocket: join(main, "coord.sock") });
    record(main, "tender", { kind: "tender" });
    record(main, SESSION, { inboxSocket: join(main, "in.sock") });
    const report = filed(ownMailbox(main, ENV), "Report (fault) from prd-tarts: the mixer stalls");
    filed(sessionMailbox(main, SESSION), "a note to myself", {
      from: { project: "sample", machine: "beta", session: SESSION },
      session: SESSION,
    });
    const { calls, post } = spy();
    await sweep(main, { post });
    expect(calls).toEqual([]);
    // Its window ended: RISA_REPORT_MIN 0 ends every report's at once.
    await sweep(main, { post, env: { ...ENV, RISA_REPORT_MIN: "0" } });
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toContain(report.id);
  });

  it("never posts to a record with no socket, an ended one or a dead one", async () => {
    const main = testTempDir("inbox-sweep-");
    const dead = runShort(process.execPath, ["-e", "0"]).pid;
    record(main, SESSION);
    record(main, "prd-scones", { inboxSocket: join(main, "a.sock"), ended: new Date().toISOString() });
    record(main, "prd-buns", { inboxSocket: join(main, "b.sock"), pid: dead });
    for (const name of [SESSION, "prd-scones", "prd-buns"])
      filed(sessionMailbox(main, name), `for ${name}`, { session: name });
    const { calls, post } = spy();
    await sweep(main, { post });
    expect(calls).toEqual([]);
  });

  it(
    "posts what a process killed before its post claimed, and never again what one posted before it was killed",
    async () => {
      const main = testTempDir("inbox-sweep-");
      record(main, "prd-a", { inboxSocket: join(main, "a.sock") });
      record(main, "prd-b", { inboxSocket: join(main, "b.sock") });
      const a = filed(sessionMailbox(main, "prd-a"), "posted before the kill", { session: "prd-a" });
      const b = filed(sessionMailbox(main, "prd-b"), "claimed, never posted", { session: "prd-b" });
      const hung = join(main, "hung");
      const script = join(main, "child.mjs");
      // prd-a's post goes; prd-b's never returns, so the child is killed between its claim and post.
      writeFileSync(
        script,
        `import { writeFileSync } from "node:fs";
const [mod, main, hung] = process.argv.slice(2);
const { sweepInboxes } = await import(mod);
setInterval(() => {}, 1000);
await sweepInboxes({ main, out: () => {}, env: { ...process.env, RISA_MESSAGES_DIR: "" }, post: async (socket) => {
  if (!socket.endsWith("b.sock")) return { ok: true };
  writeFileSync(hung, "");
  return new Promise(() => {});
} });
`,
      );
      const mod = pathToFileURL(join(import.meta.dirname, "inbox-sweep.ts")).href;
      const child = spawnGroup(process.execPath, [script, mod, main, hung], { stdio: "ignore", limit: 60 });
      const until = Date.now() + scaledWait(20_000);
      while (!existsSync(hung) && Date.now() < until) await new Promise((res) => setTimeout(res, 50));
      expect(existsSync(hung)).toBe(true);
      const claim = JSON.parse(readFileSync(join(claimsDirOf(main), "prd-b.json"), "utf8"));
      expect(find(sessionMailbox(main, "prd-b"), b.id).deliveredAt).toBeTruthy();
      child.stopGroup();
      while (alive(claim.pid) && Date.now() < until) await new Promise((res) => setTimeout(res, 50));
      const { calls, post } = spy();
      await sweep(main, { post });
      expect(calls).toHaveLength(1);
      expect(calls[0].socket).toBe(join(main, "b.sock"));
      expect(calls[0].text).toContain(b.id);
      expect(isShownTo(find(sessionMailbox(main, "prd-a"), a.id), who("prd-a"))).toBe(true);
    },
    scaledWait(30_000),
  );
});

describe("the inbox sweep of a session a daemon restart moved", () => {
  /** A headless record whose socket is named for a dead pid; the daemon (stubbed) runs it as this process. */
  function movedSession() {
    const main = testTempDir("inbox-sweep-");
    const socks = join(main, "cc-socks");
    mkdirSync(socks, { recursive: true });
    const dead = runShort(process.execPath, ["-e", "0"]).pid;
    const old = join(socks, `${dead}.sock`);
    record(main, SESSION, { pid: dead, headless: "true", bgId: "bg-tarts", inboxSocket: old });
    const m = filed(sessionMailbox(main, SESSION), "the tarts moved ovens", { session: SESSION });
    const daemon = () => ({ state: "live", pid: process.pid });
    const now = join(socks, `${process.pid}.sock`);
    const read = () => JSON.parse(readFileSync(join(main, ".loops", ".sessions", `${SESSION}.json`), "utf8"));
    return { main, m, daemon, old, now, read, dead };
  }

  it("posts at the socket of the pid that runs it now and records that socket", async () => {
    const { main, m, daemon, now, read } = movedSession();
    writeFileSync(now, "");
    const { calls, post } = spy();
    await sweep(main, { post, daemon });
    expect(calls.map((c) => c.socket)).toEqual([now]);
    expect(calls[0].text).toContain(m.id);
    expect(read().inboxSocket).toBe(now);
  });

  it("with no socket for that pid, releases the claim and backs off", async () => {
    const { main, m, daemon, old, read } = movedSession();
    const backoff = new Map();
    const failed = spy({ ok: false, reason: "ENOENT" });
    await sweep(main, { post: failed.post, daemon, backoff });
    expect(failed.calls.map((c) => c.socket)).toEqual([old]);
    expect(find(sessionMailbox(main, SESSION), m.id).deliveredAt).toBeFalsy();
    expect(backoff.has(SESSION)).toBe(true);
    expect(read().inboxSocket).toBe(old);
  });

  it("leaves a record the session rewrote meanwhile as it wrote it", async () => {
    const { main, daemon, now, read, dead } = movedSession();
    writeFileSync(now, "");
    const own = join(main, "cc-socks", "own.sock");
    // The session's hook records its socket while the post is under way.
    const post = async () => {
      record(main, SESSION, { pid: dead, headless: "true", bgId: "bg-tarts", inboxSocket: own });
      return { ok: true };
    };
    await sweep(main, { post, daemon });
    expect(read().inboxSocket).toBe(own);
  });
});

describe("the inbox sweep in a moved checkout", () => {
  const KEY = generateKeyPairSync("ed25519").privateKey;
  /** @type {string} */ let root;
  /** @type {any} */ let fresh;
  /** @type {any} */ let db;
  const ops = (op, args) => OPS[op](db, args);

  beforeAll(async () => {
    root = tempDir("inbox-sweep-hub-");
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
  /** A moved checkout with a live session record and one row picked up for it (posting nothing). */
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
    const env = { ...ENV, HOME: join(main, "home"), RISA_MACHINE_NAME: "alpha", RISA_HUB_URL: "" };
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
    await pickup({
      main,
      project,
      env,
      hub: ops,
      stateDir,
      out: quiet,
      liveSessions: () => new Set([SESSION]),
    });
    const list = async () => (await OPS["mailbox.list"](db, { project, machine: "alpha", box: SESSION }))[0];
    return { main, env, stateDir, box, list, dir: sessionMailbox(main, SESSION) };
  }

  it("posts a hub mailbox's mail once, and with a fresh note naming nothing unshown lists none", async () => {
    const { main, env, stateDir, box, list } = await moved("the scones are out");
    const { calls, post } = spy();
    await sweepInboxes({ main, env, out: quiet, post, hub: ops, stateDir });
    await sweepInboxes({ main, env, out: quiet, post, hub: ops, stateDir });
    expect(calls).toHaveLength(1);
    const m = await list();
    expect(calls[0].text).toContain(m.id);
    expect(isShownTo(m, who(SESSION))).toBe(true);
    const asked = [];
    const counting = (op, args) => (asked.push(op), ops(op, args));
    writeNote(box, { [SESSION]: { open: 1, last: 1, unshown: [] } });
    await sweepInboxes({ main, env, out: quiet, post, hub: counting, stateDir });
    expect(asked).toEqual([]);
  });

  it("keeps the claim when the shown mark fails after the post, so it is never posted again (RISA-4257)", async () => {
    const { main, env, stateDir, list } = await moved("the jam is set");
    const failing = (op, args) => {
      if (op === "mailbox.shown" && args?.who) throw new Error("the hub went away");
      return ops(op, args);
    };
    const lines = [];
    const { calls, post } = spy();
    await sweepInboxes({ main, env, out: (l) => lines.push(l), post, hub: failing, stateDir });
    expect(calls).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect((await list()).deliveredAt).toBeTruthy();
    await sweepInboxes({ main, env, out: quiet, post, hub: ops, stateDir });
    expect(calls).toHaveLength(1);
  });

  it("releases its claim on the hub when the post fails", async () => {
    const { main, env, stateDir, list } = await moved("the bread is cooling");
    const lines = [];
    const { calls, post } = spy({ ok: false, reason: "ECONNREFUSED" });
    await sweepInboxes({ main, env, out: (l) => lines.push(l), post, hub: ops, stateDir });
    expect(calls).toHaveLength(1);
    expect(lines).toHaveLength(1);
    const m = await list();
    expect(m.deliveredAt).toBeFalsy();
    expect(isShownTo(m, who(SESSION))).toBe(false);
    expect(readdirSync(claimsDirOf(main))).toEqual([]);
  });

  it("releaseDelivered undoes a hub claim no session was shown, and leaves one shown since", async () => {
    const { dir, list } = await moved("the bread is proving");
    const opts = { hub: ops, timeoutMs: 10_000 };
    const [claimed] = await markDelivered(dir, [await list()], Date.now(), opts);
    expect(claimed.deliveredAt).toBeTruthy();
    const [released] = await releaseDelivered(dir, [claimed], Date.now(), opts);
    expect(released.deliveredAt).toBeFalsy();
    expect((await list()).deliveredAt).toBeFalsy();
    // A claim a reader showed to its session since is that reader's: the release leaves it.
    const [again] = await markDelivered(dir, [released], Date.now(), opts);
    await markShown(dir, [again], who(SESSION), Date.now(), opts);
    expect(await releaseDelivered(dir, [again], Date.now(), opts)).toEqual([]);
    expect(isShownTo(await list(), who(SESSION))).toBe(true);
  });
});
