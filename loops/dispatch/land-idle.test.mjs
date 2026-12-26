// land-idle.ts's pure decision, and finish.ts's idleOf (the idle reading both share).
// gatherLandIdle on a temp run log and session folder: no real session, no dispatcher.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { branchKinds } from "../config/config.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { finishDecision, idleOf } from "./finish.ts";
import { claimedItemsOf } from "./topic-items.ts";
import { gatherLandIdle, landIdleDecide, landIdleMin, standingIdleWhy } from "./land-idle.ts";

const NOW = Date.parse("2026-03-01T12:00:00Z");
const ago = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();
const STARTED = ago(120);
const LANDED = ago(30);

/** A heartbeat record whose last event was MIN minutes ago, no call running. */
const hb = (/** @type {number} */ min, extra = {}) => ({
  running: {},
  firstAt: ago(119),
  lastEnd: ago(min),
  ...extra,
});

/** A standing topic landed after its managed live session started, idle 11 min, nothing runnable. */
const topic = (over = {}) => ({
  topic: "fixes",
  flags: ["standing"],
  session: { name: "prd-fixes", started: STARTED, managed: true, live: true, heartbeats: [hb(11)] },
  landedAt: LANDED,
  rotatedAt: null,
  slices: 0,
  question: false,
  standingWhy: "no waiting items",
  ...over,
});
const facts = (over = {}, t = {}) => ({ topics: [topic(t)], idleMin: 10, ...over });
const decide = (f = facts(), state = {}, now = NOW) => landIdleDecide(f, state, now);
const types = (/** @type {{ actions: { type: string }[] }} */ r) => r.actions.map((a) => a.type);
const idleFor = (/** @type {number} */ min, over = {}) =>
  facts({}, { session: { ...topic().session, heartbeats: [hb(min)] }, ...over });

