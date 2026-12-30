// Pictures sent with a phone message, whole (message-pictures, RISA-6059): the console's send at the courier's socket,
// the hub, the courier (with its real facts, `courier-facts.ts`), its fetch and the files here, and the session's own hook,
// played by the test. The files are fictional.
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { png } from "../messaging/console-fixture.ts";
import { hashOf } from "../messaging/hub-pictures.ts";
import { picturesDir, savePicture } from "../messaging/picture-files.ts";
import { HubDown } from "../store/hub-db.ts";
import { call, db, machine, soon, stateOf, useCourierHub } from "../test-support/courier-fixture.ts";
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

  it("is one whose call the hub cuts off time and again, so that the message goes on", async () => {
    const m = await machine();
    await m.start({
      seam: async (on, op, args) => {
        if (op === "console.picture" && args.n === 0) throw new HubDown("the line is slow");
        return call(on, op, args);
      },
    });
    const [text, first, second] = await given(m, async () => {});
    expect([text, [first]]).toEqual(["look", lineWith("Picture 1", "lost")]);
    expect(filesIn(second)).toEqual([BUN]);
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
