// stack's, gc's and reclaim's rules on literal facts (./stack-rules.ts): each refusal's line and each choice, as
// loops/commands/stack.sh, gc.sh, reclaim.sh and stack-lib.sh made them. No repository, stack or slot is on
// disk: a fact a rule reads late is a function here, and one it must not read throws.
import { describe, expect, it } from "vitest";
import * as rules from "./stack-rules.ts";

/** A fact a rule must not get to. @returns {never} */
const unread = () => {
  throw new Error("read too early");
};

describe("the worktree a stack word means", () => {
  const at = { cmd: "down", args: [], here: "", loops: "/r/.loops", isDir: () => true };

  it("takes the name given, else the worktree it runs in", () => {
    expect(rules.stackName({ ...at, args: ["shelf"], here: "other" })).toEqual({
      name: "shelf",
      dir: "/r/.loops/shelf",
    });
    expect(rules.stackName({ ...at, here: "other" })).toEqual({ name: "other", dir: "/r/.loops/other" });
    // A name given empty is none given; a second name is never read.
    expect(rules.stackName({ ...at, args: ["", "x"], here: "other" })).toMatchObject({ name: "other" });
    expect(rules.stackName({ ...at, args: ["shelf", "x"] })).toMatchObject({ name: "shelf" });
  });

  it("refuses with no name outside a worktree, naming the word, an empty one too", () => {
    for (const cmd of ["up", "status", "", "nope"])
      expect(rules.stackName({ ...at, cmd })).toEqual({
        refuse: `stack ${cmd}: give a worktree name, or run it inside a .loops worktree`,
      });
  });

  it("refuses a name with no folder", () => {
    expect(rules.stackName({ ...at, args: ["gone"], isDir: () => false })).toEqual({
      refuse: "no worktree at /r/.loops/gone",
    });
  });

  it("gives reset no name, before it looks where it runs", () => {
    expect(rules.stackName({ ...at, cmd: "reset", args: ["shelf"], here: "shelf" })).toEqual({
      refuse: "stack reset: it takes no name; run it inside the worktree whose stack it resets",
    });
    expect(rules.stackName({ ...at, cmd: "reset", args: [""], here: "shelf" })).toHaveProperty("refuse");
  });

  it("never resets from outside a worktree", () => {
    expect(rules.stackName({ ...at, cmd: "reset" })).toEqual({
      refuse: "stack reset: run it inside a .loops worktree; the main checkout's stack is never reset",
    });
    expect(rules.stackName({ ...at, cmd: "reset", here: "shelf" })).toMatchObject({ name: "shelf" });
  });
});

describe("stack up and down", () => {
  it("starts a stack that is there again, with no new lease", () => {
    expect(rules.upChoice({ name: "shelf", proj: "sample-loop3" })).toEqual({
      said: "shelf already has a stack (sample-loop3); starting it",
      lease: false,
    });
    expect(rules.upChoice({ name: "shelf", proj: "" })).toEqual({ said: "", lease: true });
  });

  const down = { name: "shelf", hook: true, ifUp: false, leased: unread, proj: unread };

  it("with no stackDown hook gives a lease back and says there is no stack, quietly with --if-up", () => {
    expect(rules.downFirst({ ...down, hook: false })).toEqual({
      does: "release",
      said: "shelf has no stack",
    });
    expect(rules.downFirst({ ...down, hook: false, ifUp: true })).toEqual({ does: "release", said: "" });
  });

  it("takes a stack down without asking who leases it", () => {
    expect(rules.downFirst(down)).toEqual({ does: "down" });
  });

  it("with --if-up does nothing when the worktree holds no lease and the hook knows no stack", () => {
    const quiet = { ...down, ifUp: true, leased: () => false, proj: () => "" };
    expect(rules.downFirst(quiet)).toEqual({ does: "nothing" });
    expect(rules.downFirst({ ...quiet, proj: () => "sample-loop3" })).toEqual({ does: "down" });
    // A lease alone takes it down: the status hook isn't asked.
    expect(rules.downFirst({ ...quiet, leased: () => true, proj: unread })).toEqual({ does: "down" });
  });

  it("says what went down, or that there was no stack, the last never with --if-up", () => {
    const said = { name: "shelf", proj: "sample-loop3", ifUp: false, prdCmd: "risa" };
    const line =
      "Stack down for shelf: sample-loop3 removed, slot released (risa stack up shelf brings it back)";
    expect(rules.downSaid(said)).toBe(line);
    expect(rules.downSaid({ ...said, ifUp: true })).toBe(line);
    expect(rules.downSaid({ ...said, proj: "" })).toBe("shelf has no stack");
    expect(rules.downSaid({ ...said, proj: "", ifUp: true })).toBe("");
  });
});

