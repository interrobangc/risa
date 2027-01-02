// The tick's list (tick-list.ts, RISA-5075) read as the tick reads it, with no step taken: every step in
// it once, what stops one, the orders that matter and what each is handed; and the runner (step-list.ts) on fake steps, one of each failure rule.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyClaims } from "../scheduling/claim-steps.ts";
import { claimsNow } from "../scheduling/claims.ts";
import { HubDown } from "../store/hub-db.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { leadAgainStep } from "./step-lead.ts";
import { resumeDecision } from "./resume-decision.ts";
import { takeList } from "./step-list.ts";
import { EARLY, LIST, TIDY_WAITS, choiceOf } from "./tick-list.ts";

const MODE = { dryRun: false, paused: false, limited: false, notLead: null, workOff: null, hubDown: false };
/** One change each to a real tick with nothing in its way. */
const MODES = {
  dry: { dryRun: true },
  paused: { paused: true },
  limited: { limited: true },
  "not lead": { notLead: "Galileo leads it" },
  "work off": { workOff: "the work switch is off" },
  "hub down": { hubDown: true },
};

/** Every line, the ones before the facts first. */
const ALL = [...EARLY, ...LIST];
const lineOf = (/** @type {string} */ name) => ALL.find((l) => l.name === name);
/** The lines that ask for the lease again: one step, on purpose before each later act of the lead's (RISA-5482). */
const AGAIN = LIST.filter((l) => l.step === leadAgainStep).map((l) => l.name);
/** The names of LIST's steps that a tick with nothing in its way takes and this change to it stops. */
const stoppedBy = (/** @type {object} */ more) =>
  LIST.filter(({ step }) => step.runs(MODE) && !step.runs({ ...MODE, ...more })).map((l) => l.name);

/** Not on a dry run, which changes nothing: */
const NOT_DRY = [
  // each would write the state, so the next real tick would take for done what never was;
  ...[
    "memory",
    "counts",
    "tidy clock",
    "machine move",
    "tag proposal",
    "branch push",
    "services",
    "away mode",
  ],
  // it would take a seat, or close a session;
  "seated",
  // each would take or renew the lease;
  ...AGAIN,
  // it would file a report;
  "untaken mail",
  // it tells other sessions of the change;
  "shared backlog",
  "side sessions",
  // it would start the clock of a message to the coordinator;
  "idle queue",
  // each would settle, tidy or answer asks;
  ...["coordinator", "due defaults", "asks tidy", "answers", "keep-alive answers"],
  // each starts a program or a session, or moves something, and has its words on the pick's or the dry words' lines.
  ...["ended inboxes", "release cycle", "resume acts", "start", "reopen", "ask", "tidy", "new release"],
];
/**
 * With the hub down, only these go on: they read and write this machine's files, its processes and the usage
 * readings, or decide from what was read. Anything else starts, plans, asks or writes to the store.
 */
const HUB_DOWN = [
  "shared backlog read",
  ...["memory", "limits", "lead", "seats", "watcher", "claims", "resume", "resuming", "pick", "pick words"],
  "side sessions",
  ...["lane accounts", "lane claims", "branch push", "services", "pickup", "drain", "jobs", "resume acts"],
  "idle marks",
];
/** Not while paused: each would start something, or end what a paused dispatcher leaves as it is. */
const NOT_PAUSED = [
  "finish facts",
  "finish",
  "dead lanes",
  "idle queue",
  "land-idle",
  "lane-idle",
  "release cycle",
  "tidy",
];
/** Not at the usage limit: each would have a session take a turn, or open one. */
const NOT_LIMITED = ["context", "stuck", "session requests", "lane-idle"];
/** Not on a machine that isn't the project's lead: the lead does it, once. */
const LEAD_ONLY = ["tag proposal", "other machines' answers", "new release", "idle queue", "untaken mail"];
/** Not with this machine's work switch off: it would claim a topic to start it. */
const NOT_WORK_OFF = ["claim start"];
/** On every machine, whoever leads: the picking, the claims and this machine's own lanes and sessions. */
const EVERY_MACHINE = [
  ...["ranks", "claims", "claimed", "pick", "claim start", "resume", "resume acts", "start", "reopen"],
  ...[
    "lane claims",
    "lane accounts",
    "watcher",
    "session watch",
    "context",
    "stuck",
    "machine move",
    "branch push",
    "away mode",
  ],
];

