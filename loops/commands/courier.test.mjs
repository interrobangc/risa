// The courier (`courier.ts`) with its real facts, run files, socket and hub (one freshHub for the file), and the session's own hook
// played by the test (courier-fixture.ts). The courier's own process is courier-process.test.mjs's.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KEY_TEXT, envelope } from "../messaging/console-fixture.ts";
import { askCourier } from "../messaging/door.ts";
import { closeRun } from "../sessions/chat-close.ts";
import * as chat from "../sessions/chat-run.ts";
import { writeRecord } from "../sessions/door.ts";
import { HubDown } from "../store/hub-db.ts";
import {
  beatOf,
  call,
  claim,
  db,
  machine,
  soon,
  stateOf,
  useCourierHub,
} from "../test-support/courier-fixture.ts";
import { lineWith } from "../test-support/line-with.ts";
import { courierFacts } from "./courier-facts.ts";

const CONSOLE_OPS = /^(console|courier)\./;

useCourierHub();
/** Whether a connection opened with ENV is the sent files' loop's, which opens one at once: its calls may take longer. */
const isFiles = (/** @type {any} */ env) => env.RISA_HUB_QUERY_SECS === "120";

describe("a message for a session here", () => {
  it("wakes it with no text, is given once as the user's word, and is done at its Stop", async () => {
    const m = await machine();
    const scout = await m.session();
    const { stop } = await m.start();
    const id = await m.send();
    await soon(scout.flag).toBe(true);
    await soon(() => scout.wakes.length).toBeGreaterThan(0);
    expect(scout.wakes.join()).not.toContain("oven");
    chat.openTurn(scout.run, "t1");
    expect(await scout.take()).toEqual(["is the oven hot?"]);
    expect(await stateOf(id)).toMatchObject({ state: "claimed", machine: m.name, session: "scout" });
    await soon(scout.flag).toBe(false);
    expect(await scout.take()).toEqual([]);
    chat.endTurn(scout.run);
    await stop();
    expect((await stateOf(id)).unansweredAt).toBeNull();
  });

  it("with a bad signature is rejected and never handed on; with no key here it is a claim", async () => {
    const m = await machine();
    const scout = await m.session();
    await m.start();
    const forged = await m.send("open the till", { sig: "0".repeat(64) });
    const good = await m.send("close the till");
    expect(await scout.take()).toEqual(["close the till"]);
    await soon(async () => (await stateOf(forged)).state).toBe("rejected");
    expect(scout.file().claimed.map((c) => c.id)).toEqual([good]);

    const keyless = await machine({ key: false });
    const cook = await keyless.session("cook");
    await keyless.start();
    await keyless.send("hello", { to: "cook", sig: "0".repeat(64) });
    const { sessions: folder, launch } = cook.run;
    const token = "a-claim";
    chat.beginTake(cook.run, token);
    const conversation = String(cook.file().conversation);
    const ask = { folder, name: "cook", launch, conversation, token, room: 9_000 };
    expect(await askCourier({ ask: "take", ...ask }, { timeoutMs: 20_000, env: keyless.env })).toMatchObject({
      word: "claim",
      messages: [{ text: "hello" }],
    });
  });

  it("beside a bad signature the hub wouldn't reject is never given: a pass rejects the one and tells the other", async () => {
    const m = await machine();
    const scout = await m.session();
    const forged = await m.send("open the till", { sig: "0".repeat(64) });
    const good = await m.send("close the till");
    const cut = await m.start({
      seam: async (on, op, args) => {
        if (op === "console.reject") throw new HubDown("the line was cut");
        return call(on, op, args);
      },
    });
    expect(await scout.take()).toEqual(lineWith("hub", "answer"));
    expect([Object.keys(scout.file().takes), scout.file().claimed]).toEqual([[scout.token()], []]);
    await cut.stop();
    scout.age(11_000);
    await m.start();
    await soon(async () => (await stateOf(good)).unansweredAt).toBeTruthy();
    expect(await stateOf(forged)).toMatchObject({ state: "rejected", unansweredAt: null });
    await soon(() => scout.file().takes).toEqual({});
  });

  it("beside a bad signature in a take slower than its hook is judged only once that take is over", async () => {
    const m = await machine();
    const scout = await m.session();
    const forged = await m.send("open the till", { sig: "0".repeat(64) });
    const good = await m.send("close the till");
    /** @type {() => void} */
    let go = () => {};
    const held = new Promise((done) => (go = () => done(null)));
    let rejects = 0;
    const { called } = await m.start({
      seam: async (on, op, args) => {
        if (op === "console.reject" && !rejects++) throw new HubDown("the line was cut");
        const answer = await call(on, op, args);
        if (op === "console.take") await held;
        return answer;
      },
    });
    const took = scout.take();
    await soon(() => called).toContain("console.take");
    chat.dropTake(scout.run, scout.token());
    // Two passes at least, which leave it alone.
    const passes = () => called.filter((op) => op === "console.queued").length;
    const before = passes();
    await soon(passes).toBeGreaterThan(before + 2);
    expect(called).not.toContain("console.taken");
    go();
    expect(await took).toEqual(lineWith("hub", "answer"));
    await soon(async () => (await stateOf(good)).unansweredAt).toBeTruthy();
    expect(await stateOf(forged)).toMatchObject({ state: "rejected", unansweredAt: null });
  });

  it("is told as unanswered when its session crashed, and what waits is left queued", async () => {
    const m = await machine();
    const scout = await m.session();
    await m.start();
    const held = await m.send();
    await scout.take();
    const waits = await m.send("later");
    writeRecord(m.sessions, "scout", { ended: new Date().toISOString() });
    await soon(async () => (await stateOf(held)).unansweredAt).toBeTruthy();
    expect((await stateOf(waits)).state).toBe("queued");
    await soon(() => scout.file()).toBeNull();
  });

  it("is sent, looked up and cancelled by the console here, over the courier's socket", async () => {
    const m = await machine();
    await m.start();
    const ask = (/** @type {any} */ request) => askCourier(request, { timeoutMs: 20_000, env: m.env });
    const e = envelope({ project: m.project, to: "nobody" });
    expect((await ask({ ask: "send", envelope: e })).state).toBe("queued");
    expect((await ask({ ask: "lookup", id: e.id })).state).toBe("queued");
    expect((await ask({ ask: "cancel", id: e.id, project: m.project, sentAt: e.sentAt })).state).toBe(
      "cancelled",
    );
    await expect(ask({ ask: "send", envelope: { ...e, text: "" } })).rejects.toThrow("needs its text");
    await expect(ask({ ask: "sing" })).rejects.toThrow('no "sing"');
    await expect(ask({ ask: "lookup", id: e.id, v: 9 })).rejects.toThrow("unknown version 9");
  });
});