describe("stack reset's guards", () => {
  const own = {
    name: "shelf",
    proj: "sample-loop3",
    slot: "3",
    host: "",
    leased: () => true,
    owner: () => "shelf",
    hook: true,
  };

  it("lets through a stack that is the worktree's own, on this machine, with a reset hook", () => {
    expect(rules.resetRefusal(own)).toBe("");
    for (const host of ["localhost", "127.0.0.1", "::1"])
      expect(rules.resetRefusal({ ...own, host })).toBe("");
    // A stack whose facts name no slot is judged by the lease alone.
    expect(rules.resetRefusal({ ...own, slot: "", owner: unread })).toBe("");
  });

  it("refuses with no stack, before it reads a lease", () => {
    expect(rules.resetRefusal({ ...own, proj: "", leased: unread })).toBe("stack reset: shelf has no stack");
  });

  it("refuses a worktree that holds no lease", () => {
    expect(rules.resetRefusal({ ...own, leased: () => false, owner: unread })).toBe(
      "stack reset: shelf holds no slot lease, so the stack isn't its own",
    );
  });

  it("refuses a stack whose slot another worktree leases, or nobody it can read", () => {
    const line = "stack reset: shelf's stack names slot 3, whose lease isn't shelf's";
    expect(rules.resetRefusal({ ...own, owner: () => "other" })).toBe(line);
    expect(rules.resetRefusal({ ...own, owner: () => "" })).toBe(line);
  });

  it("refuses a stack on another machine", () => {
    expect(rules.resetRefusal({ ...own, host: "db.example.test" })).toBe(
      "stack reset: shelf's stack is on db.example.test, not this machine",
    );
  });

  it("refuses with no reset hook, last", () => {
    expect(rules.resetRefusal({ ...own, hook: false })).toBe("stack reset: no stackReset hook in the config");
    expect(rules.resetRefusal({ ...own, hook: false, host: "far" })).toContain("is on far");
  });
});

