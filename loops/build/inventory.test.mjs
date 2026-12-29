// The recovery inventory (inventory.ts): facts in, classes and ordered actions out.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { collectFacts } from "../commands/inventory-facts.ts";
import { JournalDown } from "../landing/journal-store.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { actionLine, classify, formatInventory, inventory, STEPS } from "./inventory.ts";

const wt = (name, branch, extra = {}) => ({
  name,
  branch,
  parent: branch.startsWith("slice/") ? `prd/${branch.split("/")[1]}` : "dev",
  merged: false,
  dirty: false,
  stack: null,
  containersUp: 0,
  containersAll: 0,
  webPort: null,
  serverRunning: false,
  ...extra,
});

// One of each class, every stack down, nothing running: a cold boot.
const COLD = {
  worktrees: [
    wt("t", "prd/t", { stack: "sample-loop1", containersAll: 3, webPort: 6173 }),
    wt("t-1", "slice/t/1", { merged: true, stack: "sample-loop2", containersAll: 3, webPort: 6273 }),
    wt("t-2", "slice/t/2", { stack: "sample-loop3", containersAll: 3, webPort: 6373 }),
    wt("t-3", "slice/t/3"),
    wt("t-4", "slice/t/4", { merged: true, dirty: true }),
    wt("plan-u", "plan/u"),
    wt("a", "prd/a", { stack: "sample-loop4", containersAll: 3, webPort: 6473 }),
  ],
  locks: [],
  docker: { running: true },
  testDb: { running: false },
  downRecord: null,
  disk: { freeGb: 100, minGb: 10 },
};
const lines = (inv) => inv.actions.map(actionLine);
const clone = (o) => structuredClone(o);

describe("classify", () => {
  it("gives every class, with a reason", () => {
    const got = Object.fromEntries(inventory(COLD).worktrees.map((w) => [w.name, w.class]));
    expect(got).toEqual({
      a: "prd",
      "plan-u": "plan",
      t: "prd",
      "t-1": "merged",
      "t-2": "active",
      "t-3": "stackless",
      "t-4": "merged",
    });
    for (const w of inventory(COLD).worktrees) expect(w.why).toBeTruthy();
  });

  it("says a dirty merged slice is kept by gc", () => {
    expect(classify(wt("t-4", "slice/t/4", { merged: true, dirty: true })).why).toMatch(/dirty: gc keeps it/);
  });

  it("calls any other branch, or a detached HEAD, stackless", () => {
    expect(classify(wt("x", "feature/x", { stack: "sample-loop9" })).class).toBe("stackless");
    expect(classify(wt("y", "")).why).toMatch(/detached/);
  });

  // A review worktree can hold the only copy of a prototype: never offered to gc as merged.
  it("calls a review worktree stackless, with or without a stack, even when marked merged", () => {
    for (const stack of [null, "sample-loop9"])
      expect(classify(wt("review-demo", "review/demo", { stack, merged: true })).class).toBe("stackless");
  });
});

describe("actions without a down record", () => {
  it("brings back prd and active stacks, prd servers, the test Postgres; offers gc; opens sessions", () => {
    expect(lines(inventory(COLD))).toEqual([
      "test-db up",
      "stack up a",
      "stack up t",
      "stack up t-2",
      "serve a",
      "serve t",
      "offer-gc t-1",
      "offer-gc t-4",
      "open-session a",
      "open-session t",
      "open-session plan-u",
    ]);
  });

  it("offers a dirty merged slice to gc, marked dirty, and never brings its stack back", () => {
    const inv = inventory(COLD);
    expect(inv.actions.find((a) => a.target === "t-4")).toMatchObject({ step: "offer-gc", dirty: true });
    expect(lines(inv)).not.toContain("stack up t-1");
  });

  it("names each session prd-<topic> or plan-<topic>", () => {
    const s = inventory(COLD)
      .actions.filter((a) => a.step === "open-session")
      .map((a) => a.session);
    expect(s).toEqual(["prd-a", "prd-t", "plan-u"]);
  });

  it("skips what's already up, so a second recover has only gc offers and sessions", () => {
    const warm = clone(COLD);
    warm.testDb.running = true;
    for (const w of warm.worktrees) {
      if (w.stack) w.containersUp = w.containersAll;
      if (w.webPort) w.serverRunning = true;
    }
    expect(inventory(warm).actions.map((a) => a.step)).toEqual([
      "offer-gc",
      "offer-gc",
      "open-session",
      "open-session",
      "open-session",
    ]);
  });

  it("brings a half-up stack back up", () => {
    const f = clone(COLD);
    f.worktrees[0].containersUp = 1;
    expect(lines(inventory(f))).toContain("stack up t");
  });
});

