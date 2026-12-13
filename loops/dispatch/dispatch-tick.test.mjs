import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { pidAlive } from "./dispatch-tick.ts";

/** Run SCRIPT under sh in a group of its own, its "$1" a file; resolves to the pid it writes there. */
async function pidFrom(script) {
  const file = join(testTempDir("dispatch-tick-"), "pid");
  spawnGroup("sh", ["-c", script, "sh", file], { stdio: "ignore", limit: 60 });
  for (const end = Date.now() + 10_000; Date.now() < end;) {
    const pid = existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : 0;
    if (pid) return pid;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("no pid");
}

const stat = (pid) => spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();

describe("pidAlive", () => {
  it("reads a live pid alive and a zombie gone", async () => {
    const live = await pidFrom('echo $$ > "$1"; exec sleep 60');
    expect(pidAlive(live)).toBe(true);
    // The exec'd sleep never reaps its finished child: a zombie kill(pid, 0) still finds.
    const zombie = await pidFrom('sleep 0 & echo $! > "$1"; exec sleep 60');
    for (const end = Date.now() + 10_000; !stat(zombie).startsWith("Z") && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 20));
    expect(pidAlive(zombie)).toBe(false);
  });

  it("reads a pid reaped between kill 0 and ps as gone (RISA-3715)", async () => {
    // sh waits on the sleep, so it reaps it once killed; the fake ps kills it, waits
    // for the reap, then finds no process (exit 1, empty), as a real ps racing a reap.
    const pid = await pidFrom('sleep 60 & echo $! > "$1"; wait');
    const bin = testTempDir("dispatch-tick-ps-");
    writeFileSync(
      join(bin, "ps"),
      '#!/bin/sh\nfor a; do p=$a; done\nkill -9 "$p"\nn=0\nwhile kill -0 "$p" 2>/dev/null && [ $n -lt 200 ]; do sleep 0.05; n=$((n+1)); done\nexit 1\n',
    );
    chmodSync(join(bin, "ps"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    onTestFinished(() => {
      process.env.PATH = path;
    });
    expect(pidAlive(pid)).toBe(false);
  });
});
