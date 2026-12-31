// `risa tidy` and the previews (preview-server, RISA-6280): what it lists and removes in a temp home.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tidy } from "../build/tidy.ts";
import { previewFile, savePreview } from "../preview/store.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { act } from "./tidy-acts.ts";
import { collectPreviews } from "./tidy-sources-machine.ts";

const DAY = 86_400_000;
const home = () => {
  const HOME = testTempDir("tidy-previews");
  return { HOME, env: childEnv({ HOME }) };
};

it("lists a preview of 15 days and removes it with --yes, and leaves one of 13", () => {
  const { HOME, env } = home();
  writeFileSync(join(HOME, "loaf.png"), "png");
  const made = (/** @type {number} */ days) =>
    savePreview(join(HOME, "loaf.png"), env, Date.now() - days * DAY).id;
  const [old, young] = [made(15), made(13)];
  const there = () => [old, young].map((id) => previewFile(id, ["loaf.png"], env) !== null);
  const { safe, ask, kept } = tidy({ previews: collectPreviews({ env }) });
  expect([safe.map((f) => f.target), ask, kept]).toEqual([[join(HOME, ".risa/previews", old)], [], []]);
  expect(there()).toEqual([true, true]);
  expect(act(safe, HOME, [], env)).toBe(0);
  expect(there()).toEqual([false, true]);
});

it("says that it couldn't read the previews, and finds nothing where there are none", () => {
  const { HOME, env } = home();
  const found = () => tidy({ previews: collectPreviews({ env }) });
  expect(found()).toEqual({ safe: [], ask: [], kept: [] });
  mkdirSync(join(HOME, ".risa"));
  writeFileSync(join(HOME, ".risa/previews"), "not a folder");
  expect(found()).toMatchObject({
    safe: [],
    kept: [{ kind: "preview", why: expect.stringContaining("ENOTDIR") }],
  });
  expect(existsSync(join(HOME, ".risa/previews"))).toBe(true);
});
