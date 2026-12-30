// `risa tidy` and the pictures sent with phone messages (message-pictures, RISA-6059): what it lists and removes in a
// temp home and on one freshHub, and with a hub that can't be reached. Each step ends its connection before the next,
// as a PGlite folder opens in one process at a time.
import { existsSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { tidy } from "../build/tidy.ts";
import { pictured, png, switchedProject, takeAsk } from "../messaging/console-fixture.ts";
import { hashOf } from "../messaging/hub-pictures.ts";
import { picturesDir, savePicture } from "../messaging/picture-files.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { act } from "./tidy-acts.ts";
import { collectPictures } from "./tidy-sources-machine.ts";

const HOUR = 3_600_000;
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const LOAF = png("a loaf");

let dir = "";
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
beforeAll(async () => {
  dir = tempDir("tidy-pictures-");
  hub = await freshHub(join(dir, "hub"));
});
afterAll(async () => {
  await hub?.drop();
  removeTemp(dir);
});

/** FN over a connection of its own. */
async function onHub(/** @type {(db: any) => Promise<any>} */ fn) {
  const db = await connect(hub.url);
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

/** A home on the hub at URL with an old message's picture, a young one, and an old half-written file beside that. */
function home(/** @type {string} */ url) {
  const HOME = testTempDir("tidy-pictures-home-");
  const env = childEnv({ HOME, RISA_MACHINE_CONFIG: join(HOME, "machine.json"), RISA_HUB_URL: url });
  const save = (/** @type {string} */ id) =>
    savePicture(id, 0, { type: "image/png", sha256: hashOf(LOAF) }, LOAF, env);
  const [old, young] = [save("old"), save("young")];
  const half = join(dirname(young), "2.png.0a1b.part");
  writeFileSync(half, "x");
  const age = (/** @type {string} */ path, /** @type {number} */ ms) =>
    utimesSync(path, new Date(Date.now() - ms), new Date(Date.now() - ms));
  age(old, 8 * 24 * HOUR);
  age(half, 2 * HOUR);
  return { env, old: dirname(old), young, half };
}

it(
  "lists and removes an old copy, an old half-written file and a stray on the hub, and never one that waits",
  async () => {
    const { env, old, young, half } = home(hub.url);
    const [waits, stray] = await onHub(async (db) => {
      const project = await switchedProject(db);
      const sent = [pictured([LOAF], { project }), pictured([LOAF], { project, to: "cook" })];
      for (const { e, data } of sent) await OPS["console.send"](db, { ...e, data });
      // Taken by an older release, which leaves its pictures.
      await db.query("update console_mail set state = 'claimed' where id = $1", [sent[1].e.id]);
      return sent.map((m) => m.e);
    });
    // Fetched already, a day ago.
    const here = savePicture(waits.id, 0, waits.pictures[0], LOAF, env);
    utimesSync(here, new Date(Date.now() - 24 * HOUR), new Date(Date.now() - 24 * HOUR));
    const { safe, kept } = tidy({ pictures: collectPictures({ env }) });
    expect(kept).toEqual([]);
    expect(safe.map((f) => f.kind).sort()).toEqual(["picture", "picture", "picture-strays"]);
    expect(
      safe
        .filter((f) => f.kind === "picture")
        .map((f) => f.target)
        .sort(),
    ).toEqual([old, half].sort());

    expect(act(safe, dir, [], env)).toBe(0);
    expect([old, half, young, here].map((p) => existsSync(p))).toEqual([false, false, true, true]);
    await onHub(async (db) => {
      const left = await db.query("select message from console_pictures");
      expect(left.map((/** @type {any} */ r) => r.message)).toEqual([waits.id]);
      const ask = takeAsk(waits.project, { ready: [waits.id] });
      expect((await OPS["console.take"](db, ask)).messages).toMatchObject([{ id: waits.id }]);
      expect((await OPS["console.lookup"](db, stray)).state).toBe("claimed");
    });
    expect(tidy({ pictures: collectPictures({ env }) })).toEqual({ safe: [], ask: [], kept: [] });
  },
  scaledWait(60_000),
);

it("cleans the files with the hub down, and says that its strays are unread; with no hub it says nothing", () => {
  const { env, old, half } = home(DEAD);
  const { safe, kept } = tidy({ pictures: collectPictures({ env }) });
  expect(kept).toMatchObject([{ kind: "picture", target: expect.stringContaining("hub") }]);
  expect(act(safe, dir, [], env)).toBe(0);
  expect([existsSync(old), existsSync(half)]).toEqual([false, false]);
  expect(readdirSync(picturesDir(env))).toHaveLength(1);
  const alone = { ...env, RISA_HUB_URL: "" };
  expect(tidy({ pictures: collectPictures({ env: alone }) })).toEqual({ safe: [], ask: [], kept: [] });
});
