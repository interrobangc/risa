// Tests ./ref-writer.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { endable, leftRunning, runEndable } from "./ref-writer.ts";

const REF = "refs/remotes/origin/main";

/** A bare repo's folder, and a git on PATH that runs BODY with the lock's file as $LOCK; `run` is it ended at MS. */
const made = (/** @type {string} */ body) => {
  const root = testTempDir("ref-writer-");
  const [dir, bin] = [join(root, "store.git"), join(root, "bin")];
  mkdirSync(join(dir, "refs/remotes/origin"), { recursive: true });
  mkdirSync(bin);
  const lock = join(dir, `${REF}.lock`);
  const pidFile = join(root, "pid");
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOCK: lock, PID_FILE: pidFile };
  const run = (/** @type {number} */ ms) => ({ r: runEndable(["fetch", "a b"], ms, env) });
  const command = (/** @type {string} */ name, /** @type {string} */ body) =>
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  command("git", `echo $$ > "$PID_FILE"\n${body}`);
  return { lock, run, command, pid: () => Number(readFileSync(pidFile, "utf8")) };
};
const runs = (/** @type {number} */ pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false; // gone
  }
};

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

  it("has the time to take its lock down on the TERM", () => {
    const g = made('trap "rm $LOCK; exit 1" TERM; touch "$LOCK"; while :; do sleep 0.05; done');
    const { r } = g.run(1_500);
    expect(r.error).toMatchObject({ code: "ETIMEDOUT" });
    expect(r.status).toBe(1);
    expect(existsSync(g.lock)).toBe(false);
  });

  it("is killed where it ignores the TERM", () => {
    // A transport of its own, which nothing else would end.
    const g = made('sleep 600 & echo $! > "$LOCK"; trap "" TERM; while :; do sleep 0.05; done');
    const { r } = g.run(1_500);
    expect(r.error).toMatchObject({ code: "ETIMEDOUT" });
    expect(r.status).toBe(137);
    expect(runs(g.pid())).toBe(false);
    expect(runs(Number(readFileSync(g.lock, "utf8")))).toBe(false);
  });

  it("kills what ignores the TERM below a git that has gone on it (RISA-6026)", async () => {
    const g = made(
      `bash -c 'trap "" TERM; echo $$ > "$LOCK"; while :; do sleep 0.05; done' & trap "exit 1" TERM; while :; do sleep 0.05; done`,
    );
    expect(g.run(1_500).r.status).toBe(1);
    const below = Number(readFileSync(g.lock, "utf8"));
    await vi.waitFor(() => expect(runs(below)).toBe(false), { timeout: 15_000, interval: 50 });
  });

  it("ends git where the walk of what runs below hangs or fails, and says that some may be left (RISA-6031)", () => {
    for (const pgrep of ["exec sleep 60", "exit 3"]) {
      const g = made('trap "" TERM; while :; do sleep 0.05; done');
      g.command("pgrep", pgrep);
      const { r } = g.run(1_500);
      expect(runs(g.pid()), pgrep).toBe(false);
      expect(leftRunning(r.status), pgrep).toContain("may still run");
    }
    expect(leftRunning(137)).toBe("");
  });
});