describe("a session that takes nothing", () => {
  it("is one on another name's conversation, owned from its binding with no mail sent", async () => {
    const m = await machine();
    const scout = await m.session("scout", { conversation: `shared-${m.project}` });
    const { stop } = await m.start();
    await soon(() => scout.file().owner).toBe("ours");
    const cook = await m.session("cook", { conversation: `shared-${m.project}` });
    const id = await m.send("hello", { to: "cook" });
    await soon(() => cook.file().owner).toMatchObject({ name: "scout" });
    expect(await cook.take()).toBe("owned");
    expect(cook.flag()).toBe(false);
    expect((await stateOf(id)).state).toBe("queued");
    // A courier beats as it starts.
    await stop();
    await m.start();
    const { runs } = await beatOf(m.name);
    expect(runs).toMatchObject([{ name: "cook", otherOwner: `${m.project}/scout` }, { name: "scout" }]);
  });

  it("is one being replaced, ended, closing, not its name's launch, or on another machine's topic", async () => {
    const m = await machine();
    const topic = "ovens";
    const lead = await m.session(`prd-${topic}`);
    const names = ["rotating", "ended", "closing", "older", "oldest"];
    const [rotating, ended, closing, older, oldest] = [
      await m.session("rotating"),
      await m.session("ended"),
      await m.session("closing"),
      await m.session("older"),
      await m.session("oldest"),
    ];
    await claim(m.project, topic, "pantry");
    await m.start({ beatMs: 100 });
    writeRecord(m.sessions, "rotating", { rotating: true });
    writeRecord(m.sessions, "ended", { ended: new Date().toISOString() });
    // Signed off, and still in its last turn: its name is no older launch's yet.
    writeRecord(m.sessions, "oldest", { launchId: "launch-newer", bye: new Date().toISOString() });
    writeRecord(m.sessions, "older", { launchId: "launch-newer" });
    const ids = [];
    for (const to of [...names, `prd-${topic}`]) ids.push(await m.send("hello", { to }));
    expect(await rotating.take()).toBe("rotating");
    // Its run file goes at the next pass, with nothing left in it.
    expect(await ended.take()).toMatch(/^(ended|unbound)$/);
    expect(await older.take()).toEqual(lineWith("another launch"));
    expect(await oldest.take()).toEqual(lineWith("another launch"));
    expect(await lead.take()).toEqual(lineWith("pantry", "topic"));
    closeRun(m.sessions, "closing");
    expect(await closing.take()).toBe("closing");
    for (const id of ids) expect((await stateOf(id)).state).toBe("queued");
    expect(rotating.file()?.takes ?? {}).toEqual({});
    // The hub is told why at the next beat, so that the console sends such a one its message another way.
    await soon(async () =>
      (await beatOf(m.name)).runs.find((/** @type {any} */ r) => r.name === "rotating"),
    ).toMatchObject({ closed: "rotating" });
    // The machine whose claim holds it does take.
    await claim(m.project, "loaves", m.name);
    const own = await m.session("prd-loaves");
    await m.send("hello", { to: "prd-loaves" });
    expect(await own.take()).toEqual(["hello"]);
  });

  it("is one of a program without phone chat, or a Codex one of an older release: refused here, left queued where another machine runs the topic", async () => {
    const m = await machine();
    await m.session("scout", { record: { cli: "codex" } });
    await m.session("prd-ovens", { record: { cli: "codex" } });
    await claim(m.project, "ovens", "pantry");
    // Sent before the hub has heard what runs here: from then on it refuses such a message itself.
    const here = await m.send();
    const there = await m.send("hello", { to: "prd-ovens" });
    await m.start();
    await soon(async () => await stateOf(here)).toMatchObject({
      state: "refused",
      reason: expect.stringMatching(/\bCodex\b/),
    });
    expect((await stateOf(there)).state).toBe("queued");
  });
});

