// stand-in.ts (RISA-4612): a file's stand-in session has no clock, and is gone once its file
// ends or its worker is killed.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { standIn } from "./stand-in.ts";
import { scaledWait } from "./test-limits.mjs";
import { alive, spawnGroup, testTempDir } from "./test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const VITEST = join(HERE, "../../node_modules/.bin/vitest");
const until = async (ok, ms = 10_000) => {
  for (const end = Date.now() + scaledWait(ms); Date.now() < end && !ok();)
    await new Promise((r) => setTimeout(r, 50));
  return ok();
};

/** A Vitest run of one throwaway file holding a stand-in, its case's body BODY; the pids it wrote. */
const runFile = async (body) => {
  const dir = testTempDir("risa-stand-in-");
  const file = join(dir, "pids");
  writeFileSync(join(dir, "vitest.config.mjs"), `export default { test: { include: ["*.test.mjs"] } };`);
  writeFileSync(
    join(dir, "throwaway.test.mjs"),
    `import { renameSync, writeFileSync } from "node:fs";
import { beforeAll, it } from "vitest";
import { standIn } from ${JSON.stringify(join(HERE, "stand-in.ts"))};
let pid;
beforeAll(() => { pid = standIn().pid; });
it("case", async () => {
  process.kill(pid, 0);
  writeFileSync("pids.tmp", JSON.stringify({ pid, worker: process.pid }));
  renameSync("pids.tmp", "pids");
  ${body}
}, 600_000);`,
  );
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("VITEST")));
  const limit = Math.ceil(scaledWait(60_000) / 1000);
  const run = spawnGroup(VITEST, ["run"], { cwd: dir, env, stdio: "ignore", limit });
  const exit = new Promise((r) => run.once("exit", (code) => r(code)));
  expect(await until(() => existsSync(file), 30_000)).toBe(true);
  return { exit, ...JSON.parse(readFileSync(file, "utf8")) };
};

it("outlives a process on a clock", async () => {
  const { pid } = standIn();
  const clocked = spawn("sleep", ["1"], { stdio: "ignore" });
  await new Promise((r) => clocked.once("exit", r));
  expect(alive(pid)).toBe(true);
});

it(
  "is gone after its file ends",
  async () => {
    const { exit, pid } = await runFile("");
    expect(await exit).toBe(0);
    expect(await until(() => !alive(pid))).toBe(true);
  },
  scaledWait(60_000),
);

it(
  "is gone after its worker is killed",
  async () => {
    const { pid, worker } = await runFile("await new Promise(() => {});");
    expect(alive(pid)).toBe(true);
    process.kill(worker, "SIGKILL");
    expect(await until(() => !alive(pid))).toBe(true);
  },
  scaledWait(60_000),
);