describe("a stack word on a named worktree", () => {
  const facts = {
    cmd: "",
    name: "shelf",
    ifUp: false,
    hook: unread,
    status: unread,
    leased: unread,
    owner: unread,
  };
  /** The status hook's answer by key. @param {Record<string, string>} said */
  const status = (said) => (/** @type {string} */ key) => said[key] ?? "";

  it("sends up to its own word, reading nothing first", () => {
    expect(rules.stackAsk({ ...facts, cmd: "up" })).toEqual({ does: "up" });
  });

  it("asks down's rule of the stackDown hook", () => {
    expect(rules.stackAsk({ ...facts, cmd: "down", hook: (h) => h !== "stackDown" })).toEqual({
      does: "release",
      said: "shelf has no stack",
    });
    expect(rules.stackAsk({ ...facts, cmd: "down", hook: (h) => h === "stackDown" })).toEqual({
      does: "down",
    });
    const ifUp = { ...facts, cmd: "down", ifUp: true, hook: () => true, leased: () => false };
    expect(rules.stackAsk({ ...ifUp, status: status({}) })).toEqual({ does: "nothing" });
    expect(rules.stackAsk({ ...ifUp, status: status({ project: "p" }) })).toEqual({ does: "down" });
  });

  it("asks reset's guards of the status hook's project, slot and host", () => {
    const reset = {
      ...facts,
      cmd: "reset",
      hook: (/** @type {string} */ h) => h === "stackReset",
      leased: () => true,
    };
    expect(
      rules.stackAsk({ ...reset, status: status({ project: "p", slot: "3" }), owner: () => "shelf" }),
    ).toEqual({ does: "reset", proj: "p" });
    expect(rules.stackAsk({ ...reset, status: status({}) })).toEqual({
      refuse: "stack reset: shelf has no stack",
    });
    expect(
      rules.stackAsk({ ...reset, status: status({ project: "p", slot: "3" }), owner: () => "other" }),
    ).toEqual({ refuse: "stack reset: shelf's stack names slot 3, whose lease isn't shelf's" });
    expect(rules.stackAsk({ ...reset, status: status({ project: "p", host: "far" }) })).toEqual({
      refuse: "stack reset: shelf's stack is on far, not this machine",
    });
  });

  it("runs the status or the ready hook, and with none says so and ends well", () => {
    expect(rules.stackAsk({ ...facts, cmd: "status", hook: (h) => h === "stackStatus" })).toEqual({
      does: "hook",
      hook: "stackStatus",
    });
    expect(rules.stackAsk({ ...facts, cmd: "ready", hook: (h) => h === "stackReady" })).toEqual({
      does: "hook",
      hook: "stackReady",
    });
    for (const cmd of ["status", "ready"])
      expect(rules.stackAsk({ ...facts, cmd, hook: () => false })).toEqual({
        does: "none",
        said: "shelf: no stack hooks in the config",
      });
  });

  it("shows the usage for any other word, an empty one too", () => {
    for (const cmd of ["", "restart", "UP"])
      expect(rules.stackAsk({ ...facts, cmd })).toEqual({ does: "usage" });
  });
});