describe("a take cut off", () => {
  /** The hub's calls with console.take failing before (the first COUNT times) or after its commit. */
  const lossy = (/** @type {"before" | "after"} */ when) => {
    let lost = false;
    return async (/** @type {any} */ on, /** @type {string} */ op, /** @type {any} */ args) => {
      if (op !== "console.take" || lost) return call(on, op, args);
      lost = true;
      if (when === "after") await call(on, op, args);
      throw new HubDown("the line was cut");
    };
  };

  it("before the claim: the mail stays queued for the next hook, and no take is made twice", async () => {
    const m = await machine();
    const scout = await m.session();
    const first = await m.send("first");
    const cut = await m.start({ seam: lossy("before") });
    expect(await scout.take()).toEqual(lineWith("hub", "answer"));
    const second = await m.send("second");
    expect(Object.keys(scout.file().takes)).toHaveLength(1);
    await cut.stop();
    // Another courier, a minute on: the take was never made.
    scout.age(61_000);
    const next = await m.start();
    await soon(() => scout.file().takes).toEqual({});
    expect(next.called).not.toContain("console.take");
    expect(await scout.take()).toEqual(["first", "second"]);
    for (const id of [first, second]) expect((await stateOf(id)).unansweredAt).toBeNull();
  });

  it("whose session's lock is held holds up no other session, and is settled once that is free", async () => {
    const m = await machine();
    const scout = await m.session("scout");
    const cook = await m.session("cook");
    chat.beginTake(scout.run, "token-lost");
    scout.age(61_000);
    const lock = join(m.home, "bakery", ".loops", ".chat", "scout", "lock");
    mkdirSync(lock);
    // With a connection of its own the start waits for no whole pass, which the lock keeps from coming.
    await m.start({ connectTo: async () => ({ ...db, end: async () => {}, abort: undefined }) });
    await m.send("for the cook", { to: "cook" });
    await soon(() => cook.flag()).toBe(true);
    expect(await cook.take()).toEqual(["for the cook"]);
    expect(Object.keys(scout.file().takes)).toHaveLength(1);
    rmSync(lock, { recursive: true });
    await soon(() => scout.file().takes).toEqual({});
  });

  it.each([false, true])(
    "after the claim: the message is told as unanswered and never given (its hook gave up first: %s)",
    async (gaveUp) => {
      const m = await machine();
      const scout = await m.session();
      const id = await m.send();
      const cut = await m.start({ seam: lossy("after") });
      expect(await scout.take()).toEqual(lineWith("hub", "answer"));
      if (gaveUp) chat.dropTake(scout.run, scout.token());
      await cut.stop();
      scout.age(11_000);
      await m.start();
      await soon(async () => (await stateOf(id)).unansweredAt).toBeTruthy();
      await soon(() => [scout.file().takes, scout.file().left]).toEqual([{}, []]);
      expect(await scout.take()).toEqual([]);
    },
  );

  it("by the hub going away while it is asked gives nothing, and all goes on over a new connection", async () => {
    const m = await machine();
    const scout = await m.session();
    let connections = 0;
    let gone = false;
    const connectTo = async (/** @type {any[]} */ ...[, { env }]) => {
      if (isFiles(env)) return { ...db, end: async () => {}, abort: undefined };
      const first = ++connections === 1;
      gone = false;
      const end = async () => {
        if (first) throw new Error("the socket is stuck");
      };
      return { ...db, end, abort: undefined };
    };
    const seam = async (/** @type {any} */ on, /** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "console.take" && connections === 1) gone = true;
      if (gone) throw new HubDown("the server went away");
      return call(on, op, args);
    };
    const { lines } = await m.start({ connectTo: /** @type {any} */ (connectTo), seam });
    await m.send();
    await soon(scout.flag).toBe(true);
    expect(await scout.take()).toEqual(lineWith("hub", "answer"));
    await soon(() => connections).toBe(2);
    expect(lines).toEqual(lineWith("connection", "the socket is stuck"));
    scout.age(61_000);
    await soon(() => scout.file().takes).toEqual({});
    await soon(async () => await scout.take()).toEqual(["is the oven hot?"]);
  });

  it("with the hub down gives nothing, and all goes on once it is back", async () => {
    const m = await machine();
    const scout = await m.session();
    let up = false;
    const connectTo = async () => {
      if (!up) throw new HubDown("nobody answers");
      return { ...db, end: async () => {}, abort: undefined };
    };
    const { lines } = await m.start({ connectTo });
    await m.send();
    await soon(() => lines.join()).toContain("nobody answers");
    expect(await scout.take()).toEqual(lineWith("hub", "down"));
    expect(scout.file().takes).toEqual({});
    up = true;
    await soon(scout.flag).toBe(true);
    expect(await scout.take()).toEqual(["is the oven hot?"]);
  });
});

