// The landing queue (land-batch.mjs): which landings may batch, windows and their
// order (open until taken, never on a timer: RISA-1340), what a close takes, the leader,
// the queue's file, `wait`, and the land.batchWindow key (config.mjs).
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { batchWindow, ConfigError, loadConfig } from "./config.mjs";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { removeTemp, tempDir } from "./test-temp.mjs";
import {
  ALL_GONE,
  closeTakes,
  dropTaken,
  eligible,
  goneOutcome,
  landedOutcome,
  leadOutcome,
  emptyQueue,
  join as joinQueue,
  leaderOf,
  leave,
  markTaken,
  outcomeFor,
  resumeState,
  readQueue,
  recordOutcome,
  waitFor,
  writeOutcome,
  writeQueue,
} from "./land-batch.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "land-batch.mjs");
const TIP = "a".repeat(40);
const MOVED = "b".repeat(40);
const MIN = 60_000;
const T0 = Date.parse("2026-03-02T10:00:00Z");
const HOUR = 60 * MIN;

const temps = /** @type {string[]} */ ([]);
const temp = () => {
  const dir = tempDir("land-batch-");
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) removeTemp(dir);
});

const member = (branch, pid = 1, tip = TIP) => ({
  branch,
  tip,
  msg: `feat: ${branch}`,
  tier: "pr",
  pr: "7",
  pid,
});
const everyoneAlive = () => true;
const tipsUnmoved = () => TIP;

describe("eligible", () => {
  const prd = { branch: "prd/fictional-topic", tip: TIP, path: "pr" };

  it("is true for a prd/ branch on the PR path", () => {
    expect(eligible(prd)).toBe(true);
  });

  it.each([
    ["a plan/ branch", { branch: "plan/fictional-topic" }],
    ["a hotfix/ branch", { branch: "hotfix/fictional-fix" }],
    ["--local", { path: "local" }],
    ["--force", { force: true }],
    ["--fixes", { fixes: true }],
    ["an unsynced tip", { unsynced: true }],
    ["a throwaway", { throwaway: true }],
  ])("is false for %s", (_, change) => {
    expect(eligible({ ...prd, ...change })).toBe(false);
  });

  it("is false for a tip the queue records as fallen back, true for a new tip of that branch", () => {
    const queue = { ...emptyQueue(), fallen: [`${prd.branch}@${TIP}`] };
    expect(eligible(prd, queue)).toBe(false);
    expect(eligible({ ...prd, tip: MOVED }, queue)).toBe(true);
  });

  it("is false once a batch's outcome falls back on that tip", () => {
    const { queue, window } = joinQueue(emptyQueue(), member(prd.branch), T0);
    const after = recordOutcome(queue, {
      stamp: window.stamp,
      members: [{ branch: prd.branch, tip: TIP, outcome: "fallback", why: "a batch of one" }],
    });
    expect(eligible(prd, after)).toBe(false);
  });
});

describe("join", () => {
  it("opens a window on the first join with none ahead; another before it is taken joins the same stamp, at any later time", () => {
    const a = joinQueue(emptyQueue(), member("prd/a"), T0);
    expect(a.window.opensAt).toBe(new Date(T0).toISOString());
    expect(a.window).not.toHaveProperty("closesAt");
    expect(a.ahead).toBe(0);
    const b = joinQueue(a.queue, member("prd/b"), T0 + 5 * HOUR);
    expect(b.window.stamp).toBe(a.window.stamp);
    expect(b.queue.windows).toHaveLength(1);
    expect(b.queue.windows[0].members.map((m) => m.branch)).toEqual(["prd/a", "prd/b"]);
  });

  it("a join once its leader took the window opens the next, queued behind it", () => {
    const a = joinQueue(emptyQueue(), member("prd/a"), T0);
    const taken = markTaken(a.queue, a.window.stamp, T0);
    expect(taken.windows[0].takenAt).toBe(new Date(T0).toISOString());
    const b = joinQueue(taken, member("prd/b"), T0 + 1000);
    expect(b.window.stamp).not.toBe(a.window.stamp);
    expect(b.ahead).toBe(1);
    expect(b.queue.windows.map((w) => w.stamp)).toEqual([a.window.stamp, b.window.stamp]);
    // Two queued together behind the batch in flight: one window.
    const c = joinQueue(b.queue, member("prd/c"), T0 + 2000);
    expect(c.window.stamp).toBe(b.window.stamp);
    expect(c.ahead).toBe(1);
  });
});

