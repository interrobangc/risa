// The tick's list (tick-list.ts, RISA-5075) read as the tick reads it, with no step taken: its names in order, what
// stops each step and what its failure does; and the runner (step-list.ts) on fake steps, one of each failure rule.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HubDown } from "../store/hub-db.ts";
import { takeList } from "./step-list.ts";
import { EARLY, LIST, TIDY_WAITS, choiceOf } from "./tick-list.ts";

const MODE = { dryRun: false, paused: false, limited: false, homeBlocked: null, hubDown: false };
/** One change each to a real tick with nothing in its way. */
const MODES = {
  dry: { dryRun: true },
  paused: { paused: true },
  limited: { limited: true },
  away: { homeBlocked: "Galileo has it" },
  "hub down": { hubDown: true },
};

/** What stops LINE's step, by its own condition, and what its failure does. @param {(typeof LIST)[number] | (typeof EARLY)[number]} line */
const ruleOf = ({ name, step }) => {
  const runs = (/** @type {object} */ more) => step.runs({ ...MODE, ...more });
  const modes = Object.entries(MODES);
  if (runs({})) return [name, modes.flatMap(([m, more]) => (runs(more) ? [] : [m])).join(", "), step.fails];
  return [name, modes.flatMap(([m, more]) => (runs(more) ? [`only ${m}`] : [])).join(", "), step.fails];
};

/** Each step in order: its name, what stops it, and its failure: a line and on, thrown, or the tick's end with the hub's. */
const BEFORE_THE_FACTS = [
  ["outage check", "dry", "said"],
  ["asks queue", "", "throws"],
  ["pause sync", "dry", "throws"],
  ["cut-off starts", "dry", "throws"],
];
const ON_THE_FACTS = [
  ["memory", "dry", "throws"],
  ["coordinator", "dry, hub down", "throws"],
  ["hold", "only paused", "throws"],
  ["due defaults", "dry, hub down", "ends"],
  ["asks tidy", "dry, hub down", "said"],
  ["ask fallback", "dry, hub down", "said"],
  ["answers", "dry, hub down", "ends"],
  ["counts", "dry, hub down", "throws"],
  ["keep-alive answers", "dry, hub down", "ends"],
  ["tidy clock", "dry, hub down", "throws"],
  ["limits", "", "throws"],
  ["start account", "hub down", "throws"],
  ["login", "hub down", "said"],
  ["account state", "hub down", "throws"],
  ["home", "", "throws"],
  ["machine move", "dry, hub down", "throws"],
  ["tag proposal", "dry, away, hub down", "throws"],
  ["move notice", "hub down", "throws"],
  ["watcher", "", "throws"],
  ["other machines' answers", "hub down", "said"],
  ["ranks", "hub down", "throws"],
  ["claims", "", "throws"],
  ["claimed", "hub down", "throws"],
  ["resume", "", "said"],
  ["resuming", "", "throws"],
  ["stalled", "hub down", "throws"],
  ["pick", "", "throws"],
  ["home start", "away, hub down", "throws"],
  ["placing", "paused, hub down", "throws"],
  ["hold words", "only dry", "throws"],
  ["pick words", "", "throws"],
  ["digest", "hub down", "said"],
  ["machine record", "hub down", "said"],
  ["unblock", "hub down", "said"],
  ["lane accounts", "", "said"],
  ["lane claims", "", "said"],
  ["pickup", "", "throws"],
  ["drain", "", "said"],
  ["jobs", "", "said"],
  ["lander", "hub down", "throws"],
  ["swap reopen", "hub down", "said"],
  ["context", "limited, hub down", "said"],
  ["stuck", "limited, hub down", "said"],
  ["push helpers", "dry, hub down", "said"],
  ["push", "limited, hub down", "said"],
  ["finish", "paused, hub down", "said"],
  ["dead lanes", "paused, hub down", "said"],
  ["land-idle", "paused, hub down", "said"],
  ["inbox trust", "hub down", "throws"],
  ["inbox report", "hub down", "said"],
  ["tender wait", "hub down", "said"],
  ["keep-alive", "hub down", "throws"],
  ["release cycle", "dry, paused, away, hub down", "said"],
  ["session watch", "hub down", "said"],
  ["session requests", "limited, hub down", "said"],
  ["dry words", "only dry", "throws"],
  ["resume acts", "dry", "said"],
  ["start", "dry, hub down", "throws"],
  ["hotfix", "dry, hub down", "throws"],
  ["reopen", "dry, hub down", "throws"],
  ["ask", "dry, hub down", "throws"],
  ["tidy", "dry, paused, hub down", "throws"],
  ["pin bump", "dry, away, hub down", "throws"],
];