describe("landIdleDecide", () => {
  it("nudges a standing topic idle 11 min after a landing with nothing runnable, once", () => {
    const first = decide();
    expect(first.actions).toEqual([
      expect.objectContaining({
        type: "nudge",
        topic: "fixes",
        session: "prd-fixes",
        landedAt: LANDED,
        minutes: 11,
      }),
    ]);
    expect(first.state.fixes).toEqual({ landedAt: LANDED, nudgedAt: NOW });
    const again = decide(facts(), first.state, NOW + 60_000);
    expect(again.actions).toEqual([]);
    expect(again.state.fixes).toEqual(first.state.fixes);
  });

  it("rotates once the session has been idle past twice the window, once", () => {
    const nudged = { fixes: { landedAt: LANDED, nudgedAt: NOW - 600_000 } };
    expect(types(decide(idleFor(19), nudged))).toEqual([]);
    const r = decide(idleFor(21), nudged);
    expect(types(r)).toEqual(["rotate"]);
    expect(r.state.fixes.rotatedAt).toBe(NOW);
    expect(types(decide(idleFor(25), r.state, NOW + 60_000))).toEqual([]);
  });

  it("nudges before it rotates, even idle past twice the window", () => {
    expect(types(decide(idleFor(30)))).toEqual(["nudge"]);
  });

  it("nudges and rotates whoever leads the project: a topic's session is its own machine's", () => {
    const gates = { project: "tower leads the project", inbox: null };
    expect(types(decide(facts({ gates })))).toEqual(["nudge"]);
    const nudged = { fixes: { landedAt: LANDED, nudgedAt: NOW - 600_000 } };
    const r = decide(facts({ gates }, { session: { ...topic().session, heartbeats: [hb(21)] } }), nudged);
    expect(types(r)).toEqual(["rotate"]);
    expect(r.state.fixes).toEqual({ ...nudged.fixes, rotatedAt: NOW });
  });

  it("reports a failed rotate once", () => {
    const failed = {
      fixes: { landedAt: LANDED, nudgedAt: NOW - 900_000, rotatedAt: NOW - 60_000, failed: "refused: x" },
    };
    const r = decide(idleFor(25), failed);
    expect(r.actions).toEqual([expect.objectContaining({ type: "report-refused", line: "refused: x" })]);
    expect(r.state.fixes.refusedAt).toBe(NOW);
    expect(types(decide(idleFor(26), r.state, NOW + 60_000))).toEqual([]);
  });

  it.each([
    ["a rotate event after the landing", { rotatedAt: ago(20) }],
    ["a replan row's landing before the session started", { flags: ["replan"], landedAt: ago(150) }],
    [
      "a running call",
      {
        session: {
          ...topic().session,
          heartbeats: [hb(11), hb(40, { agent: "a1", running: { x: { tool: "Bash", at: ago(40) } } })],
        },
      },
    ],
    ["an event 5 minutes ago", { session: { ...topic().session, heartbeats: [hb(5)] } }],
    ["no heartbeat record", { session: { ...topic().session, heartbeats: [] } }],
    ["a runnable item", { standingWhy: null }],
    ["an open question", { question: true }],
    ["a slice worktree", { slices: 1 }],
    ["an unflagged non-standing topic", { flags: [] }],
    ["a done replan row", { flags: ["replan", "done"], standingWhy: null }],
    ["a hand-opened session", { session: { ...topic().session, managed: false } }],
    ["an ended session", { session: { ...topic().session, live: false } }],
    ["no session", { session: null }],
    ["a replan row with no landing", { flags: ["replan"], landedAt: null, standingWhy: null }],
  ])("does nothing for %s", (_why, over) => {
    expect(types(decide(facts({}, over)))).toEqual([]);
  });

  // RISA-1193: a lane started (or reopened) for little work sat idle with no landing to key on.
  describe("a standing session with no landing since it started", () => {
    const fresh = (/** @type {number} */ min, over = {}) =>
      idleFor(min, { landedAt: null, waiting: 0, ...over });
    it.each([
      ["no landing at all", {}],
      ["a landing before it started", { landedAt: ago(150) }],
    ])("is nudged, then rotated (rotate.sh closes it), over the same window: %s", (_why, over) => {
      const n = decide(fresh(11, over));
      expect(n.actions).toEqual([
        expect.objectContaining({
          type: "nudge",
          topic: "fixes",
          landedAt: STARTED,
          since: "start",
          minutes: 11,
          why: "nothing runnable, no landing since it started: no waiting items",
        }),
      ]);
      expect(n.state.fixes).toEqual({ landedAt: STARTED, since: "start", nudgedAt: NOW });
      expect(types(decide(fresh(15, over), n.state, NOW + 60_000))).toEqual([]);
      const r = decide(fresh(21, over), n.state, NOW + 120_000);
      expect(r.actions).toEqual([expect.objectContaining({ type: "rotate", since: "start" })]);
      expect(types(decide(fresh(25, over), r.state, NOW + 180_000))).toEqual([]);
    });

    it.each([
      ["a waiting item", { waiting: 1, standingWhy: "nothing it could start: waits for big" }],
      ["a slice worktree", { slices: 1 }],
      ["an open question", { question: true }],
      ["a runnable item", { standingWhy: null }],
      ["an event 5 minutes ago", { session: { ...topic().session, heartbeats: [hb(5)] } }],
    ])("does nothing for %s", (_why, over) => {
      expect(types(decide(fresh(11, over)))).toEqual([]);
    });

    it("starts a new entry for a fresh session", () => {
      const old = {
        fixes: { landedAt: ago(300), since: /** @type {const} */ ("start"), nudgedAt: NOW - 1e6 },
      };
      const r = decide(fresh(11), old);
      expect(types(r)).toEqual(["nudge"]);
      expect(r.state.fixes).toEqual({ landedAt: STARTED, since: "start", nudgedAt: NOW });
    });
  });

  it("does nothing while paused or draining, and keeps the state as it is", () => {
    const state = { fixes: { landedAt: LANDED, nudgedAt: NOW - 900_000 } };
    for (const over of [{ paused: true }, { draining: true }]) {
      const r = decide(facts(over, { session: { ...topic().session, heartbeats: [hb(25)] } }), state);
      expect(r.actions).toEqual([]);
      expect(r.state).toBe(state);
    }
  });

  it("nudges, then rotates, a non-standing topic flagged replan, with nothing to ask of its items", () => {
    const replan = (/** @type {number} */ min) =>
      facts(
        {},
        { flags: ["replan"], standingWhy: null, session: { ...topic().session, heartbeats: [hb(min)] } },
      );
    const n = decide(replan(11));
    expect(n.actions).toEqual([expect.objectContaining({ type: "nudge", why: "it is flagged replan" })]);
    expect(types(decide(replan(21), n.state, NOW + 60_000))).toEqual(["rotate"]);
  });

  it("starts a new entry for a new landing after a nudge", () => {
    const old = { fixes: { landedAt: ago(60), nudgedAt: NOW - 1_800_000 } };
    const r = decide(idleFor(11), old);
    expect(types(r)).toEqual(["nudge"]);
    expect(r.state.fixes).toEqual({ landedAt: LANDED, nudgedAt: NOW });
  });

  it("drops an entry a later rotate or the session's end makes moot", () => {
    const state = { fixes: { landedAt: LANDED, nudgedAt: NOW - 600_000 } };
    expect(decide(facts({}, { rotatedAt: ago(5) }), state).state).toEqual({});
    expect(decide(facts({}, { session: null }), state).state).toEqual({});
    // Busy, the landing still stands: the entry is kept.
    expect(decide(idleFor(2), state).state).toEqual(state);
  });
});

