// The slice slot command and its files (slice-budget.ts, slice-claims.ts): each flag's line and exit, a claim
// from its start to its slice being live, starts racing for one slot, and which slices git says are merged. What
// counts is scheduling/slot-reading.test.mjs's.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { worktreeHeads } from "../build/door.ts";
import { describe, expect, it } from "vitest";
import { isMergedSlice } from "../scheduling/slot-facts.ts";
import { liveSlices, staleSlices } from "../scheduling/slot-reading.ts";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { CLAIM_MS, claimSlot, readClaims, refreshClaim, releaseClaim } from "./slice-claims.ts";

const SCRIPT = new URL("./slice-budget.ts", import.meta.url).pathname;

describe("the slot command", () => {
  /** The command in an empty checkout, a budget of 1: its exit, its words, and the claims after it. */
  const command = () => {
    const dir = realpathSync(testTempDir("slice-command-"));
    const main = join(dir, "main");
    const state = join(dir, "q");
    mkdirSync(main);
    const env = { ...process.env, RISA_MAX_SLICES: "1", RISA_MACHINE_CONFIG: "" };
    delete env.RISA_LOAD_GATE;
    delete env.RISA_LEASES;
    const slice = (/** @type {string} */ name) => join(main, ".loops", name);
    const run = (/** @type {string[]} */ ...args) => {
      const r = runGroup(process.execPath, [SCRIPT, ...args], { cwd: main, encoding: "utf8", env });
      return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
    };
    const claims = () => readClaims(state).map((c) => [basename(c.path), c.ms, c.untilLive ?? false]);
    return { main, state, slice, run, claims };
  };

  it("prints the count plainly, for people and as JSON", () => {
    const { main, run } = command();
    expect(run("--main", main)).toEqual({ code: 0, out: "ok 0 1 - -", err: "" });
    expect(run("--main", main, "--say").out).toMatch(/^slice budget: 0 of 1 live slices/);
    expect(JSON.parse(run("--main", main, "--json").out)).toMatchObject({ state: "ok", count: 0, budget: 1 });
  });

  it("claims, refuses past the budget, holds on, hands on and gives back", () => {
    const { main, state, slice, run, claims } = command();
    const claim = (/** @type {string} */ name, /** @type {string[]} */ ...more) =>
      run("--main", main, "--claim", slice(name), "--state", state, ...more).out;
    expect(claim("a-1", "--hold", "60")).toMatch(/^ok 0 1 /);
    expect(claims()).toEqual([["a-1", 60_000, false]]);
    expect(claim("a-2")).toMatch(/^full 1 1 - a-1\(starting\)$/);
    expect(run("--refresh", slice("a-1"), "--state", state)).toEqual({ code: 0, out: "", err: "" });
    expect(claims()).toEqual([["a-1", 60_000, false]]);
    expect(run("--keep", slice("a-1"), "--state", state)).toEqual({ code: 0, out: "", err: "" });
    expect(claims()).toEqual([["a-1", 60_000, true]]);
    expect(run("--release", slice("a-1"), "--state", state)).toEqual({ code: 0, out: "", err: "" });
    expect(claims()).toEqual([]);
    // Taken and handed on in the one start.
    expect(claim("a-2", "--keep", slice("a-2"))).toMatch(/^ok /);
    expect(claims()).toEqual([["a-2", CLAIM_MS, true]]);
  });

  it("refuses an argument it doesn't know, and a claim with no folder", () => {
    const { slice, run } = command();
    expect(run("--fast")).toMatchObject({
      code: 2,
      out: "",
      err: expect.stringContaining("unknown argument --fast"),
    });
    for (const flag of ["--claim", "--release", "--refresh", "--keep"])
      expect(run(flag, slice("a-1"))).toMatchObject({
        code: 2,
        err: expect.stringContaining("need --state"),
      });
  });
});