describe("closeTakes", () => {
  it("takes nothing while the batch before it has no outcome, and both queued members once it has", () => {
    const a = joinQueue(emptyQueue(), member("prd/a"), T0);
    const b = joinQueue(markTaken(a.queue, a.window.stamp, T0), member("prd/b"), T0 + MIN);
    const c = joinQueue(b.queue, member("prd/c"), T0 + 2 * MIN);
    const facts = { alive: everyoneAlive, tipOf: tipsUnmoved, stamp: b.window.stamp };
    const waiting = closeTakes(c.queue, facts);
    expect(waiting.members).toEqual([]);
    expect(waiting.waiting).toMatch(a.window.stamp);
    const settled = recordOutcome(c.queue, {
      stamp: a.window.stamp,
      members: [{ branch: "prd/a", tip: TIP, outcome: "land" }],
    });
    expect(closeTakes(settled, facts).members.map((m) => m.branch)).toEqual(["prd/b", "prd/c"]);
  });

  it("an oldest taken window whose members are all gone settles as a fallback, and the next window's close takes its members; a live member still waits (RISA-1363)", () => {
    const a = joinQueue(emptyQueue(), member("prd/a", 300), T0);
    const a2 = joinQueue(a.queue, member("prd/a2", 301), T0 + 1);
    const b = joinQueue(markTaken(a2.queue, a.window.stamp, T0), member("prd/b", 302), T0 + MIN);
    const dead = (pid) => pid === 302;
    const facts = { alive: dead, tipOf: tipsUnmoved, stamp: b.window.stamp };
    expect(closeTakes(b.queue, facts).waiting).toMatch(a.window.stamp);

    const none = { lead: null, outcome: null };
    const gone = goneOutcome(b.queue, { ...none, alive: dead });
    expect(gone).toEqual({
      stamp: a.window.stamp,
      members: [
        { branch: "prd/a", tip: TIP, outcome: "fallback", why: ALL_GONE },
        { branch: "prd/a2", tip: TIP, outcome: "fallback", why: ALL_GONE },
      ],
    });
    const settled = recordOutcome(b.queue, /** @type {any} */ (gone));
    expect(closeTakes(settled, facts).members.map((m) => m.branch)).toEqual(["prd/b"]);
    // A member back with --resume reads the fallback: its tip lands alone.
    expect(outcomeFor(gone, "prd/a")).toEqual({ outcome: "fallback", why: ALL_GONE });
    expect(eligible({ branch: "prd/a", tip: TIP, path: "pr" }, settled)).toBe(false);

    // One live member, or a live member in the leader's state, and it still waits.
    expect(goneOutcome(b.queue, { ...none, alive: (pid) => pid === 301 })).toBeNull();
    const lead = { stamp: a.window.stamp, state: "built", members: [member("prd/a", 303)], dropped: [] };
    expect(
      goneOutcome(b.queue, { ...none, lead: /** @type {any} */ (lead), alive: (pid) => pid === 303 }),
    ).toBeNull();
    // With a dead leader's state, the outcome is its fallback, a dropped member's why kept.
    const deadLead = { ...lead, dropped: [{ branch: "prd/d", tip: TIP, why: "its tip moved" }] };
    expect(
      goneOutcome(b.queue, { ...none, lead: /** @type {any} */ (deadLead), alive: dead })?.members,
    ).toEqual([
      { branch: "prd/a", tip: TIP, outcome: "fallback", why: ALL_GONE },
      { branch: "prd/d", tip: TIP, outcome: "fallback", why: "its tip moved" },
    ]);
    // Not taken, or its outcome already written: nothing to settle.
    expect(goneOutcome(a2.queue, { ...none, alive: dead })).toBeNull();
    expect(goneOutcome(b.queue, { ...none, alive: dead, outcome: /** @type {any} */ (gone) })).toBeNull();
  });

  it("takes a lone member at once: no window to wait out", () => {
    const { queue } = joinQueue(emptyQueue(), member("prd/a"), T0);
    expect(closeTakes(queue, { alive: everyoneAlive, tipOf: tipsUnmoved })).toEqual({
      stamp: queue.windows[0].stamp,
      members: [expect.objectContaining({ branch: "prd/a" })],
      dropped: [],
    });
  });

  it("drops a dead pid and a moved tip, each with why", () => {
    let queue = emptyQueue();
    for (const [i, branch] of ["prd/a", "prd/dead", "prd/moved", "prd/d"].entries())
      queue = joinQueue(queue, member(branch, 100 + i), T0 + i * 1000).queue;
    const taken = closeTakes(queue, {
      alive: (pid) => pid !== 101,
      tipOf: (branch) => (branch === "prd/moved" ? MOVED : TIP),
    });
    expect(taken.members.map((m) => m.branch)).toEqual(["prd/a", "prd/d"]);
    expect(taken.dropped).toEqual([
      { branch: "prd/dead", why: expect.stringMatching(/pid 101.*gone/) },
      { branch: "prd/moved", why: expect.stringMatching(/tip moved/) },
    ]);
  });
});