describe("idleOf", () => {
  const WINDOW = 10 * 60_000;
  it("names the running call in any record", () => {
    const r = idleOf(
      [hb(30), hb(30, { agent: "a", running: { x: { tool: "Bash", at: ago(30) } } })],
      NOW,
      WINDOW,
    );
    expect(r.call).toEqual({ tool: "Bash", at: ago(30) });
    expect(r.idle).toBe(false);
  });

  it("gives the minutes since the last event, idle once past the window", () => {
    expect(idleOf([hb(5)], NOW, WINDOW)).toMatchObject({ call: null, minutes: 5, idle: false });
    expect(idleOf([hb(11), hb(40)], NOW, WINDOW)).toMatchObject({ call: null, minutes: 11, idle: true });
  });

  it("matches what finishDecision waits on", () => {
    const f = (/** @type {any[]} */ heartbeats) =>
      finishDecision({
        topic: "t",
        landed: true,
        tail: "docs",
        branch: "prd/t",
        tip: "x",
        worktree: { name: "t", dir: "/r/.loops/t", dirty: false },
        row: { topic: "t", flags: [] },
        sessions: [{ name: "prd-t", pid: 11, heartbeats }],
        now: NOW,
        idleMin: 10,
      });
    expect(f([hb(5)])).toMatchObject({ kind: "wait", waits: ["prd-t's last event was 5 min ago"] });
    expect(f([hb(30, { running: { x: { tool: "Bash" } } })])).toMatchObject({
      kind: "wait",
      waits: ["prd-t is running a call (Bash)"],
    });
    expect(f([hb(11)])?.kind).toBe("act");
  });
});

describe("landIdleMin", () => {
  it("reads RISA_LAND_IDLE_MIN, else 10", () => {
    expect(landIdleMin({})).toBe(10);
    expect(landIdleMin({ RISA_LAND_IDLE_MIN: "3" })).toBe(3);
    expect(landIdleMin({ RISA_LAND_IDLE_MIN: "x" })).toBe(10);
  });
});

