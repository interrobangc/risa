// A topic whose session was ended idle, in the pick (RISA-5240, RISA-5242): what brings it back, what it holds
// while it is down, and the cap. The rows' states and open counts are the backlog's own (stateOf). Pure.
import { describe, expect, it } from "vitest";
import { stateOf } from "../test-support/backlog-text.ts";
import { applyBudget } from "./budgets.ts";
import { DEFAULT_CAPS } from "./caps.ts";
import { pick } from "./pick.ts";
import { selfEndMemory } from "./pick-standing.ts";

const NOW = Date.parse("2027-01-15T03:00:00Z");
const AT = "2027-01-15T02:00:00Z";
const HERE = ["garden"];

/**
 * TOPIC's row as the backlog lists it: TRIAGED and CLAIMED its items, HERE the topics with a worktree.
 * @param {string} topic @param {{ triaged?: string[], claimed?: number, flags?: string[], here?: string[], hot?: string[] }} [has]
 */
const row = (topic, { triaged = [], claimed = 0, flags = [], here = HERE, hot = [] } = {}) => {
  const facts = {
    worktrees: new Set(here),
    waiting: new Map([[topic, triaged.length]]),
    plans: new Set([topic]),
  };
  const state = stateOf(/** @type {any} */ ({ topic, flags }), /** @type {any} */ (facts));
  const items = { waiting: triaged.length, waitingIds: triaged, open: triaged.length + claimed };
  return { topic, state, flags, after: [], hot, ...items };
};
const FIX = { flags: ["standing", "builder"] };
const tree = (/** @type {string} */ topic) => ({ name: topic, branch: `prd/${topic}` });
const ended = (more = {}) => ({
  name: "prd-garden",
  live: false,
  managed: true,
  idleEnd: { at: AT, items: ["B-1"], ...more },
});
const live = (/** @type {string} */ topic) => ({ name: `prd-${topic}`, live: true, managed: true });
/** The pick at the wave minimum nobody set (3), garden down. @param {any} facts */
const go = ({ prds = 1, ...facts }) =>
  pick({
    now: NOW,
    caps: { ...DEFAULT_CAPS, prds },
    worktrees: [tree("garden")],
    laneWaits: [],
    asks: [],
    rows: [row("garden", { triaged: ["B-1"], ...FIX })],
    ...facts,
  });
const whyOf = (/** @type {ReturnType<typeof go>} */ p, topic = "garden") =>
  p.reasons.find((r) => r.topic === topic)?.why;
const question = { id: "a9", kind: "question", topic: "garden", session: "prd-garden", askedAt: AT };
const back = { action: "reopen", topic: "garden", worktree: "garden", comeback: true };

