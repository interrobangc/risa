// The inbox store's reads from a clone the process can't write (RISA-4373): a planner's or a
// Codex session's sandbox may read the store but not write it, and a read still lists. The
// fixture's temp bare repo and clone folders (private-store-fixture.mjs), never ~/.risa.
// Tests ./private-store-read.ts
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { withTickMemo } from "../shared/tick-memo.ts";
import { TRACKING, cloneName } from "./private-store-read.ts";
import { storeFor } from "./private-store-write.ts";
import { runGroup } from "../test-support/test-temp.mjs";
import {
  add,
  ageClone,
  FILE,
  fast,
  remote,
  root,
  store,
  useStoreFixture,
} from "../test-support/private-store-fixture.mjs";

useStoreFixture();

/** An exec that isn't the default one, so the store keeps no answer: git's, its failure thrown as execFileSync's. */
const uncached = (cmd, args, { env, encoding, stdio }) => {
  const r = runGroup(cmd, args, { env, encoding, stdio });
  if (r.status !== 0) throw Object.assign(new Error(`git ${args.join(" ")}`), r);
  return r.stdout;
};

/** Removes every loose object of CLONE. */
const emptied = (clone) => {
  for (const d of readdirSync(join(clone, "objects")))
    if (/^[0-9a-f]{2}$/.test(d)) rmSync(join(clone, "objects", d), { recursive: true });
};

/** Sets every folder under DIR (DIR too) to MODE. */
const chmodDirs = (dir, mode) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) chmodDirs(p, mode);
  }
  chmodSync(dir, mode);
};

describe("a read from a clone it can't write", () => {
  it("still reads the files", () => {
    const s = store("ro");
    s.writeFiles([FILE], () => ({ [FILE]: add("one")(null) }), "seed", fast);
    const clones = join(root, "clones-ro");
    chmodDirs(clones, 0o555);
    try {
      expect(store("ro").readMany([FILE])).toEqual({ [FILE]: add("one")(null) });
    } finally {
      chmodDirs(clones, 0o755);
    }
  });
});

describe("a strict read of a clone git can't read (RISA-4669)", () => {
  /** A seeded store whose clone is the only folder in its own; an exec of its own, so no answer is kept. */
  const seeded = () => {
    const s = storeFor(remote, {
      env: { RISA_INBOX_STORE: join(root, "clones-bad") },
      exec: /** @type {any} */ (uncached),
    });
    s.writeFiles([FILE], () => ({ [FILE]: add("one")(null) }), "seed", fast);
    const clone = join(root, "clones-bad", readdirSync(join(root, "clones-bad"))[0]);
    const many = (strict) => s.readMany([FILE], { fetch: false, strict });
    return { s, clone, many, read: (file, strict) => s.read(file, { fetch: false, strict }) };
  };

  it.each([
    ["with no HEAD", (clone) => rmSync(join(clone, "HEAD"))],
    ["with a garbled HEAD", (clone) => writeFileSync(join(clone, "HEAD"), "crumbs")],
    ["with its objects gone", (clone) => emptied(clone)],
  ])("%s throws, where a plain one sees no file", (_what, damage) => {
    const { s, clone, many, read } = seeded();
    damage(clone);
    expect(s.names({ fetch: false })).toEqual([]);
    expect(() => s.names({ fetch: false, strict: true })).toThrow(/couldn't read the store's clone/);
    expect(read(FILE, false)).toBeNull();
    expect(() => read(FILE, true)).toThrow(/couldn't read the store's clone/);
    expect(() => many(true)).toThrow(/couldn't read the store's clone/);
  });

  it("throws for a file whose text or folder is lost, its commit whole (RISA-5409)", () => {
    const { s, clone, many, read } = seeded();
    const nested = "plans/sample-plan.md";
    s.writeFiles([nested], () => ({ [nested]: "# Plan\n" }), "seed a folder", fast);
    const git = (...args) => runGroup("git", ["-C", clone, ...args], { encoding: "utf8" }).stdout.trim();
    const tip = "refs/remotes/origin/main";
    const lose = (rev) => {
      const id = git("rev-parse", rev);
      rmSync(join(clone, "objects", id.slice(0, 2), id.slice(2)));
    };
    lose(`${tip}:${FILE}`);
    expect(read(FILE, false)).toBeNull();
    expect(() => read(FILE, true)).toThrow(/couldn't read the store's clone/);
    expect(() => many(true)).toThrow(/couldn't read the store's clone/);
    expect(read("other.md", true)).toBeNull();
    lose(`${tip}:plans`);
    expect(() => read(nested, true)).toThrow(/couldn't read the store's clone/);
  });

  it("still finds no file where there is none: a path the tip lacks, a branch never fetched, no clone", () => {
    const { clone, read } = seeded();
    expect(read("other.md", true)).toBeNull();
    runGroup("git", ["-C", clone, "update-ref", "-d", "refs/remotes/origin/main"]);
    expect(read(FILE, true)).toBeNull();
    rmSync(clone, { recursive: true });
    expect(read(FILE, true)).toBeNull();
  });
});

