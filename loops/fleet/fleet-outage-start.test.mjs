// The start rule during a hub outage, pinned (fleet-state-3-2, US 5, RISA-1406): with the
// claims live on the hub (the marker names "claims") and the hub dead, no topic starts at
// home or is placed away, because a start needs a claim written on the hub. The real claim
// wrapper (claims.ts claimIn) runs against a dead address and a hub (freshHub: a test
// Postgres database, else a PGlite folder) through hubCall's child; the home's start step (homeStep) and the placement (fleet-queue.ts
// placeTick) are the real ones, with the claim adapted as dispatch.mjs adapts it. Inside
// viaHub's 30-second quiet period the hub is not even tried. A hub back claims and starts,
// so a failure here is for the right reason. Not pinned here, and unchanged: a planner's
// start and an urgent hotfix take no claim, so they still run during an outage in a project
// whose asks are not on the hub. All projects, machines and topics are fictional.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claimIn } from "../scheduling/claims.ts";
import { homeStep } from "../scheduling/claim-steps.ts";
import { placeTick } from "./fleet-queue.ts";
import { hubCall } from "../store/hub.ts";
import { MARKER_FILE, QUIET_MS, markerText } from "../store/live-backend.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const T = Date.parse("2026-12-03T09:00:00.000Z");
const AT = new Date(T).toISOString();
const PROJECT = "bakery";
const HOME = "mac-a";
const AWAY = "mac-b";
const PLAN = "## Slice 1: The timer\n\nStack: no · Reads: x · Tests: unit\n";
// Each hub call is a child (a PGlite one opens the folder: about a second, more under load).
// Its slowest case took 2.9 s beside nine such files at a load near 8 (RISA-3982).
const CASE_MS = scaledWait(30_000);

/** A store whose claims live on the hub: only the marker is read. */
const store = {
  read: (/** @type {string} */ f) => (f === MARKER_FILE ? markerText(["claims"]) : null),
  write: () => {
    throw new Error("the git store was written");
  },
};

const root = realpathSync(tempDir("fleet-outage-start-"));
let live = "";
let dropHub = async () => {};
beforeAll(async () => {
  ({ url: live, drop: dropHub } = await freshHub(join(root, "hub")));
});
afterAll(async () => {
  await dropHub();
  removeTemp(root);
});

/** A machine's env on HUB: a temp home, never this machine's. */
const envOn = (/** @type {string} */ hub, /** @type {string} */ machine) => ({
  ...process.env,
  HOME: testTempDir("fleet-outage-home-"),
  RISA_MACHINE_CONFIG: join(root, "no-machine.json"),
  RISA_MACHINE_NAME: machine,
  RISA_HUB_URL: hub,
});

/** The hub's claims for PROJECT, read directly. */
const hubClaims = () =>
  hubCall("claims.list", { project: PROJECT }, { env: { ...process.env, RISA_HUB_URL: live } }).claims;

/**
 * The real claim wrapper for MACHINE: claimIn on the store, its viaHub state in DIR at NOW,
 * the hub ENV's; LOG keeps its lines.
 */
const wrapper = (
  /** @type {{ env: NodeJS.ProcessEnv, dir: string, now: number, machine: string, log?: string[] }} */ o,
) => ({
  claim: (/** @type {string} */ topic, /** @type {string} */ at = AT) =>
    claimIn(
      store,
      { project: PROJECT, topic, machine: o.machine, account: null, at },
      { env: o.env, dir: o.dir, now: o.now, log: (l) => o.log?.push(l) },
    ),
});

/** The home's start of TOPIC, its claim through C. */
const homeStart = (
  /** @type {string} */ topic,
  /** @type {ReturnType<typeof wrapper>} */ c,
  /** @type {import("../scheduling/claim-steps.ts").Offer | null} */ offered = null,
) =>
  homeStep({
    project: PROJECT,
    machine: HOME,
    choice: { action: "start", topic },
    offered,
    gate: { busy: false },
    laneRoom: { cap: null, running: 0 },
    published: () => PLAN,
    claim: (t) => c.claim(t),
    now: T,
  });

