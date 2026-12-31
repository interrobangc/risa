// A topic whose session was ended idle, and any worktree nobody is in, in the pick (RISA-5240, RISA-5242): what brings it back, what it holds
// while it is down, and the cap. The rows' states and open counts are the backlog's own (stateOf). Pure.
import { describe, expect, it } from "vitest";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { stateOf } from "../test-support/backlog-text.ts";
import { applyBudget } from "./budgets.ts";
import { DEFAULT_CAPS } from "./caps.ts";
import { applyClaims } from "./claim-steps.ts";
import { lanesNow } from "./pick-view.ts";
import { pick } from "./pick.ts";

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
    expect(held([ended(), live("pond")])).toBe(1);
    expect(held([live("garden"), live("pond")])).toBe(2);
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

describe("a topic whose session ended itself at rest (RISA-5225, RISA-5570)", () => {
  const rested = (more = {}) => ended({ self: true, ...more });
  /** garden waits on orchard, both planned topics of the backlog. */
  const waiting = (/** @type {any} */ garden = {}, /** @type {any} */ orchard = {}) => [
    { ...row("garden", { triaged: ["B-1"] }), after: ["orchard"], ...garden },
    { ...row("orchard", { triaged: ["B-2"] }), ...orchard },
  ];
  const onOrchard = { sessions: [rested({ after: ["orchard"] })] };

  it("holds no lane: the topic it waits on starts at a cap of 1", () => {
    const p = go({ rows: waiting(), ...onOrchard });
    expect(p).toMatchObject({ action: "start", topic: "orchard" });
    expect(whyOf(p)).toContain("orchard");
    expect(p.reasons.find((r) => r.topic === "garden")).not.toHaveProperty("down");
  });

  it("comes back uncounted, its reopens spent, once the topic it waits on landed or can't land", () => {
    const spent = { reopens: { "prd-garden": 2 } };
    const busy = { rows: waiting({}, { state: "running" }), ...onOrchard, ...spent, prds: 2 };
    expect(go(busy).action).toBe("none");
    for (const facts of [
      { landed: { orchard: { sha: "abc1234" } } },
      { rows: waiting({}, { state: "done", flags: ["done"] }) },
      { rows: waiting({}, { state: "hold", flags: ["hold"] }) },
      { rows: waiting().slice(0, 1) },
      { rows: waiting({ after: [] }, { state: "running" }) },
    ])
      expect(go({ ...busy, ...facts })).toMatchObject(back);
  });

  it("stays down while one of two topics is still to land, or the rows can't be read", () => {
    const two = {
      sessions: [rested({ after: ["orchard", "pond"] })],
      landed: { orchard: { sha: "abc1234" } },
    };
    const pond = row("pond", { claimed: 1 });
    const rows = [...waiting({ after: ["orchard", "pond"] }), { ...pond, state: "running" }];
    expect(go({ ...two, rows, prds: 2 }).action).toBe("none");
    expect(go({ ...onOrchard, rows: [] }).action).toBe("none");
  });

  it("comes back on any one of its questions, one that doesn't hold the topic too", () => {
    const facts = { rows: [row("garden", { claimed: 1 })], sessions: [rested({ questions: ["a9", "a10"] })] };
    const soft = { ...question, id: "a10", blocks: "no" };
    expect(go({ ...facts, asks: [question, soft] }).action).toBe("none");
    expect(go({ ...facts, asks: undefined }).action).toBe("none");
    const over = { answeredAt: AT, answer: "yes" };
    for (const asks of [
      [{ ...question, ...over }, soft],
      [question, { ...soft, ...over, defaulted: true }],
      [question, { ...soft, doneAt: AT }],
      [soft],
    ])
      expect(go({ ...facts, asks })).toMatchObject(back);
  });

  it("comes back on its wait's end or its record gone; not while the waits or that one record can't be read", () => {
    const facts = { rows: [row("garden", { claimed: 1 })], sessions: [rested({ waits: ["w1"] })] };
    expect(go({ ...facts, laneWaits: [{ id: "w1", topic: "garden", over: true }] }).action).toBe("none");
    expect(go({ ...facts, laneWaits: undefined }).action).toBe("none");
    expect(go({ ...facts, unreadWaits: ["w1"] }).action).toBe("none");
    expect(go({ ...facts, unreadWaits: ["w2"] })).toMatchObject(back);
  });

  it("stays down beside the slices finished at its end, and comes back on another", () => {
    const facts = { rows: waiting({}, { state: "running" }), prds: 2 };
    const slices = ["garden-1", "garden-2"].map((name, i) => ({ name, branch: `slice/garden/${i + 1}` }));
    const at = (/** @type {string[]} */ finished) =>
      go({
        ...facts,
        sessions: [rested({ after: ["orchard"], slices: finished })],
        worktrees: [tree("garden"), ...slices],
      });
    expect(at(["garden-1", "garden-2"]).action).toBe("none");
    expect(at(["garden-1"])).toMatchObject(back);
  });

  it("comes back on a slice worktree, a message, a new item whatever it waits on, and a go in the mark's second", () => {
    const facts = { rows: waiting({}, { state: "running" }), ...onOrchard, prds: 2 };
    const slice = { name: "garden-1", branch: "slice/garden/1" };
    expect(go({ ...facts, worktrees: [tree("garden"), slice] })).toMatchObject(back);
    expect(go({ ...facts, words: { garden: "m4" } })).toMatchObject(back);
    const fresh = waiting({ waiting: 2, waitingIds: ["B-1", "B-7"], open: 2 }, { state: "running" });
    expect(go({ ...facts, rows: fresh })).toMatchObject(back);
    const given = (/** @type {string} */ at) => ({ garden: { by: "user", why: "go", at } });
    expect(go({ ...facts, waveGo: given(AT) })).toMatchObject(back);
    expect(go({ ...facts, waveGo: given("2027-01-15T01:59:59Z") }).action).toBe("none");
    // An idle end was marked at its own time: a go in that instant came before it.
    const idle = { ...facts, sessions: [ended()], waveGo: given(AT) };
    expect(go(idle).action).toBe("none");
  });

  it("is a death without the mark, a live named wait or not", () => {
    const { idleEnd: _, ...gone } = ended();
    const facts = { rows: [row("garden", { claimed: 1 })], sessions: [{ ...gone, selfEnded: AT }] };
    for (const waitHolds of [{}, { garden: { line: "its wait w1 holds it" } }]) {
      const p = go({ ...facts, waitHolds });
      expect(p).toMatchObject({ action: "reopen", topic: "garden" });
      expect(p).not.toHaveProperty("comeback");
    }
  });
});

