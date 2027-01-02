// `risa machine` in a folder with no project and no machine config, as on a new machine (machine-front.ts).
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const FRONT = fileURLToPath(new URL("./machine-front.ts", import.meta.url));

/** The command run by itself in an empty folder, with no program of its own on the PATH. */
const run = (/** @type {string[]} */ ...args) => {
  const home = testTempDir("machine-front-");
  const env = childEnv({ HOME: home, PATH: "/usr/bin:/bin", RISA_TEST_TOOL_ROOT: undefined });
  const r = runGroup(process.execPath, [FRONT, ...args], { cwd: home, env, encoding: "utf8" });
  return { code: r.status, out: String(r.stdout), err: String(r.stderr), home };
};

it("check says what is missing, the machine config with it, and isn't ready", () => {
  const { code, out, err, home } = run("check");
  expect([code, err]).toEqual([1, ""]);
  expect(out).toContain(join(home, ".risa", "machine.json"));
  expect(out.trim().split("\n").at(-1)).toMatch(/^not ready: \d+ missing/);
});

it("show names the config it didn't find, and a word it doesn't know is a usage error", () => {
  const shown = run("show");
  expect(shown.code).toBe(1);
  expect(shown.err).toContain("no machine config");
  expect(run("check", "--all").code).toBe(2);
});