describe("a topic down idle", () => {
  it("holds no lane: the next topic starts at a cap of 1, and it says what brings it back", () => {
    const rows = [row("garden", { triaged: ["B-1"], ...FIX }), row("orchard", { triaged: ["B-2"] })];
    const p = go({ rows, sessions: [ended({ question: "a9" })], asks: [question] });
    expect(p).toMatchObject({ action: "start", topic: "orchard" });
    expect(whyOf(p)).toContain("its lane free: back once a9 is answered");
    // Told to nobody as a dead lane: it holds none.
    expect(p.reasons.find((r) => r.topic === "garden")).not.toHaveProperty("down");
  });

  it("holds its lane while its session's state isn't known, or it is still there", () => {
    const rows = [row("garden", { triaged: ["B-1"], ...FIX }), row("orchard", { triaged: ["B-2"] })];
    for (const more of [{ unknown: true }, { live: true }])
      expect(go({ rows, sessions: [{ ...ended(), ...more }] }).action).toBe("none");
  });

  it("keeps its hot files: a topic sharing one waits, another starts", () => {
    const hot = ["loops/fence.ts"];
    const rows = [
      row("garden", { triaged: ["B-1"], hot, ...FIX }),
      row("orchard", { triaged: ["B-2"], hot }),
      row("pond", { triaged: ["B-3"] }),
    ];
    const p = go({ rows, sessions: [ended()], prds: 2 });
    expect(p).toMatchObject({ action: "start", topic: "pond" });
    expect(whyOf(p, "orchard")).toContain("shares loops/fence.ts with garden");
  });

  it("frees the fixes' share, and the lane of a topic that runs alone", () => {
    const rows = [
      row("garden", { triaged: ["B-1"], flags: [...FIX.flags, "alone"] }),
      row("fence", { triaged: ["B-4", "B-5", "B-6"], flags: ["standing"] }),
    ];
    expect(go({ rows, sessions: [ended()], prds: 2 })).toMatchObject({ action: "start", topic: "fence" });
  });

  it("lowers the count a budget keeps running, too", () => {
    const budgets = {
      v: 1,
      budgets: [{ id: "g1", account: "default", lanes: 1, why: "one", by: "user", source: "s", at: AT }],
    };
    const facts = {
      rows: [row("garden")],
      worktrees: [tree("garden")],
      sessions: [ended()],
      caps: DEFAULT_CAPS,
    };
    const more = { account: "default", project: "farm", digests: {}, budgets, now: NOW };
    const held = (/** @type {any} */ s) =>
      applyBudget(
        /** @type {any} */ ({ ...facts, worktrees: [tree("garden"), tree("pond")], sessions: s }),
        /** @type {any} */ (more),
      ).facts.caps?.prds;
    expect(held([ended()])).toBe(1);
    expect(held([])).toBe(2);
  });
});

describe("what brings it back", () => {
  const claimed = [row("garden", { claimed: 2, ...FIX })];

  it("its question's answer, with its items claimed or done and nothing triaged, under the wave minimum", () => {
    const sessions = [ended({ question: "a9", items: [] })];
    expect(go({ rows: claimed, sessions, asks: [question] }).action).toBe("none");
    const answered = [{ ...question, answeredAt: AT, doneAt: AT, answer: "yes" }];
    expect(go({ rows: claimed, sessions, asks: answered })).toMatchObject(back);
    // Marked done before the landing: nothing is open at all.
    const done = [row("garden", FIX)];
    expect(go({ rows: done, sessions, asks: answered, unlanded: ["garden"] })).toMatchObject(back);
    expect(go({ rows: done, sessions, asks: answered })).toMatchObject(back);
  });

  it("its wait's end, a bare one's too; not one still live, past its hold or unread", () => {
    const facts = { rows: claimed, sessions: [ended({ waits: ["w1"] })] };
    const wait = { id: "w1", topic: "garden" };
    expect(go({ ...facts, laneWaits: [wait] }).action).toBe("none");
    expect(go({ ...facts, laneWaits: [{ ...wait, over: true }] }).action).toBe("none");
    expect(go({ ...facts, laneWaits: undefined }).action).toBe("none");
    expect(go({ ...facts, laneWaits: [{ ...wait, over: true, timed: true }] })).toMatchObject(back);
    expect(go(facts)).toMatchObject(back);
  });

  it("a new item, under the wave minimum only beside claimed or unlanded work", () => {
    const fresh = { triaged: ["B-1", "B-7"], ...FIX };
    const facts = { rows: [row("garden", fresh)], sessions: [ended()] };
    expect(go(facts).action).toBe("none");
    expect(go({ ...facts, unlanded: ["garden"] })).toMatchObject(back);
    expect(go({ ...facts, rows: [row("garden", { ...fresh, claimed: 1 })] })).toMatchObject(back);
    const wave = [row("garden", { triaged: ["B-1", "B-7", "B-8"], ...FIX })];
    expect(go({ ...facts, rows: wave })).toMatchObject(back);
    // On a declared wait of its own, it is nothing to start.
    expect(go({ ...facts, unlanded: ["garden"], waited: { "B-7": "w3" } }).action).toBe("none");
  });

  it("a wave go given since, never one from before; and never at once with what it had", () => {
    const facts = { rows: claimed, sessions: [ended()], unlanded: ["garden"] };
    expect(go(facts).action).toBe("none");
    const since = (/** @type {string} */ at) => ({ garden: { by: "user", why: "go", at } });
    expect(go({ ...facts, waveGo: since("2027-01-15T01:00:00Z") }).action).toBe("none");
    expect(go({ ...facts, waveGo: since("2027-01-15T02:30:00Z") })).toMatchObject(back);
  });

  it("nothing while its row is held, and no count of its earlier deaths", () => {
    const facts = { sessions: [ended({ question: "a9" })] };
    const held = [row("garden", { claimed: 1, flags: [...FIX.flags, "hold"] })];
    const p = go({ ...facts, rows: held });
    expect([p.action, whyOf(p)]).toEqual(["none", expect.stringContaining("on hold")]);
    expect(go({ ...facts, rows: claimed, reopens: { "prd-garden": 2 } })).toMatchObject(back);
    // Its own launches that keep failing end in the question, not in a retry every tick.
    const failing = { reopens: { "prd-garden": 2 }, codexFailed: { "prd-garden": "exit 1" } };
    expect(go({ ...facts, rows: claimed, ...failing }).action).toBe("ask");
  });
});