describe("a free slot", () => {
  /** Slots LEASED, those the hook says are IN USE, and the leases TAKEN. @param {{ leased?: string[], used?: string[], lost?: string[], want?: string, hooked?: boolean }} [of] */
  const slots = ({ leased = [], used = [], lost = [], want = "", hooked = true } = {}) => {
    /** @type {string[]} */ const asked = [];
    /** @type {string[]} */ const taken = [];
    return {
      asked,
      taken,
      facts: {
        want,
        prdCmd: "risa",
        hooked,
        leased: (/** @type {string} */ n) => leased.includes(n),
        inUse: (/** @type {string} */ n) => (asked.push(n), used.includes(n) ? "yes" : "no"),
        take: (/** @type {string} */ n) => !lost.includes(n) && (taken.push(n), true),
      },
    };
  };

  it("reads a number as the shell's arithmetic did", () => {
    expect(["1", "19", "40", "0"].map(rules.shellNumber)).toEqual([1, 19, 40, 0]);
    expect(["010", "07", "00"].map(rules.shellNumber)).toEqual([8, 7, 0]);
    expect(["08", "019", "", "x", "-1", "1.5", " 1", "0x1"].map(rules.shellNumber)).toEqual(
      Array(8).fill(null),
    );
  });

  it("leases the lowest slot neither leased nor in use, asking the hook of none past it", () => {
    const s = slots({ leased: ["1"], used: ["2", "3"] });
    expect(rules.freeSlot(s.facts)).toEqual({ slot: "4" });
    // A leased slot's hook is never asked: the lease alone says it is taken.
    expect([s.asked, s.taken]).toEqual([["2", "3", "4"], ["4"]]);
  });

  it("goes on to the next slot when another start takes one first", () => {
    const s = slots({ lost: ["1", "2"] });
    expect(rules.freeSlot(s.facts)).toEqual({ slot: "3" });
  });

  it("counts only leases with no stackStatus hook", () => {
    const s = slots({ leased: ["1", "2"], used: ["3"], hooked: false });
    expect(rules.freeSlot(s.facts)).toEqual({ slot: "3" });
    expect(s.asked).toEqual([]);
  });

  it("reads a hook that says anything but no, nothing too, as a slot in use", () => {
    const s = slots();
    const facts = {
      ...s.facts,
      inUse: (/** @type {string} */ n) => (n === "1" ? "" : n === "2" ? "maybe" : "no"),
    };
    expect(rules.freeSlot(facts)).toEqual({ slot: "3" });
    expect(rules.slotBusy(facts, "1")).toBe(true);
  });

  it("refuses when all nineteen are taken", () => {
    const all = Array.from({ length: 19 }, (_, i) => String(i + 1));
    expect(rules.freeSlot(slots({ leased: all }).facts)).toEqual({ refuse: "all 19 slots are taken" });
    expect(rules.freeSlot(slots({ lost: all }).facts)).toEqual({ refuse: "all 19 slots are taken" });
  });

  it("leases the slot asked for, as it was written", () => {
    const s = slots({ want: "7", leased: ["1"] });
    expect(rules.freeSlot(s.facts)).toEqual({ slot: "7" });
    expect([s.asked, s.taken]).toEqual([["7"], ["7"]]);
    // The shell read a zero first as octal: 010 is slot 8 to its check, and leased under the name given.
    expect(rules.freeSlot(slots({ want: "010" }).facts)).toEqual({ slot: "010" });
  });

  it("refuses a slot asked for that is no number from 1 to 19", () => {
    for (const want of ["0", "20", "40", "x", "-1", "1.5", "08", "030"])
      expect(rules.freeSlot(slots({ want }).facts), want).toEqual({ refuse: "slot must be 1-19" });
  });

  it("refuses a slot asked for that is leased or in use, and one taken meanwhile", () => {
    expect(rules.freeSlot(slots({ want: "7", leased: ["7"] }).facts)).toEqual({
      refuse: "slot 7 is taken (risa status)",
    });
    expect(rules.freeSlot(slots({ want: "7", used: ["7"] }).facts)).toEqual({
      refuse: "slot 7 is taken (risa status)",
    });
    expect(rules.freeSlot(slots({ want: "7", lost: ["7"] }).facts)).toEqual({
      refuse: "slot 7 was just taken",
    });
  });
});

describe("what holds a merged slice for gc and reclaim", () => {
  it("is its wave not landed, with GitHub never asked", () => {
    expect(rules.gcHeld({ landed: false, runs: unread })).toBe("its wave hasn't landed");
  });

  it("is a requested run of its topic with no verdict, each named", () => {
    expect(rules.gcHeld({ landed: true, runs: () => ({ status: 10, out: "wave t (run 7)\nfull t" }) })).toBe(
      "its topic's run has no verdict: wave t (run 7), full t",
    );
  });

  it("is GitHub unread, on any ending but 0 and 10", () => {
    for (const status of [5, 1, 127, null])
      expect(rules.gcHeld({ landed: true, runs: () => ({ status, out: "" }) })).toBe(
        "GitHub can't be read, so its wave's run is unknown",
      );
  });

  it("is nothing once it landed and no run is out", () => {
    expect(rules.gcHeld({ landed: true, runs: () => ({ status: 0, out: "" }) })).toBe("");
  });
});