describe("at home, the claims on the hub", () => {
  it(
    "a dead hub writes no claim, and the start step starts nothing: no claim was written",
    () => {
      const fresh = () => {
        const env = envOn(DEAD, HOME);
        return wrapper({ env, dir: env.HOME ?? "", now: T, machine: HOME });
      };
      expect(fresh().claim("oven-timer")).toEqual({ holder: null, written: false });
      // A fresh state each: the hub is tried, not answered down by the quiet period.
      const r = homeStart("oven-timer", fresh());
      expect(r.start).toBe(false);
      expect(r.why).toMatch(/no claim was written/);
    },
    CASE_MS,
  );

  it(
    "inside the quiet period the hub, though back, is not tried: no claim, no start",
    () => {
      const dir = testTempDir("fleet-outage-state-");
      /** @type {string[]} */
      const log = [];
      const dead = wrapper({ env: envOn(DEAD, HOME), dir, now: T, machine: HOME, log });
      expect(homeStart("proofing", dead).start).toBe(false);
      expect(log).toHaveLength(1);
      // The second call, 10 s on, names the live hub: viaHub answers down untried.
      const quiet = wrapper({ env: envOn(live, HOME), dir, now: T + 10_000, machine: HOME });
      const r = homeStart("proofing", quiet);
      expect(r.start).toBe(false);
      expect(r.why).toMatch(/no claim was written/);
      expect(hubClaims().map((/** @type {any} */ x) => x.topic)).not.toContain("proofing");
      // Past the quiet period the same step claims on the hub and starts.
      const back = wrapper({ env: envOn(live, HOME), dir, now: T + QUIET_MS + 1_000, machine: HOME });
      expect(homeStart("proofing", back)).toMatchObject({ start: true });
      expect(hubClaims()).toContainEqual(
        expect.objectContaining({ topic: "proofing", machine: HOME, state: "running" }),
      );
    },
    CASE_MS,
  );

  it(
    "a topic already offered waits: not started",
    () => {
      const env = envOn(DEAD, HOME);
      const c = wrapper({ env, dir: env.HOME ?? "", now: T, machine: HOME });
      const offered = { topic: "crust", at: AT, needs: [] };
      const r = homeStart("crust", c, offered);
      expect(r.start).toBe(false);
      expect(r.why).toMatch(/no claim was written/);
      expect(r.offer).toEqual(offered);
    },
    CASE_MS,
  );

  it(
    "an offered topic keeps its offer and `at` inside the quiet period, and past it claims and starts (RISA-1861)",
    () => {
      const dir = testTempDir("fleet-outage-state-");
      const offered = { topic: "crumb", at: AT, needs: [] };
      const dead = wrapper({ env: envOn(DEAD, HOME), dir, now: T, machine: HOME });
      expect(homeStart("crumb", dead, offered).offer).toEqual(offered);
      const quiet = wrapper({ env: envOn(live, HOME), dir, now: T + 10_000, machine: HOME });
      expect(homeStart("crumb", quiet, offered)).toMatchObject({ start: false, offer: offered });
      const back = wrapper({ env: envOn(live, HOME), dir, now: T + QUIET_MS + 1_000, machine: HOME });
      expect(homeStart("crumb", back, offered)).toMatchObject({ start: true, offer: null });
    },
    CASE_MS,
  );

  it(
    "with the hub back the same step claims on the hub and starts",
    () => {
      const env = envOn(live, HOME);
      const r = homeStart("glaze", wrapper({ env, dir: env.HOME ?? "", now: T, machine: HOME }));
      expect(r.start).toBe(true);
      expect(hubClaims()).toContainEqual(
        expect.objectContaining({ topic: "glaze", machine: HOME, state: "running" }),
      );
    },
    CASE_MS,
  );
});

describe("away, the claims on the hub", () => {
  const entry = (/** @type {string} */ topic) => ({
    project: PROJECT,
    topic,
    at: AT,
    needs: [],
    share: 1,
    running: 0,
  });
  /** Every check passes: this machine is ready and not the home. */
  const here = () => ({
    machine: AWAY,
    records: { [AWAY]: { machine: AWAY, projects: [{ project: PROJECT, ready: true, why: [] }] } },
    home: HOME,
    gate: { busy: false },
    laneRoom: { cap: null, running: 0 },
    tags: [],
    published: true,
    dispatcher: { ok: true, why: null },
  });
  /** placeTick with the real claim wrapper on HUB, adapted as dispatch.mjs placeStep adapts it. */
  const place = (/** @type {string} */ topic, /** @type {string} */ hub) => {
    const env = envOn(hub, AWAY);
    const c = wrapper({ env, dir: env.HOME ?? "", now: T, machine: AWAY });
    /** @type {string[]} */
    const steps = [];
    const ok = (/** @type {string} */ name) => () => {
      steps.push(name);
      return { ok: true, why: null };
    };
    const r = placeTick({
      project: PROJECT,
      queue: [entry(topic)],
      here,
      claim: (e, { at }) => {
        const got = c.claim(e.topic, at);
        return { ok: got.holder?.machine === AWAY, holder: got.holder?.machine ?? null };
      },
      onTrunk: ok("onTrunk"),
      fastForward: ok("fastForward"),
      ready: ok("ready"),
      start: ok("start"),
      drop: () => steps.push("drop"),
      now: T,
    });
    return { r, steps };
  };

  it(
    "a dead hub places nothing and calls no start step",
    () => {
      const { r, steps } = place("sourdough", DEAD);
      expect(r.placed).toBeNull();
      expect(steps).toEqual([]);
    },
    CASE_MS,
  );

  it(
    "with the hub back the same placement claims and starts",
    () => {
      const { r, steps } = place("rye", live);
      expect(r.placed).toBe("rye");
      expect(steps).toEqual(["onTrunk", "fastForward", "ready", "start"]);
      expect(hubClaims()).toContainEqual(
        expect.objectContaining({ topic: "rye", machine: AWAY, state: "running" }),
      );
    },
    CASE_MS,
  );
});