describe("the fetches of a dispatcher's tick (RISA-5272)", () => {
  /** A store whose git calls are counted, on a remote holding FILE with "one"; `down` fails its fetches. */
  const counted = () => {
    store("seed").writeFiles([FILE], () => ({ [FILE]: add("one")(null) }), "seed", fast);
    const net = { fetches: 0, down: false };
    const exec = (cmd, args, opts) => {
      if (args.includes("fetch")) {
        net.fetches += 1;
        if (net.down) throw Object.assign(new Error("git fetch"), { status: 128, stderr: "fatal: no route" });
      }
      return uncached(cmd, args, opts);
    };
    const env = { RISA_INBOX_STORE: join(root, "clones-tick") };
    const s = storeFor(remote, { env, exec: /** @type {any} */ (exec) });
    return { s, net };
  };

  it("one fetch serves every read of the tick, a new one each tick and each read outside", () => {
    const { s, net } = counted();
    withTickMemo(() => {
      expect(s.read(FILE)).toContain("one");
      store("other").writeFiles([FILE], (t) => ({ [FILE]: add("two")(t[FILE]) }), "two", fast);
      expect(s.read(FILE)).not.toContain("two");
      expect(Object.keys(s.readMany([FILE, "other.md"]))).toHaveLength(2);
      expect(s.files()).toEqual([FILE]);
      expect(net.fetches).toBe(1);
      // One about to act on it asks for the store as it is now.
      expect(s.renew()).toBe(true);
      expect(s.read(FILE)).toContain("two");
      expect(net.fetches).toBe(2);
    });
    withTickMemo(() => s.read(FILE));
    expect(net.fetches).toBe(3);
    s.read(FILE);
    s.read(FILE);
    expect(net.fetches).toBe(5);
  });

  it("a failed fetch is made again by the next read", () => {
    const { s, net } = counted();
    withTickMemo(() => {
      net.down = true;
      expect(() => s.read(FILE, { strict: true })).toThrow(/no route/);
      net.down = false;
      expect(s.read(FILE, { strict: true })).toContain("one");
      // A copy is there, but nobody is told it is the store as it is now.
      net.down = true;
      expect(s.renew()).toBe(false);
      expect(s.read(FILE, { strict: true })).toContain("one");
    });
  });
});

describe("the last good fetch (RISA-5638)", () => {
  const headOf = (/** @type {string} */ name) =>
    join(root, `clones-${name}`, cloneName(remote), "FETCH_HEAD");
  const branchOf = (/** @type {string} */ name) => join(headOf(name), "..", TRACKING);
  /** The time the clone NAME's last fetch is set to, 20 minutes back. */
  const aged = (/** @type {string} */ name) => {
    const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 20 * 60_000);
    ageClone(join(headOf(name), ".."), at);
    return at.getTime();
  };

  it("is none before one, then that fetch's own time, and an emptied file is no word on it", () => {
    const s = store("fetched");
    expect(s.lastFetch()).toBeNull();
    s.write(FILE, add("one"), "seed", fast);
    s.renew();
    const at = aged("fetched");
    expect(s.lastFetch()).toBe(at);
    // A fetch under way: git empties the file as it starts, its time then the start's.
    writeFileSync(headOf("fetched"), "");
    expect(s.lastFetch()).toBe(at);
  });

  it("is no newer for a fetch that couldn't move the branch", () => {
    const s = store("stuck");
    s.write(FILE, add("one"), "seed", fast);
    s.renew();
    const at = aged("stuck");
    expect(s.lastFetch()).toBe(at);
    store("elsewhere").write(FILE, add("three"), "another's", fast);
    const lock = join(headOf("stuck"), "..", "refs/remotes/origin/main.lock");
    mkdirSync(join(lock, ".."), { recursive: true });
    writeFileSync(lock, "");
    expect(s.renew()).toBe(false);
    expect(statSync(headOf("stuck")).size).toBeGreaterThan(0);
    expect(s.lastFetch()).toBe(at);
    rmSync(lock);
    expect(s.renew()).toBe(true);
    expect(s.lastFetch()).toBe(statSync(headOf("stuck")).mtimeMs);
  });

  it("is a push's own time once it moved the branch, read for the first time after it, however old the fetch", () => {
    const s = store("pushed");
    s.write(FILE, add("one"), "seed", fast);
    s.renew();
    const from = Date.now();
    s.write(FILE, add("two"), "more", fast);
    // The fetch names the commit before the push, whenever it was made.
    expect(readFileSync(headOf("pushed"), "utf8").startsWith(String(s.commit()))).toBe(false);
    const old = new Date(from - 1_200_000);
    utimesSync(headOf("pushed"), old, old);
    expect(s.lastFetch()).toBe(statSync(branchOf("pushed")).mtimeMs);
    // A file's time and the clock's may differ by less than a second.
    expect(Number(s.lastFetch())).toBeGreaterThan(from - 1000);
  });

  it("stays the old one after a fetch that failed, and is the branch's own where no fetch was seen", () => {
    for (const name of ["old", "new"]) {
      store(name).write(FILE, add(name), "seed", fast);
      store(name).renew();
    }
    const at = aged("old");
    expect(store("old").lastFetch()).toBe(at);
    renameSync(remote, `${remote}.away`);
    for (const name of ["old", "new"]) expect(store(name).renew()).toBe(false);
    expect([store("old").lastFetch(), store("new").lastFetch()]).toEqual([
      at,
      statSync(branchOf("new")).mtimeMs,
    ]);
  });
});

