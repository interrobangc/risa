// The asks queue in the store (fleet-state-3-2 slice 2, RISA-1826): asks folders marked
// `.on-hub` on one hub (freshHub: a test Postgres database, else a `pglite:` folder) reached
// through hubCall's child (RISA_HUB_URL), or the dead
// address for an outage; a fake hub call (the store's `hub`) where a case needs a refusal, a
// hang or an old schema. Each real hub call is a child process, so the cases are few. All projects, machines and asks are fictional.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DRAIN_CALL_MS, MAX_UNFILED, QUEUE, entries, find } from "./asks-queue.ts";
import { AskError, drainQueue, createAsk, getAsk } from "./door.ts";
import { storeFor } from "./asks-store.ts";
import { ON_HUB } from "./asks-store.ts";
import { HubDown, HubOld } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { replace, sit } from "../test-support/test-seats.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const MIN = 60_000;
const DAY = 86_400_000;
// Each hub call is a child (a PGlite one opens the folder: about a second, more under load).
// Its slowest case took 9.4 s beside nine such files at a load near 8 (RISA-3982).
const CASE_MS = scaledWait(40_000);

const root = realpathSync(tempDir("asks-queue-"));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
let hub = "";
let dropHub = async () => {};

beforeAll(async () => {
  ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
  mkdirSync(join(root, "home"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("RISA_MACHINE_CONFIG", join(root, "home", "machine.json"));
  vi.stubEnv("RISA_HUB_URL", hub);
  vi.stubEnv("RISA_MACHINE_NAME", "galley");
  vi.stubEnv("RISA_ASKS_DIR", join(root, "no-asks"));
  vi.stubEnv("RISA_NOTICES_DIR", join(root, "no-notices"));
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await dropHub();
  removeTemp(root);
});

/** A hub call of the test's own, on the live hub. */
const call = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: hub } });

/** A fixture checkout at root/NAME (its config named NAME); its asks folder, marked unless MARKED is false. */
function checkout(/** @type {string} */ name, { marked = true } = {}) {
  const main = join(root, name);
  const asks = join(main, ".loops", ".asks");
  mkdirSync(asks, { recursive: true });
  writeFileSync(join(main, "risa.json"), `${JSON.stringify({ ...sample, name }, null, 2)}\n`);
  if (marked) writeFileSync(join(asks, ON_HUB), "");
  return asks;
}

/** A question that defaults after 30 minutes, asked at AT. */
const question = (/** @type {string} */ text, /** @type {number} */ at, extra = {}) => ({
  kind: /** @type {const} */ ("question"),
  topic: "pantry",
  session: "prd-pantry",
  text,
  options: ["rye", "spelt"],
  recommended: "rye",
  defaults: true,
  waitMin: 30,
  now: at,
  ...extra,
});

/** A fake hub call: each call recorded as [op, timeoutMs]; ANSWER(op, args) answers it. */
function fakeHub(/** @type {(op: string, args: any) => any} */ answer) {
  /** @type {[string, number | undefined][]} */
  const calls = [];
  const fn = (/** @type {string} */ op, /** @type {any} */ args, /** @type {any} */ opts) => {
    calls.push([op, opts?.timeoutMs]);
    return answer(op, args);
  };
  return { fn, calls };
}
const down = () => {
  throw new HubDown("the hub at 127.0.0.1:1 did not answer");
};