// RISA-5225: a builder at rest, ended by itself on its coordinator's word, was reopened with nothing to do.
describe("a topic whose session ended itself", () => {
  const resting = { name: "prd-garden", live: false, managed: true, selfEnded: AT, selfEndItems: ["B-1"] };
  const own = [row("garden", { triaged: ["B-1"], claimed: 1, flags: ["builder"] })];
  /** The pick on MORE, its snapshot taken on FIRST, the first gather after the end. @param {any} [first] @param {any} [more] */
  const after = (first = {}, more = {}) => {
    const base = { rows: own, sessions: [resting], laneWaits: [], asks: [], inHand: { garden: {} } };
    const selfEnds = selfEndMemory(
      {},
      /** @type {any} */ ({ ...base, worktrees: [tree("garden")], ...first }),
    );
    return go({ ...base, ...more, selfEnds });
  };

  it("rests, whatever its earlier deaths, and its lane is told as held; a death still reopens", () => {
    for (const reopens of [{}, { "prd-garden": 2 }]) {
      const p = after({}, { reopens });
      expect(p.action).toBe("none");
      expect(whyOf(p)).toContain("at rest");
      expect(p.reasons.find((r) => r.topic === "garden")).toMatchObject({ down: true });
    }
    const { selfEnded: _at, selfEndItems: _items, ...died } = resting;
    const crash = after({}, { sessions: [died] });
    expect(crash).toMatchObject({ action: "reopen", why: expect.stringContaining("died") });
    // Slices still at work under it need it back.
    const slice = { name: "garden-3", branch: "slice/garden/3" };
    expect(after({}, { worktrees: [tree("garden"), slice] }).action).toBe("reopen");
  });

  it("comes back uncounted on a message, a new item or a go since", () => {
    expect(after({}, { words: { garden: "m7" } })).toMatchObject(back);
    const more = [row("garden", { triaged: ["B-1", "B-2"], flags: ["builder"] })];
    expect(after({}, { rows: more })).toMatchObject(back);
    const at = "2027-01-15T02:30:00Z";
    expect(after({}, { waveGo: { garden: { by: "user", why: "go", at } } })).toMatchObject(back);
    expect(after({}, { words: { garden: "m7" }, reopens: { "prd-garden": 2 } })).toMatchObject(back);
  });

  it("comes back on its question's answer and its wait's end, one before the first look too", () => {
    const answered = { ...question, answeredAt: "2027-01-15T02:00:30Z" };
    expect(after({ asks: [question] }, { asks: [question] }).action).toBe("none");
    expect(after({ asks: [question] }, { asks: [answered] })).toMatchObject(back);
    expect(after({ asks: [answered] }, { asks: [answered] })).toMatchObject(back);
    const wait = { id: "w1", topic: "garden" };
    expect(after({ laneWaits: [wait] }, { laneWaits: [wait] }).action).toBe("none");
    expect(after({ laneWaits: [wait] })).toMatchObject(back);
    const over = (/** @type {string} */ at) => ({ endedWaits: [{ ...wait, at }] });
    expect(after(over("2027-01-15T02:00:30Z"))).toMatchObject(back);
    expect(after(over("2027-01-15T01:00:00Z")).action).toBe("none");
  });

  it("comes back once its hold is lifted, held before or after its end", () => {
    const held = { ...own[0], flags: ["builder", "hold"] };
    expect(after({ rows: [held] }, { rows: [held] }).action).toBe("none");
    expect(after({ rows: [held] })).toMatchObject(back);
    const base = { rows: own, sessions: [resting], laneWaits: [], asks: [], inHand: { garden: {} } };
    const first = selfEndMemory({}, /** @type {any} */ (base));
    const then = selfEndMemory(first, /** @type {any} */ ({ ...base, rows: [held] }));
    expect(go({ ...base, selfEnds: selfEndMemory(then, /** @type {any} */ (base)) })).toMatchObject(back);
    expect(go({ ...base, selfEnds: first }).action).toBe("none");
  });

  it("rests on through a tick that can't read what it has in hand, and says so; work found there reopens it", () => {
    const base = { rows: own, sessions: [resting], laneWaits: [], asks: [] };
    let selfEnds = {};
    const tick = (/** @type {any} */ hands) => {
      const facts = { ...base, inHand: { garden: hands } };
      selfEnds = selfEndMemory(selfEnds, /** @type {any} */ (facts));
      return go({ ...facts, selfEnds });
    };
    expect(tick({}).action).toBe("none");
    const blind = tick({ unread: "its mailbox can't be read" });
    expect(blind.action).toBe("none");
    expect(whyOf(blind)).toContain("its mailbox can't be read now");
    expect(tick({}).action).toBe("none");
    // Not looked at: whether its session is gone wasn't known.
    tick(undefined);
    expect(tick({ unread: "its files can't be read" }).action).toBe("none");
    expect(tick({ left: "commits not landed" }).action).toBe("reopen");
  });

  it("rests on through a tick that can't read its waits, says so, and comes back at the next that sees one ended", () => {
    const wait = { laneWaits: [{ id: "w1", topic: "garden" }] };
    const blind = after(wait, { laneWaits: undefined });
    expect(blind.action).toBe("none");
    expect(whyOf(blind)).toContain("its waits can't be read now");
    expect(after(wait, { laneWaits: [] })).toMatchObject(back);
  });

  it("is looked at once it is gone: an answer between its mark and its end isn't lost", () => {
    const base = { rows: own, laneWaits: [], inHand: { garden: {} } };
    const ending = { ...base, asks: [], sessions: [{ ...resting, live: true }] };
    const before = selfEndMemory({}, /** @type {any} */ (ending));
    expect(before).toEqual({});
    const asks = [{ ...question, answeredAt: "2027-01-15T02:00:30Z" }];
    const gone = { ...base, asks, sessions: [resting] };
    const selfEnds = selfEndMemory(before, /** @type {any} */ (gone));
    expect(go({ ...gone, selfEnds })).toMatchObject(back);
  });

  it("is a death with a mark whose time can't be read", () => {
    for (const selfEnded of [true, "yesterday"])
      expect(after({}, { sessions: [{ ...resting, selfEnded }] })).toMatchObject({
        action: "reopen",
        why: expect.stringContaining("died"),
      });
  });

  it("is reopened and counted with work in hand, or with what it has or waited on unread; its own question lets it rest", () => {
    const died = { action: "reopen", why: expect.stringContaining("died (reopen 1 of 2)") };
    for (const inHand of [
      { garden: { left: "commits not landed" } },
      { garden: { unread: "x" } },
      {},
      undefined,
    ])
      expect(after({ inHand })).toMatchObject(died);
    const { selfEndItems: _items, ...unlisted } = resting;
    for (const unread of [{ laneWaits: undefined }, { asks: undefined }, { sessions: [unlisted] }])
      expect(after(unread, unread)).toMatchObject(died);
    const inHand = { garden: { left: "commits not landed" } };
    const other = { ...question, id: "a10" };
    const both = { asks: [question, other], inHand };
    expect(after(both, both).action).toBe("none");
    // Any of its questions answered brings it back, not the first alone.
    expect(after(both, { asks: [question], inHand })).toMatchObject(back);
    // One that holds no topic is waited on all the same; and who filed it says whose it is, not its label.
    const mine = { ...question, blocks: "no", session: "yard", asker: "prd-garden" };
    const labelled = { asks: [mine], inHand };
    expect(after(labelled, labelled).action).toBe("none");
    expect(after(labelled, { asks: [], inHand })).toMatchObject(back);
    const relayed = { asks: [{ ...question, asker: "coordinator" }], inHand };
    expect(after(relayed, relayed)).toMatchObject(died);
    // A question somebody else filed on its topic is no word on what it waits for.
    const theirs = { asks: [{ ...question, session: "dispatch-stuck" }], inHand };
    expect(after(theirs, theirs)).toMatchObject(died);
  });
});

