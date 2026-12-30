// The dispatcher's pick (scheduling/pick.ts): one test per rule and per
// ordering, the fixes rule, no hold, and the reasons. Pure: facts in, one
// action and its reasons out.
import { describe, expect, it } from "vitest";
import { stateOf } from "../test-support/backlog-text.ts";
import { MAX_REOPENS, REOPEN_OPTIONS, fixesShare } from "./pick-facts.ts";
import { awaited, hotCollision, hotKeepers, parkedRow, planRestartsKept, spentRow } from "./pick-holds.ts";
import {
  outsideWaits,
  parkedBlock,
  selfEndMemory,
  standingMemory,
  standingRun,
  waitedItems,
} from "./pick-standing.ts";
import { coordinatorTells, formatPick } from "./pick-words.ts";
import { pick } from "./pick.ts";
import { ROTATING_GRACE_MS } from "../sessions/door.ts";
import { DISPATCH_SESSION, KEEP_SESSION } from "../shared/dispatch-names.ts";
import { DEFAULT_CAPS, URGENT_TOPIC, worktreeKind } from "../scheduling/door.ts";
import { NEVER_HOT } from "../config/config.ts";
import { parseWorktrees } from "../dispatch.mjs";

const NOW = Date.parse("2026-11-21T12:00:00Z");

/** A registry row as `pnpm backlog prd list --json` gives it: a planned one has an item waiting (none is spent). */
const row = (topic, state, extra = {}) => ({
  topic,
  flags: [],
  after: [],
  hot: [],
  state,
  waiting: state === "planned" ? 1 : 0,
  ...extra,
});
const prdWt = (topic) => ({ name: topic, branch: `prd/${topic}` });
const planWt = (topic) => ({ name: `plan-${topic}`, branch: `plan/${topic}` });
const session = (name, extra = {}) => ({ name, live: true, managed: true, ...extra });
const question = (id, topic, extra = {}) => ({ id, kind: "question", topic, session: "prd-x", ...extra });

/** Facts with `topic` running under a live managed session. */
const runningFacts = (topics) => ({
  worktrees: topics.map(prdWt),
  sessions: topics.map((t) => session(`prd-${t}`)),
});

const go = (/** @type {import("./pick-facts.ts").PickFacts} */ facts) => pick({ now: NOW, ...facts });
const whyOf = (p, topic) => p.reasons.find((r) => r.topic === topic)?.why;

describe("worktreeKind and hotCollision", () => {
  it("reads prd/ and plan/ branches and nothing else", () => {
    expect(worktreeKind("prd/a")).toEqual({ kind: "prd", topic: "a" });
    expect(worktreeKind("plan/a")).toEqual({ kind: "plan", topic: "a" });
    expect(worktreeKind("slice/a/1")).toBeNull();
    expect(worktreeKind("hotfix/x")).toBeNull();
  });

  it("collides when one prefix starts with the other, as plain text, naming the longer", () => {
    expect(hotCollision(["loops/"], ["loops/prompt.sh"])).toBe("loops/prompt.sh");
    expect(hotCollision(["loops/sessions/session"], ["loops/sessions/session.sh"])).toBe(
      "loops/sessions/session.sh",
    );
    expect(hotCollision(["loops/open-session."], ["loops/open-session.mjs"])).toBe("loops/open-session.mjs");
    expect(hotCollision(["web/"], ["scripts/"])).toBeNull();
    expect(hotCollision([], ["scripts/"])).toBeNull();
  });
});

describe("a hot-file hold, in the pick and the dry run (RISA-3138)", () => {
  // A running topic holding a hot prefix, and a planned one whose hot paths fall under it.
  const held = (/** @type {string[]} */ ddd, caps = { prds: 3 }) => ({
    rows: [
      row("fixes-bug", "running", { hot: ["loops/landing/land-skeptic"], flags: ["standing"] }),
      row("ddd", "planned", { hot: ["context:landing"], hotPaths: ddd }),
    ],
    ...runningFacts(["fixes-bug"]),
    caps,
  });

  it("names the topic and the file holding it back, behind another block too, and starts it once they don't overlap", () => {
    const p = go(held(["loops/landing/"]));
    expect(p.action).not.toBe("start");
    expect(formatPick(p)).toContain("  ddd: shares loops/landing/land-skeptic with fixes-bug");

    // A full lane hides nothing: the hold is named beside it.
    const full = go(held(["loops/landing/"], { prds: 1 }));
    expect(full.action).not.toBe("start");
    expect(whyOf(full, "ddd")).toBe(
      "no free slot (1 of 1 running); and it shares loops/landing/land-skeptic with fixes-bug",
    );

    const free = go(held(["loops/store/"]));
    expect(free).toMatchObject({ action: "start", topic: "ddd" });
  });
});

describe("a planned topic held by a running topic's hot files reserves them against later rows (RISA-2041)", () => {
  const running = row("a", "running", { hot: ["loops/x/y.ts"] });
  const lander = row("lander", "planned", { hot: ["loops/x/"] });
  const facts = (/** @type {any[]} */ planned, extra = {}) => ({
    rows: [running, ...planned],
    ...runningFacts(["a"]),
    caps: { prds: 3 },
    ...extra,
  });

  it("holds a later row whose hot files collide only with the held row's, until that row can't start", () => {
    const later = row("later", "planned", { hot: ["loops/x/z.ts"] });
    const p = go(facts([lander, later]));
    expect(p.action).not.toBe("start");
    expect(whyOf(p, "later")).toContain("reserved by lander");

    // A hold or an unmet After: the held row may never start, so it reserves nothing.
    const flagged = { ...lander, state: "hold", flags: ["hold"] };
    expect(go(facts([flagged, later]))).toMatchObject({ action: "start", topic: "later" });
    const after = { ...lander, after: ["elsewhere"] };
    expect(go(facts([after, later]))).toMatchObject({ action: "start", topic: "later" });
  });

  it("a row blocked on its planner reserves nothing; once the planner is done it reserves again (RISA-3859)", () => {
    const later = row("later", "planned", { hot: ["loops/x/z.ts"] });
    const detached = { name: "plan-lander", branch: "", detached: true };

    const branch = go(facts([lander, later], { worktrees: [prdWt("a"), planWt("lander")] }));
    expect(branch).toMatchObject({ action: "start", topic: "later" });
    expect(whyOf(branch, "lander")).toContain("its plan worktree plan-lander is still there");

    const live = go(
      facts([lander, later], {
        worktrees: [prdWt("a"), detached],
        sessions: [session("prd-a"), session("plan-lander")],
      }),
    );
    expect(live).toMatchObject({ action: "start", topic: "later" });
    expect(whyOf(live, "lander")).toContain("its planner plan-lander is live");

    for (const sessions of [
      [session("prd-a")],
      [session("prd-a"), session("plan-lander", { live: false })],
    ]) {
      const done = go(facts([lander, later], { worktrees: [prdWt("a"), detached], sessions }));
      expect(done.action).not.toBe("start");
      expect(whyOf(done, "later")).toContain("reserved by lander");
    }
  });

  it("holds no row with disjoint or no hot files, and never one before it", () => {
    expect(go(facts([lander, row("later", "planned")]))).toMatchObject({ action: "start", topic: "later" });
    expect(go(facts([lander, row("later", "planned", { hot: ["loops/z/"] })]))).toMatchObject({
      action: "start",
      topic: "later",
    });
    const earlier = row("earlier", "planned", { hot: ["loops/x/z.ts"] });
    expect(go(facts([earlier, lander]))).toMatchObject({ action: "start", topic: "earlier" });
  });

  it("starts the held row first once its holder ends, the later row then held as an ordinary hot hold", () => {
    const later = row("later", "planned", { hot: ["loops/x/z.ts"] });
    const freed = go({ rows: [{ ...running, state: "done" }, lander, later], caps: { prds: 3 } });
    expect(freed).toMatchObject({ action: "start", topic: "lander" });

    const next = go({
      rows: [{ ...running, state: "done" }, { ...lander, state: "running" }, later],
      ...runningFacts(["lander"]),
      caps: { prds: 3 },
    });
    expect(next.action).not.toBe("start");
    expect(whyOf(next, "later")).toBe("shares loops/x/z.ts with lander");
  });
});

describe("rule 1: paused", () => {
  it("does nothing, not even a reopen", () => {
    const p = go({
      paused: true,
      rows: [row("a", "planned"), row("b", "running")],
      worktrees: [prdWt("b")],
      sessions: [session("prd-b", { live: false })],
    });
    expect(p.action).toBe("none");
    expect(p.why).toBe("the dispatcher is paused");
  });
});