describe("an outage, then the hub back", () => {
  it(
    "queues only when asked, files in order with the clock moved, once, before a new create",
    () => {
      const dir = checkout("orchard");
      vi.stubEnv("RISA_HUB_URL", DEAD);
      const q1 = createAsk(dir, { ...question("Rye or spelt?", T0), queue: true });
      expect(q1).toMatchObject({ id: "q1", queued: true, askedAt: new Date(T0).toISOString() });
      expect(entries(dir).map((e) => e.id)).toEqual(["q1"]);
      let thrown;
      try {
        createAsk(dir, question("Oats?", T0));
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(HubDown);
      expect(entries(dir).map((e) => e.id)).toEqual(["q1"]);
      expect(createAsk(dir, { ...question("Barley?", T0 + MIN), queue: true }).id).toBe("q2");

      // Unfiled: read gives the queued document; a change refuses.
      expect(getAsk(dir, "q1")).toMatchObject({ id: "q1", queued: true, text: "Rye or spelt?" });
      expect(() => storeFor(dir).change("q1", (a) => a)).toThrow(/q1 is queued here, not filed yet/);
      expect(() => storeFor(dir).change("q1", (a) => a)).toThrow(AskError);

      // An unmarked folder never queues: it is the files form.
      const plain = checkout("meadow", { marked: false });
      expect(createAsk(plain, { ...question("Hay?", T0), queue: true }).id).toBe("a1");
      expect(existsSync(join(plain, QUEUE))).toBe(false);

      vi.stubEnv("RISA_HUB_URL", hub);
      const T1 = T0 + 3 * 60 * MIN;
      const first = drainQueue(dir, { now: T1 });
      expect(first.out).toBeNull();
      expect(first.filed).toEqual([
        { from: "q1", to: "a1" },
        { from: "q2", to: "a2" },
      ]);
      expect(entries(dir).map((e) => e.hubId)).toEqual(["a1", "a2"]);
      const a1 = call("asks.get", { project: "orchard", id: "a1" }).ask;
      expect(a1.text).toBe("Rye or spelt?");
      expect(a1.askedAt).toBe(new Date(T1).toISOString());
      expect(Date.parse(a1.defaultAt) - T1).toBe(30 * MIN);
      expect(Date.parse(a1.showAt)).toBe(T1);
      expect(a1.queuedAt).toBe(new Date(T0).toISOString());
      expect(getAsk(dir, "q1")).toMatchObject({ id: "a1", text: "Rye or spelt?" });

      // A second drain files nothing; one whose mark was lost files again as the same ask.
      expect(drainQueue(dir, { now: T1 }).filed).toEqual([]);
      const path = join(dir, QUEUE, "q1.json");
      const { hubId: _h, filedAt: _f, ...unmarked } = JSON.parse(readFileSync(path, "utf8"));
      writeFileSync(path, JSON.stringify(unmarked));
      expect(drainQueue(dir, { now: T1 }).filed).toEqual([{ from: "q1", to: "a1" }]);

      // A create with the hub up and an unfiled entry files the entry first.
      vi.stubEnv("RISA_HUB_URL", DEAD);
      expect(createAsk(dir, { ...question("Millet?", T1), queue: true }).id).toBe("q3");
      vi.stubEnv("RISA_HUB_URL", hub);
      expect(createAsk(dir, question("Corn?", T1)).id).toBe("a4");
      expect(find(dir, "q3")?.hubId).toBe("a3");
      expect(call("asks.list", { project: "orchard" }).map((/** @type {any} */ r) => r.ask.text)).toEqual([
        "Rye or spelt?",
        "Barley?",
        "Millet?",
        "Corn?",
      ]);
    },
    CASE_MS,
  );
});

describe("the queue with a fake hub", () => {
  it("marks a refused entry, files the next, and fails a read of the refused id", () => {
    const dir = checkout("granary");
    const store = storeFor(dir, { hub: down });
    store.create({ text: "One?", askedAt: new Date(T0).toISOString() }, { queue: true });
    store.create({ text: "Two?", askedAt: new Date(T0).toISOString() }, { queue: true });
    const { fn } = fakeHub((_op, args) => {
      if (args.ask.text === "One?") throw new Error("asks.create: an ask must be a JSON object");
      return { id: "a7" };
    });
    const r = drainQueue(dir, { hub: fn, now: T0 });
    expect(r.refused.map((x) => x.id)).toEqual(["q1"]);
    expect(r.filed).toEqual([{ from: "q2", to: "a7" }]);
    expect(() => getAsk(dir, "q1")).toThrow(/an ask must be a JSON object/);
  });

  it("refuses the 101st unfiled entry, removes a week-old filed one, never reuses its number", () => {
    const dir = checkout("silo");
    const store = storeFor(dir, { hub: down });
    const doc = { text: "Fill?", askedAt: new Date(T0).toISOString() };
    for (let n = 0; n < MAX_UNFILED; n++) store.create(doc, { queue: true });
    let full;
    try {
      store.create(doc, { queue: true });
    } catch (e) {
      full = /** @type {Error} */ (e);
    }
    expect(full).toBeInstanceOf(AskError);
    expect(full?.message).not.toMatch(/\n/);
    expect(entries(dir)).toHaveLength(MAX_UNFILED);

    let n = 0;
    const { fn } = fakeHub(() => ({ id: `a${++n}` }));
    expect(drainQueue(dir, { hub: fn, now: T0 }).filed).toHaveLength(MAX_UNFILED);
    // A drain runs while one waits: queue one, then drain over a week on.
    store.create(doc, { queue: true });
    drainQueue(dir, { hub: fn, now: T0 + 8 * DAY });
    expect(entries(dir).map((e) => e.id)).toEqual([`q${MAX_UNFILED + 1}`]);
    expect(storeFor(dir, { hub: down }).create(doc, { queue: true }).id).toBe(`q${MAX_UNFILED + 2}`);
  });

  it("a hanging hub costs one limited call, and the create after it queues untried", () => {
    const dir = checkout("barn");
    const queueing = storeFor(dir, { hub: down });
    queueing.create({ text: "A?" }, { queue: true });
    queueing.create({ text: "B?" }, { queue: true });
    const { fn, calls } = fakeHub(() => {
      throw new HubDown(`the hub call asks.create took over ${DRAIN_CALL_MS / 1000} s`);
    });
    const r = storeFor(dir, { hub: fn }).create({ text: "C?" }, { queue: true });
    expect(r).toMatchObject({ id: "q3", queued: true });
    expect(calls).toEqual([["asks.create", DRAIN_CALL_MS]]);
  });

  it("an old hub throws as today and queues nothing", () => {
    const dir = checkout("loft");
    const old = () => {
      throw new HubOld(3, 9);
    };
    expect(() => storeFor(dir, { hub: old }).create({ text: "D?" }, { queue: true })).toThrow(HubOld);
    expect(existsSync(join(dir, QUEUE))).toBe(false);
  });
});

it(
  "refuses what a session queued that was replaced in its seat before the hub was back, and files another's",
  async () => {
    const dir = checkout("seats");
    const seat = { project: "seats", role: "coordinator" };
    await sit(hub, { ...seat, machine: "galley", launch: "g1" });
    vi.stubEnv("RISA_HUB_URL", DEAD);
    vi.stubEnv("RISA_SEAT_LAUNCH", "g1");
    createAsk(dir, { ...question("Rye or spelt?", T0), queue: true });
    vi.stubEnv("RISA_SEAT_LAUNCH", "");
    createAsk(dir, { ...question("Barley?", T0 + MIN), queue: true });
    vi.stubEnv("RISA_HUB_URL", hub);
    await replace(hub, { ...seat, machine: "pantry", launch: "p1" });
    drainQueue(dir, { now: T0 + 2 * MIN });
    expect(find(dir, "q1")?.refused).toContain("was taken over");
    expect(find(dir, "q2")?.hubId).toBeTruthy();
    expect(call("asks.list", { project: "seats" })).toHaveLength(1);
  },
  CASE_MS,
);
