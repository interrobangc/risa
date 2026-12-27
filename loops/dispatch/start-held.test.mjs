// @ts-check
// The start step past what can't be read (RISA-5484): a plan lost in the plans' store holds its own topic and no
// other, a lone hotfix goes through the pick made again, and a hold by a fault is told to the coordinator once.
// The project is a temp repo with no remote, the store a temp bare one with its clone in the test's folder.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { planPath } from "../planning/door.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { nextPick } from "../scheduling/next-pick.ts";
import { coordinatorTells } from "../scheduling/pick-words.ts";
import { storeFor } from "../store/private-store-write.ts";
import { HELD_START_MIN, actOnHeldStarts, heldStarts } from "./start-held.ts";
import { pathsOf, readState } from "./state.ts";
import { claimStartStep } from "./step-place.ts";

const NOW = Date.parse("2026-12-26T12:00:00Z");
const MIN = 60_000;
const TOPICS = ["oven-timer", "dough-log", "crust-gauge"];
const row = (/** @type {string} */ topic, /** @type {number} */ i) => ({
  ...{ topic, state: "planned", waiting: 1, waitingIds: [`BAK-${i + 1}`] },
});

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let remote;
/** @type {Record<string, string | undefined>} */ let env;
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => {
  const who = ["-c", "user.name=Fleet Test", "-c", "user.email=fleet@example.invalid"];
  const r = runGroup("git", ["-C", dir, ...who, ...args], { encoding: "utf8" });
  expect(r.stderr && r.status !== 0 ? r.stderr : "").toBe("");
  return r.stdout.trim();
};