describe("rule 2: dead sessions", () => {
  const dead = { rows: [row("a", "running"), row("b", "planned")], worktrees: [prdWt("a")] };

  it("reopens a managed worktree with no live session, before any start", () => {
    const p = go({ ...dead, sessions: [session("prd-a", { live: false })] });
    expect(p).toMatchObject({ action: "reopen", topic: "a", session: "prd-a", worktree: "a" });
    expect(p.why).toBe(`prd-a died (reopen 1 of ${MAX_REOPENS})`);
    expect(whyOf(p, "b")).toBe("waits a tick: prd-a died (reopen 1 of 2)");
  });

  // RISA-5225: a session that closed while it waits by order came back with nothing to do. Any other topic's rest is
  // its record's mark alone (pick-comeback.test.mjs).
  it("doesn't reopen a standing topic's session that ended itself while a named wait holds its topic; a death, or the hold run out, reopens", () => {
    const ended = { live: false, selfEnded: "2026-11-21T11:00:00Z" };
    const items = { waiting: 3, open: 3, waitingIds: ["RISA-1", "RISA-2", "RISA-3"] };
    const rows = [row("a", "running", { flags: ["standing"], ...items }), row("b", "planned")];
    const selfEnds = { "prd-a": { items: [], by: [], waited: [] } };
    const facts = { ...dead, rows, selfEnds, sessions: [session("prd-a", ended)] };
    const line = "its wait w-1 (commit:oven) holds it";
    const held = go({ ...facts, waitHolds: { a: { line } } });
    expect(held.action).not.toBe("reopen");
    expect(whyOf(held, "a")).toContain(line);
    // Not a standing one, and no mark: it had something in hand, or unread.
    expect(go({ ...facts, rows: dead.rows, waitHolds: { a: { line } } })).toMatchObject({
      action: "reopen",
      why: `prd-a died (reopen 1 of ${MAX_REOPENS})`,
    });
    // A crash with the same wait is a death as before: the work under way was its own.
    const crashed = go({
      ...dead,
      sessions: [session("prd-a", { live: false })],
      waitHolds: { a: { line } },
    });
    expect(crashed).toMatchObject({ action: "reopen", why: `prd-a died (reopen 1 of ${MAX_REOPENS})` });
    const over = go({ ...facts, waitHolds: { a: { line: "the hold of its wait w-1 ran out", over: true } } });
    expect(over).toMatchObject({ action: "reopen", topic: "a" });
    expect(over.why).toContain("ran out");
  });

  // RISA-5163: at a cap of 3 with 4 at work (one opened by hand), a dead session was reopened: 5 of 3.
  it("doesn't reopen a dead session while the lanes at work without it fill the cap; it comes back when one frees", () => {
    const others = ["b", "c", "d"];
    const facts = (live, caps = { prds: 3 }) => ({
      rows: ["a", ...others].map((t) => row(t, "running")),
      worktrees: ["a", ...others].map(prdWt),
      sessions: [
        session("prd-a", { live: false }),
        ...others.map((t) => session(`prd-${t}`, { live: live.includes(t) })),
      ],
      reopens: { "prd-b": MAX_REOPENS, "prd-c": MAX_REOPENS, "prd-d": MAX_REOPENS },
      asks: others.map((t, i) => question(`a${i}`, t, { session: DISPATCH_SESSION })),
      caps,
    });
    const full = go(facts(others));
    expect(full.action).toBe("none");
    expect(whyOf(full, "a")).toBe(
      "its orchestrator died; waits for a lane (3 of 3 at work without it): reopened when one frees",
    );
    expect(full.reasons.find((r) => r.topic === "a").down).toBeUndefined();
    // One of the others gone too (dead, its own reopen waiting on an ask): a lane is free, and it comes back.
    expect(go(facts(["b", "c"]))).toMatchObject({ action: "reopen", topic: "a" });
    // Its own lane kept, under a higher cap.
    expect(go(facts(others, { prds: 4 }))).toMatchObject({ action: "reopen", topic: "a" });
    // A lane kept for a session that is coming back is taken: the lander's wave, a usage limit, a rotation.
    for (const kept of [
      { lander: "running" },
      { lander: "open" },
      { resuming: true },
      { stalled: true },
      { rotating: true },
    ]) {
      const f = facts(["b", "c"]);
      f.sessions[3] = session("prd-d", { live: false, ...kept });
      const p = go(f);
      // d's closer may come back (`open`): a never does while d's lane is kept.
      expect(p.topic === "a" ? p.action : "none", JSON.stringify(kept)).toBe("none");
      expect(whyOf(p, "a"), JSON.stringify(kept)).toContain("waits for a lane");
    }
    // An urgent hotfix is a lane at work too.
    const hotfixed = facts(["b", "c"]);
    hotfixed.worktrees.push({ name: "hotfix-urgent-7", branch: "hotfix/urgent-7" });
    expect(go(hotfixed).action).toBe("none");
  });

  it("leaves a session the resume claimed to it: never reopened, never counted, nothing asked", () => {
    const p = go({
      ...dead,
      sessions: [session("prd-a", { live: false, resuming: true })],
      reopens: { "prd-a": MAX_REOPENS },
    });
    expect(p.action).toBe("start");
    expect(whyOf(p, "a")).toBe(
      "its orchestrator stopped on a usage limit: the resume brings it back (not counted)",
    );
    expect(formatPick({ action: "resume", session: "prd-a", why: "x", reasons: [] })).toEqual([
      "resume prd-a: x",
    ]);
  });

  it("reopens a managed planner too", () => {
    const p = go({
      rows: [row("a", "to-write", { waiting: 2 })],
      worktrees: [planWt("a")],
      sessions: [session("plan-a", { live: false })],
    });
    expect(p).toMatchObject({ action: "reopen", topic: "a", session: "plan-a", worktree: "plan-a" });
  });

  it("the third death is an ask, and the topic is skipped while that ask is open", () => {
    const facts = {
      ...dead,
      sessions: [session("prd-a", { live: false })],
      reopens: { "prd-a": MAX_REOPENS },
    };
    const p = go(facts);
    expect(p).toMatchObject({ action: "ask", topic: "a", session: "prd-a", options: REOPEN_OPTIONS });
    expect(p.text).toContain("Reopen it once more, or hold a?");

    const asked = go({ ...facts, asks: [question("a7", "a", { session: DISPATCH_SESSION })] });
    expect(asked.action).toBe("start");
    expect(asked.topic).toBe("b");
    expect(whyOf(asked, "a")).toBe("its orchestrator died after 2 reopens; waits on ask a7");
  });

  it("an answered reopen ask no longer holds it back: the count decides", () => {
    const p = go({
      ...dead,
      sessions: [session("prd-a", { live: false })],
      reopens: { "prd-a": MAX_REOPENS },
      asks: [question("a7", "a", { session: DISPATCH_SESSION, answeredAt: "2026-11-21T11:00:00Z" })],
    });
    expect(p.action).toBe("ask");
  });

  it("never reopens or asks about a held topic's dead session", () => {
    const held = { ...dead, rows: [row("a", "running", { flags: ["hold"] }), row("b", "planned")] };
    for (const reopens of [{}, { "prd-a": MAX_REOPENS }]) {
      const p = go({ ...held, sessions: [session("prd-a", { live: false })], reopens });
      expect(p.action).toBe("start");
      expect(whyOf(p, "a")).toBe("on hold; its orchestrator isn't live (not reopened)");
    }
  });

  // RISA-2571: the hold was read after the lander branches, so a held topic's closer still reopened.
  it("never reopens a held topic's closer once its lander wave is done; unheld, the closer comes back", () => {
    const closer = { worktrees: [prdWt("a")], sessions: [session("prd-a", { live: false, lander: "open" })] };
    const held = go({ ...closer, rows: [row("a", "running", { flags: ["hold"] }), row("b", "planned")] });
    expect(held.action).toBe("start");
    expect(whyOf(held, "a")).toBe("on hold; its orchestrator isn't live (not reopened)");
    expect(go({ ...closer, rows: [row("a", "running"), row("b", "planned")] })).toMatchObject({
      action: "reopen",
      topic: "a",
      counted: false,
    });
  });

  // RISA-2902: an orchestrator that signed off with `risa bye` was reopened as a death.
  it("never reopens or counts an orchestrator that signed off with risa bye; without the mark it reopens", () => {
    const signedOff = go({
      ...dead,
      sessions: [session("prd-a", { live: false, bye: "2026-01-01T00:59:00Z" })],
    });
    expect(signedOff).toMatchObject({ action: "start", topic: "b" });
    expect(whyOf(signedOff, "a")).toMatch(/signed off \(risa bye\): not reopened/);
    // Not counted: past the reopen limit it is still neither reopened nor asked about.
    const past = go({
      ...dead,
      sessions: [session("prd-a", { live: false, bye: "2026-01-01T00:59:00Z" })],
      reopens: { "prd-a": MAX_REOPENS },
    });
    expect(past.action).toBe("start");
    expect(go({ ...dead, sessions: [session("prd-a", { live: false })] })).toMatchObject({
      action: "reopen",
      why: `prd-a died (reopen 1 of ${MAX_REOPENS})`,
    });
  });

  // RISA-1193: a died fixes lane with nothing to do only held its slot once reopened.
  it("doesn't reopen a died standing orchestrator with nothing waiting; one with work, or a slice, is", () => {
    const std = (extra = {}) => row("fx", "running", { flags: ["standing"], waiting: 0, ...extra });
    const died = (rows, worktrees = [prdWt("fx")]) =>
      go({ rows, worktrees, sessions: [session("prd-fx", { live: false })] });
    const idle = died([std(), row("b", "planned")]);
    expect(idle).toMatchObject({ action: "start", topic: "b" });
    expect(whyOf(idle, "fx")).toBe(
      "its orchestrator died with nothing waiting: not reopened (pnpm prd rm fx frees its lane)",
    );
    expect(died([std({ waiting: 1 })]).action).toBe("reopen");
    // A fix topic's builder that died with its fixes marked done, not yet landed (RISA-4689).
    const builder = [std({ flags: ["standing", "builder"], open: 0 })];
    const gone = (extra = {}) =>
      go({
        rows: builder,
        worktrees: [prdWt("fx")],
        sessions: [session("prd-fx", { live: false, ...extra })],
        unlanded: ["fx"],
      }).action;
    expect(gone()).toBe("reopen");
    expect(gone({ selfEnded: "2026-01-01T00:00:00Z" })).toBe("reopen");
    expect(died(builder).action).toBe("none");
    // Claimed items (in progress, not waiting) still need it.
    expect(died([std({ open: 2 })]).action).toBe("reopen");
    expect(died([std()], [prdWt("fx"), { name: "fx-3", branch: "slice/fx/3" }]).action).toBe("reopen");
  });

  // RISA-3188: an orchestrator that found nothing sliceable and ran `end` was reopened twice, then asked about.
  it("doesn't reopen or count a self-ended standing orchestrator until new sliceable work appears; a crash still reopens", () => {
    const fx = (ids) => row("fx", "running", { flags: ["standing"], waiting: ids.length, waitingIds: ids });
    const hotRow = row("h", "running", { hot: ["loops/x"] });
    const at = (ids, waited, extra = {}, end = "2026-01-01T00:59:00Z") => ({
      rows: [fx(ids), hotRow],
      worktrees: [prdWt("fx"), prdWt("h")],
      sessions: [session("prd-fx", { live: false, selfEnded: end }), session("prd-h")],
      reopens: { "prd-fx": MAX_REOPENS },
      waited,
      // The wave minimum is RISA-2759's test: here every count passes it, items on a wait too.
      caps: { fixesMin: 0 },
      ...extra,
    });
    const waits = { "X-1": "wait j1 (ci)", "X-2": "wait j2 (ci)" };
    const ended = at(["X-1", "X-2"], waits);
    const selfEnds = selfEndMemory({}, ended);
    expect(selfEnds).toEqual({
      "prd-fx": { at: "2026-01-01T00:59:00Z", items: ["X-1", "X-2"], by: ["h"], waited: ["X-1", "X-2"] },
    });
    // The same end keeps its snapshot; a later one (reopened, ended again unseen) takes its own.
    expect(selfEndMemory(selfEnds, at(["X-1", "X-2", "X-3"], waits))).toEqual(selfEnds);
    const again = at(["X-1", "X-2", "X-3"], { ...waits, "X-3": "wait j3 (ci)" }, {}, "2026-01-01T02:05:00Z");
    const later = selfEndMemory(selfEnds, again);
    expect(later["prd-fx"]).toMatchObject({ at: "2026-01-01T02:05:00Z", items: ["X-1", "X-2", "X-3"] });
    expect(go({ ...again, reopens: { "prd-fx": 1 }, selfEnds: later }).action).toBe("none");
    // Past MAX_REOPENS too: neither reopened nor asked about.
    const p = go({ ...ended, selfEnds });
    expect(p.action).toBe("none");
    expect(whyOf(p, "fx")).toMatch(/ended itself with nothing sliceable: not reopened or counted/);
    // Sliceable again: a wait clears, a new item, or the hot-file holder ends: the usual reopen (its count's).
    const fresh = { reopens: {}, selfEnds };
    expect(go(at(["X-1", "X-2"], { "X-1": waits["X-1"] }, fresh)).action).toBe("reopen");
    expect(go(at(["X-1", "X-2", "X-3"], waits, fresh)).action).toBe("reopen");
    const hEnded = at(["X-1", "X-2"], waits, fresh);
    expect(go({ ...hEnded, rows: [fx(["X-1", "X-2"])], worktrees: [prdWt("fx")] }).action).toBe("reopen");
    // A crash (no mark) with the same work is a death, counted.
    const crash = go({ ...at(["X-1", "X-2"], waits, fresh), sessions: [session("prd-fx", { live: false })] });
    expect(crash).toMatchObject({ action: "reopen", why: "prd-fx died (reopen 1 of 2)" });
    // The snapshot goes once the mark does (its next start).
    expect(selfEndMemory(selfEnds, { ...ended, sessions: [session("prd-fx")] })).toEqual({});
  });

  // RISA-3324: the snapshot was the next gather's rows, so an item filed between the end and it counted as seen.
  it("snapshots a self-ended orchestrator's topic from its end's recorded ids, not the next gather's", () => {
    const rows = [row("fx", "running", { flags: ["standing"], waiting: 2, waitingIds: ["X-1", "X-2"] })];
    const ended = (mark) => ({
      rows,
      worktrees: [prdWt("fx")],
      sessions: [session("prd-fx", { live: false, selfEnded: "2026-01-01T00:59:00Z", ...mark })],
      reopens: {},
      caps: { fixesMin: 1 },
    });
    const pick = (mark) => {
      const facts = ended(mark);
      return go({ ...facts, selfEnds: selfEndMemory({}, facts) }).action;
    };
    // X-2 filed after the end, before this gather: new to it, so the topic reopens.
    expect(pick({ selfEndItems: ["X-1"] })).toBe("reopen");
    // Both there at its end: nothing new.
    expect(pick({ selfEndItems: ["X-1", "X-2"] })).toBe("none");
    // A mark with no recorded ids (an older release's): the gather's rows, as before.
    expect(pick({})).toBe("none");
  });

  // RISA-2759: fixes-test ended itself on one item below the wave minimum; an unblocked item lifted
  // its self-end hold and rule 2 reopened it twice within the hour, the minimum unread.
  it("never reopens a self-ended standing orchestrator below the wave minimum with no go; three waiting or a go do, and a lone urgent item still gets its hotfix", () => {
    const tick = (ids, recorded, extra = {}, topic = "fx") => {
      const facts = {
        rows: [row(topic, "running", { flags: ["standing"], waiting: ids.length, waitingIds: ids })],
        worktrees: [prdWt(topic)],
        sessions: [
          session(`prd-${topic}`, { live: false, selfEnded: "2026-01-01T00:59:00Z", selfEndItems: recorded }),
        ],
        reopens: {},
        ...extra,
      };
      return { ...facts, selfEnds: selfEndMemory(extra.selfEnds ?? {}, facts) };
    };
    // The item it left triaged on purpose, recorded at its end: down on two ticks in a row.
    const first = tick(["X-1"], ["X-1"]);
    expect(go(first).action).toBe("none");
    expect(go(tick(["X-1"], ["X-1"], { selfEnds: first.selfEnds })).action).toBe("none");
    // A new item since its end is still under the minimum: down (the reported reopen).
    const two = go(tick(["X-1", "X-2"], ["X-1"]));
    expect(two.action).toBe("none");
    expect(whyOf(two, "fx")).toMatch(/under the wave minimum of 3/);
    // Three waiting, or a go on the one recorded item: reopened.
    expect(go(tick(["X-1", "X-2", "X-3"], ["X-1"])).action).toBe("reopen");
    const goFx = { fx: { by: "user", why: "one wave", at: "2026-01-01T01:00:00Z" } };
    expect(go(tick(["X-1"], ["X-1"], { waveGo: goFx })).action).toBe("reopen");
    // The urgent topic has no minimum: a self-ended urgent orchestrator with a new item reopens.
    expect(go(tick(["U-1", "U-2"], ["U-1"], {}, URGENT_TOPIC)).action).toBe("reopen");
    // A lone urgent item with no orchestrator still gets its hotfix.
    const lone = go({
      rows: [row(URGENT_TOPIC, "planned", { flags: ["standing"], waiting: 1, waitingIds: ["RISA-5"] })],
      urgentItems: [{ id: "RISA-5", status: "triaged" }],
    });
    expect(lone).toMatchObject({ action: "hotfix", item: "RISA-5" });
  });

  it("reads a session whose liveness is unknown (ps failed) as no death: nothing reopened", () => {
    const p = go({ ...dead, sessions: [session("prd-a", { live: false, unknown: true })] });
    expect(p).toMatchObject({ action: "start", topic: "b" });
    expect(whyOf(p, "a")).toBe("its orchestrator's liveness unknown (ps failed): not reopened");
    expect(formatPick(p).join("\n")).not.toMatch(/died/);
  });

  it("a record marked rotating in the last five minutes isn't reopened; an older one is", () => {
    const rot = (ago) => [session("prd-a", { live: false, rotating: true, rotatingAt: NOW - ago })];
    const fresh = go({ ...dead, sessions: rot(ROTATING_GRACE_MS - 1000) });
    expect(fresh.action).toBe("start");
    expect(whyOf(fresh, "a")).toBe("its orchestrator is being rotated");
    expect(go({ ...dead, sessions: rot(ROTATING_GRACE_MS + 1000) }).action).toBe("reopen");
    // ISO times work too, and no time at all counts as just now.
    expect(
      go({
        ...dead,
        sessions: [
          session("prd-a", { live: false, rotating: true, rotatingAt: new Date(NOW - 60_000).toISOString() }),
        ],
      }).action,
    ).toBe("start");
    expect(go({ ...dead, sessions: [session("prd-a", { live: false, rotating: true })] }).action).toBe(
      "start",
    );
  });

  it("an unmanaged worktree is only reported, and still takes a slot and its hot files", () => {
    const rows = [
      row("a", "running", { hot: ["loops/"] }),
      row("b", "planned", { hot: ["loops/prompt.sh"] }),
      row("c", "planned"),
    ];
    const dead = go({
      rows,
      worktrees: [prdWt("a")],
      sessions: [session("prd-a", { live: false, managed: false })],
    });
    expect(dead.action).toBe("start");
    expect(dead.topic).toBe("c");
    expect(whyOf(dead, "a")).toBe("opened by hand, its orchestrator isn't live (left alone)");
    expect(whyOf(dead, "b")).toBe("shares loops/prompt.sh with a");

    // No record at all is a hand-opened worktree too, and a live one is "running, opened by hand".
    expect(whyOf(go({ rows, worktrees: [prdWt("a")] }), "a")).toBe(
      "opened by hand, its orchestrator isn't live (left alone)",
    );
    expect(
      whyOf(go({ rows, worktrees: [prdWt("a")], sessions: [session("prd-a", { managed: false })] }), "a"),
    ).toBe("running, opened by hand");

    const full = go({
      rows: [row("a", "running"), row("x", "running"), row("y", "running"), row("c", "planned")],
      worktrees: [prdWt("a"), prdWt("x"), prdWt("y")],
      sessions: [session("prd-x"), session("prd-y")],
      caps: { prds: 3 },
    });
    expect(full.action).toBe("none");
    expect(whyOf(full, "c")).toBe("no free slot (3 of 3 running)");
  });

  it("a finished topic's leftover worktree isn't reopened", () => {
    expect(
      go({ rows: [row("a", "done")], worktrees: [prdWt("a")], sessions: [session("prd-a", { live: false })] })
        .action,
    ).toBe("none");
    // Nor is the planner reopened; its topic waits for the worktree to go (rule 4).
    const p = go({
      rows: [row("a", "planned")],
      worktrees: [planWt("a")],
      sessions: [session("plan-a", { live: false })],
    });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toBe("its plan worktree plan-a is still there (rm or tidy removes it)");
  });
  it("a landed planner's leftover worktree neither counts as a planner nor hides its topic's reason", () => {
    const p = go({
      rows: [row("a", "planned", { after: ["z"] }), row("b", "to-write", { waiting: 1 })],
      worktrees: [planWt("a")],
      sessions: [session("plan-a")],
    });
    expect(p).toMatchObject({ action: "plan", topic: "b" });
    expect(whyOf(p, "a")).toBe("waits for z");
  });
});