/** What must come before what, and why. @type {[string, string, string][]} */
const ORDER = [
  ["hold", "pick", "a pause lifted this tick picks this tick"],
  ["answers", "pick", "an answered question holds its topic no more"],
  ["claims", "pick", "a topic another machine runs is never picked here"],
  ["limits", "start account", "the account is chosen by the readings"],
  ["lead", "claims", "the claims are read for the machine the lead step named"],
  ["claimed", "pick", "another machine's claim is applied before the pick, on every machine"],
  ["pick", "claim start", "the claim is made for the pick's topic, before its start"],
  ["claim start", "start", "nothing starts that its claim refused"],
  ["finish facts", "resume", "a topic it finds unread isn't resumed"],
  ["claims", "resume", "a topic another machine runs isn't resumed here"],
  ["finish facts", "pick", "a topic it finds unread is neither reopened nor what a start waited on"],
  ["finish facts", "claimed", "every copy of the facts has what it found"],
  ["resuming", "pick", "a session about to resume is no death to the pick"],
  ...["start", "reopen", "ask", "resume acts"].map(
    (act) => /** @type {[string, string, string]} */ (["pick", act, "the choice comes before its act"]),
  ),
];

/** A line's `takes` on RESULTS, in a tick given GIVEN. */
const takes = (/** @type {string} */ name, /** @type {object} */ results, /** @type {any} */ more = {}) => {
  const line = LIST.find((l) => l.name === name);
  const { given = {}, env = {}, acted = [], facts = {}, state = {}, gate = { busy: false } } = more;
  const g = { state, gate, facts: { rows: [], worktrees: [], ...facts } };
  return line?.takes(/** @type {any} */ ({ given, env, g, results, acted: new Set(acted) }));
};
const claims = {
  claimsTarget: { project: "tidal", store: "s" },
  claimsRead: { claims: [] },
  lanes: [],
  gates: {},
};
const next = (/** @type {object} */ choice, laneCare = false) => ({
  next: { choice: { reasons: [], ...choice }, pickReasons: [], laneCare },
});