it("a connection that fails to close is told, whatever lost it and as the courier stops", async () => {
  const m = await machine();
  const fault = (/** @type {string} */ code) => Object.assign(new Error(`no answer: ${code}`), { code });
  let connections = 0;
  const connectTo = async (/** @type {any[]} */ ...[, { env }]) => {
    if (isFiles(env)) return { ...db, end: async () => {}, abort: undefined };
    connections += 1;
    const end = async () => {
      throw fault("ETIMEDOUT");
    };
    return { ...db, end, abort: undefined };
  };
  let lost = false;
  const seam = async (/** @type {any} */ on, /** @type {string} */ op, /** @type {any} */ args) => {
    if (!lost && !op.startsWith("files.")) {
      lost = true;
      throw new HubDown("the hub went away", { cause: fault("ETIMEDOUT") });
    }
    return call(on, op, args);
  };
  const { lines, stop } = await m.start({ connectTo: /** @type {any} */ (connectTo), seam });
  await soon(() => connections).toBe(2);
  await soon(() => lines).toContain("serving");
  const told = "the hub's connection didn't close: no answer: ETIMEDOUT";
  expect(lines.filter((l) => l === told)).toHaveLength(1);
  await stop();
  expect(lines.filter((l) => l === told)).toHaveLength(2);
});