describe("rule 3: busy", () => {
  it("stops starts, with the reason, and never a plan, whatever start waits before it (RISA-5621)", () => {
    const rows = [row("a", "planned"), row("b", "to-write", { waiting: 2 })];
    const p = go({ busy: true, rows });
    expect(p).toMatchObject({ action: "plan", topic: "b" });
    expect(whyOf(p, "a")).toBe("the machine is busy");
    expect(go({ rows })).toMatchObject({ action: "start", topic: "a" });
    expect(go({ busy: true, rows: [rows[0]] })).toMatchObject({ action: "none", why: "the machine is busy" });
  });

  it("asks of a planner that keeps failing, never of the start that waits", () => {
    const rows = [row("a", "planned"), row("b", "to-write", { waiting: 2 })];
    const stuck = { busy: true, rows, reopens: { "prd-a": 3 }, planRestarts: { b: 3 } };
    expect(go({ ...stuck, codexFailed: { "prd-a": "no" } })).toMatchObject({ action: "plan", topic: "b" });
    expect(go({ ...stuck, codexFailed: { "plan-b": "no" } })).toMatchObject({
      action: "ask",
      session: "plan-b",
    });
  });

  it("doesn't stop a reopen", () => {
    const p = go({
      busy: true,
      rows: [row("a", "running")],
      worktrees: [prdWt("a")],
      sessions: [session("prd-a", { live: false })],
    });
    expect(p.action).toBe("reopen");
  });
});

describe("rule 4: starts", () => {
  it("starts a planned topic when nothing stops it", () => {
    const p = go({ rows: [row("a", "planned")] });
    expect(p).toMatchObject({ action: "start", topic: "a", why: "planned, and nothing stops it" });
  });

  it("the cap", () => {
    const p = go({
      rows: [row("x", "running"), row("y", "running"), row("a", "planned")],
      ...runningFacts(["x", "y"]),
      caps: { prds: 2 },
    });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toBe("no free slot (2 of 2 running)");
    expect(go({ rows: [row("x", "running"), row("a", "planned")], ...runningFacts(["x"]) }).topic).toBe("a");
  });

  it("the default cap is four", () => {
    const names = ["w", "x", "y"];
    const rows = [...names.map((n) => row(n, "running")), row("a", "planned")];
    expect(DEFAULT_CAPS.prds).toBe(4);
    expect(go({ rows, ...runningFacts(names) }).topic).toBe("a");
    const full = go({
      rows: [row("z", "running"), ...rows],
      ...runningFacts([...names, "z"]),
    });
    expect(full.action).toBe("none");
    expect(whyOf(full, "a")).toBe("no free slot (4 of 4 running)");
  });

  it("an After topic not done", () => {
    const rows = [row("planner-2", "running"), row("a", "planned", { after: ["planner-2"] })];
    const p = go({ rows, ...runningFacts(["planner-2"]) });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toBe("waits for planner-2");
    expect(go({ rows: [row("planner-2", "done"), rows[1]] }).topic).toBe("a");
    // An After topic with no row isn't done.
    expect(whyOf(go({ rows: [rows[1]] }), "a")).toBe("waits for planner-2");
  });

  it("a hot-file collision with a running topic", () => {
    const rows = [
      row("check-speed", "running", { hot: ["loops/prompt.sh"] }),
      row("a", "planned", { hot: ["loops/"] }),
      row("b", "planned", { hot: ["web/"] }),
    ];
    const p = go({ rows, ...runningFacts(["check-speed"]) });
    expect(p.topic).toBe("b");
    expect(whyOf(p, "a")).toBe("shares loops/prompt.sh with check-speed");
  });

  it("a running topic with no hot files collides with nothing", () => {
    const rows = [row("x", "running"), row("a", "planned", { hot: ["loops/"] })];
    expect(go({ rows, ...runningFacts(["x"]) }).topic).toBe("a");
  });

  it("alone, both ways", () => {
    const aloneRunning = go({
      rows: [row("x", "running", { flags: ["alone"] }), row("a", "planned")],
      ...runningFacts(["x"]),
    });
    expect(aloneRunning.action).toBe("none");
    expect(whyOf(aloneRunning, "a")).toBe("x runs alone");

    const aloneWaiting = go({
      rows: [row("x", "running"), row("a", "planned", { flags: ["alone"] })],
      ...runningFacts(["x"]),
    });
    expect(aloneWaiting.action).toBe("none");
    expect(whyOf(aloneWaiting, "a")).toBe("runs alone, and x is running");
    expect(go({ rows: [row("a", "planned", { flags: ["alone"] })] }).topic).toBe("a");
  });

  it("an open question skips only its topic", () => {
    const p = go({ rows: [row("a", "planned"), row("b", "planned")], asks: [question("a3", "a")] });
    expect(p.topic).toBe("b");
    expect(whyOf(p, "a")).toBe("has an open question (a3)");
    // A report, an answered question and a dismissed one don't count.
    const asks = [
      { id: "a4", kind: "report", topic: "a" },
      question("a5", "a", { answeredAt: "2026-11-21T11:00:00Z" }),
      question("a6", "a", { doneAt: "2026-11-21T11:00:00Z" }),
    ];
    expect(go({ rows: [row("a", "planned")], asks }).topic).toBe("a");
  });

  it("a question marked blocks no doesn't hold a standing fixes topic; soon, now or no mark does (RISA-4676)", () => {
    const facts = { rows: [row("f", "planned", { flags: ["standing"], waiting: 3 })], caps: { fixesMin: 3 } };
    expect(go({ ...facts, asks: [question("a3", "f", { blocks: "no" })] })).toMatchObject({
      action: "start",
      topic: "f",
    });
    for (const mark of [{ blocks: "soon" }, { blocks: "now" }, {}]) {
      const p = go({ ...facts, asks: [question("a3", "f", mark)] });
      expect(p.action).toBe("none");
      expect(whyOf(p, "f")).toBe("has an open question (a3)");
    }
  });

  it("marked blocks no, a waited card still holds its topic and the dispatcher's reopen question is still found", () => {
    const card = question("a4", "a", { blocks: "no", card: true });
    expect(whyOf(go({ rows: [row("a", "planned")], asks: [card] }), "a")).toBe("has an open question (a4)");
    const p = go({
      rows: [row("a", "running")],
      worktrees: [prdWt("a")],
      sessions: [session("prd-a", { live: false })],
      reopens: { "prd-a": MAX_REOPENS },
      asks: [question("a7", "a", { blocks: "no", session: DISPATCH_SESSION })],
    });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toContain("waits on ask a7");
  });

  it("a defaulted question no longer skips its topic; one still awaiting an answer does", () => {
    const defaulted = question("a5", "a", {
      defaults: true,
      defaulted: true,
      answer: "yes",
      answeredAt: "2026-11-21T11:30:00Z",
    });
    expect(go({ rows: [row("a", "planned")], asks: [defaulted] })).toMatchObject({
      action: "start",
      topic: "a",
    });
    // Due but not settled yet: it still awaits an answer (the tick settles it first).
    const due = question("a6", "a", { defaults: true, defaultAt: "2026-11-21T11:00:00Z" });
    const p = go({ rows: [row("a", "planned")], asks: [due] });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toBe("has an open question (a6)");
  });

  it("hold and done are never picked", () => {
    const p = go({ rows: [row("a", "hold"), row("b", "done"), row("c", "planned")] });
    expect(p.topic).toBe("c");
    expect(whyOf(p, "a")).toBe("on hold");
    expect(whyOf(p, "b")).toBeUndefined();
    expect(go({ rows: [row("a", "hold"), row("b", "done")] }).action).toBe("none");
  });

  it("no hold: a topic planned a minute ago starts on the next pick once its plan worktree is gone", () => {
    // Its planner landed a minute ago and is still ending in its plan worktree.
    const facts = {
      rows: [row("a", "planned", { waiting: 3 })],
      worktrees: [planWt("a")],
      sessions: [session("plan-a", { started: new Date(NOW - 30 * 60_000).toISOString() })],
      asks: [{ id: "a9", kind: "report", topic: "a", askedAt: new Date(NOW - 60_000).toISOString() }],
    };
    expect(go(facts).action).toBe("none");
    expect(go({ ...facts, worktrees: [] })).toMatchObject({ action: "start", topic: "a" });
  });
});

