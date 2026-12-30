// Tests ./ref-writer.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { processProbe } from "./processes.ts";
import { endable, runEndable } from "./ref-writer.ts";

const REF = "refs/remotes/origin/main";

/** A bare repo's folder, and a git on PATH that runs BODY with the lock's file as $LOCK; `run` is it ended at MS. */
const made = (/** @type {string} */ body) => {
  const root = testTempDir("ref-writer-");
  const [dir, bin] = [join(root, "store.git"), join(root, "bin")];
  mkdirSync(join(dir, "refs/remotes/origin"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/bash\necho $$ > "$PID_FILE"\n${body}\n`, { mode: 0o755 });
  const lock = join(dir, `${REF}.lock`);
  const pidFile = join(root, "pid");
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOCK: lock, PID_FILE: pidFile };
  const run = (/** @type {number} */ ms) => ({ r: runEndable(["fetch", "a b"], ms, env) });
  return { lock, env, run, pid: () => Number(readFileSync(pidFile, "utf8")) };
};
/** A killed one that nobody has waited for yet runs no more; one that can't be asked after may. */
const runs = (/** @type {number} */ pid) => processProbe(pid).state !== "gone";

describe("a git that writes refs, ended at its limit (RISA-5692)", () => {
  it("is git's own run, its words, input, output and exit untouched", () => {
    const [cmd, args] = endable(["hash-object", "--stdin"]);
    expect(runGroup(cmd, args, { input: "x", encoding: "utf8" }).stdout).toMatch(/^[0-9a-f]{40}\n$/);
    expect(made('echo "$#:$2"').run(20_000).r.stdout).toBe("2:a b\n");
    expect(made("echo fatal: no >&2; exit 128").run(20_000).r).toMatchObject({
      status: 128,
      stderr: "fatal: no\n",
    });
  });

  it("has the time to take its lock down on the TERM its limit sends", () => {
    // git takes it down on a SIGPIPE too; a bash that told of its killed sleep, its reader gone, would not.
    const g = made(
      'exec 2> /dev/null; trap "rm $LOCK; exit 1" TERM; touch "$LOCK" "$LOCK.made"; while :; do sleep 0.05; done',
    );
    const { r } = g.run(scaledWait(1_500));
    expect(r.error).toMatchObject({ code: "ETIMEDOUT" });
    expect(existsSync(`${g.lock}.made`)).toBe(true);
    expect(existsSync(g.lock)).toBe(false);
  });

  // The groups end side by side, each on a TERM sent once what ignores it runs.
  it("kills what ignores the TERM: git and a transport it started, what is below a git that has gone on it (RISA-6026), and by itself the group whose shell is killed too", async () => {
    /** BODY's run, its shell sent a TERM once the lock's file is written; `code` is the shell's exit. */
    const ended = async (/** @type {string} */ body) => {
      const g = made(body);
      const [cmd, args] = endable(["fetch"]);
      const outer = spawnGroup(cmd, args, { env: g.env, stdio: "ignore" });
      const code = new Promise((done) => outer.once("exit", done));
      const written = () => existsSync(g.lock) && readFileSync(g.lock, "utf8").endsWith("\n");
      await vi.waitFor(() => expect(written()).toBe(true), { timeout: scaledWait(10_000) });
      process.kill(Number(outer.pid), "SIGTERM");
      return { outer, code, git: g.pid(), other: Number(readFileSync(g.lock, "utf8")) };
    };
    const [ignores, below, alone] = await Promise.all([
      // A transport of its own, which nothing else would end.
      ended('trap "" TERM; sleep 600 & echo $! > "$LOCK"; while :; do sleep 0.05; done'),
      ended(
        `bash -c 'trap "" TERM; echo $$ > "$LOCK"; while :; do sleep 0.05; done' & trap "exit 1" TERM; while :; do sleep 0.05; done`,
      ),
      ended('trap "" TERM; echo $$ > "$LOCK"; while :; do sleep 0.05; done').then(async (g) => {
        await new Promise((done) => setTimeout(done, 500));
        process.kill(Number(g.outer.pid), "SIGKILL");
        expect(processProbe(g.git).state).toBe("running");
        return g;
      }),
    ]);
    expect(await ignores.code).toBe(137);
    expect([runs(ignores.git), runs(ignores.other)]).toEqual([false, false]);
    await below.code;
    expect(runs(below.other)).toBe(false);
    await vi.waitFor(() => expect(runs(alone.git)).toBe(false), {
      timeout: scaledWait(15_000),
      interval: 100,
    });
  });
});