describe("going up at the cap", () => {
  const topics = ["barn", "mill", "pond", "well"];
  it.each([1, 4])(
    "waits at a cap of %i, takes the lane that frees before any start, and never passes it",
    (prds) => {
      const others = topics.slice(0, prds);
      const here = ["garden", ...others];
      const rows = [
        row("orchard", { triaged: ["B-9"], here }),
        ...here.map((t) => row(t, { claimed: 1, here })),
      ];
      const sessions = [ended({ question: "a9" }), ...others.map(live)];
      const full = go({ prds, rows, sessions, worktrees: here.map(tree) });
      expect(full.action).toBe("none");
      expect(whyOf(full)).toContain(`waits for a lane, first in the queue (${prds} of ${prds} running)`);
      // One lane frees: the reopen takes it, the start waits.
      const left = here.slice(0, -1);
      const freed = { prds, rows: rows.slice(0, -1), worktrees: left.map(tree) };
      const p = go({ ...freed, sessions: sessions.slice(0, -1) });
      expect(p).toMatchObject(back);
      // Once it is up (or its launch is still starting, which reads live), no start follows it.
      const up = go({ ...freed, sessions: [live("garden"), ...others.slice(0, -1).map(live)] });
      expect(up.action).toBe("none");
      expect(whyOf(up, "orchard")).toContain(`no free slot (${prds} of ${prds} running)`);
    },
  );

  it("waits while the fixes hold their share, so a lane stays for other work; the urgent topic doesn't", () => {
    const at = (/** @type {string} */ topic) => {
      const here = [topic, "barn", "mill", "pond"];
      const rows = [
        ...here.map((t) => row(t, { claimed: 1, here, ...FIX })),
        row("orchard", { triaged: ["B-9"], here }),
      ];
      const sessions = [
        { ...ended({ question: "a9" }), name: `prd-${topic}` },
        ...["barn", "mill", "pond"].map(live),
      ];
      return go({ prds: 4, rows, sessions, worktrees: here.map(tree) });
    };
    const p = at("garden");
    expect(p).toMatchObject({ action: "start", topic: "orchard" });
    expect(whyOf(p)).toContain("fixes topics hold 3 of the 3");
    expect(at("fixes-urgent")).toMatchObject({ action: "reopen", topic: "fixes-urgent" });
  });

  it("never opens beside a dead session that comes back: that one's lane is still its own", () => {
    const rows = [row("garden", { claimed: 1 }), row("barn", { claimed: 1, here: ["barn"] })];
    const dead = { ...live("barn"), live: false };
    const p = go({
      rows,
      sessions: [ended({ question: "a9" }), dead],
      worktrees: ["garden", "barn"].map(tree),
    });
    expect(p).toMatchObject({ action: "reopen", topic: "barn" });
    expect(p).not.toHaveProperty("comeback");
  });
});
