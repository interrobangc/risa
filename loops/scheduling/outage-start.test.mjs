// The start rule during a hub outage, pinned (fleet-state-3-2, US 5, RISA-1406; fleet-reconciler): with the
// claims live on the hub (the marker names "claims") and the hub dead, no topic starts or is planned on any
// machine, because a start needs a claim written on the hub. The real claim wrapper (claims.ts claimIn) runs
// against a dead address and a hub (freshHub: a test Postgres database, else a PGlite folder) through hubCall's
// child; the step is the real one (claim-steps.ts claimStep), with the claim adapted as the tick adapts it.
// Inside viaHub's 30-second quiet period the hub is not even tried. A hub back claims and starts, so a failure
// here is for the right reason, and of two machines that claim one topic only the first starts. Not pinned
// here, and unchanged: an urgent hotfix takes no claim, so it still runs during an outage in a project whose
// asks are not on the hub. All projects, machines and topics are fictional.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claimIn } from "./claims.ts";
import { claimStep } from "./claim-steps.ts";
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
const ONE = "mac-a";
const OTHER = "mac-b";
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

/** MACHINE's start (or ACTION) of TOPIC, its claim through C; the start fits the machine. */
const startOn = (
  /** @type {string} */ machine,
  /** @type {string} */ topic,
  /** @type {ReturnType<typeof wrapper>} */ c,
  action = "start",
) =>
  claimStep({
    project: PROJECT,
    machine,
    choice: { action, topic },
    may: () => ({ ok: true }),
    claim: (t) => c.claim(t),
  });
/** A wrapper for MACHINE on HUB with a state of its own: the hub is tried, not answered down by a quiet period. */
const fresh = (/** @type {string} */ hub, /** @type {string} */ machine) => {
  const env = envOn(hub, machine);
  return wrapper({ env, dir: env.HOME ?? "", now: T, machine });
};

describe("claim, then start, with the claims on the hub", () => {
  it(
    "a dead hub writes no claim, and neither a start nor a plan goes ahead",
    () => {
      expect(fresh(DEAD, ONE).claim("oven-timer")).toEqual({ holder: null, written: false });
      for (const action of ["start", "plan"]) {
        const r = startOn(ONE, "oven-timer", fresh(DEAD, ONE), action);
        expect(r.start).toBe(false);
        expect(r.why).toMatch(/no claim was written/);
      }
    },
    CASE_MS,
  );

  it(
    "inside the quiet period the hub, though back, is not tried: no claim, no start",
    () => {
      const dir = testTempDir("fleet-outage-state-");
      /** @type {string[]} */
      const log = [];
      const dead = wrapper({ env: envOn(DEAD, ONE), dir, now: T, machine: ONE, log });
      expect(startOn(ONE, "proofing", dead).start).toBe(false);
      expect(log).toHaveLength(1);
      // The second call, 10 s on, names the live hub: viaHub answers down untried.
      const quiet = wrapper({ env: envOn(live, ONE), dir, now: T + 10_000, machine: ONE });
      const r = startOn(ONE, "proofing", quiet);
      expect(r.start).toBe(false);
      expect(r.why).toMatch(/no claim was written/);
      expect(hubClaims().map((/** @type {any} */ x) => x.topic)).not.toContain("proofing");
      // Past the quiet period the same step claims on the hub and starts.
      const back = wrapper({ env: envOn(live, ONE), dir, now: T + QUIET_MS + 1_000, machine: ONE });
      expect(startOn(ONE, "proofing", back)).toMatchObject({ start: true });
      expect(hubClaims()).toContainEqual(
        expect.objectContaining({ topic: "proofing", machine: ONE, state: "running" }),
      );
    },
    CASE_MS,
  );

  it(
    "with the hub back the same step claims on the hub and starts",
    () => {
      expect(startOn(ONE, "glaze", fresh(live, ONE)).start).toBe(true);
      expect(hubClaims()).toContainEqual(
        expect.objectContaining({ topic: "glaze", machine: ONE, state: "running" }),
      );
    },
    CASE_MS,
  );

  it(
    "of two machines that claim one topic, the first starts and the other is told who holds it",
    () => {
      expect(startOn(OTHER, "rye", fresh(live, OTHER)).start).toBe(true);
      const late = startOn(ONE, "rye", fresh(live, ONE));
      expect(late.start).toBe(false);
      expect(late.why).toContain(OTHER);
      expect(hubClaims().filter((/** @type {any} */ x) => x.topic === "rye")).toEqual([
        expect.objectContaining({ machine: OTHER, state: "running" }),
      ]);
    },
    CASE_MS,
  );
});