describe("leaderOf and leave", () => {
  let queue = emptyQueue();
  for (const [i, branch] of ["prd/a", "prd/b", "prd/c"].entries())
    queue = joinQueue(queue, member(branch, 200 + i), T0 + i * 1000).queue;
  const members = queue.windows[0].members;

  it("gives the oldest live member, and the next one when it dies", () => {
    expect(leaderOf(members, everyoneAlive)?.branch).toBe("prd/a");
    expect(leaderOf(members, (pid) => pid !== 200)?.branch).toBe("prd/b");
    expect(leaderOf(members, () => false)).toBeNull();
  });

  it("leave removes only that branch", () => {
    const left = leave(queue, "prd/b");
    expect(left.windows[0].members.map((m) => m.branch)).toEqual(["prd/a", "prd/c"]);
    expect(leave(left, "prd/none")).toEqual(left);
  });

  it("outcomeFor gives a member's land or fallback, and null before the outcome", () => {
    const outcome = {
      stamp: "S",
      members: [
        { branch: "prd/a", tip: TIP, outcome: /** @type {const} */ ("land") },
        { branch: "prd/b", tip: TIP, outcome: /** @type {const} */ ("fallback"), why: "it conflicts" },
      ],
    };
    expect(outcomeFor(outcome, "prd/a")).toEqual({ outcome: "land", stamp: "S" });
    expect(outcomeFor(outcome, "prd/b")).toEqual({ outcome: "fallback", why: "it conflicts" });
    expect(outcomeFor(null, "prd/a")).toBeNull();
  });
});