describe("gatherLandIdle", () => {
  /** @type {string} */ let dir;
  beforeAll(() => {
    dir = tempDir("land-idle-");
  });
  afterAll(() => removeTemp(dir));

  it("reads the last landing, the last rotate that wasn't refused, the heartbeats and the asks", () => {
    const log = join(dir, "run-log.jsonl");
    const ev = (/** @type {object} */ e) => JSON.stringify(e);
    writeFileSync(
      log,
      [
        ev({ time: ago(60), kind: "land-end", topic: "fixes", branch: "prd/fixes", landed: true }),
        ev({ time: ago(50), kind: "rotate", topic: "fixes", name: "prd-fixes", outcome: "opened" }),
        ev({ time: ago(30), kind: "land-end", topic: "fixes", branch: "prd/fixes", landed: true }),
        ev({ time: ago(25), kind: "land-end", topic: "fixes", branch: "prd/fixes", landed: false }),
        ev({ time: ago(20), kind: "rotate", topic: "fixes", name: "prd-fixes", outcome: "refused" }),
        ev({ time: ago(10), kind: "land-end", topic: "other", branch: "prd/other", landed: true }),
        "not json",
      ].join("\n"),
    );
    const sessions = join(dir, "sessions");
    mkdirSync(sessions, { recursive: true });
    const beats = join(dir, ".heartbeat", "prd-fixes");
    mkdirSync(beats, { recursive: true });
    writeFileSync(join(beats, "4242.json"), JSON.stringify({ session: "prd-fixes", pid: 4242, ...hb(12) }));
    const record = { pid: 4242, kind: "prd", topic: "fixes", started: STARTED, managed: true };
    const f = gatherLandIdle({
      main: dir,
      env: { RISA_LAND_IDLE_MIN: "7" },
      sessionsDir: sessions,
      runLog: log,
      records: [{ name: "prd-fixes", record, live: true }],
      pickFacts: /** @type {any} */ ({
        rows: [
          { topic: "fixes", state: "running", flags: ["standing"], waiting: 0 },
          { topic: "other", state: "running", flags: [] },
          { topic: "re", state: "replan", flags: ["replan"] },
        ],
        worktrees: [{ branch: "prd/fixes" }],
        asks: [{ kind: "question", topic: "re", session: "x" }],
      }),
      claimed: () => [],
    });
    expect(f.idleMin).toBe(7);
    expect(f.topics.map((t) => t.topic)).toEqual(["fixes", "re"]);
    const [fixes, re] = f.topics;
    expect(fixes).toMatchObject({
      landedAt: ago(30),
      rotatedAt: ago(50),
      slices: 0,
      question: false,
      standingWhy: "no waiting items",
    });
    expect(fixes.session?.heartbeats).toHaveLength(1);
    expect(re).toMatchObject({ landedAt: null, session: null, question: true, standingWhy: null });
    expect(types(landIdleDecide(f, {}, NOW))).toEqual(["nudge"]);
  });

  it("reads a standing session that has landed nothing since it started (RISA-1193)", () => {
    const log = join(dir, "run-log-none.jsonl");
    writeFileSync(log, "");
    const record = { pid: 4242, kind: "prd", topic: "fixes", started: STARTED, managed: true };
    const f = gatherLandIdle({
      main: dir,
      env: {},
      sessionsDir: join(dir, "sessions"),
      runLog: log,
      records: [{ name: "prd-fixes", record, live: true }],
      pickFacts: /** @type {any} */ ({
        rows: [{ topic: "fixes", state: "running", flags: ["standing"], waiting: 0 }],
        worktrees: [{ branch: "prd/fixes" }],
        asks: [],
      }),
      claimed: () => [],
    });
    expect(f.topics[0]).toMatchObject({ landedAt: null, waiting: 0, standingWhy: "no waiting items" });
    expect(landIdleDecide(f, {}, NOW).actions).toEqual([
      expect.objectContaining({ type: "nudge", since: "start", landedAt: STARTED }),
    ]);
  });

  it("still flags a landing whose rotate failed, and drops it once one opened (RISA-1168)", () => {
    const log = join(dir, "run-log-failed.jsonl");
    const ev = (/** @type {object} */ e) => JSON.stringify(e);
    const landing = ev({
      time: ago(30),
      kind: "land-end",
      topic: "fixes",
      branch: "prd/fixes",
      landed: true,
    });
    const failed = ev({
      time: ago(20),
      kind: "rotate",
      topic: "fixes",
      name: "prd-fixes",
      outcome: "failed",
      line: "the hand-off did not start within 30s",
    });
    const record = { pid: 4242, kind: "prd", topic: "fixes", started: STARTED, managed: true };
    const gather = () =>
      gatherLandIdle({
        main: dir,
        env: {},
        sessionsDir: join(dir, "sessions"),
        runLog: log,
        records: [{ name: "prd-fixes", record, live: true }],
        pickFacts: /** @type {any} */ ({
          rows: [{ topic: "fixes", state: "running", flags: ["standing"], waiting: 0 }],
          worktrees: [],
          asks: [],
        }),
        claimed: () => [],
      });
    writeFileSync(log, [landing, failed].join("\n"));
    const [t] = gather().topics;
    expect(t).toMatchObject({ landedAt: ago(30), rotatedAt: null, standingWhy: "no waiting items" });
    expect(types(landIdleDecide(gather(), {}, NOW))).toEqual(["nudge"]);

    writeFileSync(
      log,
      [
        landing,
        failed,
        ev({ time: ago(15), kind: "rotate", topic: "fixes", name: "prd-fixes", outcome: "opened" }),
      ].join("\n"),
    );
    expect(gather().topics[0]).toMatchObject({ rotatedAt: ago(15), standingWhy: null });
    expect(landIdleDecide(gather(), {}, NOW).actions).toEqual([]);
  });
});

