// The slice budget's pure reading (slice-budget.ts): the budget, the full/ok/off state,
// and which slice worktrees count live, stale or finished (moved from load-gate.test.mjs,
// RISA-2403). The scripts that wait on it are commands/start-gate.test.mjs's.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { worktreeHeads } from "../sessions/slice-merged.ts";
import { describe, expect, it } from "vitest";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import {
  budgetState,
  isDevServer,
  isMailWait,
  isMergedSlice,
  liveSlices,
  sayBudget,
  sliceBudget,
  staleSlices,
} from "./slice-budget.ts";
import { CLAIM_MS, claimSlot, refreshClaim, releaseClaim } from "./slice-claims.ts";

describe("the slice budget", () => {
  it("is the check slots times 3, and RISA_MAX_SLICES wins", () => {
    expect(sliceBudget({})).toEqual({ budget: 6, slots: 2, from: "check slots" });
    expect(sliceBudget({ RISA_CHECK_SLOTS: "3" })).toMatchObject({ budget: 9, slots: 3 });
    expect(sliceBudget({ RISA_CHECK_SLOTS: "3", RISA_MAX_SLICES: "4" })).toMatchObject({
      budget: 4,
      from: "RISA_MAX_SLICES",
    });
    for (const bad of ["", "0", "-1", "2.5", "lots"]) {
      expect(sliceBudget({ RISA_MAX_SLICES: bad }).budget).toBe(6);
      expect(sliceBudget({ RISA_CHECK_SLOTS: bad }).budget).toBe(6);
    }
  });

  it("is full at the budget, off with the load gate off, and never full unread", () => {
    expect(budgetState(5, {}).state).toBe("ok");
    expect(budgetState(6, {}).state).toBe("full");
    expect(budgetState(1, { RISA_MAX_SLICES: "1" }).state).toBe("full");
    expect(budgetState(9, { RISA_LOAD_GATE: "off" }).state).toBe("off");
    expect(budgetState(9, { RISA_LEASES: "off" }).state).toBe("off");
    expect(budgetState(null, {}).state).toBe("unread");
    expect(sayBudget(budgetState(6, {}))).toBe(
      "slice budget: 6 of 6 live slices (2 check slots x 3): FULL, new slices wait",
    );
    expect(sayBudget(budgetState(1, { RISA_MAX_SLICES: "4" }))).toBe(
      "slice budget: 1 of 4 live slices (RISA_MAX_SLICES)",
    );
  });

  it("counts a slice live by its live headless session or a working subagent", () => {
    const rec = (name, live, extra = {}) => ({ name, live, record: { headless: "true", pid: 1, ...extra } });
    const slices = ["a-1", "a-2", "a-3", "a-4", "a-5", "a-6"];
    const records = [
      rec("slice-a-1", true),
      rec("slice-a-2", false),
      rec("slice-a-3", true, { ended: "2026-11-30T00:00:00Z" }),
      { name: "slice-a-4", live: true, record: { pid: 1 } },
    ];
    const heartbeats = [
      { session: "prd-a", agent: "x", worktree: "a-5", stoppedAt: null, running: {} },
      { session: "prd-a", agent: "y", worktree: "a-6", stoppedAt: "2026-11-30T00:00:00Z", running: {} },
      { session: "prd-a", agent: null, worktree: "a-4", stoppedAt: null, running: {} },
    ];
    expect(liveSlices({ slices, records, heartbeats })).toEqual(["a-1", "a-5"]);
  });

  // RISA-2378: a merged slice's record that outlived its session took a slot ("7 of 6 live").
  it("counts only slices whose session is live, naming the stale records", () => {
    const rec = (name, live) => ({ name: `slice-${name}`, live, record: { headless: "true", pid: 1 } });
    const slices = ["b-1", "b-2", "b-3", "b-4", "b-5", "b-6"];
    const records = slices.map((s) => rec(s, s !== "b-2" && s !== "b-5"));
    const args = { slices, records, heartbeats: [] };
    expect(liveSlices(args)).toHaveLength(4);
    expect(budgetState(liveSlices(args).length, {}).state).toBe("ok");
    expect(staleSlices(args)).toEqual(["b-2", "b-5"]);
  });

  // RISA-2380: slices handed off and idle, waiting for their merge, held slots ("full 8 6").
  it("counts a slice handed off with its session idle as finished; handed off and working, live", () => {
    const rec = (name) => ({ name: `slice-${name}`, live: true, record: { headless: "true", pid: 1 } });
    const slices = ["c-1", "c-2", "c-3", "c-4", "c-5", "c-6"];
    const own = (name, beat) => ({
      session: `slice-${name}`,
      agent: null,
      worktree: name,
      running: {},
      ...beat,
    });
    const stopped = { stoppedAt: "2026-12-06T10:00:00Z", busyAt: "2026-12-06T09:50:00Z" };
    const heartbeats = [
      own("c-1", stopped),
      own("c-2", stopped),
      // Handed off, then woken for a fix: at work, and woken but not yet started.
      own("c-3", { stoppedAt: null, busyAt: "2026-12-06T10:05:00Z" }),
      own("c-4", { ...stopped, busyAt: "2026-12-06T10:05:00Z" }),
      // Stopped with no hand-off: live.
      own("c-5", stopped),
    ];
    const args = { slices, records: slices.map(rec), heartbeats, handedOff: ["c-1", "c-2", "c-3", "c-4"] };
    expect(liveSlices(args)).toEqual(["c-3", "c-4", "c-5", "c-6"]);
    expect(budgetState(liveSlices(args).length, {}).state).toBe("ok");
    expect(staleSlices(args)).toEqual([]);
  });

  // RISA-2400: a stack slice's dev server, run in the background, kept it live after its hand-off.
  it("counts a handed-off slice whose only background work is its dev server as finished", () => {
    const rec = (name) => ({ name: `slice-${name}`, live: true, record: { headless: "true", pid: 1 } });
    const slices = ["d-1", "d-2", "d-3", "d-4"];
    const bg = (...commands) =>
      Object.fromEntries(commands.map((command, i) => [`t${i}`, { command, at: "2026-12-06T09:00:00Z" }]));
    const own = (name, background) => ({
      session: `slice-${name}`,
      agent: null,
      worktree: name,
      running: {},
      stoppedAt: "2026-12-06T10:00:00Z",
      busyAt: "2026-12-06T09:50:00Z",
      background,
    });
    const serve = "cd /tmp/w/.loops/d && risa serve";
    const heartbeats = [
      own("d-1", bg(serve)),
      own("d-2", bg("risa job run --label dev -- risa serve")),
      // Any other background work keeps it live, beside the server or chained after it.
      own("d-3", bg(serve, "cd /tmp/w && risa job run --label t -- pnpm test")),
      own("d-4", bg("cd /tmp/w && risa serve && pnpm test")),
    ];
    const args = { slices, records: slices.map(rec), heartbeats, handedOff: slices };
    expect(liveSlices(args)).toEqual(["d-3", "d-4"]);
  });

  // RISA-2577: every headless slice keeps `risa messages --wait` in the background after its
  // hand-off, so a merged slice held its slot ("full 6 6") until it was ended by hand.
  it("counts a handed-off slice whose only background work is its mail wait as finished", () => {
    const rec = (name) => ({ name: `slice-${name}`, live: true, record: { headless: "true", pid: 1 } });
    const slices = ["e-1", "e-2", "e-3", "e-4", "e-5"];
    const bg = (...commands) =>
      Object.fromEntries(commands.map((command, i) => [`t${i}`, { command, at: "2026-12-06T09:00:00Z" }]));
    const own = (name, background) => ({
      session: `slice-${name}`,
      agent: null,
      worktree: name,
      running: {},
      stoppedAt: "2026-12-06T10:00:00Z",
      busyAt: "2026-12-06T09:50:00Z",
      background,
    });
    const mail = "cd /tmp/w/.loops/e-1 && risa messages --wait";
    const heartbeats = [
      own("e-1", bg(mail)),
      own("e-2", bg(mail, "cd /tmp/w && risa serve")),
      // A job wait beside it is work; so is a slice not handed off.
      own("e-3", bg(mail, "cd /tmp/w && risa job wait 12 --timeout 170")),
      own("e-4", bg(mail)),
      own("e-5", bg("cd /tmp/w && risa job wait 12")),
    ];
    const args = { slices, records: slices.map(rec), heartbeats, handedOff: ["e-1", "e-2", "e-3", "e-5"] };
    expect(liveSlices(args)).toEqual(["e-3", "e-4", "e-5"]);
    expect(staleSlices(args)).toEqual([]);
  });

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

  // RISA-2722: a subagent killed mid-turn never writes its stop, so its heartbeat held a slot for
  // as long as its orchestrator lived ("8 of 6 live").
  it("counts an unstopped subagent quiet past the bound, with nothing in the background, as gone", () => {
    const now = Date.parse("2026-12-08T12:00:00Z");
    const ago = (min) => new Date(now - min * 60_000).toISOString();
    const beat = (worktree, extra) => ({
      session: "prd-f",
      agent: worktree,
      worktree,
      stoppedAt: null,
      ...extra,
    });
    const heartbeats = [
      beat("f-1", { busyAt: ago(5), running: {} }),
      beat("f-2", { busyAt: ago(90), lastEnd: ago(80), running: {} }),
      beat("f-3", { busyAt: ago(90), running: { t: { tool: "Bash", at: ago(2) } } }),
      beat("f-4", {
        busyAt: ago(90),
        running: {},
        background: { t: { command: "risa job run -- pnpm test" } },
      }),
      beat("f-5", { busyAt: ago(90), running: {}, background: { t: { command: "risa messages --wait" } } }),
    ];
    const args = { slices: ["f-1", "f-2", "f-3", "f-4", "f-5"], records: [], heartbeats, now };
    expect(liveSlices(args)).toEqual(["f-1", "f-3", "f-4"]);
    expect(liveSlices({ ...args, quietMs: 120 * 60_000 })).toEqual(["f-1", "f-2", "f-3", "f-4", "f-5"]);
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
    const script = new URL("./slice-budget.ts", import.meta.url).pathname;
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

  it("reads a mail wait only bare, after set-up", () => {
    const wait = (command) => isMailWait({ command });
    expect(wait("risa messages --wait")).toBe(true);
    expect(wait("cd /tmp/w && export X=1 && pnpm prd messages --wait")).toBe(true);
    expect(wait("risa messages fixes-bug --wait --timeout 600")).toBe(true);
    expect(wait("cd /tmp/w && risa wait any")).toBe(true);
    expect(wait("risa wait check")).toBe(false);
    expect(wait("risa messages")).toBe(false);
    expect(wait("risa job wait 12")).toBe(false);
    expect(wait("risa messages --wait && pnpm test")).toBe(false);
    expect(wait("risa messages --wait; risa messages --wait")).toBe(false);
    expect(wait(null)).toBe(false);
  });

  // RISA-2406: only `&&` and `;` split steps, and a lazy job prefix read a later `-- risa serve`.
  it("reads a serve beside other work on &, || or | as more than the dev server", () => {
    const server = (command) => isDevServer({ command });
    expect(server("risa serve")).toBe(true);
    expect(server("risa job run dev -- risa serve")).toBe(true);
    expect(server("cd /tmp/w && risa serve > log 2>&1")).toBe(true);
    expect(server("risa serve & pnpm test")).toBe(false);
    expect(server("risa serve || pnpm test")).toBe(false);
    expect(server("risa serve | tee x")).toBe(false);
    expect(server("risa job run x -- pnpm test -- risa serve")).toBe(false);
  });
});
