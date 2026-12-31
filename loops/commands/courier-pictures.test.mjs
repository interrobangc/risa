// Pictures sent with a phone message, whole (message-pictures, RISA-6059): the console's send at the courier's socket,
// the hub, the courier (with its real facts, `courier-facts.ts`), its fetch and the files here, and the session's own hook,
// played by the test. The files are fictional.
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { png } from "../messaging/console-fixture.ts";
import { MAX_CONSOLE_ID } from "../messaging/console-send.ts";
import { courierSocket } from "../messaging/door.ts";
import { MAX_CONSOLE_TEXT } from "../messaging/hub-console.ts";
import { hashOf } from "../messaging/hub-pictures.ts";
import { picturesDir, savePicture } from "../messaging/picture-files.ts";
import { ANSWER_MS, take } from "../sessions/chat-take.ts";
import { HubDown, connect } from "../store/hub-db.ts";
import { call, db, hub, machine, soon, stateOf, useCourierHub } from "../test-support/courier-fixture.ts";
import { lineWith } from "../test-support/line-with.ts";

useCourierHub();

const LOAF = png("a loaf");
const BUN = png("a bun");
/** How many pictures of message ID the hub holds. */
const onHub = async (/** @type {string} */ id) =>
  (await db.query("select n from console_pictures where message = $1", [id])).length;
/** The files the lines of TEXT name, read. */
const filesIn = (/** @type {string} */ text) =>
  text
    .split("\n")
    .filter((l) => l.includes("/"))
    .map((l) => readFileSync(l.slice(l.indexOf("/"))));

describe("a message with pictures", () => {
  it("reaches a session with a path to each, and the hub keeps none", async () => {
    const m = await machine();
    const scout = await m.session();
    await m.start();
    const id = await m.sendPictures([LOAF, BUN], { text: "which is burnt?" });
    await soon(scout.flag).toBe(true);
    const [text] = await scout.take();
    expect(text).toContain("which is burnt?");
    expect(filesIn(text)).toEqual([LOAF, BUN]);
    expect(await onHub(id)).toBe(0);
    expect((await stateOf(id)).state).toBe("claimed");
  });

  it("may be pictures alone", async () => {
    const m = await machine();
    const scout = await m.session();
    await m.start();
    await m.sendPictures([LOAF], { text: "" });
    await soon(scout.flag).toBe(true);
    const [text] = await scout.take();
    expect(text.split("\n")).toHaveLength(1);
    expect(filesIn(text)).toEqual([LOAF]);
  });

  it("waits for its pictures alone: mail for another session is given meanwhile, and its own later mail after it", async () => {
    const m = await machine();
    const [scout, cook] = [await m.session("scout"), await m.session("cook")];
    /** @type {() => void} */
    let go = () => {};
    const held = new Promise((done) => (go = () => done(null)));
    const { called } = await m.start({
      seam: async (on, op, args) => {
        if (op === "console.picture") await held;
        return call(on, op, args);
      },
    });
    await m.sendPictures([LOAF], { text: "look" });
    await soon(() => called).toContain("console.picture");
    await m.send("later");
    await m.send("for the cook", { to: "cook" });
    await soon(cook.flag).toBe(true);
    expect(await cook.take()).toEqual(["for the cook"]);
    expect(scout.flag()).toBe(false);
    expect(await scout.take()).toEqual([]);
    go();
    await soon(scout.flag).toBe(true);
    const [first, second] = await scout.take();
    expect([filesIn(first), second]).toEqual([[LOAF], "later"]);
  });

  it("keeps a picture whose calls the hub cuts off time and again, and gives it once they go through", async () => {
    const m = await machine();
    const scout = await m.session();
    let cuts = 0;
    await m.start({
      seam: async (on, op, args) => {
        // The first piece comes, the next is cut off.
        if (op === "console.picture" && args.from > 0 && cuts++ < 3)
          // The last as one that a send's own time-out cancelled.
          throw cuts < 3
            ? new HubDown("the line is slow")
            : Object.assign(new Error("canceling statement due to user request"), { code: "57014" });
        return call(on, op, args);
      },
    });
    const large = png("a loaf", 600 * 1024);
    await m.sendPictures([large], { text: "look" });
    await soon(scout.flag).toBe(true);
    const [text] = await scout.take();
    expect(filesIn(text)).toEqual([large]);
    expect(cuts).toBeGreaterThan(3);
  });

  it("holds up no other's once it is cancelled, however its own calls fail", async () => {
    const m = await machine();
    const cook = await m.session("cook");
    await m.session("scout");
    let id = "";
    let tries = 0;
    await m.start({
      seam: async (on, op, args) => {
        if (op === "console.picture" && args.id === id && ++tries) throw new HubDown("the line is down");
        return call(on, op, args);
      },
    });
    id = `${m.project}-failing`;
    await m.sendPictures([LOAF], { id });
    await soon(() => tries > 0).toBe(true);
    await m.sendPictures([BUN], { to: "cook" });
    const [{ sent_at }] = await db.query("select sent_at from console_mail where id = $1", [id]);
    const gone = { id, project: m.project, sentAt: new Date(sent_at).toISOString() };
    expect(await call(db, "console.cancel", gone)).toMatchObject({ state: "cancelled" });
    await soon(cook.flag).toBe(true);
    expect(filesIn((await cook.take())[0])).toEqual([BUN]);
  });

  it("is taken whole by a session's hook when it is the largest there can be", async () => {
    const m = await machine();
    const scout = await m.session();
    await m.start();
    const id = `${m.project}-`.padEnd(MAX_CONSOLE_ID, "x").slice(0, MAX_CONSOLE_ID);
    const text = "x".repeat(MAX_CONSOLE_TEXT);
    await m.sendPictures([LOAF, BUN, LOAF, BUN], { id, text });
    await soon(scout.flag).toBe(true);
    const given = await take(scout.run, String(scout.file().conversation), m.env, "token-largest");
    expect(given?.text).toContain(text);
    expect(filesIn(String(given?.text))).toEqual([LOAF, BUN, LOAF, BUN]);
  });

  it.runIf(process.env.RISA_TEST_PG_URL)(
    "being fetched holds up no take: that is another connection's, and answers within a hook's time",
    async () => {
      const m = await machine();
      const [scout, cook] = [await m.session("scout"), await m.session("cook")];
      const holder = await connect(hub.url);
      const LOCK = "select pg_advisory_xact_lock(hashtext($1))";
      /** @type {() => void} */
      let go = () => {};
      const released = new Promise((done) => (go = () => done(null)));
      const held = holder.tx(async (t) => {
        await t.query(LOCK, [m.project]);
        await released;
      });
      onTestFinished(async () => {
        go();
        await held;
        await holder.end();
      });
      const { called } = await m.start({
        connectTo: () => connect(hub.url),
        seam: async (on, op, args) => {
          // Its connection waits in the database, as one with a slow answer does.
          if (op === "console.picture") await on.query(LOCK, [m.project]);
          return call(on, op, args);
        },
      });
      await soon(() => existsSync(courierSocket(m.env))).toBe(true);
      await m.sendPictures([LOAF]);
      await soon(() => called).toContain("console.picture");
      await m.send("for the cook", { to: "cook" });
      await soon(cook.flag).toBe(true);
      expect(await cook.take({}, ANSWER_MS)).toEqual(["for the cook"]);
      expect(scout.flag()).toBe(false);
      go();
      await soon(scout.flag).toBe(true);
    },
  );

  it("is given once by a courier started after another stopped between the fetch and the take", async () => {
    const m = await machine();
    const scout = await m.session();
    const first = await m.start();
    const id = await m.sendPictures([LOAF]);
    await soon(scout.flag).toBe(true);
    await first.stop();
    expect(await onHub(id)).toBe(1);
    const next = await m.start();
    await soon(() => next.called).toContain("console.picture");
    const given = [];
    await soon(async () => given.push(...(await scout.take()))).toBe(1);
    expect(filesIn(given[0])).toEqual([LOAF]);
    expect(await scout.take()).toEqual([]);
  });
});

