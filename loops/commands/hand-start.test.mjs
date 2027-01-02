// The gate of a start by hand (hand-start.ts, RISA-6299) against a hub held in memory: its claims edited by the
// hub's own rules (scheduling/claim-rules.ts), its machine records given. No worktree, no git, no session: a start's
// order of steps through the front door is arms-logic.test.mjs's.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { claimTopic, drop } from "../scheduling/claim-rules.ts";
import { HubDown } from "../store/hub-db.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { handStart, keepFor, needsRefusal } from "./hand-start.ts";

const SAMPLE = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const OLD = "2026-12-01T09:00:00.000Z";
const claim = (/** @type {string} */ topic, /** @type {string} */ machine, extra = {}) => ({
  ...{ project: "bakery", topic, machine, account: null, at: OLD, renewedAt: OLD, state: "running" },
  ...extra,
});
/** NAME's record: it offers TAGS, and works on the bakery unless READY is false. */
const record = (/** @type {string} */ name, /** @type {string[]} */ tags, ready = true) => ({
  v: 1,
  machine: name,
  at: new Date().toISOString(),
  tags,
  projects: [{ project: "bakery", ready, why: [] }],
});

/**
 * A project on the machine galley, which offers TAGS: FLAGS each topic's row's (null: unread), CLAIMS and MACHINES
 * the hub's (HUB "down": it doesn't answer), STORE false: none is configured.
 * @param {{ tags?: string[], flags?: Record<string, string[] | null>, claims?: any[], machines?: any[], hub?: "up" | "down", store?: boolean }} [o]
 */
function bakery({ tags = [], flags = {}, claims = [], machines = [], hub = "up", store = true } = {}) {
  const root = testTempDir("hand-start-");
  const machineFile = join(root, "machine.json");
  writeFileSync(machineFile, JSON.stringify({ repos: [{ path: root }], tags }));
  let held = /** @type {any} */ ({ v: 1, claims });
  const edits = /** @type {any[]} */ ([]);
  const at = {
    main: root,
    loops: join(root, ".loops"),
    config: {
      ...SAMPLE,
      name: "bakery",
      inbox: store ? { repo: join(root, `store-${Math.random()}.git`) } : undefined,
    },
    env: childEnv({
      PATH: process.env.PATH,
      HOME: join(root, "home"),
      RISA_MACHINE_NAME: "galley",
      RISA_MACHINE_CONFIG: machineFile,
      RISA_INBOX_STORE: join(root, "clones"),
    }),
    flags: (/** @type {string} */ topic, /** @type {boolean} */ finished) => {
      const key = finished && !(topic in flags) ? `${topic} (archived)` : topic;
      return key in flags ? (flags[key] ?? null) : [];
    },
    hub: (/** @type {string} */ op, /** @type {any} */ args) => {
      if (hub === "down") throw new HubDown("connect ECONNREFUSED 127.0.0.1:1");
      if (op === "claims.list") return held;
      if (op === "records.list")
        return machines.map((m) => ({ kind: "machine", key: m.machine, record: m, at: m.at }));
      if (op !== "claims.edit") throw new Error(`the test hub has no ${op}`);
      edits.push([args.edit, args.args]);
      const rule = { claim: claimTopic, drop }[/** @type {"claim" | "drop"} */ (args.edit)];
      const r = rule(held, { project: args.project, ...args.args });
      const written = r.claims === held ? 0 : 1;
      held = r.claims;
      return { holder: r.holder, written };
    },
  };
  return { at, edits, claims: () => held.claims, root };
}
const LANE = /** @type {const} */ ({ kind: "lane" });
const whyOf = (/** @type {any} */ r) => {
  expect(r.ok).toBe(false);
  return r.why;
};