describe("Docker", () => {
  it("puts docker start first, and brings everything back regardless of what was seen", () => {
    const f = clone(COLD);
    f.docker.running = false;
    f.testDb.running = true; // can't be true with Docker down
    f.worktrees[0].containersUp = 3;
    const l = lines(inventory(f));
    expect(l[0]).toBe("docker start");
    expect(l).toContain("test-db up");
    expect(l).toContain("stack up t");
  });

  it("has no docker start when Docker answers", () => {
    expect(lines(inventory(COLD))).not.toContain("docker start");
  });
});

describe("locks", () => {
  const f = clone(COLD);
  f.locks = [
    { kind: "slot", path: "/l/.slots/7", holder: "gone-1", alive: false },
    { kind: "slot", path: "/l/.slots/1", holder: "t", alive: true },
    { kind: "dispatch", path: "/l/.dispatch.lock", pid: 99, alive: false },
    { kind: "backlog", path: "/g/sample-backlog.lock", alive: true },
    { kind: "lease", path: "/l/.lease/browser/1", pid: 5, alive: false },
    { kind: "lease", path: "/l/.lease/check/1", pid: 6, alive: true },
  ];
  const inv = inventory(f);

  it("clears stale locks and only those", () => {
    expect(inv.actions.filter((a) => a.step === "clear-lock").map((a) => a.target)).toEqual([
      "/l/.slots/7",
      "/l/.dispatch.lock",
    ]);
  });

  it("lists live locks to leave alone", () => {
    expect(inv.locks.live.map((l) => l.path)).toEqual([
      "/l/.slots/1",
      "/g/sample-backlog.lock",
      "/l/.lease/check/1",
    ]);
  });

  it("only reports a dead machine-wide lease (lease.sh takes it over)", () => {
    expect(inv.locks.takenOver.map((l) => l.path)).toEqual(["/l/.lease/browser/1"]);
    expect(lines(inv)).not.toContain("clear-lock /l/.lease/browser/1");
    expect(inv.warnings.join("\n")).toMatch(/takes it over/);
  });

  it("clears a stale backlog lock", () => {
    const g = clone(COLD);
    g.locks = [{ kind: "backlog", path: "/g/sample-backlog.lock", alive: false }];
    expect(lines(inventory(g))).toContain("clear-lock /g/sample-backlog.lock");
  });
});