/** A line's `takes` on RESULTS, in a tick given GIVEN. */
const takes = (/** @type {string} */ name, /** @type {object} */ results, /** @type {any} */ more = {}) => {
  const line = LIST.find((l) => l.name === name);
  const { given = {}, env = {}, acted = [], facts = {} } = more;
  const g = { facts: { rows: [], worktrees: [], ...facts } };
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
  it("has each step once, in order, with what stops it and what its failure does", () => {
    expect(EARLY.map(ruleOf)).toEqual(BEFORE_THE_FACTS);
    expect(LIST.map(ruleOf)).toEqual(ON_THE_FACTS);
    const names = [...EARLY, ...LIST].map((l) => l.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of TIDY_WAITS) expect(LIST.find((l) => l.name === name)?.acts, name).toBe(true);
  });

  it("is where the tick alone gets its steps", () => {
    const tick = readFileSync(join(import.meta.dirname, "tick.ts"), "utf8");
    const values = Array.from(tick.matchAll(/^import (?!type)\{?([^;]*?)\}? from "([^"]+)"/gm), (m) => m[1]);
    expect(values.join(" ")).toContain("LIST");
    expect(values.join(" ").match(/\w+Step\b|takeStep/g)).toBeNull();
  });

  it("leaves out what the project's home elsewhere, or no claim read, has nothing for", () => {
    const parts = ["homeStep", "claimIn", "answersStep", "applyRanks", "ranksNow"];
    const given = { home: {}, fleet: Object.fromEntries(parts.map((p) => [p, () => {}])) };
    const here = { home: { holds: true, homeMe: "Ada" }, limits: { acct: { account: "a" } }, claims };
    const gone = { ...here, home: { holds: false, homeMe: "Ada" } };
    for (const name of ["other machines' answers", "ranks", "claimed", "digest", "home start"]) {
      const results = { ...next({ action: "none" }), opens: {} };
      expect(takes(name, { ...here, ...results }, { given }), name).not.toBeNull();
      expect(takes(name, { ...gone, ...results }, { given }), name).toBeNull();
    }
    // A fleet without the part has nothing to take it with.
    for (const name of ["other machines' answers", "ranks", "home start"])
      expect(
        takes(name, { ...here, ...next({ action: "none" }) }, { given: { home: {}, fleet: {} } }),
        name,
      ).toBeNull();
    const unread = { ...here, claims: { ...claims, claimsRead: null } };
    expect(takes("lane claims", { ...unread, ...next({ action: "none" }) }, { given })).toBeNull();
  });

  it("places a start only away from the home, with nothing draining and no claimed lane cared for", () => {
    const parts = ["placeTick", "queueNow", "hereOf", "claimIn", "dropIn", "readinessOf"];
    const given = { fleet: Object.fromEntries(parts.map((p) => [p, () => {}])) };
    const results = { home: { away: true, homeMe: "Ada" }, claims, opens: {}, ...next({ action: "none" }) };
    expect(takes("placing", results, { given })).toMatchObject({ machine: "Ada" });
    expect(takes("placing", { ...results, home: { away: false } }, { given })).toBeNull();
    expect(takes("placing", { ...results, ...next({ action: "none" }, true) }, { given })).toBeNull();
    const draining = { given, facts: { drain: { state: "draining" } } };
    expect(takes("placing", results, draining)).toBeNull();
    expect(takes("placing", results, { given, facts: { loginHeld: { prd: "logged out" } } })).toBeNull();
  });

  it("takes one act for the choice, the last one made of it", () => {
    const acts = ["start", "hotfix", "reopen", "ask"];
    const taken = (/** @type {string} */ action) => {
      const results = { ...next({ action, topic: "a" }), limits: { acct: {} }, claims, opens: {} };
      return acts.filter((name) => takes(name, results));
    };
    expect(["start", "plan", "hotfix", "reopen", "ask", "resume", "none"].map(taken)).toEqual([
      ["start"],
      ["start"],
      ["hotfix"],
      ["reopen"],
      ["ask"],
      [],
      [],
    ]);
    const placed = { topic: "b", choice: { action: "start", topic: "b", reasons: [] } };
    expect(choiceOf({ results: /** @type {any} */ ({ ...next({ action: "none" }), placed }) }).topic).toBe(
      "b",
    );
  });

  it("holds the tidy behind an opened session, and the pin behind the tidy and a machine with no releases", () => {
    const quiet = next({ action: "none" });
    expect(takes("tidy", quiet, { acted: ["drain", "finish"] })).toEqual({ action: "none", busy: false });
    expect(takes("tidy", quiet, { acted: ["session watch"] })).toEqual({ action: "none", busy: true });
    const given = { releasesGiven: true };
    expect(takes("pin bump", {}, { given })).not.toBeNull();
    expect(takes("pin bump", { tidied: true }, { given })).toBeNull();
  });
});

describe("taking a list", () => {
  /** Takes fake steps on a tick; each is a line's name, and what else it is. @param {any[]} fakes */
  const take = (fakes) => {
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

  it("keeps the words held back for the pick's: the resume's, then the home's", () => {
    const { lines } = take([
      { name: "home", held: "home" },
      { name: "early" },
      { name: "resume", held: "resume" },
      { name: "pick", opens: true },
      after,
    ]);
    expect(lines).toEqual(["early", "pick", "resume", "home", "after"]);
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