describe("a read whose fetch has a bound of its own (RISA-5692)", () => {
  it("ends each of its git commands whatever it does, one that writes refs by a TERM first", () => {
    /** @type {string[][]} */
    const calls = [];
    const exec = (cmd, args, opts) => {
      const words = cmd === "git" ? args : args.slice(args.indexOf("git") + 1);
      calls.push([words.find((w) => /^(fetch|ls-remote|update-ref)$/.test(w)) ?? "", cmd, opts.killSignal]);
      return uncached(cmd, args, opts);
    };
    const run = (/** @type {object} */ opts) => {
      calls.length = 0;
      // An empty remote: the fetch fails, ls-remote tells why, and the tracking ref is dropped.
      storeFor(remote, {
        env: { RISA_INBOX_STORE: join(root, "bound") },
        exec: /** @type {any} */ (exec),
      }).read(FILE, opts);
      return calls.filter(([word]) => word);
    };
    expect(run({ fetchMs: 20_000 })).toEqual([
      ["fetch", "bash", "SIGTERM"],
      ["ls-remote", "git", "SIGKILL"],
      ["update-ref", "bash", "SIGTERM"],
    ]);
    expect(run({}).map(([, cmd, signal]) => [cmd, signal])).toEqual(Array(3).fill(["git", "SIGTERM"]));
  });

  it("gives each of them only what those before it left (RISA-6034)", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    onTestFinished(() => clock.mockRestore());
    /** @type {[string, number][]} */
    const limits = [];
    const exec = (cmd, args, opts) => {
      const word = args.find((w) => /^(fetch|ls-remote|update-ref)$/.test(w));
      if (word) limits.push([word, opts.timeout]);
      try {
        return uncached(cmd, args, { ...opts, timeout: 60_000 });
      } finally {
        if (word) clock.mockReturnValue(Date.now() + 3_000);
      }
    };
    const env = { RISA_INBOX_STORE: join(root, "left") };
    const left = [
      ["fetch", 10_000],
      ["ls-remote", 7_000],
      ["update-ref", 4_000],
    ];
    for (const opts of [{ fetchMs: 10_000 }, { by: 1_019_000 }]) {
      limits.length = 0;
      storeFor(remote, { env, exec: /** @type {any} */ (exec) }).read(FILE, opts);
      expect(limits).toEqual(left);
    }
  });

  it("says that an emptied remote's old copy is read still, where that couldn't be dropped (RISA-6033)", () => {
    const at = { env: { RISA_INBOX_STORE: join(root, "undropped") } };
    storeFor(remote, at).write(FILE, add("old"), "seed", fast);
    const dropped = runGroup("git", [
      "-C",
      remote,
      "update-ref",
      "-d",
      `refs/heads/${TRACKING.split("/").at(-1)}`,
    ]);
    expect(dropped.status).toBe(0);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => said.mockRestore());
    const exec = (cmd, args, opts) => {
      if (args.includes("update-ref")) throw Object.assign(new Error("failed"), { stderr: "fatal: no\n" });
      return uncached(cmd, args, opts);
    };
    const read = storeFor(remote, { ...at, exec: /** @type {any} */ (exec) }).read(FILE, { fetch: true });
    expect(read).toContain("old");
    expect(said.mock.calls.flat().join()).toMatch(/is read still: fatal: no/);
    said.mockClear();
    expect(storeFor(remote, at).read(FILE, { fetch: true })).toBeNull();
    expect(said).not.toHaveBeenCalled();
  });
});