describe("the dispatcher", () => {
  const reopen = (f) => lines(inventory(f)).filter((l) => l === "dispatch");

  it("does nothing about a dispatcher that never ran, or one still running", () => {
    expect(reopen(COLD)).toEqual([]);
    expect(inventory(COLD).dispatcher).toEqual({ running: false, pid: null, reopen: false, intent: null });
    const f = clone(COLD);
    f.dispatcher = { running: true, pid: 42 };
    f.locks = [{ kind: "dispatch", path: "/l/.dispatch.lock", pid: 42, alive: true }];
    f.downRecord = { stacks: [], servers: [], dispatcher: true };
    const inv = inventory(f);
    expect(reopen(f)).toEqual([]);
    expect(lines(inv)).not.toContain("clear-lock /l/.dispatch.lock");
    expect(inv.locks.live.map((l) => l.path)).toEqual(["/l/.dispatch.lock"]);
    expect(inv.dispatcher).toEqual({ running: true, pid: 42, reopen: false, intent: null });
  });

  it("clears a stale lock (its pid is gone: a crash) and reopens it, after the servers", () => {
    const f = clone(COLD);
    f.dispatcher = { running: false, pid: 99 };
    f.locks = [{ kind: "dispatch", path: "/l/.dispatch.lock", pid: 99, alive: false }];
    const inv = inventory(f);
    const l = lines(inv);
    // Its intent is kept before the lock goes, so a reopen that fails isn't forgotten.
    expect(l.slice(0, 2)).toEqual(["keep-dispatch-intent", "clear-lock /l/.dispatch.lock"]);
    expect(l.indexOf("dispatch")).toBe(l.indexOf("serve a") + 2);
    expect(l[l.indexOf("dispatch") + 1]).toBe("offer-gc t-1");
    expect(inv.actions.find((a) => a.step === "dispatch")?.why).toMatch(/stale \(pid 99 is gone\)/);
    expect(inv.dispatcher).toEqual({ running: false, pid: null, reopen: true, intent: null });
  });

  it("reopens it from a kept intent alone (an earlier reopen failed), without keeping it twice", () => {
    const f = clone(COLD);
    f.dispatchIntent = { at: "2026-11-20T08:00:00Z", why: "recover reopens the dispatcher" };
    const inv = inventory(f);
    expect(reopen(f)).toEqual(["dispatch"]);
    expect(lines(inv)).not.toContain("keep-dispatch-intent");
    expect(inv.actions.find((a) => a.step === "dispatch")?.why).toMatch(
      /kept its intent.*2026-11-20T08:00:00Z/,
    );
    expect(formatInventory(inv)).toMatch(/^dispatcher: not running \(recover reopens it\) · intent kept$/m);
  });

  it("drops a kept intent once the dispatcher runs", () => {
    const f = clone(COLD);
    f.dispatchIntent = { at: "2026-11-20T08:00:00Z" };
    f.dispatcher = { running: true, pid: 42 };
    const l = lines(inventory(f));
    expect(l).not.toContain("dispatch");
    expect(l).toContain("drop-dispatch-intent");
    expect(l.indexOf("drop-dispatch-intent")).toBe(l.indexOf("serve t") + 1);
  });

  it("keeps the intent first even with a down record that keeps it too", () => {
    const f = clone(COLD);
    f.downRecord = { stacks: [], servers: [], testDb: false, dispatcher: true };
    expect(lines(inventory(f))[0]).toBe("keep-dispatch-intent");
  });

  it("reopens it when the down record had it running, and not when it hadn't", () => {
    const f = clone(COLD);
    f.downRecord = { stacks: [], servers: [], testDb: false, dispatcher: true };
    expect(reopen(f)).toEqual(["dispatch"]);
    expect(inventory(f).actions.find((a) => a.step === "dispatch")?.why).toMatch(/down record had/);
    f.downRecord.dispatcher = false;
    expect(reopen(f)).toEqual([]);
  });

  it("marks the sessions it manages, and says so in the text", () => {
    const f = clone(COLD);
    f.managed = ["prd-a", "plan-x"];
    f.dispatcher = { running: true, pid: 7 };
    const inv = inventory(f);
    const opens = inv.actions.filter((a) => a.step === "open-session");
    expect(opens.map((a) => [a.session, a.managed ?? false])).toEqual([
      ["prd-a", true],
      ["prd-t", false],
      ["plan-u", false],
    ]);
    expect(formatInventory(inv)).toMatch(/^dispatcher: running \(pid 7\)$/m);
    expect(formatInventory(inventory(COLD))).toMatch(/^dispatcher: not running$/m);
  });
});

