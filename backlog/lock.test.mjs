// The backlog lock (lock.mjs): a stale lock is taken over under its guard, so of
// two waiters on one stale lock exactly one takes it and the other waits for it
// (RISA-989, as lib.sh's with_backlog_lock does since RISA-367). Each waiter is
// its own node process; the lock is in a throwaway dir in the OS temp dir. Ages
// are on the file clock, so a system clock ahead of it lets no second taker in
// (RISA-1210). A crashed taker's guard is removed by its owner file's name, so a
// slower waiter never removes the fresh guard a faster one has made since
// (RISA-1211).
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const LOCK_MJS = new URL("./lock.mjs", import.meta.url).href;
let root, lock;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "backlog-lock-mjs-")));
  lock = join(root, "risa-backlog.lock");
  // A crashed writer's lock: a minute old.
  mkdirSync(lock);
  const old = Date.now() / 1000 - 60;
  utimesSync(lock, old, old);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// A waiter: once it judges the lock stale it waits until every waiter in `all`
// has too, so their takeovers race; under the lock it logs its stay. With `skew`,
// its Date.now runs that many ms ahead of the file clock. With `race`, the two
// waiters meet at a crashed guard: both judge it stale, "a" removes it first and
// takes a fresh guard, and only then "b" goes on to remove the stale one, while
// "a" waits under its guard and logs whether its guard still stands.
const waiter = (id, all, { skew = 0, race = false } = {}) =>
  new Promise((resolve) => {
    const script = `
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { withLock } from ${JSON.stringify(LOCK_MJS)};
const { B, ID, ALL, LOCK, SKEW, RACE } = process.env;
const realNow = Date.now;
Date.now = () => realNow() + Number(SKEW);
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const onStale = () => {
  writeFileSync(B + "/seen-" + ID, "");
  while (!ALL.split(",").every((w) => existsSync(B + "/seen-" + w))) nap(20);
};
const waitFor = (f) => { while (!existsSync(B + "/" + f)) nap(20); };
const onGuardStale = () => {
  writeFileSync(B + "/guard-stale-" + ID, "");
  ALL.split(",").forEach((w) => waitFor("guard-stale-" + w));
  if (ID === "b") waitFor("taking-a");
};
const onTaking = () => {
  writeFileSync(B + "/taking-" + ID, "");
  if (ID !== "a") return;
  nap(600); // "b" removes the stale guard meanwhile
  appendFileSync(B + "/log", "guard " + (existsSync(LOCK + ".takeover") ? "stands" : "gone") + "\\n");
};
withLock(LOCK, () => {
  appendFileSync(B + "/log", "in " + ID + "\\n");
  nap(500);
  appendFileSync(B + "/log", "out " + ID + "\\n");
}, RACE ? { onStale, onGuardStale, onTaking } : { onStale });
`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: {
        ...process.env,
        B: root,
        ID: id,
        ALL: all.join(","),
        LOCK: lock,
        SKEW: String(skew),
        RACE: race ? "1" : "",
      },
    });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (status) => resolve({ status, err }));
  });
const log = () => readFileSync(join(root, "log"), "utf8").trim().split("\n");

describe("withLock over a stale lock", () => {
  it("takes it over alone and drops it after", async () => {
    expect(await waiter("a", ["a"])).toEqual({ status: 0, err: "" });
    expect(log()).toEqual(["in a", "out a"]);
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(`${lock}.takeover`)).toBe(false);
  });

  it("two waiters on it: exactly one takes it, the other waits and takes it after release", async () => {
    const results = await Promise.all([waiter("a", ["a", "b"]), waiter("b", ["a", "b"])]);
    expect(results).toEqual([
      { status: 0, err: "" },
      { status: 0, err: "" },
    ]);
    const [first, ...rest] = log();
    const id = first.slice(3);
    const other = id === "a" ? "b" : "a";
    // Never two holders at once: one stay ends before the other starts.
    expect([first, ...rest]).toEqual([`in ${id}`, `out ${id}`, `in ${other}`, `out ${other}`]);
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(`${lock}.takeover`)).toBe(false);
  });

  it("a fresh guard is a live taker's even with the system clock 15 s ahead: it waits, never removes it (RISA-1210)", async () => {
    const guard = `${lock}.takeover`;
    mkdirSync(guard);
    writeFileSync(join(guard, "owner.live"), "");
    const done = waiter("a", ["a"], { skew: 15_000 });
    // Once the waiter has judged the lock stale and met the guard, the taker lets go.
    while (!existsSync(join(root, "seen-a"))) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 400));
    const live = existsSync(guard);
    rmSync(guard, { recursive: true, force: true });
    expect(await done).toEqual({ status: 0, err: "" });
    expect(live).toBe(true);
    expect(log()).toEqual(["in a", "out a"]);
    expect(existsSync(lock)).toBe(false);
  });

  it("two waiters on a crashed guard: the slower one's removal leaves the fresh guard, exactly one holds the lock (RISA-1211)", async () => {
    const guard = `${lock}.takeover`;
    mkdirSync(guard);
    const owner = join(guard, "owner.crashed");
    writeFileSync(owner, "");
    const old = Date.now() / 1000 - 60;
    utimesSync(owner, old, old);
    utimesSync(guard, old, old);
    const results = await Promise.all([
      waiter("a", ["a", "b"], { race: true }),
      waiter("b", ["a", "b"], { race: true }),
    ]);
    expect(results).toEqual([
      { status: 0, err: "" },
      { status: 0, err: "" },
    ]);
    // "a" took the lock over; "b" only after "a" let it go.
    expect(log()).toEqual(["guard stands", "in a", "out a", "in b", "out b"]);
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(guard)).toBe(false);
    expect(readdirSync(root).filter((n) => n.includes(".takeover"))).toEqual([]);
  });

  it("a fresh lock is waited for, not taken over", async () => {
    utimesSync(lock, new Date(), new Date());
    setTimeout(() => rmSync(lock, { recursive: true, force: true }), 400);
    expect(await waiter("a", ["a"])).toEqual({ status: 0, err: "" });
    expect(existsSync(join(root, "seen-a"))).toBe(false);
    expect(log()).toEqual(["in a", "out a"]);
  });
});
