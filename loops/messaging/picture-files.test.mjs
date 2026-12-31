// The pictures saved on a machine (picture-files.ts), in a temp home: what is saved, and what goes when.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { png } from "./console-fixture.ts";
import { hashOf } from "./hub-pictures.ts";
import { dropStalePictures, picturesDir, savePicture, stalePictures } from "./picture-files.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LOAF = png("a loaf");
const PICTURE = { type: /** @type {const} */ ("image/png"), sha256: hashOf(LOAF) };

/** A home with nothing in it: `save` saves the loaf for message ID, `age` dates PATH back. */
function home() {
  const dir = testTempDir("pictures");
  const env = childEnv({ HOME: dir, RISA_MACHINE_CONFIG: join(dir, "machine.json") });
  return {
    env,
    root: picturesDir(env),
    save: (id = "m1", n = 0) => savePicture(id, n, PICTURE, LOAF, env),
    age: (/** @type {string} */ path, /** @type {number} */ ms) => {
      const at = new Date(Date.now() - ms);
      utimesSync(path, at, at);
    },
  };
}

describe("a saved picture", () => {
  it("reads back whole, for this user alone; one with another hash isn't saved", () => {
    const h = home();
    const path = h.save();
    expect(readFileSync(path)).toEqual(LOAF);
    expect([statSync(path).mode & 0o777, statSync(dirname(path)).mode & 0o777]).toEqual([0o600, 0o700]);
    expect(readdirSync(dirname(path))).toEqual(["1.png"]);
    expect(() => savePicture("m2", 0, PICTURE, png("a bun"), h.env)).toThrow();
    expect(existsSync(join(h.root, hashOf("m2").slice(0, 16)))).toBe(false);
  });

  it("stays inside the folder whatever its message's id is, each message's apart", () => {
    const h = home();
    const paths = ["..", ".", "a:b"].map((id) => h.save(id));
    for (const p of paths) expect(relative(h.root, p)).toMatch(/^[0-9a-f]{16}\/1\.png$/);
    expect(new Set(paths).size).toBe(3);
  });
});

describe("what is stale", () => {
  it("is a message's folder 7 days after its last write, and none before", () => {
    const h = home();
    expect(stalePictures(h.env)).toEqual([]);
    const [young, old, half] = [h.save("young"), h.save("old"), h.save("half")];
    const later = h.save("half", 1);
    h.age(young, DAY);
    h.age(old, 7 * DAY + HOUR);
    h.age(half, 8 * DAY);
    h.age(later, 6 * DAY);
    expect(stalePictures(h.env).map((s) => s.path)).toEqual([dirname(old)]);
    expect(dropStalePictures(h.env)).toBe(1);
    expect([young, dirname(old), half, later].map((p) => existsSync(p))).toEqual([true, false, true, true]);
  });

  it("is a half-written file after an hour, and then the folder it leaves empty", () => {
    const h = home();
    const dir = dirname(h.save());
    const [old, fresh] = [join(dir, "2.png.0a1b.part"), join(dir, "3.png.0a1b.part")];
    for (const p of [old, fresh]) writeFileSync(p, "x");
    h.age(old, 2 * HOUR);
    expect(dropStalePictures(h.env)).toBe(1);
    expect([old, fresh].map((p) => existsSync(p))).toEqual([false, true]);

    const alone = join(h.root, "0123456789abcdef");
    mkdirSync(alone);
    writeFileSync(join(alone, "1.png.0a1b.part"), "x");
    h.age(join(alone, "1.png.0a1b.part"), 2 * HOUR);
    expect(dropStalePictures(h.env)).toBe(1);
    expect(dropStalePictures(h.env)).toBe(0);
    h.age(alone, 2 * HOUR);
    expect(dropStalePictures(h.env)).toBe(1);
    expect(existsSync(alone)).toBe(false);
  });

  it("is only what was judged: a picture saved while the clean-up runs stays", () => {
    const h = home();
    const dir = dirname(h.save());
    const half = join(dir, "1.png.0a1b.part");
    rmSync(join(dir, "1.png"));
    h.age(dir, 2 * HOUR);
    // As it lists the empty folder: the picture comes before it is removed.
    let saved = "";
    const now = { valueOf: () => (saved ||= h.save()) && Date.now() };
    dropStalePictures(h.env, /** @type {any} */ (now));
    expect(existsSync(saved)).toBe(true);
    writeFileSync(half, "x");
    h.age(half, 2 * HOUR);
    expect(dropStalePictures(h.env)).toBe(1);
    expect(existsSync(saved)).toBe(true);
  });

  it("is never a file that isn't of its making, nor the folder it is in", () => {
    const h = home();
    const path = h.save();
    const [beside, loose] = [join(dirname(path), "notes.txt"), join(h.root, "notes.txt")];
    for (const p of [beside, loose]) writeFileSync(p, "x");
    const other = join(h.root, "holiday");
    mkdirSync(other);
    for (const p of [path, beside, loose, other]) h.age(p, 30 * DAY);
    expect(dropStalePictures(h.env)).toBe(1);
    expect([path, beside, loose, other].map((p) => existsSync(p))).toEqual([false, true, true, true]);
    h.age(dirname(path), 30 * DAY);
    expect(stalePictures(h.env)).toEqual([]);
  });
});
