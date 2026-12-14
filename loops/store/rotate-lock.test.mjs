// The rotation lock (loops/store/rotate-lock.ts, RISA-1625) under a fictional temp home.
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HOLDER_FILE, LOCK_DIR, STALE_MS, takeRotateLock } from "./rotate-lock.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

/** A fictional home and its lock directory. */
function home() {
  const dir = testTempDir("rotate-lock-");
  return { env: { HOME: dir }, lock: join(dir, LOCK_DIR) };
}

/** A lock directory at LOCK held by PID. */
function heldBy(lock, pid) {
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, HOLDER_FILE), JSON.stringify({ pid, token: "elsewhere" }));
}

/** A pid that has exited. */
function deadPid() {
  const r = runGroup(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" });
  return Number(r.stdout.trim());
}

describe("takeRotateLock", () => {
  it("one holder at a time; release frees it, and twice is harmless", () => {
    const h = home();
    const first = takeRotateLock({ env: h.env });
    expect(first).not.toBeNull();
    expect(existsSync(h.lock)).toBe(true);
    expect(takeRotateLock({ env: h.env })).toBeNull();
    first.release();
    expect(existsSync(h.lock)).toBe(false);
    first.release();
    const third = takeRotateLock({ env: h.env });
    expect(third).not.toBeNull();
    first.release();
    expect(existsSync(h.lock)).toBe(true);
    third.release();
    expect(existsSync(h.lock)).toBe(false);
  });

  it("takes over a lock whose pid is gone", () => {
    const h = home();
    heldBy(h.lock, deadPid());
    const lock = takeRotateLock({ env: h.env });
    expect(lock).not.toBeNull();
    lock.release();
    expect(existsSync(h.lock)).toBe(false);
  });

  it("takes over a lock older than the stale age, even a live pid's", () => {
    const h = home();
    heldBy(h.lock, process.pid);
    const old = (Date.now() - STALE_MS - 60_000) / 1000;
    utimesSync(h.lock, old, old);
    expect(takeRotateLock({ env: h.env })).not.toBeNull();
  });

  it("leaves a fresh lock a live pid holds", () => {
    const h = home();
    heldBy(h.lock, process.pid);
    expect(takeRotateLock({ env: h.env })).toBeNull();
    expect(takeRotateLock({ env: h.env, now: () => Date.now() + STALE_MS - 60_000 })).toBeNull();
    expect(existsSync(join(h.lock, HOLDER_FILE))).toBe(true);
  });
});
