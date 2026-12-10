import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { NOINDEX_TEMP, noindexTemp } from "./test-global-setup.mjs";
import { tempDir } from "../test-temp.mjs";

const made = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function base() {
  const dir = tempDir("global-setup-");
  made.push(dir);
  return dir;
}

describe("noindexTemp", () => {
  it("makes risa-tests.noindex under the given temp folder and points TMPDIR at it", () => {
    const root = base();
    const env = {};
    const dir = noindexTemp(env, root);
    expect(dir).toBe(join(root, NOINDEX_TEMP));
    expect(existsSync(dir)).toBe(true);
    expect(env.TMPDIR).toBe(dir);
    expect(env.RISA_TMP_ROOT).toBe(join(dir, "risa-session-tmp"));
    expect(env.RISA_TEST_TEMP).toBe(dir);
  });

  it("keeps a temp folder already named risa-tests.noindex, not nesting it", () => {
    const root = join(base(), NOINDEX_TEMP);
    const env = {};
    expect(noindexTemp(env, root)).toBe(root);
    expect(env.TMPDIR).toBe(root);
    expect(existsSync(join(root, NOINDEX_TEMP))).toBe(false);
  });
});

describe("the run's temp folder", () => {
  it("puts a test file's os.tmpdir() under risa-tests.noindex", () => {
    expect(basename(tmpdir())).toBe(NOINDEX_TEMP);
    expect(process.env.TMPDIR).toBe(tmpdir());
  });

  // macOS's bare `mktemp` ignores TMPDIR (it takes the user temp folder first); a
  // template under ${TMPDIR:-/tmp}, as the scripts' own use, follows it.
  it("puts a spawned script's ${TMPDIR:-/tmp} under it too", () => {
    const script = 'd=$(mktemp -d "${TMPDIR:-/tmp}/s.XXXXXX"); echo "$d"; rmdir "$d"';
    const dir = execFileSync("sh", ["-c", script], { encoding: "utf8" }).trim();
    expect(dir.startsWith(tmpdir() + "/")).toBe(true);
  });
});