describe("the courier's own row", () => {
  it("is all it writes with no project switched on, and tells what runs here and whose key it has", async () => {
    const m = await machine({ on: false });
    const scout = await m.session();
    const { called } = await m.start();
    await soon(async () => (await beatOf(m.name))?.runs?.length).toBe(1);
    const row = await beatOf(m.name);
    expect(row.runs).toMatchObject([
      { project: m.project, name: "scout", chat: true, mayTake: true, idle: true },
    ]);
    expect(row.key_print).toMatch(/^[0-9a-f]{12}$/);
    expect(KEY_TEXT).not.toContain(row.key_print);
    expect(new Set(called.filter((op) => CONSOLE_OPS.test(op)))).toEqual(
      new Set(["console.queued", "console.expire", "courier.beat"]),
    );
    expect([scout.file().owner, scout.flag()]).toEqual([null, false]);
  });
});

it("a run file that can't be read costs its own session alone, and the project is told of it once", async () => {
  const m = await machine();
  const cook = await m.session("cook");
  const lost = '{"v":1,"takes":{"t":null},"claimed":[],"left":[]}';
  const bare = '{"v":1,"takes":{},"claimed":[],"left":[]}';
  const odd = [
    { claimed: [{ id: "m", token: "k", at: 1, held: { toString: null } }] },
    { conversation: "", transcript: "talk.jsonl" },
    { waited: {} },
    { conversation: "a\0b" },
    { conversation: "\ud800" },
    { takes: { "a\0b": { at: 1 } } },
  ].map((over) => (/** @type {object} */ file) => JSON.stringify({ ...file, ...over }));
  /** Each way a file can't be read, a session's each: its file's path and a message that waits for it. */
  const broken = [];
  for (const [i, text] of ['{"v":1,"ma', "{}", lost, bare, ...odd].entries()) {
    const name = `scout-${i}`;
    const scout = await m.session(name);
    const path = join(m.home, "bakery", ".loops", ".chat", name, `${scout.run.launch}.json`);
    writeFileSync(path, typeof text === "string" ? text : text(scout.file()));
    broken.push({ name, path, waits: await m.send("for the scout", { to: name }) });
  }
  const id = await m.send("for the cook", { to: "cook" });
  /** @type {{ path: string, name: string }[]} */
  const told = [];
  const { called } = await m.start({
    tellBad: async (_folder, file) => {
      told.push(file);
      if (told.length === 1) throw new Error("no store");
    },
  });
  await soon(() => cook.flag()).toBe(true);
  expect(await cook.take()).toEqual(["for the cook"]);
  const passes = () => called.filter((op) => op === "console.queued").length;
  const before = passes();
  await soon(passes).toBeGreaterThan(before + 3);
  // One that couldn't be told is tried again only minutes later.
  const byName = (/** @type {{ name: string }} */ a, /** @type {{ name: string }} */ b) =>
    a.name.localeCompare(b.name);
  expect(told.sort(byName)).toMatchObject(broken.map(({ name, path }) => ({ name, path })).sort(byName));
  for (const { waits } of broken) expect((await stateOf(waits)).state).toBe("queued");
  expect((await stateOf(id)).state).not.toBe("queued");
});

it("a run file that can't be read is one report in its project, over a restart of the courier too", async () => {
  const m = await machine();
  const file = { name: "scout", path: join(m.home, "l1.json"), why: "it isn't a run file", at: 5 };
  for (const at of [5, 5, 6])
    await courierFacts({ env: m.env, log: () => {} }).tellBad(m.sessions, { ...file, at });
  const asks = readdirSync(join(m.home, "bakery", ".loops", ".asks")).filter((f) => /^a\d+\.json$/.test(f));
  expect(asks).toHaveLength(2);
});