describe("a lost picture", () => {
  /** What scout is given of a message with two pictures. */
  const given = async (/** @type {any} */ m, /** @type {(id: string) => Promise<void>} */ meanwhile) => {
    const id = await m.sendPictures([LOAF, BUN], { text: "look" });
    await meanwhile(id);
    const scout = await m.session();
    await soon(scout.flag).toBe(true);
    const [text] = await scout.take();
    return text.split("\n");
  };
  const BOTH_LOST = ["look", lineWith("Picture 1", "lost"), lineWith("Picture 2", "lost")];

  it("is said in its message where a crash of the database emptied the table", async () => {
    const m = await machine();
    await m.start();
    const empty = (/** @type {string} */ id) =>
      db.query("delete from console_pictures where message = $1", [id]);
    expect(await given(m, empty)).toEqual(BOTH_LOST);
  });

  it("is said where it can't be saved here, and logged", async () => {
    const m = await machine();
    const { lines } = await m.start();
    writeFileSync(picturesDir(m.env), "not a folder");
    expect(await given(m, async () => {})).toEqual(BOTH_LOST);
    expect(lines).toEqual(lineWith("picture 1", "is lost"));
  });
});

it("a courier removes the old copies here as it starts, the hub down too", async () => {
  const m = await machine();
  mkdirSync(picturesDir(m.env), { recursive: true });
  const save = (/** @type {string} */ id) =>
    savePicture(id, 0, { type: "image/png", sha256: hashOf(LOAF) }, LOAF, m.env);
  const [old, young] = [save("old"), save("young")];
  const at = new Date(Date.now() - 8 * 86_400_000);
  utimesSync(old, at, at);
  await m.start({
    connectTo: async () => {
      throw new HubDown("nobody answers");
    },
  });
  await soon(() => existsSync(dirname(old))).toBe(false);
  expect(existsSync(join(young))).toBe(true);
});