beforeEach(() => {
  root = realpathSync(tempDir("start-held-"));
  [main, remote] = [join(root, "main"), join(root, "store.git")];
  git(root, "init", "-q", "-b", "dev", main);
  const seed = join(root, "seed");
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "init", "-q", "-b", "main", seed);
  const config = {
    ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")),
    inbox: { repo: remote, planning: true },
  };
  writeFileSync(join(root, "risa.json"), JSON.stringify(config));
  env = {
    ...{ ...process.env, RISA_CONFIG: join(root, "risa.json"), RISA_MACHINE_CONFIG: "" },
    RISA_INBOX_STORE: join(root, "clones"),
  };
  for (const t of TOPICS) {
    mkdirSync(dirname(join(seed, planOf(t))), { recursive: true });
    writeFileSync(join(seed, planOf(t)), `# Plan: ${t}\n`);
  }
  git(seed, "add", "-A");
  git(seed, "commit", "-q", "-m", "plans");
  git(seed, "push", "-q", remote, "main");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** TOPIC's plan's file in the store. */
const planOf = (/** @type {string} */ topic) =>
  /** @type {string} */ (planPath(loadConfig({ env: /** @type {any} */ (env) }).config, topic, "plan"));

/** TOPIC's plan lost from this machine's copy of the store, its commit whole. */
const losePlan = (/** @type {string} */ topic) => {
  storeFor(remote, { env: /** @type {any} */ (env) }).names();
  const clone = join(root, "clones", readdirSync(join(root, "clones"))[0]);
  const id = git(clone, "rev-parse", `refs/remotes/origin/main:${planOf(topic)}`);
  rmSync(join(clone, "objects", id.slice(0, 2), id.slice(2)));
};

/** What a tick keeps of TOLD, the messages the coordinator had, before its start step (step-memory.ts toldStep). */
const keptTold = (/** @type {Record<string, string> | undefined} */ told, /** @type {number} */ now) =>
  coordinatorTells(told, /** @type {any} */ ({ now, rows: TOPICS.map(row) })).told;

/** The step at NOW on galley, the pick real, over ROWS and what more the pick reads; what it claimed and mailed. */
const step = (
  /** @type {any} */ { now = NOW, rows = TOPICS.map(row), pick = {}, mode = {}, claimed = {} } = {},
) => {
  const pickWithout = (/** @type {any} */ refused) =>
    nextPick(/** @type {any} */ ({ now, rows, refused, ...pick }), {
      resume: null,
      lanes: [],
      workOff: null,
    });
  /** @type {string[]} */
  const [tried, mail] = [[], []];
  const claimIn = (/** @type {unknown} */ _s, /** @type {any} */ c) => {
    tried.push(c.topic);
    const by = claimed[c.topic] ?? c.machine;
    if (by instanceof Error) throw by;
    return { holder: { ...c, machine: by, renewedAt: c.at, state: "running" }, written: "abc" };
  };
  const facts = {
    p: pathsOf(main, /** @type {any} */ (env)),
    g: { facts: { now }, state: {}, gate: { busy: false } },
    ...{ env, handed: {}, tell: (/** @type {string} */ text) => void mail.push(text) },
    mode: { dryRun: false, ...mode },
  };
  const earlier = {
    ...{ fleet: { claimIn }, target: { project: "bakery", store: {} }, machine: "galley" },
    ...{ account: () => null, room: () => ({ ok: true, why: null }), next: pickWithout({}), pickWithout },
  };
  const { state } = facts.p;
  if (existsSync(state)) {
    const was = readState(state);
    writeFileSync(state, JSON.stringify({ ...was, coordinatorTold: keptTold(was.coordinatorTold, now) }));
  }
  const started = claimStartStep.step(/** @type {any} */ (facts), /** @type {any} */ (earlier), () => {});
  return { started, tried, mail };
};

describe("one plan of three lost in the store's copy", () => {
  it("holds that topic alone: the next one starts, in the same tick", () => {
    losePlan("oven-timer");
    const r = step();
    expect(r.started).toMatchObject({ start: true, choice: { action: "start", topic: "dough-log" } });
    expect(r.tried).toEqual(["dough-log"]);
    const held = r.started?.choice.reasons.find((x) => x.topic === "oven-timer");
    expect(held?.why).toContain(planOf("oven-timer"));
  });

  it("is told once after HELD_START_MIN, naming the file; free in between, told anew", () => {
    losePlan("oven-timer");
    const at = (/** @type {number} */ min, more = {}) => step({ now: NOW + min * MIN, ...more }).mail;
    expect(at(0)).toEqual([]);
    expect(at(HELD_START_MIN - 5)).toEqual([]);
    const told = at(HELD_START_MIN);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("oven-timer hasn't started on galley for 30 min");
    expect(told[0]).toContain(planOf("oven-timer"));
    expect(at(HELD_START_MIN + 5)).toEqual([]);
    // Past the pick for longer than that: how long it was held isn't known, so its time starts again.
    expect(at(3 * HELD_START_MIN)).toEqual([]);
    expect(at(4 * HELD_START_MIN - 5)).toEqual([]);
    expect(at(4 * HELD_START_MIN)).toHaveLength(1);
  });
});

it("a store with no copy here that can't be reached holds every topic, asked for once", () => {
  rmSync(remote, { recursive: true });
  const r = step();
  expect(r.tried).toEqual([]);
  expect(r.started).toMatchObject({ start: false, choice: { action: "none" } });
  expect(r.started?.choice.why).toContain("oven-timer: what it needs can't be told");
  expect(readState(pathsOf(main, /** @type {any} */ (env)).state).heldStarts).toEqual({
    "*": { since: NOW, last: NOW },
  });
});

it("a hub that takes no claim is told once for all, a topic claimed elsewhere never", () => {
  const out = Object.fromEntries(TOPICS.map((t) => [t, new Error("the hub is out")]));
  expect(step({ claimed: out }).mail).toEqual([]);
  const later = { now: NOW + 29.5 * MIN, claimed: out };
  expect(step(later).mail).toEqual([]);
  const told = step({ ...later, now: later.now + MIN }).mail;
  expect(told).toEqual([expect.stringMatching(/^No topic starts on galley, for 30 min now.*the hub is out/)]);
  const elsewhere = Object.fromEntries(TOPICS.map((t) => [t, "pantry"]));
  for (const min of [60, 89, 118])
    expect(step({ now: NOW + min * MIN, claimed: elsewhere }).mail).toEqual([]);
  expect(readState(pathsOf(main, /** @type {any} */ (env)).state).heldStarts).toBeUndefined();
});

describe("a lone urgent item's hotfix in the pick made again", () => {
  const urgent = { ...row("fixes-urgent", 8), flags: ["standing"] };
  const pick = { urgentItems: [{ id: "BAK-9", status: "triaged" }] };

  it("off the lead is passed over for the next topic", () => {
    const r = step({ rows: [urgent, ...TOPICS.map(row)], pick, mode: { notLead: "pantry leads bakery" } });
    expect(r.started).toMatchObject({ start: true, choice: { action: "start", topic: "oven-timer" } });
    const why = r.started?.choice.reasons.find((x) => x.topic === "fixes-urgent")?.why;
    expect(why).toContain("starts on the lead");
  });

  it("with nothing else to start ends the step, saying why", () => {
    const r = step({ rows: [urgent], pick, mode: { notLead: "pantry leads bakery" } });
    expect(r.started).toMatchObject({ start: false, choice: { action: "none" } });
    expect(r.started?.choice.why).toContain("starts on the lead");
  });

  it("on the lead starts, unclaimed", () => {
    const r = step({ rows: [urgent, ...TOPICS.map(row)], pick });
    expect(r.started).toMatchObject({ start: true, choice: { action: "hotfix", item: "BAK-9" } });
    expect(r.tried).toEqual([]);
  });
});

it("heldStarts keeps a mark the tick didn't come to, for a while, and no wait that is as it should be", () => {
  const was = { "oven-timer": { since: 0, last: 10 * MIN } };
  const full = { topic: "dough-log", why: "the machine's lane cap is full", whole: true };
  expect(heldStarts(was, [full], 20 * MIN)).toEqual({ marks: was, due: [] });
  expect(heldStarts(was, [], 40 * MIN).marks).toEqual({});
  expect(heldStarts(was, [{ topic: "oven-timer", why: "pantry holds it" }], 20 * MIN).marks).toEqual({});
  expect(heldStarts(was, [{ topic: "oven-timer", why: null }], 20 * MIN).marks).toEqual({});
});

describe("a fault that holds every topic, found after a topic refused for its own part", () => {
  /** What is told over 40 ticks a minute apart, each trying TRIED: the minute and the words. */
  const told = (/** @type {import("./start-held.ts").Tried[]} */ tried) => {
    /** @type {any} */
    const state = {};
    /** @type {{ min: number, text: string }[]} */
    const out = [];
    for (let min = 0; min < 40; min++) {
      const now = NOW + min * MIN;
      const door = {
        update: (/** @type {any} */ change) => void change(state),
        tellOnce(/** @type {string} */ key, /** @type {string} */ text) {
          if (state.coordinatorTold?.[key]) return false;
          state.coordinatorTold = { ...state.coordinatorTold, [key]: new Date(now).toISOString() };
          out.push({ min, text });
          return true;
        },
      };
      state.coordinatorTold = keptTold(state.coordinatorTold, now);
      const was = structuredClone(state);
      actOnHeldStarts(
        heldStarts(was.heldStarts, tried, now),
        { was, now, machine: "galley" },
        door,
        () => {},
      );
    }
    return out;
  };
  const hub = { topic: "dough-log", why: "the hub is out", whole: true, fault: true };

  it("is told once, after HELD_START_MIN, past a refusal that is as it should be", () => {
    const all = told([{ topic: "oven-timer", why: "pantry holds it" }, hub]);
    expect(all).toEqual([
      { min: 30, text: expect.stringMatching(/^No topic starts on galley.*the hub is out/) },
    ]);
  });

  it("is told beside a topic's own fault, whose words say nothing of other topics", () => {
    const all = told([{ topic: "oven-timer", why: "its plan is lost", fault: true }, hub]);
    expect(all.map((t) => t.min)).toEqual([30, 30]);
    expect(all[0].text).toMatch(/^oven-timer hasn't started on galley for 30 min.*its plan is lost/);
    expect(all[0].text).not.toMatch(/other topics|No topic/);
    expect(all[1].text).toMatch(/^No topic starts on galley/);
  });

  it("isn't told once a tick shows it gone", () => {
    const was = { "*": { since: 0, last: 10 * MIN } };
    expect(heldStarts(was, [{ topic: "oven-timer", why: "pantry holds it" }], 11 * MIN).marks).toEqual({});
    expect(heldStarts(was, [], 11 * MIN).marks).toEqual(was);
  });
});