describe("a start by hand (RISA-6299)", () => {
  it("claims the topic as a lane with no account, and gives the claim back when asked", () => {
    const b = bakery();
    const got = /** @type {any} */ (handStart("rye", LANE, b.at));
    expect(got).toMatchObject({ ok: true, wrote: true });
    expect(b.edits).toEqual([
      ["claim", expect.objectContaining({ topic: "rye", kind: "lane", account: null })],
    ]);
    expect(b.claims()).toMatchObject([{ topic: "rye", machine: "galley", state: "running" }]);
    expect(got.giveBack()).toBe("");
    expect(b.claims()).toEqual([]);
  });

  it("is refused where the machine lacks a need, naming one that has it, and claims nothing", () => {
    const b = bakery({
      flags: { rye: ["needs-ios-build"] },
      machines: [record("galley", []), record("pantry", ["ios-build"])],
    });
    const why = whyOf(handStart("rye", LANE, b.at));
    expect(why).toContain("ios-build");
    expect(why).toContain("pantry");
    expect(b.edits).toEqual([]);
  });

  it("starts where the need is offered", () => {
    const b = bakery({ tags: ["ios-build"], flags: { rye: ["needs-ios-build"] } });
    expect(handStart("rye", LANE, b.at).ok).toBe(true);
  });

  it("is refused when the row can't be read, and claims nothing", () => {
    const b = bakery({ flags: { rye: null } });
    expect(whyOf(handStart("rye", LANE, b.at))).toContain("rye");
    expect(b.edits).toEqual([]);
  });

  it("is refused where another machine holds the topic, naming it, whose claim stays", () => {
    const b = bakery({ claims: [claim("rye", "pantry")] });
    expect(whyOf(handStart("rye", LANE, b.at))).toContain("pantry");
    expect(b.claims()).toEqual([claim("rye", "pantry")]);
  });

  it("starts nothing when the hub doesn't answer", () => {
    expect(handStart("rye", LANE, bakery({ hub: "down" }).at).ok).toBe(false);
  });

  it("takes up this machine's own claim with no worktree here as a new one", () => {
    const b = bakery({ claims: [claim("rye", "galley")] });
    expect(handStart("rye", LANE, b.at)).toMatchObject({ ok: true, wrote: true });
    expect(b.claims()).toHaveLength(1);
    expect(Date.parse(b.claims()[0].at)).toBeGreaterThan(Date.parse(OLD));
  });

  it("leaves its own claim alone while the topic's planner has a worktree here, and gives none back", () => {
    const b = bakery({ claims: [claim("rye", "galley")] });
    mkdirSync(join(b.at.loops, "plan-rye"), { recursive: true });
    const got = /** @type {any} */ (handStart("rye", LANE, b.at));
    expect(got).toMatchObject({ ok: true, wrote: false });
    expect(got.giveBack()).toBe("");
    expect(b.claims()).toMatchObject([{ topic: "rye", machine: "galley", at: OLD }]);
  });

  it("with no store checks the needs, and claims nothing", () => {
    const b = bakery({ store: false, flags: { rye: ["needs-safari"] } });
    expect(handStart("rye", LANE, b.at).ok).toBe(false);
    expect(handStart("oat", LANE, b.at)).toMatchObject({ ok: true, wrote: false });
    expect(b.edits).toEqual([]);
  });

  it("claims a planner's topic as a plan, asking no need", () => {
    const b = bakery({ flags: { rye: ["needs-ios-build", "on-pantry"] } });
    expect(handStart("rye", { kind: "plan" }, b.at).ok).toBe(true);
    expect(b.edits).toEqual([["claim", expect.objectContaining({ kind: "plan" })]]);
  });

  it("doesn't ask the needs again for a worktree made again where this machine holds the claim, and asks them where it doesn't", () => {
    const flags = { rye: ["needs-ios-build"] };
    const again = /** @type {const} */ ({ kind: "lane", again: true });
    expect(handStart("rye", again, bakery({ flags, claims: [claim("rye", "galley")] }).at).ok).toBe(true);
    expect(handStart("rye", again, bakery({ flags }).at).ok).toBe(false);
  });
});

describe("a topic kept for one machine", () => {
  const flags = { rye: ["on-pantry"] };
  it("is refused on another, and starts there once this machine is named", () => {
    const machines = [record("galley", []), record("pantry", [])];
    const b = bakery({ flags, machines });
    expect(whyOf(handStart("rye", LANE, b.at))).toContain("pantry");
    expect(handStart("rye", { kind: "lane", here: true }, b.at).ok).toBe(true);
  });

  it("named here, the needs still hold", () => {
    const b = bakery({ flags: { rye: ["on-pantry", "needs-safari"] } });
    expect(whyOf(handStart("rye", { kind: "lane", here: true }, b.at))).toContain("safari");
  });
});

describe("risa start --on another machine", () => {
  const machines = [record("galley", []), record("pantry", ["safari"]), record("cellar", ["safari"], false)];
  const row = (/** @type {string[]} */ flags = [], state = "ready") => ({ flags, state });
  const on = (/** @type {string} */ machine, /** @type {any} */ r, o = {}) =>
    /** @type {any} */ (keepFor("rye", machine, { row: r, at: bakery({ machines, ...o }).at }));

  it("marks the row for it, in place of another machine's mark", () => {
    expect(on("pantry", row(["needs-safari"])).set).toEqual(["flags+=on-pantry"]);
    expect(on("pantry", row(["on-galley"])).set).toEqual(["flags-=on-galley", "flags+=on-pantry"]);
  });

  it.each([
    ["unknown", "attic", row()],
    ["not working on the project", "cellar", row()],
    ["lacking a need", "pantry", row(["needs-ios-build"])],
  ])("refuses a machine that is %s", (_, machine, r) => expect(whyOf(on(machine, r))).toContain(machine));

  it.each(["running", "done", "hold", "draft"])("refuses a topic that is %s", (state) =>
    expect(on("pantry", row([], state)).ok).toBe(false),
  );

  it("refuses a topic a machine has claimed, one with no row, and any when the hub doesn't answer", () => {
    expect(whyOf(on("pantry", row(), { claims: [claim("rye", "galley")] }))).toContain("galley");
    expect(on("pantry", null).ok).toBe(false);
    expect(on("pantry", row(), { hub: "down" }).ok).toBe(false);
  });
});

describe("needsRefusal, a hotfix's check", () => {
  it("counts the needs of every topic, not the machine one is kept for", () => {
    const b = bakery({
      tags: ["safari"],
      flags: { rye: ["needs-safari", "on-pantry"], oat: ["needs-android"] },
    });
    expect(needsRefusal(["rye"], b.at, { free: true })).toBeNull();
    expect(needsRefusal(["rye", "oat"], b.at, { free: true })).toContain("android");
    expect(needsRefusal([], b.at)).toBeNull();
  });

  it("counts a finished topic's needs where asked to, and refuses when they can't be read (RISA-6346)", () => {
    const b = bakery({ flags: { "rye (archived)": ["done", "needs-android"], "oat (archived)": null } });
    const after = { free: true, finished: true };
    expect(needsRefusal(["rye"], b.at, after)).toContain("android");
    expect(needsRefusal(["oat"], b.at, after)).toContain("can't be read");
    expect(needsRefusal(["rye"], b.at, { free: true })).toBeNull();
  });
});
