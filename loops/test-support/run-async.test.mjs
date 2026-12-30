import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { feedStdin, runAsync } from "./run-async.ts";
import { spawnGroup, testTempDir } from "./test-temp.mjs";

// More than a pipe holds, so the write is still under way as the child ends.
const LONG = "x".repeat(4 * 1024 * 1024);

it("a child that ends before it reads its input gives its exit and output, no error", async () => {
  const r = await runAsync("bash", ["-c", "echo out; echo err >&2; exit 3"], { input: LONG });
  expect(r).toEqual({ status: 3, stdout: "out\n", stderr: "err\n" });
});

it("a child that reads its input gets all of it", async () => {
  const r = await runAsync("wc", ["-c"], { input: LONG });
  expect([r.status, Number(r.stdout)]).toEqual([0, LONG.length]);
});

it("a command that can't be started rejects", async () => {
  const cwd = join(testTempDir("run-async-"), "gone");
  await expect(runAsync("true", [], { cwd, input: "x" })).rejects.toThrow("ENOENT");
});

it("a missing or non-executable command rejects, and a command's own 126 or 127 is its status", async () => {
  const dir = testTempDir("run-async-");
  const plain = join(dir, "plain");
  writeFileSync(plain, "no program\n");
  for (const cmd of [join(dir, "gone"), "risa-no-such-command", plain])
    await expect(runAsync(cmd, [], { input: "x" }), cmd).rejects.toThrow(`${cmd} can't be started`);
  for (const status of [126, 127])
    expect((await runAsync("bash", ["-c", `exit ${status}`])).status).toBe(status);
});

it("any other error on a child's stdin fails the run", () => {
  const child = spawnGroup("sleep", ["30"]);
  const failed = vi.fn();
  feedStdin(child, "", failed);
  const boom = Object.assign(new Error("stdin broke"), { code: "EIO" });
  child.stdin?.emit("error", boom);
  expect(failed.mock.calls).toEqual([[boom]]);
});
