// The tick's list (tick-list.ts, RISA-5075) read as the tick reads it, with no step taken: every step in
// it once, what stops one, the orders that matter and what each is handed; and the runner (step-list.ts) on fake steps, one of each failure rule.
import { readFileSync, readdirSync } from "node:fs";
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

/** Every line, the ones before the facts first. */
const ALL = [...EARLY, ...LIST];
const lineOf = (/** @type {string} */ name) => ALL.find((l) => l.name === name);
/** The names of LIST's steps that a tick with nothing in its way takes and this change to it stops. */
const stoppedBy = (/** @type {object} */ more) =>
  LIST.filter(({ step }) => step.runs(MODE) && !step.runs({ ...MODE, ...more })).map((l) => l.name);

/** Not on a dry run, which changes nothing: */
const NOT_DRY = [
  // each would write the state, so the next real tick would take for done what never was;
  ...["memory", "counts", "tidy clock", "machine move", "tag proposal"],
  // each would settle, tidy or answer asks;
  ...["coordinator", "due defaults", "asks tidy", "ask fallback", "answers", "keep-alive answers"],
  // each starts a program or a session, or moves something, and has its words on the pick's or the dry words' lines.
  ...["push helpers", "release cycle", "resume acts", "start", "hotfix", "reopen", "ask", "tidy", "pin bump"],
];
/**
 * With the hub down, only these go on: they read and write this machine's files, its processes and the usage
 * readings, or decide from what was read. Anything else starts, plans, asks or writes to the store.
 */
const HUB_DOWN = [
  ...["memory", "limits", "home", "watcher", "claims", "resume", "resuming", "pick", "pick words"],
  ...["lane accounts", "lane claims", "pickup", "drain", "jobs", "resume acts"],
];
/** Not while paused: each would start something, or end what a paused dispatcher leaves as it is. */
const NOT_PAUSED = ["placing", "finish", "dead lanes", "land-idle", "lane-idle", "release cycle", "tidy"];
/** Not at the usage limit: each would have a session take a turn, or open one. */
const NOT_LIMITED = ["context", "stuck", "push", "session requests", "lane-idle"];
/** Not away from the project's home: the home does it, once. */
const HOME_ONLY = ["tag proposal", "home start", "release cycle", "pin bump"];

/** What must come before what, and why. @type {[string, string, string][]} */
const ORDER = [
  ["hold", "pick", "a pause lifted this tick picks this tick"],
  ["answers", "pick", "an answered question holds its topic no more"],
  ["claims", "pick", "a topic another machine runs is never picked here"],
  ["limits", "start account", "the account is chosen by the readings"],
  ["home", "machine move", "a moved home is seen before its machine is"],
  ["resuming", "pick", "a session about to resume is no death to the pick"],
  ...["start", "hotfix", "reopen", "ask", "resume acts"].map(
    (act) => /** @type {[string, string, string]} */ (["pick", act, "the choice comes before its act"]),
  ),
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
  it("has every step of the folder, each once", async () => {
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
    expect(new Set(listed).size).toBe(ALL.length);
    expect(new Set(ALL.map((l) => l.name)).size).toBe(ALL.length);
    for (const name of TIDY_WAITS) expect(LIST.find((l) => l.name === name)?.acts, name).toBe(true);
  });

  it("stops what each kind of tick must not do", () => {
    const sorted = (/** @type {string[]} */ names) => [...names].sort();
    expect(sorted(stoppedBy(MODES.dry))).toEqual(sorted(NOT_DRY));
    expect(sorted(stoppedBy(MODES.paused))).toEqual(sorted(NOT_PAUSED));
    expect(sorted(stoppedBy(MODES.limited))).toEqual(sorted(NOT_LIMITED));
    expect(sorted(stoppedBy(MODES.away))).toEqual(sorted(HOME_ONLY));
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
    expect(LIST.at(-1)?.name).toBe("pin bump");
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