describe("rule 5: fixes topics", () => {
  const fixes = (topic, waiting, extra = {}) =>
    row(topic, "planned", { flags: ["standing"], waiting, ...extra });

  it("a second fixes topic starts while one runs when a slot is free and no hot file overlaps (RISA-1032)", () => {
    const p = go({
      rows: [
        row("fixes-ui", "running", { flags: ["standing"], hot: ["web/"] }),
        fixes("fixes-tooling", 5, { hot: ["loops/"] }),
      ],
      ...runningFacts(["fixes-ui"]),
    });
    expect(p).toMatchObject({ action: "start", topic: "fixes-tooling" });
  });

  // RISA-1623: the pick's rows are the registry's (`prd list`): an item's prd= alone makes no row.
  it("a removed topic (no row) with a triaged item, or a done (retired) standing one, is never started", () => {
    const facts = {
      plans: new Set(),
      worktrees: new Set(),
      waiting: new Map([
        ["fixes-gone", 1],
        ["fixes-old", 1],
      ]),
    };
    const listed = [
      { topic: "fixes-old", flags: ["standing", "done"], after: [], hot: [] },
      { topic: "fixes-bug", flags: ["standing"], after: [], hot: [] },
    ].map((r) => ({ ...r, state: stateOf(r, facts), waiting: facts.waiting.get(r.topic) ?? 0 }));
    const p = go({ rows: listed });
    expect(p.action).toBe("none");
    expect(listed.find((r) => r.topic === "fixes-old")?.state).toBe("done");
    expect(p.reasons.some((r) => r.topic === "fixes-gone")).toBe(false);
    expect(whyOf(p, "fixes-bug")).toBe("no waiting items");
  });

  it("a second fixes topic still waits on a shared hot file, a full lane cap, or a topic running alone", () => {
    const running = (extra = {}) => row("fixes-ui", "running", { flags: ["standing"], ...extra });
    const shared = go({
      rows: [running({ hot: ["loops/"] }), fixes("fixes-tooling", 5, { hot: ["loops/land.sh"] })],
      ...runningFacts(["fixes-ui"]),
    });
    expect(shared.action).toBe("none");
    expect(whyOf(shared, "fixes-tooling")).toBe("shares loops/land.sh with fixes-ui");

    const full = go({
      rows: [running(), fixes("fixes-tooling", 5)],
      ...runningFacts(["fixes-ui"]),
      caps: { prds: 1 },
    });
    expect(full.action).toBe("none");
    expect(whyOf(full, "fixes-tooling")).toBe("no free slot (1 of 1 running)");

    const alone = go({
      rows: [running({ flags: ["standing", "alone"] }), fixes("fixes-tooling", 5)],
      ...runningFacts(["fixes-ui"]),
    });
    expect(alone.action).toBe("none");
    expect(whyOf(alone, "fixes-tooling")).toBe("fixes-ui runs alone");
  });

  it("the fixes topics hold at most the lane cap - 1 lanes; at a cap of 1, the one lane", () => {
    expect([1, 2, 3, 4].map(fixesShare)).toEqual([1, 1, 2, 3]);
    const run = (t) => row(t, "running", { flags: ["standing"] });
    const p = go({
      rows: [run("fixes-a"), run("fixes-b"), fixes("fixes-c", 5), row("a", "planned")],
      ...runningFacts(["fixes-a", "fixes-b"]),
      caps: { prds: 3 },
    });
    expect(p).toMatchObject({ action: "start", topic: "a" });
    expect(whyOf(p, "fixes-c")).toBe("fixes topics hold 2 of the 2 lanes they may (lane cap 3 - 1)");
    // Nothing else waiting: the free lane still stays for other work.
    const none = go({
      rows: [run("fixes-a"), run("fixes-b"), fixes("fixes-c", 5)],
      ...runningFacts(["fixes-a", "fixes-b"]),
      caps: { prds: 3 },
    });
    expect(none.action).toBe("none");
    // Under the share, a fixes topic starts as before.
    expect(
      go({ rows: [run("fixes-a"), fixes("fixes-c", 5)], ...runningFacts(["fixes-a"]), caps: { prds: 3 } }),
    ).toMatchObject({ action: "start", topic: "fixes-c" });
    // A cap of 1: a fixes topic may take the one lane.
    expect(go({ rows: [fixes("fixes-c", 3)], caps: { prds: 1 } }).topic).toBe("fixes-c");
    const two = go({
      rows: [run("fixes-a"), fixes("fixes-c", 5)],
      ...runningFacts(["fixes-a"]),
      caps: { prds: 2 },
    });
    expect(whyOf(two, "fixes-c")).toBe("fixes topics hold 1 of the 1 lane they may (lane cap 2 - 1)");
  });

  it("the share ends nothing: a dead fixes session past it is still reopened", () => {
    const run = (t) => row(t, "running", { flags: ["standing"], waiting: 1 });
    const p = go({
      rows: [run("fixes-a"), run("fixes-b"), run("fixes-c")],
      worktrees: ["fixes-a", "fixes-b", "fixes-c"].map(prdWt),
      sessions: [session("prd-fixes-a"), session("prd-fixes-b"), session("prd-fixes-c", { live: false })],
      caps: { prds: 3 },
    });
    expect(p).toMatchObject({ action: "reopen", topic: "fixes-c" });
  });

  it("fixes-urgent goes first: before row order, under the minimum and past the share", () => {
    expect(URGENT_TOPIC).toBe("fixes-urgent");
    const p = go({ rows: [row("a", "planned"), fixes("fixes-bug", 3), fixes("fixes-urgent", 1)] });
    expect(p).toMatchObject({
      action: "start",
      topic: "fixes-urgent",
      why: "1 waiting fixes, urgent: goes first",
    });
    expect(go({ rows: [row("a", "planned"), fixes("fixes-urgent", 1)], caps: { fixesMin: 3 } }).topic).toBe(
      "fixes-urgent",
    );
    // Before a plan too.
    expect(go({ rows: [row("w", "to-write", { waiting: 2 }), fixes("fixes-urgent", 1)] }).topic).toBe(
      "fixes-urgent",
    );
    const run = (t) => row(t, "running", { flags: ["standing"] });
    const past = go({
      rows: [run("fixes-a"), run("fixes-b"), fixes("fixes-urgent", 1)],
      ...runningFacts(["fixes-a", "fixes-b"]),
      caps: { prds: 3 },
    });
    expect(past).toMatchObject({ action: "start", topic: "fixes-urgent" });
    // No lane free: it waits for a fixes hand-over, and never ends a running topic.
    const full = go({
      rows: [run("fixes-a"), row("big", "running"), fixes("fixes-urgent", 1)],
      ...runningFacts(["fixes-a", "big"]),
      caps: { prds: 2 },
    });
    expect(full.action).toBe("none");
    expect(whyOf(full, "fixes-urgent")).toBe(
      "no free slot (2 of 2 running): the next fixes hand-over gives it a lane",
    );
    // Running, it counts in the share.
    const counted = go({
      rows: [run("fixes-urgent"), run("fixes-a"), fixes("fixes-b", 2)],
      ...runningFacts(["fixes-urgent", "fixes-a"]),
      caps: { prds: 3 },
    });
    expect(whyOf(counted, "fixes-b")).toBe("fixes topics hold 2 of the 2 lanes they may (lane cap 3 - 1)");
  });

  it("by default three waiting start: the wave minimum (RISA-1658)", () => {
    expect(DEFAULT_CAPS.fixesMin).toBe(3);
    expect(go({ rows: [fixes("fixes-ui", 3)] })).toMatchObject({ action: "start", why: "3 waiting fixes" });
    expect(go({ rows: [fixes("fixes-ui", 2)] }).action).toBe("none");
  });

  it("a waiting feature counts toward no wave minimum: no fix a slice cuts (RISA-2285)", () => {
    const ids = ["B-1", "B-2", "B-3"];
    const one = go({ rows: [fixes("fixes-ui", 3, { waitingIds: ids, featureIds: ["B-3"] })] });
    expect(one.action).toBe("none");
    expect(whyOf(one, "fixes-ui")).toContain("under the wave minimum of 3");
    expect(go({ rows: [fixes("fixes-ui", 3, { waitingIds: ids, featureIds: [] })] })).toMatchObject({
      action: "start",
      topic: "fixes-ui",
    });
  });

  it("a go starts one below the wave minimum, and its why names who and why (RISA-1658)", () => {
    const waveGo = { "fixes-ui": { by: "coordinator", why: "a stuck release", at: "2027-01-15T08:00:00Z" } };
    expect(go({ rows: [fixes("fixes-ui", 1)], waveGo })).toMatchObject({
      action: "start",
      topic: "fixes-ui",
      why: "1 waiting fixes, under the wave minimum of 3 on the coordinator's go (a stuck release)",
    });
    // Another topic's go lets nothing through; at the minimum the why says nothing of it.
    expect(go({ rows: [fixes("fixes-ui", 1)], waveGo: { "fixes-bug": waveGo["fixes-ui"] } }).action).toBe(
      "none",
    );
    expect(go({ rows: [fixes("fixes-ui", 3)], waveGo }).why).toBe("3 waiting fixes");
  });

  // RISA-2150: a go on fixes-bug-later parked it, its one item left for ddd's loops/prd.sh.
  describe("the running topics holding hot files, named below the wave minimum (RISA-2150)", () => {
    const ddd = (hot) => row("ddd", "running", { hot });
    const facts = (hot, extra = {}) => ({
      rows: [fixes("fx", 1), ddd(hot)],
      ...runningFacts(["ddd"]),
      caps: { prds: 3 },
      ...extra,
    });

    it("a row under the minimum names a running topic with hot files, and still waits", () => {
      const p = go(facts(["loops/prd.sh"]));
      expect(p.action).toBe("none");
      expect(whyOf(p, "fx")).toContain("ddd");
      expect(hotKeepers(facts(["loops/prd.sh"]), "fx")).toEqual(["ddd"]);
    });

    it("names no holder when the running topic holds none or only never-hot paths", () => {
      for (const hot of [[], [NEVER_HOT[0]]]) {
        expect(hotKeepers(facts(hot), "fx")).toEqual([]);
        expect(whyOf(go(facts(hot)), "fx")).not.toContain("ddd");
      }
    });

    it("a go starts it, and its why names the holder", () => {
      const waveGo = { fx: { by: "user", why: "a go", at: "2026-11-21T11:00:00Z" } };
      const p = go(facts(["loops/prd.sh"], { waveGo }));
      expect(p).toMatchObject({ action: "start", topic: "fx" });
      expect(p.why).toContain("ddd");
    });

    it("leaves out the topic itself and topics not running", () => {
      const f = {
        rows: [
          fixes("fx", 1, { hot: ["loops/a.ts"] }),
          row("idle", "planned", { hot: ["loops/b.ts"] }),
          ddd(["loops/prd.sh"]),
        ],
        ...runningFacts(["fx", "ddd"]),
      };
      expect(hotKeepers(f, "fx")).toEqual(["ddd"]);
      expect(hotKeepers(f, "ddd")).toEqual(["fx"]);
    });
  });

  it("fewer than a set minimum waiting never starts, even when nothing else may (RISA-1193)", () => {
    const caps = { fixesMin: 3 };
    const rows = [fixes("fixes-ui", 2), row("a", "planned")];
    const p = go({ rows, caps });
    expect(p.topic).toBe("a");
    expect(whyOf(p, "fixes-ui")).toBe(
      "2 waiting, under the wave minimum of 3 (a go: pnpm prd dispatch --wave-go fixes-ui)",
    );

    const none = go({ rows: [fixes("fixes-ui", 2), row("a", "planned", { after: ["z"] })], caps });
    expect(none.action).toBe("none");
    expect(whyOf(none, "fixes-ui")).toBe(
      "2 waiting, under the wave minimum of 3 (a go: pnpm prd dispatch --wave-go fixes-ui)",
    );

    const one = go({ rows: [fixes("fixes-ui", 1)], caps: { fixesMin: 2 } });
    expect(one.action).toBe("none");
    expect(whyOf(one, "fixes-ui")).toBe(
      "1 waiting, under the wave minimum of 2 (a go: pnpm prd dispatch --wave-go fixes-ui)",
    );
    expect(go({ rows: [fixes("fixes-ui", 2)], caps: { fixesMin: 2 } }).topic).toBe("fixes-ui");
  });

  it("enough waiting starts in row order", () => {
    expect(go({ rows: [fixes("fixes-ui", 3), row("a", "planned")] }).topic).toBe("fixes-ui");
    expect(go({ rows: [row("a", "planned"), fixes("fixes-ui", 3)] }).topic).toBe("a");
  });

  it("the minimum is a setting", () => {
    expect(go({ rows: [fixes("fixes-ui", 1), row("a", "planned")], caps: { fixesMin: 1 } }).topic).toBe(
      "fixes-ui",
    );
  });

  it("idle never starts", () => {
    const p = go({ rows: [row("fixes-ui", "idle", { flags: ["standing"] })] });
    expect(p.action).toBe("none");
    expect(whyOf(p, "fixes-ui")).toBe("no waiting items");
  });

  it("a fixes topic sharing a hot file with a running topic waits", () => {
    const p = go({
      rows: [row("a", "running", { hot: ["loops/"] }), fixes("fixes-tooling", 4, { hot: ["loops/land.sh"] })],
      ...runningFacts(["a"]),
    });
    expect(whyOf(p, "fixes-tooling")).toBe("shares loops/land.sh with a");
  });
});

