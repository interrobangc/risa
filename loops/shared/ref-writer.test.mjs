// Tests ./ref-writer.ts
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { clearLocks, endable } from "./ref-writer.ts";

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
  const run = (/** @type {number} */ ms) => {
    const began = Date.now();
    const [cmd, args] = endable(["fetch", "a b"]);
    try {
      return { out: execFileSync(cmd, args, { env, encoding: "utf8", timeout: ms, stdio: "pipe" }) };
    } catch (e) {
      return { e: /** @type {any} */ (e), began, ms: Date.now() - began };
    }
  };
  return { dir, lock, run, pid: () => Number(readFileSync(pidFile, "utf8")) };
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
    expect(execFileSync(cmd, args, { input: "x", encoding: "utf8" })).toMatch(/^[0-9a-f]{40}\n$/);
    expect(made('echo "$#:$2"').run(20_000).out).toBe("2:a b\n");
    expect(made("echo fatal: no >&2; exit 128").run(20_000).e).toMatchObject({
      status: 128,
      stderr: "fatal: no\n",
    });
  });

  it("has the time to take its lock down on the TERM", () => {
    const g = made('trap "rm $LOCK; exit 1" TERM; touch "$LOCK"; while :; do sleep 0.05; done');
    const r = g.run(1_500);
    expect(r.e.code).toBe("ETIMEDOUT");
    expect(r.e.status).toBe(1);
    expect(existsSync(g.lock)).toBe(false);
  });

  it("is killed where it ignores the TERM, and the lock it left cleared, no other's", () => {
    const g = made('trap "" TERM; touch "$LOCK"; while :; do sleep 0.05; done');
    const old = join(g.dir, "packed-refs.lock");
    writeFileSync(old, "");
    execFileSync("touch", ["-t", "202001010000", old]);
    const r = g.run(1_500);
    expect(r.e.status).toBe(137);
    expect(r.ms).toBeLessThan(20_000);
    expect(runs(g.pid())).toBe(false);
    const at = { dir: g.dir, ref: REF, began: r.began ?? 0 };
    // Another command took it meanwhile: its own.
    clearLocks(r.e, { ...at, sleep: () => writeFileSync(g.lock, "theirs") });
    expect(existsSync(g.lock)).toBe(true);
    clearLocks({ status: 1 }, { ...at, sleep: () => {} });
    expect(existsSync(g.lock)).toBe(true);
    clearLocks(r.e, { ...at, sleep: () => {} });
    expect(existsSync(g.lock)).toBe(false);
    expect(existsSync(old)).toBe(true);
  });
});