describe("the queue's file and wait", () => {
  it("writeQueue then readQueue round-trips in a temp RISA_BATCH_DIR", () => {
    const dir = temp();
    const { queue } = joinQueue(emptyQueue(), member("prd/a"), T0);
    writeQueue(dir, queue);
    expect(readQueue(dir)).toEqual(queue);
    expect(readQueue(temp())).toEqual(emptyQueue());
  });

  /** Run the CLI's `wait` for BRANCH (in batch STAMP, if given); resolves with its stdout. */
  const wait = (dir, branch, stamp) =>
    new Promise((resolve, reject) => {
      const child = spawn("node", [CLI, "wait", branch, ...(stamp ? [stamp] : [])], {
        env: { ...process.env, RISA_BATCH_DIR: dir, RISA_BATCH_POLL_MS: "50" },
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("error", reject);
      child.on("exit", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`exit ${code}`))));
    });

  it("prints lead to the leader with no batch ahead, and the outcome to another member once written", async () => {
    const dir = temp();
    const now = Date.now();
    let queue = emptyQueue();
    // Both live (this test's own pid), joined just now.
    for (const [i, branch] of ["prd/a", "prd/b"].entries())
      queue = joinQueue(queue, member(branch, process.pid), now + i).queue;
    writeQueue(dir, queue);
    const stamp = queue.windows[0].stamp;

    expect(await wait(dir, "prd/a")).toBe("lead");

    // With the stamp, as a member holding join's has it: under load the spawn can
    // start after the outcome is written and the window gone (RISA-1204).
    const other = wait(dir, "prd/b", stamp);
    await new Promise((r) => setTimeout(r, 200));
    writeOutcome(dir, {
      stamp,
      members: [
        { branch: "prd/a", tip: TIP, outcome: "land" },
        { branch: "prd/b", tip: TIP, outcome: "land" },
      ],
    });
    expect(await other).toBe(`land ${stamp}`);
    expect(readQueue(dir).windows).toEqual([]);
  });

  it("prints fallback with why when the outcome falls back", async () => {
    const dir = temp();
    // prd/lead, live, leads the window; prd/a waits for its outcome.
    const first = joinQueue(emptyQueue(), member("prd/lead", process.pid), Date.now());
    const { queue, window } = joinQueue(first.queue, member("prd/a", process.pid), Date.now() + 1);
    writeQueue(dir, queue);
    const waiting = wait(dir, "prd/a", window.stamp);
    await new Promise((r) => setTimeout(r, 200));
    writeOutcome(dir, {
      stamp: window.stamp,
      members: [{ branch: "prd/a", tip: TIP, outcome: "fallback", why: "a batch of one" }],
    });
    expect(await waiting).toBe("fallback a batch of one");
    expect(readQueue(dir).fallen).toEqual([`prd/a@${TIP}`]);
  });

  it("a wait behind a taken batch whose lands are all gone settles it and leads (RISA-1363)", async () => {
    const dir = temp();
    const gonePid = 2 ** 30; // no such process
    const a = joinQueue(emptyQueue(), member("prd/gone", gonePid), T0);
    const b = joinQueue(markTaken(a.queue, a.window.stamp, T0), member("prd/b", process.pid), T0 + MIN);
    writeQueue(dir, b.queue);
    expect(await waitFor(dir, "prd/b", { stamp: b.window.stamp, pollMs: 1 })).toBe("lead");
    expect(readQueue(dir).windows.map((w) => w.stamp)).toEqual([b.window.stamp]);
    expect(await waitFor(dir, "prd/gone", { stamp: a.window.stamp, pollMs: 1 })).toBe(`fallback ${ALL_GONE}`);
  });

  it("a wait that starts after the outcome is written gives it by the stamp, and no batch without one", async () => {
    // What a slow spawn under load saw (RISA-1204): the window already gone.
    const dir = temp();
    const { queue, window } = joinQueue(emptyQueue(), member("prd/a", process.pid), T0);
    writeQueue(dir, queue);
    writeOutcome(dir, {
      stamp: window.stamp,
      members: [{ branch: "prd/a", tip: TIP, outcome: "fallback", why: "a batch of one" }],
    });
    expect(readQueue(dir).windows).toEqual([]);
    const opts = { pollMs: 1 };
    expect(await waitFor(dir, "prd/a", { ...opts, stamp: window.stamp })).toBe("fallback a batch of one");
    expect(await waitFor(dir, "prd/a", opts)).toBe("fallback prd/a is in no batch");
  });
});

describe("land.batchWindow", () => {
  /** The fixture's config with land set as given, loaded from a temp copy. */
  const load = (land) => {
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    if (land !== undefined) raw.land = land;
    const file = join(temp(), "risa.json");
    writeFileSync(file, JSON.stringify(raw));
    return loadConfig({ path: file }).config;
  };

  it("loads with land.batchWindow: 15, and batchWindow gives 15", () => {
    expect(batchWindow(load({ batchWindow: 15 }))).toBe(15);
  });

  it("loads without it, and batchWindow gives null", () => {
    expect(batchWindow(load(undefined))).toBeNull();
  });

  it.each([0, 121, 1.5, "15"])("refuses %j, naming the key", (value) => {
    expect(() => load({ batchWindow: value })).toThrow(ConfigError);
    expect(() => load({ batchWindow: value })).toThrow(
      /land\.batchWindow: must be whole minutes from 1 to 120/,
    );
  });
});