describe("rule 6: planning", () => {
  it("plans a to-write topic with waiting items", () => {
    const p = go({ rows: [row("a", "to-write", { waiting: 2 })] });
    expect(p).toMatchObject({ action: "plan", topic: "a", why: "2 waiting, no plan yet" });
  });

  it("a to-write topic with no waiting items isn't planned", () => {
    const p = go({ rows: [row("a", "to-write")] });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toBe("nothing waiting to plan");
  });

  it("an After topic not done, or an open question, stops a plan", () => {
    expect(
      whyOf(
        go({
          rows: [row("b", "planned", { after: ["z"] }), row("a", "to-write", { waiting: 1, after: ["b"] })],
        }),
        "a",
      ),
    ).toBe("waits for b");
    expect(
      whyOf(go({ rows: [row("a", "to-write", { waiting: 1 })], asks: [question("a2", "a")] }), "a"),
    ).toBe("has an open question (a2)");
  });

  it("one planner at a time; a second only when the first's topic has an open question", () => {
    const rows = [row("p", "to-write", { waiting: 1 }), row("a", "to-write", { waiting: 2 })];
    const facts = { rows, worktrees: [planWt("p")], sessions: [session("plan-p")] };
    const p = go(facts);
    expect(p.action).toBe("none");
    expect(whyOf(p, "p")).toBe("being planned");
    expect(whyOf(p, "a")).toBe("a planner is running (plan-p)");

    const waiting = go({ ...facts, asks: [question("a1", "p", { session: "plan-p" })] });
    expect(waiting).toMatchObject({ action: "plan", topic: "a" });

    // Never a third, even when both wait on questions.
    const third = go({
      rows: [...rows, row("c", "to-write", { waiting: 1 })],
      worktrees: [planWt("p"), planWt("a")],
      sessions: [session("plan-p"), session("plan-a")],
      asks: [question("a1", "p"), question("a2", "a")],
    });
    expect(third.action).toBe("none");
    expect(whyOf(third, "c")).toBe("a planner is running (plan-p, plan-a)");
  });

  describe("planners waiting on the user (RISA-4634)", () => {
    const ago = (min) => new Date(NOW - min * 60_000).toISOString();
    const asked = (id, topic, min, extra = {}) =>
      question(id, topic, { session: `plan-${topic}`, defaults: false, askedAt: ago(min), ...extra });
    const facts = (asks, extra = {}) => ({
      rows: ["p", "a", "c"].map((t) => row(t, "to-write", { waiting: 1 })),
      worktrees: [planWt("p"), planWt("a")],
      sessions: [session("plan-p"), session("plan-a")],
      asks,
      ...extra,
    });

    it("two on --waits questions open 15 minutes hold no slot: the next topic is planned", () => {
      expect(go(facts([asked("a1", "p", 15), asked("a2", "a", 600)]))).toMatchObject({
        action: "plan",
        topic: "c",
      });
    });

    it("newer questions, or ones that default, hold it, and the reason names only their planners", () => {
      const newer = go(facts([asked("a1", "p", 14), asked("a2", "a", 14)]));
      expect(whyOf(newer, "c")).toBe("a planner is running (plan-p, plan-a)");
      const defaulting = go(
        facts([asked("a1", "p", 20, { defaults: true }), asked("a2", "a", 20, { defaults: true })]),
      );
      expect(whyOf(defaulting, "c")).toBe("a planner is running (plan-p, plan-a)");
      // One long waiting, one active: only the active one holds the slot.
      expect(whyOf(go(facts([asked("a1", "p", 600)])), "c")).toBe("a planner is running (plan-a)");
    });

    it("the lookahead still counts them", () => {
      const p = go(facts([asked("a1", "p", 600), asked("a2", "a", 600)], { caps: { prds: 1 } }));
      expect(p.action).toBe("none");
      expect(whyOf(p, "c")).toContain("the lookahead is full: 0 planned waiting and 2 being planned");
    });

    it("answered, they are active again: no other starts while they fill the cap", () => {
      const p = go(
        facts([asked("a1", "p", 600, { answeredAt: ago(1) }), asked("a2", "a", 600, { answeredAt: ago(1) })]),
      );
      expect(p.action).toBe("none");
      expect(whyOf(p, "c")).toBe("a planner is running (plan-p, plan-a)");
    });
  });

  it("the planner cap is a setting", () => {
    const rows = [row("p", "to-write", { waiting: 1 }), row("a", "to-write", { waiting: 2 })];
    expect(
      go({ rows, worktrees: [planWt("p")], sessions: [session("plan-p")], caps: { planners: 2 } }).topic,
    ).toBe("a");
  });
});

describe("rule 6: the lookahead (lane cap + 1)", () => {
  // Two lanes full, so no planned topic may start: only the plan is in question.
  const full = (planned, extra = {}) => ({
    rows: [
      row("x", "running"),
      row("y", "running"),
      ...planned.map((t) => row(t, "planned")),
      row("w", "to-write", { waiting: 2 }),
    ],
    ...runningFacts(["x", "y"]),
    caps: { prds: 2 },
    ...extra,
  });

  it("cap 2 with 3 planned topics waiting plans nothing, and says why", () => {
    const p = go(full(["a", "b", "c"]));
    expect(p.action).toBe("none");
    expect(whyOf(p, "w")).toBe(
      "the lookahead is full: 3 planned waiting, lane cap 2 + 1 (plan it by hand: pnpm prd plan)",
    );
  });

  it("cap 2 with 2 planned topics waiting plans one", () => {
    expect(go(full(["a", "b"]))).toMatchObject({ action: "plan", topic: "w" });
  });

  it("a running planner counts toward the lookahead", () => {
    const facts = full(["a", "b"], {
      worktrees: [prdWt("x"), prdWt("y"), planWt("p")],
      sessions: [session("prd-x"), session("prd-y"), session("plan-p")],
      asks: [question("q1", "p", { session: "plan-p" })],
    });
    facts.rows.push(row("p", "to-write", { waiting: 1 }));
    const p = go(facts);
    expect(p.action).toBe("none");
    expect(whyOf(p, "w")).toBe(
      "the lookahead is full: 2 planned waiting and 1 being planned, lane cap 2 + 1 (plan it by hand: pnpm prd plan)",
    );
  });

  it("planned topics parked on a running topic's hot files don't fill it; runnable ones do (RISA-2735)", () => {
    // Cap 2 with x running: one lane free, the lookahead 3.
    const facts = (hots) => ({
      rows: [
        row("x", "running", { hot: ["loops/"] }),
        ...hots.map((hot, i) => row(`p${i}`, "planned", { hot: [hot] })),
        row("w", "to-write", { waiting: 2 }),
      ],
      ...runningFacts(["x"]),
      caps: { prds: 2 },
    });
    const parked = go(facts(["loops/a/", "loops/b/", "loops/c/"]));
    expect(parked).toMatchObject({ action: "plan", topic: "w" });
    expect(parked.why).toBe(
      "2 waiting, no plan yet (the lookahead leaves out 3 planned on a running topic's hot files)",
    );
    const runnable = go(facts(["web/", "docs/", "ci/", "loops/a/"]));
    expect(runnable).toMatchObject({ action: "start", topic: "p0" });
    expect(whyOf(runnable, "w")).toBe(
      "the lookahead is full: 3 planned waiting (1 more left out: on a running topic's hot files), lane cap 2 + 1 (plan it by hand: pnpm prd plan)",
    );
  });

  it("standing and held topics don't fill it", () => {
    const facts = full(["a", "b"]);
    facts.rows.push(
      row("fixes-ui", "planned", { flags: ["standing"], waiting: 5, hot: ["x"] }),
      row("h", "hold", { flags: ["hold"] }),
    );
    expect(go(facts)).toMatchObject({ action: "plan", topic: "w" });
  });

  it("a held topic is never planned, even with items waiting and room ahead (already so: its state is hold)", () => {
    const p = go({ rows: [row("h", "hold", { flags: ["hold"], waiting: 4 })] });
    expect(p.action).toBe("none");
    expect(whyOf(p, "h")).toBe("on hold");
  });
});

describe("rule 7: ordering", () => {
  it("a start beats a plan, even when the plan's row comes first", () => {
    const p = go({ rows: [row("a", "to-write", { waiting: 4 }), row("b", "planned")] });
    expect(p).toMatchObject({ action: "start", topic: "b" });
    expect(whyOf(p, "a")).toBe("waits a tick: b starts first");
  });

  it("row order within starts and within plans", () => {
    const starts = go({ rows: [row("a", "planned"), row("b", "planned")] });
    expect(starts.topic).toBe("a");
    expect(whyOf(starts, "b")).toBe("waits a tick: a starts first");
    const plans = go({ rows: [row("a", "to-write", { waiting: 1 }), row("b", "to-write", { waiting: 9 })] });
    expect(plans.topic).toBe("a");
    expect(whyOf(plans, "b")).toBe("waits a tick: a is planned first");
  });

  it("reopens come first in row order, not worktree order", () => {
    const p = go({
      rows: [row("a", "running"), row("b", "running")],
      worktrees: [prdWt("b"), prdWt("a")],
      sessions: [session("prd-a", { live: false }), session("prd-b", { live: false })],
    });
    expect(p.session).toBe("prd-a");
    expect(whyOf(p, "b")).toBe("its orchestrator died");
  });
});

describe("nothing to do, and the reasons", () => {
  it("nothing to do", () => {
    const p = go({ rows: [row("a", "done"), row("b", "running")], ...runningFacts(["b"]) });
    expect(p).toMatchObject({ action: "none", why: "nothing to do" });
    expect(p.reasons).toEqual([{ topic: "b", why: "running" }]);
  });

  it("every passed-over topic has a reason a person can read", () => {
    const rows = [
      row("planner-2", "running"),
      row("check-speed", "running", { hot: ["loops/prompt.sh"] }),
      row("hand", "running"),
      row("a", "planned", { after: ["planner-2"] }),
      row("b", "planned", { hot: ["loops/"] }),
      row("c", "hold"),
      row("d", "to-write", { waiting: 1 }),
      row("e", "idle", { flags: ["standing"] }),
    ];
    const facts = {
      rows,
      worktrees: [prdWt("planner-2"), prdWt("check-speed"), prdWt("hand")],
      sessions: [session("prd-planner-2"), session("prd-check-speed")],
      caps: { prds: 4 },
    };
    const p = go(facts);
    expect(p).toMatchObject({ action: "plan", topic: "d" });
    expect(p.reasons).toEqual([
      { topic: "planner-2", why: "running" },
      { topic: "check-speed", why: "running" },
      { topic: "hand", why: "opened by hand, its orchestrator isn't live (left alone)" },
      { topic: "a", why: "waits for planner-2" },
      { topic: "b", why: "shares loops/prompt.sh with check-speed" },
      { topic: "c", why: "on hold" },
      { topic: "e", why: "no waiting items" },
    ]);

    const busy = go({ ...facts, busy: true });
    expect(busy).toMatchObject({ action: "plan", topic: "d" });

    expect(formatPick(p)).toEqual([
      "plan d: 1 waiting, no plan yet (the lookahead leaves out 1 planned on a running topic's hot files)",
      "  planner-2: running",
      "  check-speed: running",
      "  hand: opened by hand, its orchestrator isn't live (left alone)",
      "  a: waits for planner-2",
      "  b: shares loops/prompt.sh with check-speed",
      "  c: on hold",
      "  e: no waiting items",
    ]);
  });

  it("a worktree with no registry row is still reported", () => {
    const p = go({ rows: [], worktrees: [prdWt("ghost")] });
    expect(p.reasons).toEqual([
      { topic: "ghost", why: "opened by hand, its orchestrator isn't live (left alone) (no registry row)" },
    ]);
  });
});

