// The preview store (store.ts) in a temp home.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { dropStalePreviews, previewFile, savePreview, stalePreviews } from "./store.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-31T14:30:05Z");
/** @type {string} */ let root;
/** @type {any} */ let env;
/** @type {string} */ let mock;
const store = () => join(root, ".risa", "previews");
const stored = () => (existsSync(store()) ? readdirSync(store()) : []);
/** A file under the root, its folders made. */
const put = (/** @type {string} */ path, text = "x") => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
  return join(root, path);
};
beforeEach(() => {
  root = testTempDir("preview-store");
  env = { HOME: root };
  put("mock/index.html", "<h1>Loaves</h1>");
  put("mock/css/site.css", "h1 {}");
  mock = join(root, "mock");
});

describe("a saved preview", () => {
  it("is a folder's files with its subfolders, private to the user, without hidden files and symlinks, which it names", () => {
    put("mock/.env", "TILL_KEY=1");
    put("mock/css/.git/config");
    symlinkSync(put("till.txt"), join(mock, "till.txt"));
    const { id, path, skipped } = savePreview(mock, env, NOW);
    expect([path, skipped]).toEqual(["", [".env", "css/.git/", "till.txt"]]);
    const kept = join(store(), id);
    expect(readdirSync(kept, { recursive: true }).sort()).toEqual(["css", "css/site.css", "index.html"]);
    expect(readFileSync(join(kept, "css/site.css"), "utf8")).toBe("h1 {}");
    expect([kept, join(kept, "index.html")].map((p) => statSync(p).mode & 0o777)).toEqual([0o700, 0o600]);
  });

  it("is one file by its own name, a link's by what it names", () => {
    symlinkSync(put("loaf.png", "png"), join(root, "latest"));
    const { id, path } = savePreview(join(root, "latest"), env, NOW);
    expect(path).toBe("loaf.png");
    expect(readFileSync(String(previewFile(id, [path], env)), "utf8")).toBe("png");
  });

  it("isn't made of what is missing, empty, hidden or too large, which leaves nothing behind", () => {
    mkdirSync(join(root, "empty"));
    put("bare/.env");
    symlinkSync(put(".key"), join(root, "key.txt"));
    for (const name of ["nowhere", "empty", "bare", ".key", "key.txt"])
      expect(() => savePreview(join(root, name), env, NOW), name).toThrow(name);
    expect(() => savePreview(mock, env, NOW, 19)).toThrow("at most");
    expect(stored()).toEqual([]);
    savePreview(mock, env, NOW, 20);
    expect(stored()).toHaveLength(1);
  });
});

it("a preview goes 14 days after it was made, whatever its files' dates, a cut-off copy after one, and nothing else", () => {
  const old = savePreview(mock, env, NOW - 14 * DAY - 1000).id;
  const young = savePreview(mock, env, NOW - 14 * DAY + 1000).id;
  const past = new Date(NOW - 90 * DAY);
  utimesSync(join(store(), young, "index.html"), past, past);
  utimesSync(join(store(), young), past, past);
  const half = savePreview(mock, env, NOW - 2 * DAY).id;
  mkdirSync(join(store(), `${half}.part`));
  const fresh = `${savePreview(mock, env, NOW).id}.part`;
  mkdirSync(join(store(), fresh));
  mkdirSync(join(store(), "20200101-recipes"));
  expect(
    stalePreviews(env, NOW)
      .map((s) => s.path)
      .sort(),
  ).toEqual([join(store(), old), join(store(), `${half}.part`)].sort());
  expect(dropStalePreviews(env, NOW)).toBe(2);
  expect(stored()).toEqual(expect.arrayContaining([young, half, fresh, "20200101-recipes"]));
  expect(stalePreviews(env, NOW)).toEqual([]);
});

it("finds what is in a preview, and nothing outside it or half copied", () => {
  const { id } = savePreview(mock, env, NOW);
  expect(previewFile(id, ["css", "site.css"], env)).toMatch(/css\/site\.css$/);
  expect(previewFile(id, [], env)).toMatch(new RegExp(`${id}$`));
  put("till.txt");
  symlinkSync(join(root, "till.txt"), join(store(), id, "till.txt"));
  symlinkSync(
    mock,
    join(
      store(),
      id.replace(/.$/, (c) => (c === "0" ? "1" : "0")),
    ),
  );
  mkdirSync(join(store(), `${id}.part`));
  const linked = id.replace(/.$/, (c) => (c === "0" ? "1" : "0"));
  /** @type {[string, string[]][]} */
  const nothing = [
    [id, [".."]],
    [id, ["css", "..", "..", id]],
    [id, ["../../../till.txt"]],
    [id, ["till.txt"]],
    [id, ["a\0"]],
    [id, ["none.css"]],
    [`${id}.part`, []],
    [linked, []],
    ["..", ["mock"]],
  ];
  for (const [of, segments] of nothing) expect(previewFile(of, segments, env), segments.join()).toBeNull();
});
