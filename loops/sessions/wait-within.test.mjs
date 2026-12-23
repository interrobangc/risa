// A process waited for no longer than a hook may (wait-within.ts): its answer in time, and one that is late.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { waitWithin } from "./wait-within.ts";

const node = (/** @type {string} */ code, /** @type {string[]} */ ...args) => [
  process.execPath,
  "-e",
  code,
  ...args,
];
const ms = scaledWait(30_000);

describe("a process waited for", () => {
  it("gives its exit and its stderr, having read all of a long input", () => {
    const code = `const { length } = require("node:fs").readFileSync(0); console.error("read " + length); process.exit(3);`;
    const input = "a jar of plums\n".repeat(20_000);
    expect(waitWithin(node(code), { input, env: process.env, ms, ends: 60 })).toEqual({
      code: 3,
      said: `read ${input.length}\n`,
    });
  });

  it("runs in the environment given, and leaves no file behind", () => {
    const tmp = testTempDir("wait-within-");
    vi.stubEnv("TMPDIR", tmp);
    try {
      const env = { PATH: process.env.PATH, JAR: "plum" };
      const r = waitWithin(node("console.error(process.env.JAR, process.env.TMPDIR)"), {
        input: "",
        env,
        ms,
        ends: 60,
      });
      expect(r).toEqual({ code: 0, said: "plum undefined\n" });
      expect(readdirSync(tmp)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("says a command that isn't there as the shell does", () => {
    expect(
      waitWithin([join(import.meta.dirname, "no-such")], { input: "", env: process.env, ms, ends: 60 }).code,
    ).toBe(127);
  });

  it("goes on when the wait ends first, with what it had said and all of its input", async () => {
    const file = join(testTempDir("wait-within-"), "late");
    const code = `const fs = require("node:fs"); console.error("begun");
      setTimeout(() => { fs.writeFileSync(process.argv[1], fs.readFileSync(0, "utf8")); console.error("done"); }, 3000);`;
    const r = waitWithin(node(code, file), { input: "plums", env: process.env, ms: 1500, ends: 60 });
    expect(r.code).toBeNull();
    expect(["", "begun\n"]).toContain(r.said);
    expect(existsSync(file)).toBe(false);
    await vi.waitFor(() => expect(readFileSync(file, "utf8")).toBe("plums"), ms);
  });

  it("is killed at its end with all it started, though it is deaf to its own clock", async () => {
    const file = join(testTempDir("wait-within-"), "pids");
    const code = `const child = require("node:child_process").spawn("sleep", ["50"]);
      require("node:fs").writeFileSync(process.argv[1], process.pid + " " + child.pid); for (;;);`;
    expect(waitWithin(node(code, file), { input: "", env: process.env, ms: 0, ends: 6 }).code).toBeNull();
    const pids = await vi.waitFor(() => {
      const [own, child] = readFileSync(file, "utf8").split(" ").map(Number);
      expect(child).toBeGreaterThan(0);
      return [own, child];
    }, ms);
    for (const pid of pids) await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow("ESRCH"), ms);
  });
});