describe("with a down record", () => {
  const f = clone(COLD);
  f.downRecord = { at: "2026-11-19T20:00:00Z", stacks: ["t-2", "t", "gone"], servers: ["t-2"], testDb: true };
  f.downRecordPath = "/l/.down.json";
  const inv = inventory(f);

  it("brings back exactly its stacks (in its order) and servers, then deletes it", () => {
    expect(lines(inv)).toEqual([
      "test-db up",
      "stack up t-2",
      "stack up t",
      "serve t-2",
      "offer-gc t-1",
      "offer-gc t-4",
      "open-session a",
      "open-session t",
      "open-session plan-u",
      "delete-down-record /l/.down.json",
    ]);
  });

  it("warns about a name with no worktree now", () => {
    expect(inv.warnings.join("\n")).toMatch(/gone, which has no worktree/);
  });

  it("leaves the test Postgres down when the record had it down", () => {
    const g = clone(f);
    g.downRecord.testDb = false;
    expect(lines(inventory(g))).not.toContain("test-db up");
  });

  it("ignores an unreadable record, with a warning", () => {
    const g = clone(COLD);
    g.downRecordError = "/l/.down.json: Unexpected token";
    const i = inventory(g);
    expect(lines(i)).not.toContain("delete-down-record /l/.down.json");
    expect(i.warnings.join("\n")).toMatch(/can't read the down record/);
  });
});

describe("cut-off landings", () => {
  it("lists each, to resume first, after the dispatcher and before gc and the sessions", () => {
    const f = clone(COLD);
    f.landings = [
      { branch: "prd/t", path: "pr", step: "dev-sync", at: "2026-11-20T10:00:00Z" },
      { branch: "hotfix/y", path: "local", step: "merge" },
    ];
    const inv = inventory(f);
    const resumes = inv.actions.filter((a) => a.step === "resume-landing");
    expect(resumes.map(actionLine)).toEqual(["resume-landing prd/t", "resume-landing hotfix/y"]);
    expect(resumes[0].why).toContain("pnpm prd land --resume prd/t");
    const steps = inv.actions.map((a) => a.step);
    expect(steps.indexOf("resume-landing")).toBeLessThan(steps.indexOf("offer-gc"));
    expect(inv.landings).toEqual([
      { branch: "prd/t", path: "pr", step: "dev-sync", at: "2026-11-20T10:00:00Z" },
      { branch: "hotfix/y", path: "local", step: "merge", at: null },
    ]);
    expect(formatInventory(inv)).toMatch(/cut-off landings[^\n]*\n {2}prd\/t: at dev-sync \(pr\)/);
  });

  it("has none without a journal", () => {
    expect(inventory(COLD).landings).toEqual([]);
    expect(lines(inventory(COLD)).some((l) => l.startsWith("resume-landing"))).toBe(false);
  });
});

describe("cut-off landings through the store", () => {
  const facts = (journal) =>
    collectFacts({
      main: testTempDir("inv-landing-"),
      env: { ...process.env, RISA_LANDING_DIR: "" },
      journal,
    });

  it("lists a store's record, its file the branch's hub row", () => {
    const f = facts({
      list: () => [{ branch: "prd/t", path: "pr", step: "merge", at: "2026-11-20T10:00:00Z" }],
    });
    expect(f.landings).toEqual([
      { branch: "prd/t", path: "pr", step: "merge", at: "2026-11-20T10:00:00Z", file: "hub:prd/t" },
    ]);
    expect(f.landingsError).toBeUndefined();
  });

  it("a down hub lists none and says it couldn't read them", () => {
    const f = facts({
      list: () => {
        throw new JournalDown("the hub is down");
      },
    });
    expect(f.landings).toEqual([]);
    expect(formatInventory(inventory({ ...COLD, ...f, worktrees: [] }))).toContain("the hub is down");
  });
});

it("a landing's own worktree is not among the worktrees", () => {
  const main = testTempDir("inv-tree-");
  const git = (/** @type {string[]} */ ...a) => {
    const r = runGroup("git", ["-C", main, ...a], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  };
  git("init", "-q", "-b", "dev");
  git("commit", "-q", "--allow-empty", "-m", "init");
  git("worktree", "add", "-q", "-b", "prd/t", join(main, ".loops/t"));
  git("worktree", "add", "-q", "-b", "landing/prd/t", join(main, ".loops/.land-t"));
  const f = collectFacts({ main, env: { ...process.env, TRUNK: "dev" }, journal: { list: () => [] } });
  expect(f.worktrees.map((w) => w.name)).toEqual(["t"]);
});

describe("the migrate marker", () => {
  it("reruns a cut-off migrate even when its stack is up, and warns", () => {
    const f = clone(COLD);
    f.testDb.running = true;
    for (const w of f.worktrees) w.containersUp = w.containersAll;
    f.worktrees.find((w) => w.name === "t").migrating = "2026-11-20T08:00:00Z";
    f.worktrees.find((w) => w.name === "t").serverRunning = true;
    f.worktrees.find((w) => w.name === "a").serverRunning = true;
    const inv = inventory(f);
    expect(lines(inv).filter((l) => l.startsWith("stack up"))).toEqual(["stack up t"]);
    expect(inv.actions.find((a) => a.step === "stack up")?.why).toMatch(
      /cut off \(started 2026-11-20T08:00:00Z\)/,
    );
    expect(inv.warnings.join("\n")).toMatch(/t: a migrate was cut off.*reruns it/);
    expect(inv.worktrees.find((w) => w.name === "t")?.migrating).toBe("2026-11-20T08:00:00Z");
    expect(inv.worktrees.find((w) => w.name === "a")?.migrating).toBeNull();
  });

  it("reruns one a down record doesn't list, once, and one it does, in its place", () => {
    const f = clone(COLD);
    f.downRecord = { stacks: ["t"], servers: [], testDb: false };
    f.worktrees.find((w) => w.name === "t-2").migrating = "x";
    f.worktrees.find((w) => w.name === "t").migrating = "y";
    expect(lines(inventory(f)).filter((l) => l.startsWith("stack up"))).toEqual([
      "stack up t",
      "stack up t-2",
    ]);
  });

  it("clears a marker whose worktree is gone, and only warns for one with no stack", () => {
    const f = clone(COLD);
    f.locks = [{ kind: "migrate", path: "/l/.migrate/gone-3", alive: false }];
    f.worktrees.find((w) => w.name === "t-3").migrating = "z";
    const inv = inventory(f);
    expect(lines(inv)).toContain("clear-lock /l/.migrate/gone-3");
    expect(lines(inv)).not.toContain("stack up t-3");
    expect(inv.warnings.join("\n")).toMatch(
      /t-3: a migrate was cut off \(started z\), and it has no stack now/,
    );
  });
});

describe("a running recover", () => {
  it("is reported, and nothing else changes", () => {
    const f = clone(COLD);
    f.recover = { running: true, pid: 77 };
    const inv = inventory(f);
    expect(inv.recover).toEqual({ running: true, pid: 77 });
    expect(lines(inv)).toEqual(lines(inventory(COLD)));
    expect(formatInventory(inv)).toMatch(/^recover: running \(pid 77\)$/m);
    expect(inventory(COLD).recover).toEqual({ running: false, pid: null });
  });
});

describe("order and disk", () => {
  it("keeps the fixed order: Docker, locks, test Postgres, stacks, servers, gc, sessions, record", () => {
    const f = clone(COLD);
    f.docker.running = false;
    f.locks = [{ kind: "slot", path: "/l/.slots/7", alive: false }];
    f.downRecord = { stacks: ["t"], servers: ["t"], testDb: true, dispatcher: true };
    f.downRecordPath = "/l/.down.json";
    f.landings = [{ branch: "prd/t", path: "pr", step: "dev-sync" }];
    f.worktrees[0].migrating = "2026-11-20T08:00:00Z";
    f.locks.push({ kind: "migrate", path: "/l/.migrate/gone", alive: false });
    const steps = inventory(f).actions.map((a) => a.step);
    const ranks = steps.map((s) => STEPS.indexOf(s));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    // All but dropping the intent, which needs the dispatcher running (and so no dispatch), and leaving a
    // stack, which stands where no hook starts one.
    const others = ["drop-dispatch-intent", "leave-stack"];
    expect([...new Set(steps)]).toEqual(STEPS.filter((s) => !others.includes(s)));
  });

  it("flags low disk with a warning and keeps the actions", () => {
    const f = clone(COLD);
    f.disk = { freeGb: 4.2, minGb: 10 };
    const inv = inventory(f);
    expect(inv.disk.low).toBe(true);
    expect(inv.warnings.join("\n")).toMatch(/4.2 GB, under 10 GB.*pnpm prd reclaim/);
    expect(lines(inv)).toEqual(lines(inventory(COLD)));
  });
});

// One subject's facts at a time, the rest at rest: each answers alone.
describe("each subject alone", () => {
  const REST = { worktrees: [], docker: { running: true }, testDb: { running: true } };
  const shelf = wt("shelf", "prd/shelf", { stack: "s1", containersUp: 3, containersAll: 3, webPort: 6173 });
  const up = { ...shelf, serverRunning: true };
  const session = "open-session shelf";
  it.each([
    ["nothing", {}, []],
    ["the engine", { docker: { running: false } }, ["docker start", "test-db up"]],
    [
      "a stale lock",
      { locks: [{ kind: "slot", path: "/m/.loops/.slots/3", alive: false }] },
      ["clear-lock /m/.loops/.slots/3"],
    ],
    ["the test database", { testDb: { running: false } }, ["test-db up"]],
    ["a stack", { worktrees: [{ ...up, containersUp: 0 }] }, ["stack up shelf", session]],
    ["a server", { worktrees: [shelf] }, ["serve shelf", session]],
    ["the dispatcher", { dispatchIntent: {} }, ["dispatch"]],
    ["a landing", { landings: [{ branch: "prd/shelf" }] }, ["resume-landing prd/shelf"]],
    ["gc", { worktrees: [wt("shelf-1", "slice/shelf/1", { merged: true })] }, ["offer-gc shelf-1"]],
    ["the down record", { downRecord: {}, downRecordPath: "/m/d" }, ["delete-down-record /m/d"]],
  ])("%s", (_, facts, planned) => {
    const inv = inventory(/** @type {any} */ ({ ...REST, ...facts }));
    expect(lines(inv)).toEqual(planned);
    expect(inv.warnings).toEqual([]);
  });

  it("leaves a stack that is down where the project has no hook to start one, and says how (RISA-5725)", () => {
    const worktrees = [{ ...up, containersUp: 0 }];
    const inv = inventory(/** @type {any} */ ({ ...REST, worktrees, stackStart: false }));
    expect(lines(inv)).toEqual(["leave-stack shelf", session]);
    expect(inv.actions[0].why).toMatch(/stackStart.*stack up shelf/);
    // One whose readiness couldn't be read isn't said to be down.
    const unread = [{ ...up, containersUp: 0, stackFailed: true }];
    const [left] = inventory(/** @type {any} */ ({ ...REST, worktrees: unread, stackStart: false })).actions;
    expect(left.why).toContain("can't be read");
    expect(left.why).not.toContain("is down");
    const running = inventory(/** @type {any} */ ({ ...REST, worktrees: [up], stackStart: false }));
    expect(lines(running)).toEqual([session]);
  });

  it("warns, and plans nothing, for a server with no port and a recorded stack that has none now", () => {
    const worktrees = [wt("shelf", "prd/shelf")];
    const downRecord = { stacks: ["shelf"], servers: ["shelf"], testDb: true };
    const inv = inventory(/** @type {any} */ ({ ...REST, worktrees, downRecord }));
    expect(lines(inv)).toEqual([session, "delete-down-record"]);
    expect(inv.warnings).toEqual([
      "the down record lists stack shelf, which has no stack now: skipped",
      "shelf has no dev server port: no server to start",
    ]);
  });
});

describe("formatInventory", () => {
  it("prints the table, the locks and the numbered actions", () => {
    const f = clone(COLD);
    f.locks = [{ kind: "slot", path: "/l/.slots/7", holder: "gone-1", alive: false, why: "no worktree" }];
    const text = formatInventory(inventory(f));
    expect(text).toMatch(/^NAME\s+CLASS\s+BRANCH/);
    expect(text).toMatch(/t-4\s+merged\s+slice\/t\/4\s+dirty/);
    expect(text).toMatch(/stale locks \(cleared\):\n {2}slot {4}\/l\/\.slots\/7 \(gone-1\): no worktree/);
    expect(text).toMatch(/ {3}1\. clear-lock \/l\/\.slots\/7/);
  });

  it("says when there's nothing to do", () => {
    expect(
      formatInventory(inventory({ worktrees: [], docker: { running: true }, testDb: { running: true } })),
    ).toMatch(/\(no worktrees\)[\s\S]*actions:\n {2}\(none\)/);
  });
});

describe("the sessions the dispatcher manages, from their records", () => {
  /** What the facts hold of records written by WRITE, and what was said on stderr. */
  const read = (/** @type {(dir: string) => void} */ write) => {
    const dir = join(testTempDir("inv-records-"), ".sessions");
    write(dir);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { managed } = collectFacts({
        main: testTempDir("inv-managed-"),
        env: { ...process.env, RISA_SESSIONS_DIR: dir },
        journal: { list: () => [] },
      });
      return { managed, said: error.mock.calls.flat().join("\n") };
    } finally {
      error.mockRestore();
    }
  };
  const managed = JSON.stringify({ managed: true });

  it("are the records that say so; a missing folder is none, with nothing said", () => {
    const some = read((dir) => {
      mkdirSync(dir);
      writeFileSync(join(dir, "prd-oven.json"), managed);
      writeFileSync(join(dir, "plan-flour.json"), "{}");
    });
    expect(some).toEqual({ managed: ["prd-oven"], said: "" });
    expect(read(() => {})).toEqual({ managed: [], said: "" });
  });

  it("are none, and it says why, when the folder can't be read or holds a file of no session's name", () => {
    const why = "inventory: the session records weren't read";
    const folder = read((dir) => writeFileSync(dir, ""));
    expect(folder.managed).toEqual([]);
    expect(folder.said).toContain(why);
    const odd = read((dir) => {
      mkdirSync(dir);
      writeFileSync(join(dir, "prd-oven.json"), managed);
      writeFileSync(join(dir, "Not a name.json"), managed);
    });
    expect(odd.managed).toEqual([]);
    expect(odd.said).toContain(why);
  });
});