// RISA-1124: the stuck watch's ask reads the same idle test.
describe("standingIdleWhy", () => {
  const facts = (/** @type {any} */ over = {}) =>
    /** @type {any} */ ({
      rows: [{ topic: "fixes", state: "running", flags: ["standing"], waiting: 0 }],
      worktrees: [{ branch: "prd/fixes" }],
      ...over,
    });
  const none = () => [];
  it("says why a standing topic with no slice in flight and nothing runnable sits idle", () => {
    expect(standingIdleWhy(facts(), "fixes", { claimed: none })).toBe("no waiting items");
  });
  it("is null for a slice in flight, a claimed item, a non-standing row or an unreadable backlog", () => {
    const slice = facts({ worktrees: [{ branch: "prd/fixes" }, { branch: "slice/fixes/3" }] });
    expect(standingIdleWhy(slice, "fixes", { claimed: none })).toBeNull();
    expect(standingIdleWhy(facts(), "fixes", { claimed: () => ["RISA-1"] })).toBeNull();
    const plain = facts({ rows: [{ topic: "fixes", state: "running", flags: [], waiting: 0 }] });
    expect(standingIdleWhy(plain, "fixes", { claimed: none })).toBeNull();
    const broken = () => {
      throw new Error("no backlog");
    };
    expect(standingIdleWhy(facts(), "fixes", { claimed: broken })).toBeNull();
  });
  it("reads a tick's items: one its branch claimed, or a list that can't be read, keeps the topic (RISA-5272)", () => {
    const why = (/** @type {any[] | null} */ items) =>
      standingIdleWhy(facts(), "fixes", { claimed: claimedItemsOf(() => items, process.cwd()) });
    const claimed = { id: "B-1", status: "in-progress", owner: branchKinds().branch("prd", "fixes") };
    expect(why([claimed])).toBeNull();
    expect(why(null)).toBeNull();
    expect(
      why([
        { ...claimed, owner: "hotfix/lamp" },
        { ...claimed, status: "landed" },
      ]),
    ).toBe("no waiting items");
  });
  it("is null for a builder's row while its branch holds code not landed, read from git; any other row as before (RISA-4689)", () => {
    const repo = testTempDir("land-idle-builder-");
    const git = (/** @type {string[]} */ ...a) => {
      const id = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
      const r = runGroup("git", ["-C", repo, ...id, ...a], { encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
    };
    const { trunk } = branchKinds();
    git("init", "-q", "-b", trunk);
    git("commit", "-q", "--allow-empty", "-m", "base");
    git("checkout", "-q", "-b", branchKinds().branch("prd", "fixes"));
    const why = (/** @type {string[]} */ ...flags) =>
      standingIdleWhy(facts({ rows: [{ topic: "fixes", state: "running", flags, waiting: 0 }] }), "fixes", {
        claimed: none,
        main: repo,
      });
    expect(why("standing", "builder")).toBe("no waiting items"); // nothing built yet
    writeFileSync(join(repo, "lamp.ts"), "1\n");
    git("add", "lamp.ts");
    git("commit", "-q", "-m", "fix: the lamp");
    expect(why("standing", "builder")).toBeNull();
    expect(why("standing")).toBe("no waiting items");
    git("checkout", "-q", trunk);
    git("merge", "-q", "--no-ff", "-m", "fix: land it", branchKinds().branch("prd", "fixes"));
    expect(why("standing", "builder")).toBe("no waiting items");
    // The next batch, over a landing.
    git("checkout", "-q", branchKinds().branch("prd", "fixes"));
    writeFileSync(join(repo, "lamp.ts"), "2\n");
    git("commit", "-q", "-am", "fix: the wick");
    expect(why("standing", "builder")).toBeNull();
  });
});