describe("the tick's list", () => {
  it("has every step of the folder, each once but the lease's, which is asked for again", async () => {
    const files = readdirSync(import.meta.dirname).filter(
      (f) => /^step-.*\.ts$/.test(f) && !/fixture/.test(f),
    );
    const modules = await Promise.all(
      files.map((f) => import(/* @vite-ignore */ join(import.meta.dirname, f))),
    );
    /** @type {(v: any) => boolean} */
    const isStep = (v) => typeof v?.runs === "function" && typeof v.step === "function" && "fails" in v;
    const steps = modules.flatMap((m) => Object.values(m).filter(isStep));
    const listed = ALL.map((l) => l.step);
    // A step written and in no line would never be taken, with nothing said.
    expect(steps.filter((s) => !listed.includes(s)).map((s) => s.name)).toEqual([]);
    expect(AGAIN.length).toBeGreaterThan(1);
    expect(new Set(listed).size).toBe(ALL.length - (AGAIN.length - 1));
    expect(new Set(ALL.map((l) => l.name)).size).toBe(ALL.length);
    for (const name of TIDY_WAITS) expect(LIST.find((l) => l.name === name)?.acts, name).toBe(true);
  });

  it("stops what each kind of tick must not do", () => {
    const sorted = (/** @type {string[]} */ names) => [...names].sort();
    expect(sorted(stoppedBy(MODES.dry))).toEqual(sorted(NOT_DRY));
    expect(sorted(stoppedBy(MODES.paused))).toEqual(sorted(NOT_PAUSED));
    expect(sorted(stoppedBy(MODES.limited))).toEqual(sorted(NOT_LIMITED));
    expect(sorted(stoppedBy(MODES["not lead"]))).toEqual(sorted(LEAD_ONLY));
    expect(sorted(stoppedBy(MODES["work off"]))).toEqual(sorted(NOT_WORK_OFF));
    // Another machine's lead stops nothing a machine does for its own lanes.
    for (const name of EVERY_MACHINE)
      expect(lineOf(name)?.step.runs({ ...MODE, ...MODES["not lead"] }), name).toBe(true);
    const on = LIST.filter(({ step }) => step.runs(MODE) && step.runs({ ...MODE, hubDown: true }));
    expect(sorted(on.map((l) => l.name))).toEqual(sorted(HUB_DOWN));
    // The three a plain tick has no use for: the words of a dry run, and the lift of a pause.
    const never = LIST.filter(({ step }) => !step.runs(MODE)).map((l) => l.name);
    expect(sorted(never)).toEqual(["dry words", "hold", "hold words"]);
    expect(["dry words", "hold words"].every((n) => lineOf(n)?.step.runs({ ...MODE, dryRun: true }))).toBe(
      true,
    );
    expect(lineOf("hold")?.step.runs({ ...MODE, paused: true })).toBe(true);
  });

  it("keeps the orders a wrong one would act on", () => {
    const at = (/** @type {string} */ name) => LIST.findIndex((l) => l.name === name);
    for (const [first, then, why] of ORDER) {
      expect(at(first), first).toBeGreaterThan(-1);
      expect(at(first), `${first} before ${then}: ${why}`).toBeLessThan(at(then));
    }
    // The pin's bump lands a commit of its own: with everything else said and done.
    expect(LIST.at(-1)?.name).toBe("new release");
  });

  it("hands each step only what a step before it gives, on every kind of tick it runs on", () => {
    /** Anything a step may have given: each of its fields is another, but the two that end a `takes` early. */
    const given = /** @type {any} */ (
      new Proxy(() => given, {
        get: (_, k) => (k === "laneCare" ? false : typeof k === "symbol" ? undefined : given),
      })
    );
    const changes = Object.values(MODES);
    for (let bits = 0; bits < 2 ** changes.length; bits++) {
      const mode = Object.assign({ ...MODE }, ...changes.filter((_, i) => bits & (1 << i)));
      /** @type {Record<string, any>} */
      const results = {};
      for (const { name, step, takes, as } of LIST) {
        if (!step.runs(mode)) continue;
        const t = /** @type {any} */ ({ given, env: {}, g: given, results, acted: new Set() });
        expect(() => takes(t), `${name}, on a tick with ${JSON.stringify(mode)}`).not.toThrow();
        if (as) results[as] = given;
      }
    }
  });

  it("does with a failure one of the three things written", () => {
    expect(ALL.filter((l) => !["said", "throws", "ends"].includes(l.step.fails))).toEqual([]);
  });

  it("is where the tick alone gets its steps", () => {
    const tick = readFileSync(join(import.meta.dirname, "tick.ts"), "utf8");
    const values = Array.from(tick.matchAll(/^import (?!type)\{?([^;]*?)\}? from "([^"]+)"/gm), (m) => m[1]);
    expect(values.join(" ")).toContain("LIST");
    expect(values.join(" ").match(/\w+Step\b|takeStep/g)).toBeNull();
  });

  it("hands the lead's steps nothing on a machine that isn't the lead, and every machine its claims and its pick", () => {
    const parts = ["claimIn", "answersStep", "applyRanks", "ranksNow"];
    const given = { home: {}, fleet: Object.fromEntries(parts.map((p) => [p, () => {}])) };
    const leads = { lead: { holds: true, me: "Ada" }, limits: { acct: { account: "a" } }, claims };
    const follows = { ...leads, lead: { holds: false, me: "Ada" } };
    // No lease in use (a project whose claims aren't on the hub): all of it runs here, as on one machine.
    const alone = { ...leads, lead: { holds: null, me: "Ada" } };
    const results = { ...next({ action: "none" }), opens: {} };
    for (const name of ["other machines' answers", "digest"]) {
      expect(takes(name, { ...leads, ...results }, { given }), name).not.toBeNull();
      expect(takes(name, { ...alone, ...results }, { given }), name).not.toBeNull();
      expect(takes(name, { ...follows, ...results }, { given }), name).toBeNull();
    }
    for (const name of ["ranks", "claimed", "claim start", "lane claims"])
      for (const at of [leads, follows, alone])
        expect(takes(name, { ...at, ...results }, { given }), name).not.toBeNull();
    // A fleet without the part has nothing to take it with.
    for (const name of ["other machines' answers", "ranks"])
      expect(takes(name, { ...leads, ...results }, { given: { home: {}, fleet: {} } }), name).toBeNull();
    const unread = { ...leads, claims: { ...claims, claimsRead: null } };
    expect(takes("lane claims", { ...unread, ...results }, { given })).toBeNull();
    // The landed claims go on the lead alone; the unblock is the lead's, or anyone's with no lease in use.
    expect(takes("lane claims", { ...follows, ...results }, { given })).toMatchObject({ lead: false });
    expect(takes("unblock", follows, { given })).toMatchObject({ holds: false });
  });

  it("tells the claim's step that the lanes' step failed, and what it found where it didn't (RISA-6261)", () => {
    const real = (/** @type {string} */ name) => /** @type {any} */ (lineOf(name));
    /** What the claim's step is handed after a lanes' step that does LANES. */
    const handed = (/** @type {() => string[]} */ lanes) => {
      /** @type {any} */
      const results = { lead: { me: "Ada" }, limits: { acct: {} }, claims, ...next({ action: "none" }) };
      /** @type {any} */
      let got;
      const list = [
        { ...real("lane accounts"), step: { ...real("lane accounts").step, step: lanes } },
        { ...real("claim start"), step: { ...real("claim start").step, step: (_f, e) => void (got = e) } },
      ];
      takeList(/** @type {any} */ (list), {
        facts: () => ({ mode: MODE }),
        taken: () => ({ given: {}, env: {}, g: { facts: { rows: [], worktrees: [] } }, results }),
        keep: (name, result) => void (results[name] = result),
        say: () => {},
      });
      return got.unclaimed;
    };
    expect(handed(() => ["work"])).toEqual(["work"]);
    expect(handed(() => expect.unreachable("the accounts' lock is held"))).toBeNull();
  });

  it("goes by what was last told of the shared chat on a tick that couldn't read it (RISA-1426)", () => {
    const lead = { holds: true, me: "Ada" };
    const results = { ...next({ action: "none" }), lead, limits: { acct: { account: "a" } }, claims };
    const more = {
      given: { home: {}, fleet: { digestStep: () => {} } },
      state: { shared: { on: true, main: "oven" } },
    };
    expect(takes("shared backlog", results, more)).toMatchObject({ shared: null });
    const read = { ...results, shared: { on: false } };
    expect(takes("shared backlog", read, more)).toMatchObject({ shared: { on: false } });
  });

  it("resumes no topic another machine may run: by its claim, and with the hub out only on this one's own (RISA-6160)", () => {
    const NOW = Date.parse("2027-01-15T12:00:00Z");
    const claimed = (/** @type {string} */ topic, /** @type {string} */ machine) => ({ project: "bakery", topic, machine, account: null, at: "", renewedAt: "", state: "running" }); // prettier-ignore
    const list = { v: 1, claims: [claimed("garden", "pantry"), claimed("orchard", "galley")] };
    const dir = testTempDir("tick-list-claims-");
    const read = (/** @type {() => any} */ hub) => claimsNow({ hub, dir, machine: "galley", log: () => {} });
    const down = () => {
      throw new HubDown("connect ECONNREFUSED 127.0.0.1:1");
    };
    const topics = ["garden", "orchard", "pond"];
    const facts = {
      rows: topics.map((topic) => ({ topic, state: "running" })),
      worktrees: topics.map((topic) => ({ name: topic, branch: `prd/${topic}` })),
    };
    /** Each topic's session, stopped on a limit that has reset, by what the resume is handed: what it does with it. */
    const resumes = (
      /** @type {any} */ claimsRead,
      live = false,
      target = /** @type {any} */ ({ project: "bakery" }),
      backlog = facts.rows,
    ) => {
      const results = {
        lead: { holds: null, me: "galley" },
        limits: { resumeDrain: { state: "normal", why: "" } },
        claims: { claimsTarget: target, claimsRead },
      };
      const { rows } = /** @type {any} */ (
        takes("resume", results, {
          given: { home: {}, fleet: { applyClaims } },
          facts: { ...facts, rows: backlog },
        })
      );
      const one = (/** @type {string} */ topic) =>
        resumeDecision({
          marks: [],
          sessions: [{ name: `prd-${topic}`, live, managed: true, pid: 41 }],
          worktrees: facts.worktrees,
          rows,
          claimed: { [`prd-${topic}`]: { at: NOW, since: NOW - 1000, pid: 41, error: "limited" } },
          drain: { state: "normal", why: "" },
          now: NOW,
        }).acts.length > 0;
      return topics.filter(one);
    };
    expect(resumes(read(() => list))).toEqual(["orchard", "pond"]);
    // The hub out, or the claims unread: neither ended nor opened unless this machine's own claim says so.
    for (const live of [false, true]) {
      expect(resumes(read(down), live)).toEqual(["orchard"]);
      expect(resumes(null, live)).toEqual([]);
      // The backlog unread too, which leaves no rows.
      expect(resumes(read(down), live, undefined, [])).toEqual(["orchard"]);
    }
    // A project with no store has no other machine.
    expect(resumes(null, false, null)).toEqual(topics);
  });

  it("takes one act for the choice, the last one made of it", () => {
    const acts = ["start", "reopen", "ask"];
    const taken = (/** @type {string} */ action) => {
      const results = { ...next({ action, topic: "a" }), limits: { acct: {} }, claims, opens: {} };
      return acts.filter((name) => takes(name, results));
    };
    expect(["start", "plan", "reopen", "ask", "resume", "none"].map(taken)).toEqual([
      ["start"],
      ["start"],
      ["reopen"],
      ["ask"],
      [],
      [],
    ]);
    // A start its claim refused is no start: the choice is what the claim step left.
    const started = { start: false, choice: { action: "none", why: "claimed elsewhere", reasons: [] } };
    const refused = /** @type {any} */ ({ ...next({ action: "start", topic: "b" }), started });
    expect(choiceOf({ results: refused }).action).toBe("none");
    expect(takes("start", { ...refused, limits: { acct: {} }, claims, opens: {} })).toBeNull();
  });

  it("holds the tidy behind an opened session", () => {
    const quiet = next({ action: "none" });
    expect(takes("tidy", quiet, { acted: ["drain", "finish"] })).toEqual({ action: "none", busy: false });
    expect(takes("tidy", quiet, { acted: ["session watch"] })).toEqual({ action: "none", busy: true });
  });
});