describe("a slice's slot", () => {
  // RISA-2577 (reopened): merged headless slices still read live, and the next slices waited
  // for a slot until each was ended by hand.
  it("never counts a slice merged into its prd branch live, whatever its session shows", () => {
    const main = testTempDir("slice-merged-");
    const git = (cwd, ...args) => {
      const r = runGroup("git", args, { cwd, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    };
    git(main, "init", "-q", "-b", "main");
    git(main, "config", "user.email", "sample@example.test");
    git(main, "config", "user.name", "Sample");
    git(main, "commit", "-q", "--allow-empty", "-m", "chore: start");
    git(main, "branch", "prd/f");
    const loops = join(main, ".loops");
    git(main, "worktree", "add", "-q", join(loops, "f"), "prd/f");
    for (const n of [1, 2, 3]) {
      git(main, "worktree", "add", "-q", "-b", `slice/f/${n}`, join(loops, `f-${n}`), "prd/f");
      if (n < 3) git(join(loops, `f-${n}`), "commit", "-q", "--allow-empty", "-m", `fix: ${n}`);
    }
    git(join(loops, "f"), "merge", "-q", "--no-ff", "-m", "merge 1", "slice/f/1");
    // f-1 merged; f-2 at work with its own commit; f-3 just cut, its tip on prd/f's own line.
    const slices = ["f-1", "f-2", "f-3"];
    const merged = slices.filter((name) => isMergedSlice(loops, name).merged);
    expect(merged).toEqual(["f-1"]);
    // One read of the topic's merges serves every slice, with the same answers.
    const shared = new Map();
    expect(slices.filter((name) => isMergedSlice(loops, name, shared).merged)).toEqual(["f-1"]);
    // So does one read of the repo's worktrees for their HEADs (RISA-4554).
    const heads = worktreeHeads(realpathSync(main));
    expect([...heads.keys()].map((d) => basename(d))).toEqual(expect.arrayContaining(slices));
    const at = join(realpathSync(main), ".loops");
    expect(slices.filter((name) => isMergedSlice(at, name, shared, heads).merged)).toEqual(["f-1"]);
    // A slice git can't read is not merged, and says why.
    git(main, "worktree", "add", "-q", "--detach", join(loops, "g-1"), "prd/f");
    const broken = isMergedSlice(loops, "g-1");
    expect(broken.merged).toBe(false);
    expect(broken.error).toBeTruthy();
    const records = slices.map((s) => ({
      name: `slice-${s}`,
      live: true,
      record: { headless: "true", pid: 1 },
    }));
    const heartbeats = slices.map((s) => ({
      session: `slice-${s}`,
      agent: null,
      stoppedAt: null,
      running: {},
    }));
    const args = { slices, records, heartbeats, merged };
    expect(liveSlices(args)).toEqual(["f-2", "f-3"]);
    expect(staleSlices(args)).toEqual(["f-1"]);
  });

  // RISA-2779: a restart took no slot check, so a machine ran past its budget.
  it("at a full budget, a restart of a slice holding no slot waits; one holding its slot doesn't", () => {
    const dir = testTempDir("slice-claim-");
    const loops = join(dir, ".loops");
    const read = () => ({ state: "full", budget: 2, held: [join(loops, "h-1"), join(loops, "h-2")] });
    expect(claimSlot(dir, join(loops, "h-3"), read).state).toBe("full");
    // A slice holding its slot keeps it, and its claim never counts it twice.
    const held = claimSlot(dir, join(loops, "h-2"), read);
    expect(held).toMatchObject({ state: "held", count: 2 });
    expect(claimSlot(dir, join(loops, "h-2"), read)).toMatchObject({ state: "held", count: 2 });
    // Its session stopped for the restart: its claim still holds the slot, so h-3 still waits.
    const gap = () => ({ state: "ok", budget: 2, held: [join(loops, "h-1")] });
    expect(claimSlot(dir, join(loops, "h-3"), gap).state).toBe("full");
    releaseClaim(dir, join(loops, "h-2"));
    expect(claimSlot(dir, join(loops, "h-3"), gap).state).toBe("ok");
  });

  // RISA-2779: when a slot came free every waiter started at once.
  it("of two waiters racing for one freed slot, exactly one takes it", async () => {
    const dir = testTempDir("slice-race-");
    const loops = join(dir, ".loops");
    const go = join(dir, "go");
    const mod = new URL("./slice-claims.ts", import.meta.url).href;
    // Each waiter spins until the go file appears, then claims; its reading takes 300ms, so
    // without the lock both read one free slot.
    const racer = (name) =>
      spawnGroup(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { existsSync, writeFileSync } from "node:fs";
           const { claimSlot } = await import(${JSON.stringify(mod)});
           writeFileSync(${JSON.stringify(join(dir, "ready-"))} + ${JSON.stringify(name)}, "");
           while (!existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 5));
           const read = () => {
             Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
             return { state: "ok", budget: 2, held: [${JSON.stringify(join(loops, "r-1"))}] };
           };
           console.log(claimSlot(${JSON.stringify(dir)}, ${JSON.stringify(join(loops, name))}, read).state);`,
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
    const out = (child) =>
      new Promise((done) => {
        let text = "";
        child.stdout.on("data", (d) => (text += d));
        child.on("close", () => done(text.trim()));
      });
    const racers = [racer("r-2"), racer("r-3")];
    const results = racers.map(out);
    const ready = () => ["r-2", "r-3"].every((n) => existsSync(join(dir, `ready-${n}`)));
    while (!ready()) await new Promise((r) => setTimeout(r, 5));
    writeFileSync(go, "");
    expect((await Promise.all(results)).sort()).toEqual(["full", "ok"]);
  });

  // RISA-4066: the claim command reads the budget once, under its lock; a claim that read it
  // outside, or took none, let two starts racing for the one free slot both go.
  it("of two claim commands racing for the one free slot, exactly one takes it", async () => {
    const dir = testTempDir("slice-race-cli-");
    const main = join(dir, "main");
    mkdirSync(main);
    const script = SCRIPT;
    const env = { ...process.env, RISA_MAX_SLICES: "1", RISA_MACHINE_CONFIG: "" };
    delete env.RISA_LOAD_GATE;
    delete env.RISA_LEASES;
    const claim = (name) =>
      new Promise((done) => {
        const child = spawnGroup(
          process.execPath,
          [script, "--main", main, "--claim", join(main, ".loops", name), "--state", join(dir, "q")],
          { env, stdio: ["ignore", "pipe", "pipe"] },
        );
        let text = "";
        child.stdout.on("data", (d) => (text += d));
        child.on("close", () => done(text.trim().split(" ")[0]));
      });
    expect((await Promise.all([claim("c-1"), claim("c-2")])).sort()).toEqual(["full", "ok"]);
  });

  // RISA-2913: a claim given back as commands/new.sh exited let a second start take the slot before the
  // first slice's agent was live; one whose start ran past CLAIM_MS lost it mid-start.
  it("holds a claim from its start until its slice is live, its bound running from its last progress", () => {
    const dir = testTempDir("slice-hold-");
    const loops = join(dir, ".loops");
    const [a, b] = [join(loops, "k-1"), join(loops, "k-2")];
    let t = 0;
    const clock = { now: () => t };
    let held = [];
    const read = () => ({ state: held.length >= 1 ? "full" : "ok", budget: 1, held });
    expect(claimSlot(dir, a, read, clock).state).toBe("ok");
    // A headless start making progress past CLAIM_MS (its load wait, its install) keeps its slot.
    t = CLAIM_MS - 1000;
    expect(refreshClaim(dir, a, clock)).toBe(true);
    t = CLAIM_MS + 60_000;
    expect(claimSlot(dir, b, read, clock).state).toBe("full");
    // commands/new.sh exits well; its agent isn't live yet: the slot stays held against a second start.
    expect(refreshClaim(dir, a, { ...clock, untilLive: true })).toBe(true);
    t += 60_000;
    expect(claimSlot(dir, b, read, clock).state).toBe("full");
    // Live, the slice holds the slot itself, its claim gone: once it ends, the slot is free.
    held = [a];
    expect(claimSlot(dir, b, read, clock).state).toBe("full");
    held = [];
    expect(claimSlot(dir, b, read, clock).state).toBe("ok");
    // A start that died (no progress, never live) frees its slot once its bound passes.
    releaseClaim(dir, b);
    expect(claimSlot(dir, a, read, clock).state).toBe("ok");
    expect(refreshClaim(dir, a, { ...clock, untilLive: true })).toBe(true);
    t += CLAIM_MS - 1000;
    expect(claimSlot(dir, b, read, clock).state).toBe("full");
    t += 2000;
    expect(claimSlot(dir, b, read, clock).state).toBe("ok");
    // A slice with no claim in force takes none by a refresh.
    expect(refreshClaim(dir, a, clock)).toBe(false);
  });

  // RISA-2987: a handed-on claim was cleared only by a claim taken while its slice was live, so a
  // slice that went live and ended between two polls held its slot for up to CLAIM_MS.
  it("counts no slot for a claim whose slice started since and ended; one still starting counts", () => {
    const dir = testTempDir("slice-spent-");
    const loops = join(dir, ".loops");
    const [a, b, c] = [join(loops, "m-1"), join(loops, "m-2"), join(loops, "m-3")];
    let t = 1_000_000;
    const clock = { now: () => t };
    let starts = { [a]: t - 60_000 };
    const read = () => ({ state: "ok", budget: 1, held: [], starts });
    // A restart: its old session started before the claim, so the claim holds.
    expect(claimSlot(dir, a, read, clock).state).toBe("ok");
    t += 1000;
    expect(refreshClaim(dir, a, { ...clock, untilLive: true })).toBe(true);
    t += 1000;
    expect(claimSlot(dir, b, read, clock).state).toBe("full");
    // Its new session started and ended before any poll: the next read frees the slot.
    starts = { [a]: t - 500 };
    expect(claimSlot(dir, c, read, clock)).toMatchObject({ state: "ok", count: 0 });
  });
});
