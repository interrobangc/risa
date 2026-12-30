// The rotation lock (loops/store/rotate-lock.ts, RISA-1625) under a fictional temp home.
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HOLDER_FILE, LOCK_DIR, STALE_MS, TAKEOVER_STALE_MS, takeRotateLock } from "./rotate-lock.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";

const MODULE = fileURLToPath(new URL("./rotate-lock.ts", import.meta.url));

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

/** A takeover directory beside LOCK, left by a taker that died long ago. */
function staleGuard(lock) {
  const guard = `${lock}.takeover`;
  mkdirSync(guard);
  const old = (Date.now() - TAKEOVER_STALE_MS - 60_000) / 1000;
  utimesSync(guard, old, old);
  return guard;
}

/** The `<lock>.takeover*` entries beside LOCK. */
function guards(lock) {
  return readdirSync(dirname(lock)).filter((n) => n.startsWith(`${basename(lock)}.takeover`));
}

/** What three processes racing to take LOCK under HOME each said, "held" or "refused". */
function race(home) {
  const script = `import { takeRotateLock } from ${JSON.stringify(MODULE)};
const lock = takeRotateLock({ env: { HOME: process.argv[1] } });
console.log(lock ? "held" : "refused");
setTimeout(() => {}, 1500);
`;
  return Promise.all(
    [0, 1, 2].map(
      () =>
        new Promise((resolve) => {
          const child = spawnGroup(process.execPath, ["--input-type=module", "-e", script, home], {
            limit: 30,
          });
          let text = "";
          child.stdout?.on("data", (d) => (text += d));
          child.on("exit", () => resolve(text.trim()));
        }),
    ),
  );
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

  it("never takes over a live pid's lock by its age", () => {
    const h = home();
    heldBy(h.lock, process.pid);
    const old = (Date.now() - STALE_MS - 60_000) / 1000;
    utimesSync(h.lock, old, old);
    expect(takeRotateLock({ env: h.env })).toBeNull();
    expect(existsSync(join(h.lock, HOLDER_FILE))).toBe(true);
  });

  it("takes over a lock with no holder file only past the stale age", () => {
    const h = home();
    mkdirSync(h.lock, { recursive: true });
    expect(takeRotateLock({ env: h.env })).toBeNull();
    const old = (Date.now() - STALE_MS - 60_000) / 1000;
    utimesSync(h.lock, old, old);
    const lock = takeRotateLock({ env: h.env });
    expect(lock).not.toBeNull();
    lock.release();
    expect(existsSync(h.lock)).toBe(false);
  });

  it("a takeover another taker is making refuses: the stale lock stays for it", () => {
    const h = home();
    heldBy(h.lock, deadPid());
    mkdirSync(`${h.lock}.takeover`);
    expect(takeRotateLock({ env: h.env })).toBeNull();
    expect(existsSync(join(h.lock, HOLDER_FILE))).toBe(true);
    expect(existsSync(`${h.lock}.takeover`)).toBe(true);
  });

  it(
    "two processes racing to take over one stale lock: exactly one holds it",
    async () => {
      for (let round = 0; round < 4; round++) {
        const h = home();
        heldBy(h.lock, deadPid());
        const said = await race(h.env.HOME);
        expect(
          said.filter((s) => s === "held"),
          said.join(" "),
        ).toHaveLength(1);
      }
    },
    scaledWait(60_000),
  );

  it(
    "processes racing to reclaim one stale takeover directory: exactly one holds the lock",
    async () => {
      for (let round = 0; round < 4; round++) {
        const h = home();
        heldBy(h.lock, deadPid());
        staleGuard(h.lock);
        const said = await race(h.env.HOME);
        expect(
          said.filter((s) => s === "held"),
          said.join(" "),
        ).toHaveLength(1);
      }
    },
    scaledWait(60_000),
  );

  it("a dead taker's stale takeover directory is reclaimed, and no takeover entry outlives it", () => {
    const h = home();
    heldBy(h.lock, deadPid());
    staleGuard(h.lock);
    const lock = takeRotateLock({ env: h.env });
    expect(lock).not.toBeNull();
    expect(guards(h.lock)).toEqual([]);
    lock.release();
  });

  it("a takeover directory made in the gap before the reclaim's rename goes back, and the reclaim refuses", () => {
    const h = home();
    heldBy(h.lock, deadPid());
    mkdirSync(`${h.lock}.takeover`);
    // the first two reads (the lock's judgement, the guard's) see the young guard as stale;
    // the read after the rename sees it as it is, another taker's fresh one
    let calls = 0;
    const now = () => (calls++ < 2 ? Date.now() + TAKEOVER_STALE_MS + 60_000 : Date.now());
    expect(takeRotateLock({ env: h.env, now })).toBeNull();
    expect(guards(h.lock)).toEqual([`${basename(h.lock)}.takeover`]);
    expect(existsSync(join(h.lock, HOLDER_FILE))).toBe(true);
  });

  it("leaves a fresh lock a live pid holds", () => {
    const h = home();
    heldBy(h.lock, process.pid);
    expect(takeRotateLock({ env: h.env })).toBeNull();
    expect(takeRotateLock({ env: h.env, now: () => Date.now() + STALE_MS - 60_000 })).toBeNull();
    expect(existsSync(join(h.lock, HOLDER_FILE))).toBe(true);
  });
});