describe("what gc does with a worktree", () => {
  const ready =
    (/** @type {Partial<ReturnType<rules.GcWorktree["ready"]>>} */ r = {}) =>
    () => ({
      status: 0,
      ready: "yes",
      project: "sample-loop3",
      stoppedSecs: "",
      ...r,
    });
  const w = { name: "t-3", branch: "slice/t/3", parent: "prd/t", merged: false, held: unread, ready: unread };

  it("removes a merged slice nothing holds, its stack never asked", () => {
    expect(rules.gcCandidate({ ...w, merged: true, held: () => "" }, 86400)).toEqual({
      does: "remove",
      line: "remove      t-3 (slice/t/3 is merged into prd/t)",
    });
  });

  it("keeps a merged slice its wave still needs, saying why", () => {
    expect(rules.gcCandidate({ ...w, merged: true, held: () => "its wave hasn't landed" }, 86400)).toEqual({
      does: "keep",
      line: "keep        t-3 (merged, but its wave hasn't landed)",
    });
  });

  it("takes down a stack stopped for the limit or longer, the worktree staying", () => {
    expect(rules.gcCandidate({ ...w, ready: ready({ ready: "no", stoppedSecs: "90000" }) }, 86400)).toEqual({
      does: "down",
      line: "stack down  t-3 (sample-loop3 stopped 1d ago; the worktree stays)",
    });
    expect(rules.gcCandidate({ ...w, ready: ready({ ready: "no", stoppedSecs: "86400" }) }, 86400).does).toBe(
      "down",
    );
  });

  it("leaves a running stack, one stopped for less, one with no project and one with no stack", () => {
    const none = { does: "none", line: "" };
    expect(rules.gcCandidate({ ...w, ready: ready() }, 86400)).toEqual(none);
    expect(rules.gcCandidate({ ...w, ready: ready({ ready: "no", stoppedSecs: "86399" }) }, 86400)).toEqual(
      none,
    );
    expect(rules.gcCandidate({ ...w, ready: ready({ project: "", stoppedSecs: "90000" }) }, 86400)).toEqual(
      none,
    );
    expect(rules.gcCandidate({ ...w, ready: ready({ ready: "no", stoppedSecs: "soon" }) }, 86400)).toEqual(
      none,
    );
    // No stackReady hook at all (127): a project without a stack, not a failure.
    expect(rules.gcCandidate({ ...w, ready: ready({ status: 127, ready: "", project: "" }) }, 86400)).toEqual(
      none,
    );
  });

  it("keeps a worktree whose ready hook failed: no ready= on its answer", () => {
    for (const status of [0, 1, 2])
      expect(rules.gcCandidate({ ...w, ready: ready({ status, ready: "" }) }, 0)).toEqual({
        does: "keep",
        line: "keep        t-3 (its stack is unknown: the stackReady hook failed)",
      });
  });

  it("writes an age in days, hours or minutes, rounded down", () => {
    expect([86400, 172799, 3600, 86399, 3599, 59, 0].map(rules.age)).toEqual([
      "1d",
      "1d",
      "1h",
      "23h",
      "59m",
      "0m",
      "0m",
    ]);
  });
});

