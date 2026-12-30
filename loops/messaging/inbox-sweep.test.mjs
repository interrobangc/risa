// The inbox sweep (inbox-sweep.ts, offload-last-hop-4) over targets handed in: each live session is
// posted the mail it reads and was never delivered, once; a failed post is released and tried again
// after a back-off, and a claim left by a killed process is released by the next sweep. The moved
// checkout's cases run on a freshHub. Projects, machines and sessions are fictional.
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { alive, removeTemp, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { publicKeyOf, signEnvelope } from "./envelope.ts";
import { BACKOFF_FIRST_MS, POST_MAX, claimsDirOf, sweepInboxes } from "./inbox-sweep.ts";
import {
  ON_HUB,
  createMessage,
  isShownTo,
  listMessages,
  mailboxDir,
  markDelivered,
  markShown,
  releaseDelivered,
  sessionMailbox,
  writeNote,
} from "./messages.ts";
import { pickup } from "./pickup.ts";

const SESSION = "prd-tarts";
const FROM = { project: "bakery", machine: "beta", session: "backlog" };
const STARTED = "2026-12-01T09:00:00.000Z";
const quiet = () => {};

/** A post that keeps each call's session and message ids, and answers ANSWER. */
const spy = (answer = { ok: true }) => {
  const calls = [];
  const post = async (session, messages) => {
    calls.push({ session, ids: messages.map((m) => m.id) });
    return answer;
  };
  return { calls, post };
};

/** The session NAME of MAIN, live, reading its own mailbox by POST; MORE over it, READING over the mailbox. */
const target = (main, name, post, more = {}, reading = {}) => ({
  name,
  started: STARTED,
  live: () => true,
  readings: () => [{ dir: sessionMailbox(main, name, {}), post: (list) => post(name, list), ...reading }],
  ...more,
});

/** A message filed in DIR from FROM (MORE over it), as a pickup or a local send files one. */
const filed = (dir, text, more = {}) =>
  createMessage(dir, { from: FROM, to: "sample", text, sentAt: new Date().toISOString(), ...more });

const held = (list) => ({ shown: list });
const sweep = (main, targets, more = {}) =>
  sweepInboxes({ main, targets: () => targets, held, out: quiet, ...more });
const find = (dir, id) => listMessages(dir, { done: true }).find((m) => m.id === id);
const who = (session) => ({ session, started: STARTED });

describe("the inbox sweep", () => {
  it("posts mail filed with no pickup once, then shown to that session", async () => {
    const main = testTempDir("inbox-sweep-");
    const dir = sessionMailbox(main, SESSION, {});
    const m = filed(dir, "the tarts are cooling");
    const { calls, post } = spy();
    expect(await sweep(main, [target(main, SESSION, post)])).toEqual({
      posted: [{ session: SESSION, dir, ids: [m.id] }],
    });
    await sweep(main, [target(main, SESSION, post)]);
    expect(calls).toEqual([{ session: SESSION, ids: [m.id] }]);
    expect(isShownTo(find(dir, m.id), who(SESSION))).toBe(true);
    expect(find(dir, m.id).doneAt).toBeFalsy();
  });

  it("marks done what a reading that is done once shown was posted, a post carrying POST_MAX", async () => {
    const main = testTempDir("inbox-sweep-");
    const dir = sessionMailbox(main, SESSION, {});
    for (let i = 0; i <= POST_MAX; i++) filed(dir, `tray ${i}`);
    const { calls, post } = spy();
    await sweep(main, [target(main, SESSION, post, {}, { done: true })]);
    expect(calls[0].ids).toHaveLength(POST_MAX);
    expect(listMessages(dir).map((m) => m.text)).toEqual([`tray ${POST_MAX}`]);
  });

  it("releases a failed post and tries it again after the back-off, not before", async () => {
    const main = testTempDir("inbox-sweep-");
    const dir = sessionMailbox(main, SESSION, {});
    const m = filed(dir, "the oven is free");
    const backoff = new Map();
    const now = Date.now();
    const lines = [];
    const failed = spy({ ok: false, reason: "ECONNREFUSED" });
    const failing = target(main, SESSION, failed.post);
    await sweep(main, [failing], { backoff, now, out: (l) => lines.push(l) });
    expect(failed.calls).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect(find(dir, m.id).deliveredAt).toBeFalsy();
    const ok = spy();
    const unasked = { live: () => expect.fail("its liveness was read while it backs off") };
    const early = now + BACKOFF_FIRST_MS - 1000;
    await sweep(main, [target(main, SESSION, ok.post, unasked)], { backoff, now: early });
    expect(ok.calls).toEqual([]);
    await sweep(main, [target(main, SESSION, ok.post)], { backoff, now: early + 2000 });
    expect(ok.calls).toEqual([{ session: SESSION, ids: [m.id] }]);
    expect(readdirSync(claimsDirOf(main))).toEqual([]);
  });

  it("leaves what is held, where the reading may hold any, and a session's own send", async () => {
    const main = testTempDir("inbox-sweep-");
    const dir = sessionMailbox(main, SESSION, {});
    const kept = filed(dir, "held for the tender");
    filed(dir, "a note to myself", { from: { project: "sample", machine: "beta", session: SESSION } });
    const { calls, post } = spy();
    const none = { held: () => ({ shown: [] }) };
    await sweep(main, [target(main, SESSION, post, {}, { held: true })], none);
    expect(calls).toEqual([]);
    await sweep(main, [target(main, SESSION, post)], none);
    expect(calls).toEqual([{ session: SESSION, ids: [kept.id] }]);
  });

  it("gives a coordinator back what it sent its backlog chat just before the project shared another's (RISA-5878)", async () => {
    const main = testTempDir("inbox-sweep-");
    const dir = sessionMailbox(main, "coordinator", {});
    const from = { project: "sample", machine: "beta", session: "coordinator" };
    filed(dir, "a note to the project", { from });
    const back = filed(dir, "for the old chat", { from, session: "backlog" });
    const { calls, post } = spy();
    await sweep(main, [target(main, "coordinator", post)]);
    expect(calls).toEqual([{ session: "coordinator", ids: [back.id] }]);
  });

  it("asks a dead session for nothing, and one that fails keeps no other from its mail", async () => {
    const main = testTempDir("inbox-sweep-");
    const { calls, post } = spy();
    const lines = [];
    for (const name of ["prd-buns", "prd-scones", SESSION])
      filed(sessionMailbox(main, name, {}), `for ${name}`);
    const targets = [
      target(main, "prd-buns", post, { live: () => false }),
      target(main, "prd-scones", post, {
        live: () => {
          throw new Error("no reading");
        },
      }),
      target(main, SESSION, post),
    ];
    await sweep(main, targets, { out: (l) => lines.push(l) });
    expect(calls.map((c) => c.session)).toEqual([SESSION]);
    expect(lines[0]).toMatch(/prd-scones.*no reading/);
  });

  it(
    "posts what a process killed before its post claimed, and never again what one posted before it was killed",
    async () => {
      const main = testTempDir("inbox-sweep-");
      const box = (name) => sessionMailbox(main, name, {});
      const a = filed(box("prd-a"), "posted before the kill");
      const b = filed(box("prd-b"), "claimed, never posted");
      const hung = join(main, "hung");
      const script = join(main, "child.mjs");
      // prd-a's post goes; prd-b's never returns, so the child is killed between its claim and post.
      writeFileSync(
        script,
        `import { writeFileSync } from "node:fs";
const [mod, hung, main, a, b] = process.argv.slice(2);
const { sweepInboxes } = await import(mod);
setInterval(() => {}, 1000);
const target = (name, dir, post) => ({ name, started: "${STARTED}", live: () => true, readings: () => [{ dir, post }] });
const never = () => (writeFileSync(hung, ""), new Promise(() => {}));
const targets = () => [target("prd-a", a, async () => ({ ok: true })), target("prd-b", b, never)];
await sweepInboxes({ main, targets, held: (list) => ({ shown: list }), out: () => {} });
`,
      );
      const mod = pathToFileURL(join(import.meta.dirname, "inbox-sweep.ts")).href;
      const child = spawnGroup(process.execPath, [script, mod, hung, main, box("prd-a"), box("prd-b")], {
        stdio: "ignore",
        limit: 60,
      });
      const until = Date.now() + scaledWait(20_000);
      while (!existsSync(hung) && Date.now() < until) await new Promise((res) => setTimeout(res, 50));
      expect(existsSync(hung)).toBe(true);
      const claim = JSON.parse(readFileSync(join(claimsDirOf(main), "prd-b.json"), "utf8"));
      expect(find(box("prd-b"), b.id).deliveredAt).toBeTruthy();
      child.stopGroup();
      while (alive(claim.pid) && Date.now() < until) await new Promise((res) => setTimeout(res, 50));
      const { calls, post } = spy();
      await sweep(
        main,
        ["prd-a", "prd-b"].map((name) => target(main, name, post)),
      );
      expect(calls).toEqual([{ session: "prd-b", ids: [b.id] }]);
      expect(isShownTo(find(box("prd-a"), a.id), who("prd-a"))).toBe(true);
    },
    scaledWait(30_000),
  );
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
    const env = {
      ...process.env,
      RISA_MESSAGES_DIR: "",
      HOME: join(main, "home"),
      RISA_MACHINE_NAME: "alpha",
      RISA_HUB_URL: "",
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
    const dir = sessionMailbox(main, SESSION, {});
    /** One sweep over that session by POST, on the hub calls OPS or HUB. */
    const swept = (post, more = {}) =>
      sweep(main, [target(main, SESSION, post)], { hub: ops, stateDir, ...more });
    return { main, swept, box, list, dir };
  }

  it("posts a hub mailbox's mail once, and with a fresh note naming nothing unshown lists none", async () => {
    const { swept, box, list } = await moved("the scones are out");
    const { calls, post } = spy();
    await swept(post);
    await swept(post);
    expect(calls).toHaveLength(1);
    const m = await list();
    expect(calls[0].ids).toEqual([m.id]);
    expect(isShownTo(m, who(SESSION))).toBe(true);
    const asked = [];
    const counting = (op, args) => (asked.push(op), ops(op, args));
    writeNote(box, { [SESSION]: { open: 1, last: 1, unshown: [] } });
    await swept(post, { hub: counting });
    expect(asked).toEqual([]);
  });

  it("keeps the claim when the shown mark fails after the post, so it is never posted again (RISA-4257)", async () => {
    const { swept, list } = await moved("the jam is set");
    const failing = (op, args) => {
      if (op === "mailbox.shown" && args?.who) throw new Error("the hub went away");
      return ops(op, args);
    };
    const lines = [];
    const { calls, post } = spy();
    await swept(post, { hub: failing, out: (l) => lines.push(l) });
    expect(calls).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect((await list()).deliveredAt).toBeTruthy();
    await swept(post);
    expect(calls).toHaveLength(1);
  });

  it("releases its claim on the hub when the post fails", async () => {
    const { main, swept, list } = await moved("the bread is cooling");
    const lines = [];
    const { calls, post } = spy({ ok: false, reason: "ECONNREFUSED" });
    await swept(post, { out: (l) => lines.push(l) });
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