describe("the keep-alive's question", () => {
  const keepAsk = (id, topic) => question(id, topic, { session: KEEP_SESSION });

  it("is never read as the topic's reopen question: the reopen ask is still filed", () => {
    const p = go({
      rows: [row("a", "running")],
      worktrees: [prdWt("a")],
      sessions: [session("prd-a", { live: false })],
      reopens: { "prd-a": MAX_REOPENS },
      asks: [keepAsk("a1", "a")],
    });
    expect(p).toMatchObject({ action: "ask", session: "prd-a", options: REOPEN_OPTIONS });
  });

  it("with a reopen question open too, the reopen one alone holds the topic", () => {
    const p = go({
      rows: [row("a", "running")],
      worktrees: [prdWt("a")],
      sessions: [session("prd-a", { live: false })],
      reopens: { "prd-a": MAX_REOPENS },
      asks: [keepAsk("a1", "a"), question("a2", "a", { session: DISPATCH_SESSION })],
    });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toContain("waits on ask a2");
  });

  it("doesn't stop a start, and a backlog session takes no slot", () => {
    const p = go({
      rows: [row("a", "planned")],
      sessions: [session("backlog"), session("backlog-notes")],
      asks: [keepAsk("a1", "a")],
      caps: { prds: 1 },
    });
    expect(p).toMatchObject({ action: "start", topic: "a" });
  });
});

// B-431: planner-3 landed with its row still planned and was started nine times.
describe("rule 8: a landed topic is never started or reopened", () => {
  const landed = { a: { sha: "8c1fa06aabbccdd" } };

  it("skips a planned topic whose last landing is in dev with no slice left, and starts the next", () => {
    const p = go({ rows: [row("a", "planned"), row("b", "planned")], landed });
    expect(p).toMatchObject({ action: "start", topic: "b" });
    expect(whyOf(p, "a")).toBe(
      "landed in dev as 8c1fa06 with no slice left: never started again (mark it done: pnpm backlog prd set a flags=done)",
    );
    expect(go({ rows: [row("a", "planned")], landed }).action).toBe("none");
  });

  // RISA-1197: med-intervals closed by a docs-only commit, its item kept in progress for a follow-on.
  it("never starts a closed topic whose item is still in progress", () => {
    const p = go({ rows: [row("a", "planned", { waiting: 0, open: 1 })], landed });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toMatch(/^landed in dev as 8c1fa06 with no slice left: never started again/);
  });

  it("never reopens its worktree's dead orchestrator, and says how to finish it", () => {
    const p = go({
      rows: [row("a", "planned")],
      worktrees: [prdWt("a")],
      sessions: [session("prd-a", { live: false })],
      landed,
    });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toBe(
      "landed in dev as 8c1fa06 with no slice left: not reopened (pnpm prd rm a marks it done)",
    );
  });

  it("leaves a live orchestrator be: it is finishing the topic", () => {
    const p = go({ rows: [row("a", "running")], ...runningFacts(["a"]), landed });
    expect(whyOf(p, "a")).toBe("running");
  });

  it("a standing topic stays: its next wave starts as before", () => {
    const p = go({
      rows: [row("fixes-a", "planned", { flags: ["standing"], waiting: 3 })],
      landed: { "fixes-a": landed.a },
    });
    expect(p).toMatchObject({ action: "start", topic: "fixes-a" });
  });

  // RISA-4538: facts.landed["constructor"] read Object's own, and the pick threw.
  it("takes no inherited property for a landed topic: an After of that name is unmet", () => {
    const p = go({ rows: [row("b", "planned", { after: ["constructor"] })], landed });
    expect(p.action).toBe("none");
    expect(whyOf(p, "b")).toContain("constructor");
  });

  it("doesn't fill the lookahead", () => {
    const p = go({
      rows: [row("a", "planned"), row("w", "to-write", { waiting: 2 })],
      caps: { prds: 0 },
      landed,
    });
    expect(p).toMatchObject({ action: "plan", topic: "w" });
  });
});

describe("a topic git gives no answer on is neither landed nor not (RISA-5617)", () => {
  const landedUnread = { topics: { a: "git rev-list gave no answer in time" } };

  it("isn't started, and what waits on it waits; the next topic starts", () => {
    const rows = [row("a", "planned"), row("b", "planned", { after: ["a"] }), row("c", "planned")];
    const p = go({ rows, landedUnread });
    expect(p).toMatchObject({ action: "start", topic: "c" });
    for (const t of ["a", "b"]) expect(whyOf(p, t)).toContain(landedUnread.topics.a);
    // Its items all landed and its row left planned: nobody is told to mark it done on that.
    const spent = go({ rows: [row("a", "planned", { waiting: 0, open: 0 })], landedUnread });
    expect(whyOf(spent, "a")).toContain(landedUnread.topics.a);
  });

  it("isn't reopened while its session is gone, nor called down; a live one goes on", () => {
    const at = (live) =>
      go({
        rows: [row("a", "running")],
        worktrees: [prdWt("a")],
        sessions: [session("prd-a", { live })],
        landedUnread,
      });
    expect(at(false).action).toBe("none");
    expect(at(false).reasons).toEqual([{ topic: "a", why: expect.stringContaining("isn't reopened") }]);
    expect(whyOf(at(true), "a")).toBe("running");
  });

  it.each([
    ["the closer of a done wave", "running", { lander: "open" }],
    ["one signed off", "running", { bye: true }],
    ["one whose row reads done", "done", {}],
    ["one held, its row done", "done", {}, ["hold"]],
  ])("comes before what else would be said of a gone session: %s", (_what, state, more, flags = []) => {
    const sessions = [session("prd-a", { live: false, ...more })];
    const p = go({ rows: [row("a", state, { flags })], worktrees: [prdWt("a")], sessions, landedUnread });
    expect(p.action).toBe("none");
    expect(p.reasons.some((r) => r.down)).toBe(false);
  });

  it("isn't planned", () => {
    const rows = [row("a", "to-write", { waiting: 1, waitingIds: ["RISA-5"] })];
    expect(go({ rows }).action).toBe("plan");
    expect(go({ rows, landedUnread }).action).toBe("none");
  });

  it("holds a lone urgent item's hotfix that waits on it, and lets another dead session come back", () => {
    const urgent = { flags: ["standing"], after: ["a"], waiting: 1, waitingIds: ["RISA-5"] };
    const rows = [row("a", "running"), row(URGENT_TOPIC, "planned", urgent)];
    expect(go({ rows, landed: { a: { sha: "1" } } }).action).toBe("hotfix");
    expect(go({ rows, landed: { a: { sha: "1" } }, landedUnread }).action).toBe("none");
    const sessions = ["prd-a", "prd-b"].map((s) => session(s, { live: false }));
    const worktrees = [prdWt("a"), prdWt("b")];
    const p = go({ rows: [row("a", "running"), row("b", "running")], sessions, worktrees, landedUnread });
    expect([p.action, p.topic]).toEqual(["reopen", "b"]);
  });

  it("holds what waits on it though its row reads done", () => {
    const rows = [row("a", "done"), row("b", "planned", { after: ["a"] })];
    expect(go({ rows }).topic).toBe("b");
    expect(go({ rows, landedUnread }).action).toBe("none");
    expect(awaited(rows[1], rows, {}, landedUnread.topics)).toEqual(["a"]);
    const held = [row("a", "running", { flags: ["hold"] }), rows[1]];
    expect(awaited(rows[1], held, {}, landedUnread.topics)).toEqual(["a"]);
  });
});

// RISA-998: a row flagged replan goes back to its planner; no topic starts beside its plan worktree.
describe("rule 6: a replan row", () => {
  const replan = (topic, extra = {}) => row(topic, "replan", { flags: ["replan"], ...extra });

  it("is planned with no worktree and no waiting items, and says it was flagged", () => {
    const p = go({ rows: [replan("a")] });
    expect(p).toMatchObject({ action: "plan", topic: "a", why: "flagged replan" });
  });

  it("takes its place in row order among to-write rows", () => {
    const rows = [row("w1", "to-write", { waiting: 2 }), replan("a"), row("w2", "to-write", { waiting: 5 })];
    const first = go({ rows });
    expect(first).toMatchObject({ action: "plan", topic: "w1" });
    expect(whyOf(first, "a")).toBe("waits a tick: w1 is planned first");
    const next = go({ rows: rows.slice(1) });
    expect(next).toMatchObject({ action: "plan", topic: "a" });
    expect(whyOf(next, "w2")).toBe("waits a tick: a is planned first");
  });

  it("waits like a to-write row under a running planner, a full lookahead or an unmet After", () => {
    const planner = go({
      rows: [row("p", "to-write", { waiting: 1 }), replan("a")],
      worktrees: [planWt("p")],
      sessions: [session("plan-p")],
    });
    expect(planner.action).toBe("none");
    expect(whyOf(planner, "a")).toBe("a planner is running (plan-p)");

    const full = go({
      rows: [row("x", "running"), row("b", "planned"), row("c", "planned"), replan("a")],
      ...runningFacts(["x"]),
      caps: { prds: 1 },
    });
    expect(full.action).toBe("none");
    expect(whyOf(full, "a")).toBe(
      "the lookahead is full: 2 planned waiting, lane cap 1 + 1 (plan it by hand: pnpm prd plan)",
    );

    const after = go({ rows: [row("z", "planned", { after: ["y"] }), replan("a", { after: ["z"] })] });
    expect(after.action).toBe("none");
    expect(whyOf(after, "a")).toBe("waits for z");
  });

  it("a held row is never planned, flagged replan or not (its state is hold)", () => {
    const p = go({ rows: [row("a", "hold", { flags: ["hold", "replan"] })] });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toBe("on hold");
  });

  it("its plan worktree is a planner at work while the row is still replan, never finished", () => {
    const facts = {
      rows: [replan("a"), row("w", "to-write", { waiting: 2 })],
      worktrees: [planWt("a")],
      sessions: [session("plan-a")],
    };
    const p = go(facts);
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toBe("being planned");
    expect(whyOf(p, "w")).toBe("a planner is running (plan-a)");
    // A dead planner on a replan row is reopened, not passed over as a leftover.
    expect(go({ ...facts, sessions: [session("plan-a", { live: false })] })).toMatchObject({
      action: "reopen",
      session: "plan-a",
    });
  });

  it("works under the work switch: off, its reason names it", () => {
    const p = go({ rows: [replan("a")], work: { on: false, why: "tool.self" } });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toMatch(/^the work switch is off/);
  });
});

describe("rule 4: no start beside a plan worktree", () => {
  it("a planned row (its flag cleared) with a plan/ worktree waits, naming it, and starts once it is gone", () => {
    const facts = { rows: [row("a", "planned")], worktrees: [planWt("a")], sessions: [session("plan-a")] };
    const p = go(facts);
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toBe("its plan worktree plan-a is still there (rm or tidy removes it)");
    expect(go({ ...facts, worktrees: [], sessions: [] })).toMatchObject({ action: "start", topic: "a" });
  });

  it("doesn't stop another topic from starting", () => {
    const p = go({ rows: [row("a", "planned"), row("b", "planned")], worktrees: [planWt("a")] });
    expect(p).toMatchObject({ action: "start", topic: "b" });
  });
});

