// Tests ./ref-writer.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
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
  return { lock, run, pid: () => Number(readFileSync(pidFile, "utf8")) };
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
    // git takes it down on a SIGPIPE too; a bash that told of its killed sleep, its reader gone, would not.
    const g = made(
      'exec 2> /dev/null; trap "rm $LOCK; exit 1" TERM; touch "$LOCK"; while :; do sleep 0.05; done',
    );
    const { r } = g.run(1_500);
    expect(r.error).toMatchObject({ code: "ETIMEDOUT" });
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

  it("kills what ignores the TERM below a git that has gone on it (RISA-6026)", () => {
    const g = made(
      `bash -c 'trap "" TERM; echo $$ > "$LOCK"; while :; do sleep 0.05; done' & trap "exit 1" TERM; while :; do sleep 0.05; done`,
    );
    expect(g.run(1_500).r.error).toMatchObject({ code: "ETIMEDOUT" });
    const below = Number(readFileSync(g.lock, "utf8"));
    expect(runs(below)).toBe(false);
  });
});