describe("the leader's rules", () => {
  const m = (branch, tip) => ({ branch, tip, joinedAt: "2026-03-02T10:00:00Z" });
  const lead = {
    stamp: "s",
    state: "pushing",
    sha: "c".repeat(40),
    run: "42",
    tier: "unit",
    members: [m("prd/a", "1"), m("prd/b", "2"), m("prd/c", "3")],
    dropped: [{ branch: "prd/d", tip: "4", why: "its tip moved" }],
    merged: ["prd/a", "prd/b"],
    setAside: [{ branch: "prd/c", why: "it conflicts with the batch so far", with: "prd/a" }],
  };

  it("dropTaken takes the dropped out of the window and keeps their tips as fallen back", () => {
    let q = emptyQueue();
    for (const b of ["prd/a", "prd/d"]) q = joinQueue(q, member(b, 1), T0).queue;
    const next = dropTaken(q, q.windows[0].stamp, [{ branch: "prd/d", tip: TIP, why: "x" }]);
    expect(next.windows[0].members.map((x) => x.branch)).toEqual(["prd/a"]);
    expect(next.fallen).toEqual([`prd/d@${TIP}`]);
  });

  it("leadOutcome lands the merged, names the one a set-aside conflicts with, keeps a dropped why", () => {
    const o = leadOutcome(lead, { land: true });
    expect(o).toMatchObject({ sha: lead.sha, run: "42", tier: "unit", merged: ["prd/a", "prd/b"] });
    expect(o.members).toEqual([
      { branch: "prd/a", tip: "1", outcome: "land" },
      { branch: "prd/b", tip: "2", outcome: "land" },
      { branch: "prd/c", tip: "3", outcome: "fallback", why: "conflicts with prd/a" },
      { branch: "prd/d", tip: "4", outcome: "fallback", why: "its tip moved" },
    ]);
    const f = leadOutcome(lead, { fallback: "the trunk moved" });
    expect(f.sha).toBeUndefined();
    expect(f.members.map((x) => x.why)).toEqual([
      "the trunk moved",
      "the trunk moved",
      "conflicts with prd/a",
      "its tip moved",
    ]);
  });

  it("landedOutcome lands on the recorded sha or a member's tip on the trunk, else null", () => {
    expect(landedOutcome(lead, (sha) => sha === lead.sha)?.members[0].outcome).toBe("land");
    const one = landedOutcome(lead, (sha) => sha === "2");
    expect(one?.members.map((x) => x.outcome)).toEqual(["fallback", "land", "fallback", "fallback"]);
    expect(landedOutcome(lead, () => false)).toBeNull();
  });

  it("resumeState: the outcome, else running while another member lives, else none", () => {
    const member = (branch, pid) => ({ branch, tip: "a".repeat(40), pid, joinedAt: "2026-11-29T10:15:00Z" });
    const win = (members) => ({
      windows: [{ stamp: "S", opensAt: "2026-11-29T10:15:00Z", members }],
      fallen: [],
    });
    const live = (pid) => pid === 7;
    const base = { outcome: null, lead: null, branch: "prd/a", stamp: "S", alive: live };
    const landed = { stamp: "S", members: [{ branch: "prd/a", outcome: "land" }] };
    const fell = { stamp: "S", members: [{ branch: "prd/a", outcome: "fallback", why: "w" }] };
    const empty = { windows: [], fallen: [] };
    expect(resumeState({ ...base, outcome: landed, queue: empty })).toBe("land");
    expect(resumeState({ ...base, outcome: fell, queue: empty })).toBe("fallback");
    // Alone in its window: nobody else will lead it.
    expect(resumeState({ ...base, queue: win([member("prd/a", 1)]) })).toBe("none");
    expect(resumeState({ ...base, queue: win([member("prd/a", 1), member("prd/b", 7)]) })).toBe("running");
    expect(resumeState({ ...base, queue: win([member("prd/a", 7), member("prd/b", 2)]) })).toBe("none");
    const lead = { stamp: "S", state: "built", members: [member("prd/b", 7)], dropped: [] };
    expect(resumeState({ ...base, queue: empty, lead })).toBe("running");
    const pending = {
      stamp: "S",
      pending: true,
      members: [{ branch: "prd/d", outcome: "fallback", why: "w" }],
    };
    expect(resumeState({ ...base, outcome: pending, queue: empty, lead })).toBe("running");
    expect(resumeState({ ...base, outcome: pending, queue: empty })).toBe("none");
  });

  it("outcomeFor reads a pending outcome as none for a member it doesn't name", () => {
    const pending = {
      stamp: "s",
      pending: true,
      members: [{ branch: "prd/d", outcome: "fallback", why: "w" }],
    };
    expect(outcomeFor(pending, "prd/a")).toBeNull();
    expect(outcomeFor(pending, "prd/d")).toEqual({ outcome: "fallback", why: "w" });
  });
});