describe("what reclaim frees of a worktree", () => {
  const w = {
    name: "t-3",
    dir: "/r/.loops/t-3",
    branch: "slice/t/3",
    parent: "prd/t",
    merged: false,
    dirty: false,
    held: unread,
    serving: () => false,
    checkBuild: ".output",
    isDir: () => false,
    tracked: unread,
    vites: () => [],
  };
  const there =
    (/** @type {string[]} */ ...paths) =>
    (/** @type {string} */ p) =>
      paths.includes(p);

  it("frees a merged, clean slice whole, reading nothing of its caches", () => {
    const merged = { ...w, merged: true, held: () => "", serving: unread, vites: unread };
    expect(rules.reclaimClass(merged, "risa")).toEqual({
      free: [{ kind: "worktree", target: "t-3", why: "slice/t/3 is merged into prd/t" }],
      kept: [],
    });
  });

  it("keeps a merged slice with uncommitted changes, never asking what holds it, and frees its caches", () => {
    const dirty = { ...w, merged: true, dirty: true, vites: () => ["/r/.loops/t-3/node_modules/.vite"] };
    expect(rules.reclaimClass(dirty, "risa")).toEqual({
      free: [{ kind: "vite", target: "/r/.loops/t-3/node_modules/.vite", why: "t-3's Vite cache" }],
      kept: ["t-3: merged, but has uncommitted changes (commit or discard them, then risa reclaim)"],
    });
  });

  it("keeps a merged slice its wave still needs", () => {
    const held = { ...w, merged: true, held: () => "its wave hasn't landed" };
    expect(rules.reclaimClass(held, "risa")).toEqual({
      free: [],
      kept: ["t-3: merged, but its wave hasn't landed"],
    });
  });

  it("frees a check build git tracks nothing of, and every Vite cache", () => {
    const caches = {
      ...w,
      isDir: there("/r/.loops/t-3/.output"),
      tracked: () => false,
      vites: () => ["/r/.loops/t-3/node_modules/.vite", "/r/.loops/t-3/packages/web/node_modules/.vite"],
    };
    expect(rules.reclaimClass(caches, "risa").free).toEqual([
      { kind: "build", target: "/r/.loops/t-3/.output", why: "t-3's check build" },
      { kind: "vite", target: "/r/.loops/t-3/node_modules/.vite", why: "t-3's Vite cache" },
      { kind: "vite", target: "/r/.loops/t-3/packages/web/node_modules/.vite", why: "t-3's Vite cache" },
    ]);
  });

  it("leaves a check build git tracks, one that isn't there and one the config doesn't name", () => {
    const built = { ...w, isDir: there("/r/.loops/t-3/.output") };
    expect(rules.reclaimClass({ ...built, tracked: () => true }, "risa").free).toEqual([]);
    expect(rules.reclaimClass({ ...w, tracked: unread }, "risa").free).toEqual([]);
    expect(rules.reclaimClass({ ...built, checkBuild: "", tracked: unread }, "risa").free).toEqual([]);
  });

  // Held, today's answer kept (RISA-4064): whatever listens on the worktree's port counts as its server, a
  // stale one from another worktree too.
  it("keeps the caches of a worktree whose server runs, said once and only when it has one", () => {
    const line = "t-3: its server is running, so its caches stay (risa serve t-3 --stop)";
    const serving = { ...w, serving: () => true, tracked: unread, vites: unread };
    expect(rules.reclaimClass({ ...serving, isDir: there("/r/.loops/t-3/.output") }, "risa")).toEqual({
      free: [],
      kept: [line],
    });
    const both = there("/r/.loops/t-3/.output", "/r/.loops/t-3/node_modules/.vite");
    expect(rules.reclaimClass({ ...serving, isDir: both }, "risa").kept).toEqual([line]);
    expect(
      rules.reclaimClass(
        { ...serving, checkBuild: "", isDir: there("/r/.loops/t-3/node_modules/.vite") },
        "risa",
      ).kept,
    ).toEqual([line]);
    expect(rules.reclaimClass(serving, "risa")).toEqual({ free: [], kept: [] });
  });

  it("reads the leftovers hook's lines: an id, its KB and why, and what it keeps", () => {
    const out = [
      "volume=sample-loop9_data 12500 dangling; no worktree uses sample-loop9",
      "image=sha256img 120000 dangling image",
      "kept=volume sample_data: the main checkout's",
      "note=nothing of this",
      "",
    ].join("\n");
    expect(rules.leftoverItems(out)).toEqual({
      free: [
        {
          kind: "volume",
          target: "sample-loop9_data",
          kb: "12500",
          why: "dangling; no worktree uses sample-loop9",
        },
        { kind: "image", target: "sha256img", kb: "120000", why: "dangling image" },
      ],
      kept: ["volume sample_data: the main checkout's"],
    });
    expect(rules.leftoverItems("")).toEqual({ free: [], kept: [] });
  });

  it("gives a leftovers line cut short the shell's reading: what is left, again", () => {
    expect(rules.leftoverItems("volume=only").free).toEqual([
      { kind: "volume", target: "only", kb: "only", why: "only" },
    ]);
    expect(rules.leftoverItems("image=id 7").free).toEqual([
      { kind: "image", target: "id", kb: "7", why: "7" },
    ]);
  });
});