// RISA-1040: a topic whose work all landed but whose row stayed planned.
describe("a spent row", () => {
  it("spentRow: planned, not standing, no prd worktree, no waiting items", () => {
    expect(spentRow(row("a", "planned", { waiting: 0 }))).toBe(true);
    expect(spentRow(row("a", "planned", { waiting: 0 }), [planWt("a")])).toBe(true);
    expect(spentRow(row("a", "planned", { waiting: 0 }), [prdWt("a")])).toBe(false);
    expect(spentRow(row("a", "planned", { waiting: 2 }))).toBe(false);
    expect(spentRow(row("a", "planned", { waiting: 0, flags: ["standing"] }))).toBe(false);
    expect(spentRow(row("a", "to-write"))).toBe(false);
    expect(spentRow(row("a", "done"))).toBe(false);
  });

  it("is never started, and its reason says to mark it done", () => {
    const p = go({ rows: [row("a", "planned", { waiting: 0 }), row("b", "planned")] });
    expect(p).toMatchObject({ action: "start", topic: "b" });
    expect(whyOf(p, "a")).toBe(
      "no waiting items left: mark it done (pnpm backlog prd set a flags+=done) or add items",
    );
    expect(go({ rows: [row("a", "planned", { waiting: 0 })] }).action).toBe("none");
  });

  it("doesn't fill the lookahead: a to-write row is still planned", () => {
    const rows = [
      row("x", "running"),
      row("b", "planned"),
      row("s", "planned", { waiting: 0 }),
      row("w", "to-write", { waiting: 2 }),
    ];
    const p = go({ rows, ...runningFacts(["x"]), caps: { prds: 1 } });
    expect(p).toMatchObject({ action: "plan", topic: "w" });
    // Were s not spent, the lookahead (lane cap 1 + 1) would be full.
    const unspent = go({
      rows: rows.map((r) => (r.topic === "s" ? { ...r, waiting: 1 } : r)),
      ...runningFacts(["x"]),
      caps: { prds: 1 },
    });
    expect(whyOf(unspent, "w")).toMatch(/^the lookahead is full/);
  });

  // RISA-1166: its worktree removed while its items were claimed.
  it("isn't spent while an item is in progress: it can be picked", () => {
    const claimed = row("a", "planned", { waiting: 0, open: 1 });
    expect(spentRow(claimed)).toBe(false);
    const p = go({ rows: [claimed] });
    expect(p).toMatchObject({ action: "start", topic: "a" });
    expect(whyOf(p, "a") ?? "").not.toMatch(/mark it done/);
  });

  it("is spent with every item done, its reason as before", () => {
    const finished = row("a", "planned", { waiting: 0, open: 0 });
    expect(spentRow(finished)).toBe(true);
    const p = go({ rows: [finished] });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toBe(
      "no waiting items left: mark it done (pnpm backlog prd set a flags+=done) or add items",
    );
  });

  it("a standing row with no waiting items is idle, as now", () => {
    const p = go({ rows: [row("fixes-ui", "idle", { flags: ["standing"] })] });
    expect(whyOf(p, "fixes-ui")).toBe("no waiting items");
  });
});

describe("a parked row: only blocked items (RISA-1268)", () => {
  const parked = (topic, extra = {}) => row(topic, "planned", { waiting: 0, open: 0, blocked: 1, ...extra });

  it("parkedRow: nothing open or waiting, and an item blocked", () => {
    expect(parkedRow(parked("a"))).toBe(true);
    expect(parkedRow(parked("a", { open: undefined }))).toBe(true);
    expect(parkedRow(parked("a", { blocked: 0 }))).toBe(false);
    expect(parkedRow(parked("a", { blocked: undefined }))).toBe(false);
    expect(parkedRow(parked("a", { waiting: 1, open: 1 }))).toBe(false);
    expect(parkedRow(parked("a", { open: 1 }))).toBe(false);
  });

  it("spentRow of it is false; with blocked 0 it is spent, as today", () => {
    expect(spentRow(parked("a"))).toBe(false);
    expect(spentRow(parked("a", { blocked: 0 }))).toBe(true);
  });

  it("is never started nor offered as done; its reason is only blocked items", () => {
    const p = go({ rows: [parked("a"), row("b", "planned")] });
    expect(p).toMatchObject({ action: "start", topic: "b" });
    expect(whyOf(p, "a")).toBe("only blocked items");
    const alone = go({ rows: [parked("a")] });
    expect(alone.action).toBe("none");
    expect(whyOf(alone, "a")).toBe("only blocked items");
    expect(whyOf(alone, "a")).not.toMatch(/mark it done/);
    // With blocked 0 it is spent, as today.
    expect(whyOf(go({ rows: [parked("a", { blocked: 0 })] }), "a")).toBe(
      "no waiting items left: mark it done (pnpm backlog prd set a flags+=done) or add items",
    );
  });

  it("a waiting item beside a blocked one starts it, as today", () => {
    expect(go({ rows: [parked("a", { waiting: 1, open: 1 })] })).toMatchObject({
      action: "start",
      topic: "a",
    });
  });

  it("doesn't count toward the lookahead", () => {
    const rows = [
      row("x", "running"),
      row("b", "planned"),
      parked("s"),
      row("w", "to-write", { waiting: 2 }),
    ];
    const p = go({ rows, ...runningFacts(["x"]), caps: { prds: 1 } });
    expect(p).toMatchObject({ action: "plan", topic: "w" });
    expect(whyOf(p, "s")).toBe("only blocked items");
    // With s waiting, the lookahead (lane cap 1 + 1) is full, as today.
    const waiting = go({
      rows: rows.map((r) => (r.topic === "s" ? { ...r, waiting: 1, open: 1 } : r)),
      ...runningFacts(["x"]),
      caps: { prds: 1 },
    });
    expect(whyOf(waiting, "w")).toMatch(/^the lookahead is full/);
  });

  it("a to-write row with only blocked items isn't picked to plan", () => {
    const p = go({ rows: [row("a", "to-write", { waiting: 0, blocked: 2 })] });
    expect(p.action).toBe("none");
    expect(whyOf(p, "a")).toBe("nothing waiting to plan");
    expect(go({ rows: [row("a", "to-write", { waiting: 2, blocked: 0 })] })).toMatchObject({
      action: "plan",
      topic: "a",
    });
  });

  it("a dead orchestrator of a standing row with only blocked items isn't reopened", () => {
    const std = (extra = {}) =>
      row("fx", "running", { flags: ["standing"], waiting: 0, open: 0, blocked: 1, ...extra });
    const died = (rows) =>
      go({ rows, worktrees: [prdWt("fx")], sessions: [session("prd-fx", { live: false })] });
    const p = died([std(), row("b", "planned")]);
    expect(p).toMatchObject({ action: "start", topic: "b" });
    expect(whyOf(p, "fx")).toBe(
      "its orchestrator died with nothing waiting: not reopened (pnpm prd rm fx frees its lane)",
    );
    expect(died([std({ blocked: 0 })]).action).not.toBe("reopen");
    expect(died([std({ waiting: 1, open: 1 })]).action).toBe("reopen");
  });

  it("a planned standing row with only blocked items isn't started", () => {
    const p = go({
      rows: [row("fx", "planned", { flags: ["standing"], waiting: 0, open: 0, blocked: 3 })],
      waveGo: { fx: { by: "user", why: "a go", at: "2026-11-21T11:00:00Z" } },
    });
    expect(p.action).toBe("none");
    expect(whyOf(p, "fx")).toBe("only blocked items");
  });

  it("a triaged item beside a standing row's blocked ones starts it (RISA-2759)", () => {
    const fx = row("fx", "planned", { flags: ["standing"], waiting: 1, open: 1, blocked: 3 });
    const waveGo = { fx: { by: "user", why: "a go", at: "2026-11-21T11:00:00Z" } };
    expect(go({ rows: [fx], waveGo })).toMatchObject({ action: "start", topic: "fx" });
  });
});

describe("rule 10, retired: the design review no longer gates a start (RISA-2207)", () => {
  it("a planned design row with no design record is picked like a row without the flag", () => {
    const p = go({ rows: [row("d", "planned", { flags: ["design"] })] });
    expect(p).toMatchObject({ action: "start", topic: "d" });
  });
});