/** Done once per project, by whoever has the dispatcher's seat: the hub refuses each once that was taken over. */
const ONCE = [
  ...["tag proposal", "other machines' answers", "untaken mail", "shared backlog", "digest", "unblock"],
  ...["idle queue", "session requests", "session watch", "new release"],
];

describe("taking a list", () => {
  /** Takes fake steps on a tick; each is a line's name, and what else it is. @param {any[]} fakes */
  const take = (fakes, once = (/** @type {() => any} */ act) => act()) => {
    /** @type {string[]} */ const lines = [];
    /** @type {Record<string, unknown>} */ const kept = {};
    const list = fakes.map(({ name, runs = () => true, fails = "said", step, ...line }) => ({
      name,
      takes: () => ({}),
      ...line,
      step: {
        name,
        runs,
        fails,
        step: step ?? ((/** @type {any} */ _f, /** @type {any} */ _e, say) => say(name)),
      },
    }));
    const how = {
      facts: () => ({ mode: MODE }),
      taken: (/** @type {Set<string>} */ acted) => ({ acted }),
      keep: (/** @type {any} */ name, /** @type {unknown} */ result) => void (kept[name] = result),
      say: (/** @type {string} */ l) => void lines.push(l),
      once,
    };
    let thrown = null;
    let took = null;
    try {
      took = takeList(/** @type {any} */ (list), how);
    } catch (e) {
      thrown = /** @type {Error} */ (e).message;
    }
    return { lines, kept, thrown, ended: took?.ended, acted: [...(took?.acted ?? [])] };
  };
  const failing = (/** @type {string} */ fails, /** @type {Error} */ error) => ({
    name: "oven",
    fails,
    as: "heat",
    step(/** @type {any} */ _f, /** @type {any} */ _e, /** @type {any} */ say) {
      say("oven: lit");
      throw error;
    },
  });
  const after = { name: "after" };

  it("does what each failure rule says, of an ordinary error and of a hub that went down", () => {
    const gas = new Error("no gas");
    const hub = new HubDown("no hub");
    for (const e of [gas, hub]) {
      const said = take([failing("said", e), after]);
      expect(said).toMatchObject({
        lines: ["oven: lit", `oven: ${e.message}`, "after"],
        ended: false,
        kept: {},
      });
      expect(take([failing("throws", e), after])).toMatchObject({ lines: ["oven: lit"], thrown: e.message });
    }
    expect(take([failing("ends", gas), after])).toMatchObject({ lines: ["oven: lit"], thrown: "no gas" });
    expect(take([failing("ends", hub), after])).toMatchObject({
      lines: ["oven: lit", "asks: the hub went down mid-tick (no hub); this tick ends here"],
      thrown: null,
      ended: true,
    });
  });

  it("takes a line done once per project as the seat's launch, any other not, and ends those alone once it was replaced", () => {
    /** @type {string[]} */ const as = [];
    let launch = "none";
    const once = (/** @type {() => any} */ act) => {
      launch = "d1";
      try {
        return act();
      } finally {
        launch = "none";
      }
    };
    const lost = Object.assign(new Error("replaced in its seat"), { name: "SeatLost" });
    const noted = (/** @type {string} */ name, more = {}) => ({
      name,
      step: () => void as.push(`${name}:${launch}`),
      ...more,
    });
    const refused = { once: true, step: () => expect.unreachable("it was refused") };
    for (const fails of ["said", "throws", "ends"]) {
      as.length = 0;
      const { lines, thrown } = take(
        [
          noted("first", { once: true }),
          noted("own"),
          { ...failing(fails, lost), once: true },
          { name: "later", ...refused },
          noted("after"),
        ],
        once,
      );
      expect([as, thrown], fails).toEqual([["first:d1", "own:none", "after:none"], null]);
      expect(
        lines.filter((l) => l.includes("replaced")),
        fails,
      ).toHaveLength(1);
    }
    expect(
      LIST.filter((l) => l.once)
        .map((l) => l.name)
        .sort(),
    ).toEqual([...ONCE].sort());
  });

  it("keeps the words held back for the pick's: the resume's, then the lead's", () => {
    const { lines } = take([
      { name: "lead", held: "lead" },
      { name: "early" },
      { name: "resume", held: "resume" },
      { name: "pick", opens: true },
      after,
    ]);
    expect(lines).toEqual(["early", "pick", "resume", "lead", "after"]);
  });

  it("takes no step whose condition says no, or that has nothing to take, asking the first before the second", () => {
    const { lines, kept } = take([
      { name: "stopped", runs: () => false, takes: () => expect.unreachable() },
      { name: "nothing", takes: () => null },
      { name: "kept", as: "x", step: () => 0 },
      { name: "null", as: "y", step: () => null },
    ]);
    expect([lines, kept]).toEqual([[], { x: 0 }]);
  });

  it("counts as acted what a line that counts returned true for, or said so in", () => {
    const step = (/** @type {unknown} */ result) => () => result;
    const { acted } = take([
      { name: "a", acts: true, step: step(true) },
      { name: "b", acts: true, step: step({ acted: true }) },
      { name: "c", acts: true, step: step(false) },
      { name: "d", step: step(true) },
    ]);
    expect(acted).toEqual(["a", "b"]);
  });
});