// Which worktrees hold a lane (RISA-6014, RISA-6066): one with nobody in it and nothing about to bring somebody back
// holds none, keeps its hot files, and waits its turn once it may come back.
describe("lanes and parked worktrees", () => {
  const row = (/** @type {string} */ topic, more = {}) => ({
    topic,
    state: "running",
    flags: [],
    open: 1,
    waiting: 1,
    waitingIds: ["B-1"],
    ...more,
  });
  /** Garden's worktree with its session dead as SESSION says, and orchard planned. @param {any} [session] @param {any} [over] */
  const facts = (session = {}, { garden = {}, orchard = {}, prds = 1, ...over } = {}) => ({
    now: NOW,
    caps: { ...DEFAULT_CAPS, prds },
    rows: [row("garden", garden), row("orchard", { state: "planned", ...orchard })],
    worktrees: [{ name: "garden", branch: "prd/garden" }],
    sessions: session ? [{ name: "prd-garden", live: false, managed: true, ...session }] : [],
    asks: [],
    ...over,
  });
  const FIX = { flags: ["standing"] };
  const ask = {
    id: "a9",
    kind: "question",
    topic: "garden",
    session: DISPATCH_SESSION,
    askedAt: "2027-01-15T02:00:00Z",
  };
  const parked = (/** @type {any} */ f) => lanesNow(f).parked.has("garden");
  const live = (/** @type {string} */ topic) => ({ name: `prd-${topic}`, live: true, managed: true });

  describe("a parked worktree", () => {
    it.each([
      ["on hold", facts({}, { garden: { flags: ["hold"] } })],
      ["signed off", facts({ bye: NOW })],
      ["landed", facts({}, { landed: { garden: { sha: "aaaaaaaa" } } })],
      ["done, its worktree left", facts({}, { garden: { state: "done" } })],
      ["ended in its rm", facts({ removing: "2027-01-15T02:00:00Z" })],
      ["with nothing waiting", facts({}, { garden: { ...FIX, open: 0, waiting: 0, waitingIds: [] } })],
      [
        "on another's work, by its named wait",
        facts(
          { selfEnded: "2027-01-15T02:00:00Z" },
          { garden: FIX, waitHolds: { garden: { line: "a wait" } } },
        ),
      ],
      ["opened by hand", facts({ managed: false })],
      ["with no session at all", facts(null)],
    ])("holds no lane: %s", (_, f) => {
      expect(parked(f)).toBe(true);
      expect(pick(f)).toMatchObject({ action: "start", topic: "orchard" });
    });

    it.each([
      ["live", facts({ live: true, bye: NOW })],
      ["of unknown state", facts({ unknown: true, bye: NOW })],
      ["crashed, to be reopened", facts()],
      ["being rotated", facts({ rotating: true, rotatingAt: NOW })],
      ["stopped on a usage limit", facts({ stalled: true })],
      ["being resumed", facts({ resuming: true })],
      ["whose wave the lander runs", facts({ lander: "running" })],
      ["on hold with its wave the lander's", facts({ lander: "running" }, { garden: { flags: ["hold"] } })],
      ["whose start failed and is tried again", facts(null, { codexFailed: { "prd-garden": "no" } })],
      ["of sessions nobody listed", { ...facts(), sessions: undefined }],
    ])("is not one that is %s", (_, f) => {
      expect(parked(f)).toBe(false);
      expect(pick(f).action).not.toBe("start");
    });

    it("keeps its hot files", () => {
      const hot = { hot: ["loops/fence.ts"] };
      const p = pick(facts({}, { garden: { flags: ["hold"], ...hot }, orchard: hot }));
      expect(p.action).toBe("none");
      expect(p.reasons.find((r) => r.topic === "orchard")?.why).toContain(
        "shares loops/fence.ts with garden",
      );
    });

    it("frees its lane whatever else holds its reopen: a drain, a machine at its limit", () => {
      const drain = { state: "limited", why: "the week is used up" };
      const wait = { waitHolds: { garden: { line: "a wait" } } };
      const ended = { selfEnded: "2027-01-15T02:00:00Z" };
      const empty = { ...FIX, open: 0, waiting: 0, waitingIds: [] };
      for (const f of [
        facts(ended, { garden: FIX, ...wait, drain }),
        facts({}, { garden: empty, drain }),
        facts({}, { reopens: { "prd-garden": 2 }, asks: [ask], drain }),
      ])
        expect(parked(f)).toBe(true);
      // One a drain alone keeps from its reopen still holds it.
      expect(parked(facts({}, { drain }))).toBe(false);
    });

    it("counts again while git can't tell whether it landed, or ps whether somebody is in it, and still waits its turn after", () => {
      const was = { parkedLanes: ["garden"] };
      const landedUnread = { topics: { garden: "git gave no answer" } };
      const held = { garden: { flags: ["hold"] } };
      for (const f of [
        facts({}, { ...was, landedUnread }),
        facts({}, { ...was, ...held, landedUnread }),
        facts({ unknown: true }, was),
      ]) {
        expect(lanesNow(f)).toMatchObject({ parked: new Set(), unsure: new Set(["garden"]) });
        expect(pick(f).action).toBe("none");
      }
    });

    it("counts while another machine runs its topic, though nobody is in it here, and waits its turn after (RISA-6160)", () => {
      for (const garden of [{ flags: ["hold"] }, {}]) {
        const f = facts({ bye: NOW }, { garden: { ...garden, elsewhere: "pantry" } });
        expect(lanesNow(f)).toMatchObject({ parked: new Set(), unsure: new Set(["garden"]) });
        expect(pick(f).action).toBe("none");
      }
    });

    it("isn't reopened while another machine runs it, however its session ended, and counts for a crash beside it", () => {
      const ours = facts({}, { garden: { elsewhere: "pantry" } });
      expect(pick(ours).action).toBe("none");
      expect(pick(ours).reasons.find((r) => r.topic === "garden")?.why).toContain("pantry runs it");
      expect(lanesNow(ours).unsure).toEqual(new Set(["garden"]));
      // The closer of its done lander wave, too; it comes back once the claim is gone.
      const closer = (/** @type {object} */ over) => pick(facts({ lander: "open" }, { garden: over }));
      expect(closer({ elsewhere: "pantry" }).action).toBe("none");
      expect(closer({})).toMatchObject({ action: "reopen", topic: "garden" });
      // With the hub out only this machine's own claims are known: it comes back by its own, and by no other.
      const known = (/** @type {string[]} */ mine) => {
        const own = mine.map((topic) => ({ project: "bakery", topic, machine: "galley", state: "running" }));
        const claims = /** @type {any} */ ({ claims: own, ownOnly: true });
        return pick(applyClaims(facts({}), claims, { project: "bakery", machine: "galley" }).facts).action;
      };
      expect([known(["garden"]), known([])]).toEqual(["reopen", "none"]);
      // Its lane is taken, so a crash beside it waits for one.
      const f = facts({ bye: NOW }, { garden: { elsewhere: "pantry" } });
      f.rows[1] = row("orchard");
      f.worktrees.push({ name: "orchard", branch: "prd/orchard" });
      f.sessions.push({ ...live("orchard"), live: false });
      expect(pick({ ...f, caps: { ...f.caps, prds: 1 } }).action).toBe("none");
      expect(pick({ ...f, caps: { ...f.caps, prds: 2 } })).toMatchObject({
        action: "reopen",
        topic: "orchard",
      });
    });

    it("counts while its session's record can't be read, and says so (RISA-6161)", () => {
      const f = facts({ managed: undefined, unknown: true, unread: true });
      expect(parked(f)).toBe(false);
      expect(pick(f).action).toBe("none");
      expect(pick(f).reasons.find((r) => r.topic === "garden")?.why).toContain("can't be read");
    });

    it("holds none while its reopen waits on an answer", () => {
      expect(parked(facts({}, { reopens: { "prd-garden": 2 }, asks: [ask] }))).toBe(true);
    });
  });

  describe("a parked worktree that may come back", () => {
    const woke = (/** @type {any} */ over = {}) => {
      const f = facts({}, { parkedLanes: ["garden"], ...over });
      f.rows[1] = row("orchard", over.orchard);
      f.worktrees.push({ name: "orchard", branch: "prd/orchard" });
      f.sessions.push(live("orchard"));
      return f;
    };
    const why = (/** @type {any} */ f) => pick(f).reasons.find((r) => r.topic === "garden")?.why;

    it("waits for a lane at a full cap, and takes the next one before any start", () => {
      expect(pick(woke()).action).toBe("none");
      expect(why(woke())).toContain("1 of 1 running");
      const free = woke({ prds: 2 });
      free.rows.push(row("pond", { state: "planned" }));
      expect(pick(free)).toMatchObject({ action: "reopen", topic: "garden", returns: true });
      // Refused by this machine, it holds up nothing below it.
      const refused = { garden: "the account is full" };
      expect(pick({ ...free, refused })).toMatchObject({ action: "start", topic: "pond" });
      expect(why({ ...free, refused })).toContain("the account is full");
    });

    it("keeps the lane it was given once its launch was tried, one ended idle too", () => {
      const idleEnd = { at: "2027-01-15T02:00:00Z", items: [] };
      for (const session of [{}, { idleEnd }]) {
        const f = facts(session, { codexFailed: { "prd-garden": "no" }, words: { garden: "come back" } });
        expect(parked(f)).toBe(false);
        // Its project's lane is its own; the machine's it asks for again.
        expect(pick(f)).toMatchObject({ action: "reopen", topic: "garden", returns: true });
        // Refused here, it lets another topic go first.
        f.rows[1] = row("orchard", { state: "planned" });
        const refused = { garden: "the account is full" };
        const next = pick({ ...f, caps: { ...DEFAULT_CAPS, prds: 2 }, refused });
        expect(next).toMatchObject({ action: "start", topic: "orchard" });
      }
    });

    it("that died too often is asked about at a full cap: a question takes no lane (RISA-6156)", () => {
      const idleEnd = { at: "2027-01-15T02:00:00Z", items: [] };
      const f = facts({ idleEnd }, { codexFailed: { "prd-garden": "no" }, reopens: { "prd-garden": 2 }, words: { garden: "come back" } }); // prettier-ignore
      f.rows[1] = row("orchard");
      f.worktrees.push({ name: "orchard", branch: "prd/orchard" });
      f.sessions.push(live("orchard"));
      expect(pick(f)).toMatchObject({ action: "ask", topic: "garden" });
    });

    it("never goes over the fixes' share, nor beside a topic that runs alone", () => {
      expect(why(woke({ prds: 2, garden: FIX, orchard: FIX }))).toContain("fixes topics hold 1 of the 1");
      expect(why(woke({ prds: 2, orchard: { flags: ["alone"] } }))).toContain("orchard runs alone");
    });
  });
});
