// The lock (lock.ts): a stale lock is taken over under its guard, so of
// two waiters on one stale lock exactly one takes it and the other waits for it
// (RISA-989, RISA-367). Each waiter is
// its own node process; the lock is in a throwaway dir in the OS temp dir. Ages
// are on the file clock, so a system clock ahead of it lets no second taker in
// (RISA-1210). A crashed taker's guard is removed by its owner file's name, so a
// slower waiter never removes the fresh guard a faster one has made since
// (RISA-1211), and never removes a live taker's guard, however old (RISA-1286).
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { withLock } from "./lock.ts";
import { sameStart, startFrom, startIn } from "./processes.ts";

const LOCK_MJS = new URL("./lock.ts", import.meta.url).href;
/** A wait of two tries: a lock wrongly thought free is taken on the first, however slow the machine. */
const WAIT_MS = 100;
let root, lock;

beforeEach(() => {
  root = realpathSync(tempDir("backlog-lock-mjs-"));
  lock = join(root, "risa-backlog.lock");
  // A crashed writer's lock: a minute old.
  mkdirSync(lock);
  const old = Date.now() / 1000 - 60;
  utimesSync(lock, old, old);
});
afterEach(() => removeTemp(root));

// A waiter: once it judges the lock stale it waits until every waiter in `all`
// has too, so their takeovers race; about to replace the lock, it waits (a second at most) for
// every waiter to get there too, which only a takeover without the guard lets happen, and there
// "b" goes second, so it would replace the lock "a" has just made (RISA-1173). Under the lock it
// logs its stay. With `skew`,
// its Date.now runs that many ms ahead of the file clock. With `race`, the two
// waiters meet at a crashed guard: both judge it stale, "a" removes it first and
// takes a fresh guard, and only then "b" goes on to remove the stale one, while
// "a" waits under its guard and logs whether its guard still stands. With
// `live`, it only counts its tries on the stale lock (one per pass past the
// guard) and logs a guard it judges a crashed taker's.
const waiter = (id, all, { skew = 0, race = false, live = false } = {}) =>
  new Promise((resolve) => {
    const script = `
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { withLock } from ${JSON.stringify(LOCK_MJS)};
const { B, ID, ALL, LOCK, SKEW, RACE, LIVE } = process.env;
const realNow = Date.now;
Date.now = () => realNow() + Number(SKEW);
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const onStale = () => {
  writeFileSync(B + "/seen-" + ID, "");
  while (!ALL.split(",").every((w) => existsSync(B + "/seen-" + w))) nap(20);
};
const onMeet = () => {
  writeFileSync(B + "/taking-" + ID, "");
  const end = realNow() + 1000;
  while (!ALL.split(",").every((w) => existsSync(B + "/taking-" + w)) && realNow() < end) nap(20);
  if (ID === "b") nap(200);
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
}, RACE ? { onStale, onGuardStale, onTaking } : LIVE ? {
  onStale: () => appendFileSync(B + "/tries-" + ID, "."),
  onGuardStale: () => appendFileSync(B + "/log", "guard judged crashed\\n"),
} : { onStale, onTaking: onMeet });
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
        LIVE: live ? "1" : "",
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

  it("a live taker's guard, however old, is never judged a crashed one's (RISA-1286)", async () => {
    // A taker stalled past the guard's 10 s while it runs: its guard looks crashed
    // by age alone. This process stands in for the live taker.
    const guard = `${lock}.takeover`;
    mkdirSync(guard);
    const owner = join(guard, `owner.${process.pid}.live`);
    writeFileSync(owner, "");
    const old = Date.now() / 1000 - 60;
    utimesSync(owner, old, old);
    utimesSync(guard, old, old);
    const done = waiter("a", ["a"], { live: true });
    // Its second try means its first went past the guard and left it standing.
    const tries = () =>
      existsSync(join(root, "tries-a")) ? readFileSync(join(root, "tries-a"), "utf8").length : 0;
    const end = Date.now() + 10_000;
    while (tries() < 2 && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    expect(tries()).toBeGreaterThanOrEqual(2);
    expect(existsSync(owner)).toBe(true);
    // The taker lets go; the waiter takes the still-stale lock over.
    rmSync(guard, { recursive: true, force: true });
    expect(await done).toEqual({ status: 0, err: "" });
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
    // "a"'s guard stood, and one held the lock at a time. Not always "a" first:
    // "b"'s own mkdir can land between "a"'s removal of the stale lock and its
    // mkdir, and then "a" waits its turn (RISA-1286).
    const [guardLine, first, ...rest] = log();
    expect(guardLine).toBe("guard stands");
    const id = first.slice(3);
    const other = id === "a" ? "b" : "a";
    expect([first, ...rest]).toEqual([`in ${id}`, `out ${id}`, `in ${other}`, `out ${other}`]);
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

  // The lock made to look a minute old, as a slow writer's is after its tries (RISA-5185).
  const aged = () => {
    const old = Date.now() / 1000 - 60;
    utimesSync(lock, old, old);
  };

  it("a lock whose holder still runs is its own however old: the waiter gives up (RISA-5185)", () => {
    rmSync(lock, { recursive: true });
    const waiting = () => withLock(lock, () => "taken", { waitMs: WAIT_MS });
    const got = withLock(lock, () => {
      aged();
      expect(waiting).toThrow(new RegExp(`is locked \\(.*, held by pid ${process.pid}\\); try again`));
      return readdirSync(lock);
    });
    expect(got).toEqual([`holder.${process.pid}`]);
    expect(existsSync(lock)).toBe(false);
  });

  it("a holder ps can't read isn't known gone: its lock is kept, and the waiter says why (RISA-5212)", () => {
    rmSync(lock, { recursive: true });
    // No start from the kernel, as on macOS: where it gives one, ps isn't asked at all.
    const reads = {
      probe: () => ({ state: "unknown", cause: "ps failed (EAGAIN)" }),
      start: () => undefined,
    };
    withLock(
      lock,
      () => {
        aged();
        expect(() => withLock(lock, () => "taken", { waitMs: WAIT_MS, ...reads })).toThrow(
          `held by pid ${process.pid}, which couldn't be read: ps failed (EAGAIN)); try again`,
        );
      },
      reads,
    );
  });

  it("a holder ps can't read whose pid isn't there is gone: its old lock is taken (RISA-5212)", () => {
    writeFileSync(join(lock, `holder.${2 ** 22 + 1}`), "");
    aged();
    const probe = () => ({ state: "unknown", cause: "ps failed (ENOENT)" });
    expect(withLock(lock, () => "taken", { waitMs: WAIT_MS, probe })).toBe("taken");
  });

  it("a holder file older than the process with its number names nobody: the pid was taken again", () => {
    const named = join(lock, `holder.${process.pid}`);
    writeFileSync(named, "");
    const before = Date.now() / 1000 - process.uptime() - 3600;
    utimesSync(named, before, before);
    aged();
    expect(withLock(lock, () => "taken", { waitMs: WAIT_MS })).toBe("taken");
  });

  // Where the kernel keeps a process's start no clock step moves, the owner file holds it (RISA-5213).
  describe("an owner file holding its holder's start", () => {
    /** This process named the holder, of start "777", its file an hour older than the process: a clock stepped forward. */
    const stepped = () => {
      const named = join(lock, `holder.${process.pid}`);
      writeFileSync(named, "777");
      const before = Date.now() / 1000 - process.uptime() - 3600;
      utimesSync(named, before, before);
      aged();
    };
    const waiting = (/** @type {string | null | undefined} */ has) => () =>
      withLock(lock, () => "taken", { waitMs: WAIT_MS, start: () => has });

    it("the holder writes its own", () => {
      rmSync(lock, { recursive: true });
      const held = withLock(lock, () => readFileSync(join(lock, `holder.${process.pid}`), "utf8"), {
        start: () => "777",
      });
      expect(held).toBe("777");
    });

    it("is its holder's while the pid has that start, however old the file looks", () => {
      stepped();
      expect(waiting("777")).toThrow(`held by pid ${process.pid}); try again`);
    });

    it("names nobody once the pid has another start, or no process", () => {
      stepped();
      expect(waiting("888")()).toBe("taken");
      mkdirSync(lock);
      stepped();
      expect(waiting(null)()).toBe("taken");
    });

    it("the start is read past a command with spaces and brackets, and a zombie has none", () => {
      const rest = "1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 4242 20 21";
      expect(startIn(`77 (a) b (c)) S ${rest}`)).toBe("4242");
      expect(startIn(`77 (node) Z ${rest}`)).toBe(null);
      expect(startIn("77 (node) S 1 2")).toBe(undefined);
    });

    it("holds the boot's id beside the ticks: a later boot's process with the pid and the tick is no holder (RISA-5214)", () => {
      const stat = `77 (node) S ${"1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 4242 20 21"}`;
      const proc = (/** @type {string} */ boot) => (/** @type {string} */ path) => {
        if (path === "/proc/77/stat") return stat;
        if (path === "/proc/sys/kernel/random/boot_id" && boot) return `${boot}\n`;
        throw Object.assign(new Error("no such file"), { code: "ENOENT" });
      };
      expect(startFrom(77, proc("boot-a"))).toBe("4242 boot-a");
      // No boot id to read: the ticks alone.
      expect(startFrom(77, proc(""))).toBe("4242");

      const named = join(lock, `holder.${process.pid}`);
      const held = (/** @type {string} */ file, /** @type {string} */ has) => {
        writeFileSync(named, file);
        aged();
        return waiting(has);
      };
      expect(held("4242 boot-a", "4242 boot-a")).toThrow(`held by pid ${process.pid}); try again`);
      expect(held("4242 boot-a", "4242 boot-b")()).toBe("taken");
      // A file of an older release holds ticks only, and a boot id may not be read: the ticks say.
      mkdirSync(lock);
      expect(held("4242", "4242 boot-b")).toThrow(`held by pid ${process.pid}); try again`);
      expect(held("4242 boot-a", "4242")).toThrow(`held by pid ${process.pid}); try again`);
      expect(sameStart("4242 boot-a", "4243 boot-a")).toBe(false);
    });

    it("a process whose /proc entry can't be read isn't gone: its lock is kept, and the waiter says why (RISA-5215)", () => {
      /** A /proc where PID's entry fails with CODE, this process's own reading or not (no /proc here). */
      const proc =
        (/** @type {string} */ code, own = true) =>
        (/** @type {string} */ path) => {
          if (own && path === "/proc/self/stat") return "1 (node) S";
          throw Object.assign(new Error(code), { code });
        };
      const there = () => false;
      const none = () => true;
      // Another user's under hidepid=1 (EACCES), or hidepid=2 (no entry, though signal 0 finds it).
      expect(startFrom(77, proc("EACCES"), there)).toEqual({
        unread: "/proc/77/stat can't be read (EACCES)",
      });
      expect(startFrom(77, proc("ENOENT"), there)).toEqual({
        unread: "/proc/77/stat can't be read (ENOENT)",
      });
      expect(startFrom(77, proc("ENOENT"), none)).toBe(null);
      // No /proc at all (macOS): no start is kept, and ages judge.
      expect(startFrom(77, proc("ENOENT", false), there)).toBe(undefined);

      stepped();
      const start = () => startFrom(process.pid, proc("EACCES"));
      expect(() => withLock(lock, () => "taken", { waitMs: WAIT_MS, start })).toThrow(
        `held by pid ${process.pid}, which couldn't be read: /proc/${process.pid}/stat can't be read (EACCES)); try again`,
      );
    });

    it("is judged by ages where no start can be read", () => {
      stepped();
      expect(waiting(undefined)()).toBe("taken");
    });
  });

  // An owner file that can't be read (a folder stands in: root reads any file) is judged by its age (RISA-5217).
  describe("an owner file that can't be read", () => {
    const unreadable = () => {
      const named = join(lock, `holder.${process.pid}`);
      mkdirSync(named);
      return named;
    };
    // No start kept, as on macOS: ages judge.
    const reads = { waitMs: WAIT_MS, start: () => undefined };

    it("is its holder's while that process is as old as it: the waiter gives up", () => {
      unreadable();
      aged();
      expect(() => withLock(lock, () => "taken", reads)).toThrow(`held by pid ${process.pid}); try again`);
    });

    it("where starts are kept it may hold one, and ages misjudge after a clock step: its holder is unknown, and kept", () => {
      const named = unreadable();
      const before = Date.now() / 1000 - process.uptime() - 3600;
      utimesSync(named, before, before);
      aged();
      expect(() => withLock(lock, () => "taken", { waitMs: WAIT_MS, start: () => "777" })).toThrow(
        new RegExp(
          `held by pid ${process.pid}, which couldn't be read: .*holder\\.${process.pid} can't be read \\(EISDIR\\)`,
        ),
      );
      // No process with the pid is no holder, read or not.
      expect(withLock(lock, () => "taken", { waitMs: WAIT_MS, start: () => null })).toBe("taken");
    });

    it("names nobody once a later process has its pid: the old lock is taken", () => {
      const named = unreadable();
      const before = Date.now() / 1000 - process.uptime() - 3600;
      utimesSync(named, before, before);
      aged();
      expect(withLock(lock, () => "taken", reads)).toBe("taken");
    });
  });

  it("an old lock naming a holder that is gone is taken", () => {
    writeFileSync(join(lock, `holder.${2 ** 22 + 1}`), "");
    aged();
    expect(withLock(lock, () => "taken", { waitMs: WAIT_MS })).toBe("taken");
    expect(existsSync(lock)).toBe(false);
  });
});