describe("a parked standing topic (RISA-1569)", () => {
  const med = row("med-intervals-6", "running", { hot: ["loops/land.sh"] });
  const fixes = (ids, extra = {}) =>
    row("fixes-bug", "planned", { flags: ["standing"], waiting: ids.length, waitingIds: ids, ...extra });
  const parked = {
    "fixes-bug": { items: ["RISA-1420", "RISA-1421"], by: ["med-intervals-6"], parked: true },
  };

  it("isn't picked while its waiting items all wait on a running topic's hot files; its reason names that topic", () => {
    const p = go({
      rows: [med, fixes(["RISA-1420", "RISA-1421"])],
      ...runningFacts(["med-intervals-6"]),
      parked,
    });
    expect(p.action).toBe("none");
    const why = p.reasons.find((r) => r.topic === "fixes-bug")?.why;
    expect(why).toMatch(/^parked: its 2 waiting items wait on med-intervals-6's hot files/);
  });

  it("parked on a held topic, its reason names the risa rm that frees the hot files (RISA-2227)", () => {
    const held = row("med-intervals-6", "running", { hot: ["loops/land.sh"], flags: ["hold"] });
    const p = go({
      rows: [held, fixes(["RISA-1420", "RISA-1421"])],
      ...runningFacts(["med-intervals-6"]),
      parked,
    });
    const why = p.reasons.find((r) => r.topic === "fixes-bug")?.why;
    expect(why).toContain("`risa rm med-intervals-6`");
  });

  it("is picked with one unblocked item: a new one filed", () => {
    const p = go({
      rows: [med, fixes(["RISA-1420", "RISA-1421", "RISA-1700"])],
      ...runningFacts(["med-intervals-6"]),
      parked,
    });
    expect(p).toMatchObject({ action: "start", topic: "fixes-bug", why: "3 waiting fixes" });
  });

  it("is picked once the blocking topic ends", () => {
    const p = go({
      rows: [row("med-intervals-6", "done"), fixes(["RISA-1420", "RISA-1421"])],
      parked,
      caps: { fixesMin: 2 },
    });
    expect(p).toMatchObject({ action: "start", topic: "fixes-bug" });
  });

  it("parkedBlock: none recorded, not parked, or with no ids more waiting than it had: null", () => {
    const running = new Set(["med-intervals-6"]);
    const r = fixes(["RISA-1420"]);
    expect(parkedBlock(r, undefined, running)).toBeNull();
    expect(parkedBlock(r, { ...parked["fixes-bug"], parked: false }, running)).toBeNull();
    expect(parkedBlock(r, parked["fixes-bug"], running)).toEqual(["med-intervals-6"]);
    const counted = row("fixes-bug", "planned", { flags: ["standing"], waiting: 3 });
    expect(parkedBlock(counted, parked["fixes-bug"], running)).toBeNull();
    expect(parkedBlock({ ...counted, waiting: 2 }, parked["fixes-bug"], running)).toEqual([
      "med-intervals-6",
    ]);
  });

  it("standingRun: its waiting ids and the running topics with hot files; none running with hot files: by empty; not standing: null", () => {
    const facts = {
      rows: [med, row("other", "running"), fixes(["RISA-1420"])],
      ...runningFacts(["med-intervals-6"]),
    };
    expect(standingRun(facts, "fixes-bug")).toEqual({ items: ["RISA-1420"], by: ["med-intervals-6"] });
    expect(standingRun({ rows: [fixes(["RISA-1420"])] }, "fixes-bug")).toEqual({
      items: ["RISA-1420"],
      by: [],
    });
    expect(standingRun(facts, "med-intervals-6")).toBeNull();
  });

  it("standingMemory: parks a topic that closed with its items untouched; forgets one that did work or got a new item", () => {
    const run = { items: ["RISA-1420", "RISA-1421"], by: ["med-intervals-6"] };
    const base = { ...runningFacts(["med-intervals-6"]) };
    // still running: kept, not parked
    const open = standingMemory(
      { "fixes-bug": run },
      {
        rows: [med, fixes(["RISA-1420", "RISA-1421"])],
        worktrees: [prdWt("med-intervals-6"), prdWt("fixes-bug")],
      },
    );
    expect(open).toEqual({ runs: { "fixes-bug": run }, parked: {} });
    // closed, the same items waiting: parked
    const closed = standingMemory(
      { "fixes-bug": run },
      { rows: [med, fixes(["RISA-1420", "RISA-1421"])], ...base },
    );
    expect(closed.parked).toEqual(parked);
    // closed after landing one: forgotten
    expect(standingMemory({ "fixes-bug": run }, { rows: [med, fixes(["RISA-1421"])], ...base })).toEqual({
      runs: {},
      parked: {},
    });
    // parked, one item gone since: still parked; a new item or the blocker's end: forgotten
    expect(standingMemory(parked, { rows: [med, fixes(["RISA-1421"])], ...base }).parked).toEqual(parked);
    expect(
      standingMemory(parked, { rows: [med, fixes(["RISA-1421", "RISA-1700"])], ...base }).parked,
    ).toEqual({});
    expect(standingMemory(parked, { rows: [fixes(["RISA-1421"])] }).runs).toEqual({});
  });

  it("a start the coordinator ordered that parks is told once over two ticks, naming the parking topic and the fix; another start's never (RISA-2257)", () => {
    const coordinatorGo = { by: "coordinator", why: "two bugs", at: "2026-11-21T11:00:00Z" };
    const startFacts = {
      rows: [med, fixes(["RISA-1420", "RISA-1421"])],
      worktrees: [prdWt("med-intervals-6"), prdWt("fixes-bug")],
      waveGo: { "fixes-bug": coordinatorGo },
    };
    /** Two ticks over FACTS' standing memory from RUN (its go spent at the start): the messages each sends. */
    const ticks = (/** @type {any} */ run) => {
      const facts = { rows: startFacts.rows, ...runningFacts(["med-intervals-6"]) };
      /** @type {Record<string, string>} */
      let told = {};
      return [1, 2].map(() => {
        const { parked: now } = standingMemory({ "fixes-bug": run }, facts);
        const r = coordinatorTells(told, { ...facts, parked: now });
        told = { ...r.told, ...Object.fromEntries(r.due.map((t) => [t.key, "x"])) };
        return r.due;
      });
    };
    const [first, second] = ticks(standingRun(startFacts, "fixes-bug"));
    expect(first).toHaveLength(1);
    expect(first[0].text).toContain("med-intervals-6's hot files");
    expect(first[0].text).toContain(" rm med-intervals-6` if med-intervals-6 is held");
    expect(second).toEqual([]);
    const byUser = { ...startFacts, waveGo: { "fixes-bug": { ...coordinatorGo, by: "user" } } };
    expect(ticks(standingRun(byUser, "fixes-bug")).flat()).toEqual([]);
  });
});

describe("the planner checkout: the pick goes by the row and the session, not the folder", () => {
  const detWt = (topic) => ({ name: `plan-${topic}`, branch: "", detached: true });
  const draft = (topic, extra = {}) =>
    row(
      topic,
      stateOf({ topic, flags: ["draft"] }, { plans: new Set(), worktrees: new Set(), waiting: new Map() }),
      { flags: ["draft"], ...extra },
    );

  it("parseWorktrees lists a detached .loops/plan-x checkout, and no detached folder outside .loops", () => {
    const porcelain = [
      "worktree /r",
      "HEAD 1",
      "branch refs/heads/main",
      "",
      "worktree /r/.loops/plan-x",
      "HEAD 2",
      "detached",
      "",
      "worktree /r/.loops/a",
      "HEAD 3",
      "branch refs/heads/prd/a",
      "",
      "worktree /tmp/plan-y",
      "HEAD 4",
      "detached",
      "",
    ].join("\n");
    expect(parseWorktrees(porcelain, "/r")).toEqual([
      { name: "plan-x", branch: "", dir: "/r/.loops/plan-x", detached: true },
      { name: "a", branch: "prd/a", dir: "/r/.loops/a" },
    ]);
  });

  it("a draft row with no plan folder gets plan, never start; with a live planner session, nothing", () => {
    const p = go({ rows: [draft("a")] });
    expect(p).toMatchObject({ action: "plan", topic: "a" });
    const live = go({ rows: [draft("a")], sessions: [session("plan-a")] });
    expect(live.action).toBe("none");
    expect(whyOf(live, "a")).toBe("being planned");
  });

  it("reopens a dead managed planner in a detached checkout that remains (rule 2)", () => {
    const p = go({
      rows: [draft("a")],
      worktrees: [detWt("a")],
      sessions: [session("plan-a", { live: false })],
    });
    expect(p).toMatchObject({ action: "reopen", topic: "a", session: "plan-a", worktree: "plan-a" });
  });

  it("rules 2 and 6 share one restart count: past MAX_REOPENS the next is an ask", () => {
    // Two restarts through rule 6 (no folder), each still under the limit until it is reached.
    expect(go({ rows: [draft("a")], planRestarts: { a: 1 } }).action).toBe("plan");
    const six = go({ rows: [draft("a")], planRestarts: { a: MAX_REOPENS } });
    expect(six).toMatchObject({ action: "ask", topic: "a", session: "plan-a", options: REOPEN_OPTIONS });
    // Rule 2 reads the same count: the planner's folder is back and its session died.
    const dead = {
      rows: [draft("a")],
      worktrees: [detWt("a")],
      sessions: [session("plan-a", { live: false })],
    };
    expect(go({ ...dead, planRestarts: { a: 1 } }).action).toBe("reopen");
    expect(go({ ...dead, planRestarts: { a: MAX_REOPENS } }).action).toBe("ask");
    // An orchestrator's reopens of another session don't count against it.
    expect(go({ rows: [draft("a")], reopens: { "plan-a": MAX_REOPENS } }).action).toBe("plan");
    // While the ask is open the topic waits, and the next to-write row may be planned.
    const asked = go({
      rows: [draft("a"), row("b", "to-write", { waiting: 1 })],
      planRestarts: { a: MAX_REOPENS },
      asks: [question("a9", "a", { session: DISPATCH_SESSION })],
    });
    expect(asked).toMatchObject({ action: "plan", topic: "b" });
    expect(whyOf(asked, "a")).toBe("has an open question (a9)");
  });

  it("a draft row flagged hold (a hold answer applied this tick, its state still draft) gets no plan", () => {
    const p = go({ rows: [draft("a", { flags: ["draft", "hold"] })], planRestarts: { a: MAX_REOPENS } });
    expect(p.action).toBe("none");
  });

  it("the count resets once the row's draft clears", () => {
    const rows = [draft("a"), row("b", "planned"), row("c", "to-write", { waiting: 1 })];
    expect(planRestartsKept({ a: 2, b: 2, c: 1, gone: 1 }, rows)).toEqual({ a: 2, c: 1 });
  });

  it("at caps.planners=1 a live planner on a draft row in a detached checkout keeps another to-write row from plan", () => {
    const p = go({
      rows: [draft("a"), row("b", "to-write", { waiting: 2 })],
      worktrees: [detWt("a")],
      sessions: [session("plan-a")],
      caps: { planners: 1 },
    });
    expect(p.action).toBe("none");
    expect(whyOf(p, "b")).toBe("a planner is running (plan-a)");
  });

  it("a planned row starts past a leftover detached checkout; a plan/ branch worktree or a live planner keeps it waiting", () => {
    expect(go({ rows: [row("a", "planned")], worktrees: [detWt("a")] })).toMatchObject({
      action: "start",
      topic: "a",
    });
    expect(
      go({
        rows: [row("a", "planned")],
        worktrees: [detWt("a")],
        sessions: [session("plan-a", { live: false })],
      }),
    ).toMatchObject({ action: "start", topic: "a" });
    const branch = go({ rows: [row("a", "planned")], worktrees: [planWt("a")] });
    expect(branch.action).toBe("none");
    expect(whyOf(branch, "a")).toBe("its plan worktree plan-a is still there (rm or tidy removes it)");
    const live = go({ rows: [row("a", "planned")], worktrees: [detWt("a")], sessions: [session("plan-a")] });
    expect(live.action).toBe("none");
    expect(whyOf(live, "a")).toBe("its planner plan-a is live");
  });

  it("a leftover finished plan folder of topic A doesn't keep topic B's to-write row from plan", () => {
    for (const wt of [detWt("a"), planWt("a")]) {
      const p = go({
        rows: [row("a", "running"), row("b", "to-write", { waiting: 1 })],
        worktrees: [prdWt("a"), wt],
        sessions: [session("prd-a")],
      });
      expect(p).toMatchObject({ action: "plan", topic: "b" });
    }
  });
});

describe("a standing topic whose waiting items wait outside it (RISA-1972)", () => {
  const fixes = (ids) =>
    row("fixes-tooling", "planned", { flags: ["standing"], waiting: ids.length, waitingIds: ids });
  const ciWait = {
    id: "j7",
    label: "components runs",
    watch: { condition: "cmd -- ./runs-in.sh" },
    data: { watch: { note: "B-1552: 2-3 components runs since af0c6e2" } },
  };
  const waited = waitedItems([ciWait]);

  it("reads the item ids a live wait names", () => {
    expect(waited).toEqual({ "B-1552": "wait j7 (cmd -- ./runs-in.sh)" });
  });

  it("keys a former id as the backlog row names it", () => {
    const normalize = (/** @type {string} */ id) => id.replace(/^OLD-/, "B-");
    const w = waitedItems([{ ...ciWait, data: { watch: { note: "OLD-1552: runs" } } }], normalize);
    expect(outsideWaits(fixes(["B-1552"]), w)).toEqual(["B-1552 on wait j7 (cmd -- ./runs-in.sh)"]);
  });

  it("isn't started when its only triaged item waits on a CI run, even on a go, and the dry run says why", () => {
    const p = go({
      rows: [fixes(["B-1552"])],
      waited,
      waveGo: { "fixes-tooling": { by: "user", why: "t", at: "2026-12-03T08:00:00Z" } },
    });
    expect(p.action).toBe("none");
    const why = whyOf(p, "fixes-tooling");
    expect(why).toMatch(/^nothing startable/);
    expect(why).toContain("B-1552 on wait j7");
    expect(formatPick(p).join("\n")).toContain("B-1552 on wait j7");
  });

  it("counts only the startable items against the wave minimum, and starts once enough are startable", () => {
    const short = go({ rows: [fixes(["B-1552", "B-1562", "B-1563"])], waited });
    expect(short.action).toBe("none");
    expect(whyOf(short, "fixes-tooling")).toMatch(
      /^2 waiting \(1 more on a declared wait\), under the wave minimum/,
    );
    const starts = go({ rows: [fixes(["B-1552", "B-1562", "B-1563", "B-1565"])], waited });
    expect(starts).toMatchObject({ action: "start", topic: "fixes-tooling" });
  });
});

describe("a planned urgent row with a stranded claim and its triaged item on a declared wait (RISA-2175)", () => {
  const urgentRow = row("fixes-urgent", "planned", {
    flags: ["standing"],
    waiting: 1,
    waitingIds: ["B-1601"],
  });
  const waited = { "B-1601": "wait j9 (cmd -- ./ci-done.sh)" };
  const stranded = {
    id: "B-1602",
    status: "in-progress",
    notes: "- 2026-12-02 (agent): Hotfix hotfix-urgent-1602 opened by agent",
  };
  const triaged = { id: "B-1601", status: "triaged" };

  it("is started for the stranded claim, and the dry run names it", () => {
    const p = go({ rows: [urgentRow], waited, urgentItems: [triaged, stranded] });
    expect(p).toMatchObject({ action: "start", topic: "fixes-urgent" });
    expect(formatPick(p)[0]).toContain("B-1602");
  });

  it("is skipped with no stranded claim, as before", () => {
    const p = go({ rows: [urgentRow], waited, urgentItems: [triaged] });
    expect(p.action).toBe("none");
    expect(whyOf(p, "fixes-urgent")).toMatch(/^nothing startable/);
  });
});

describe("a topic whose model's own limit is spent (RISA-5612)", () => {
  const rows = [row("dawn", "planned"), row("dusk", "planned")];
  const modelHeld = { prd: { dawn: "no account has room for fable" } };

  it("is passed over for the next, with why, past the drain line's allowance too", () => {
    const got = pick({ now: NOW, rows, modelHeld });
    expect(got).toMatchObject({ action: "start", topic: "dusk" });
    expect(got.reasons.find((r) => r.topic === "dawn")?.why).toContain(modelHeld.prd.dawn);
    const drain = { state: "draining", why: "near the line", allow: "dawn" };
    expect(pick({ now: NOW, rows, modelHeld, drain }).action).toBe("none");
  });

  it("holds a plan by its own reason, and never a reopen", () => {
    const plan = { now: NOW, rows: [row("noon", "to-write", { waiting: 1 })] };
    expect(pick(plan)).toMatchObject({ action: "plan", topic: "noon" });
    const held = pick({ ...plan, modelHeld: { plan: { noon: "no fable left" } } });
    expect(held.action).toBe("none");
    expect(held.reasons.find((r) => r.topic === "noon")?.why).toContain("no fable left");
    const dead = {
      rows: [row("dawn", "running")],
      worktrees: [prdWt("dawn")],
      sessions: [session("prd-dawn", { live: false })],
    };
    expect(pick({ now: NOW, ...dead, modelHeld })).toMatchObject({ action: "reopen", topic: "dawn" });
  });
});
