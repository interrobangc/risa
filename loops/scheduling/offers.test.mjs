// The fleet's queue (offers.ts): each project's lead, what its dispatcher picks next and its running claims by
// machine, read from a store of file texts with the leads handed in. No hub, no git. All projects, machines
// and topics are fictional.
import { describe, expect, it } from "vitest";
import { CLAIMS_FILE, renderClaims } from "./claim-rules.ts";
import { DIGEST_STALE_MS } from "./caps.ts";
import { formatQueue, queueNow } from "./offers.ts";

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const MIN = 60_000;
const ago = (/** @type {number} */ ms) => new Date(NOW - ms).toISOString();

const digest = (/** @type {string} */ project, /** @type {any} */ next, age = MIN) => ({
  v: 1,
  project,
  machine: "galley",
  account: "crew",
  release: null,
  running: null,
  at: ago(age),
  dispatcher: { paused: false, drain: null, cap: null },
  usage: null,
  lanes: { running: [], cap: null },
  next,
  rows: [],
  asks: [],
  items: { prefix: null, max: null, counts: {}, list: [] },
  charter: null,
  cut: [],
});
const claim = (/** @type {string} */ project, /** @type {string} */ topic, /** @type {any} */ more = {}) => ({
  project,
  topic,
  machine: "pantry",
  account: null,
  at: ago(30 * MIN),
  renewedAt: ago(MIN),
  state: "running",
  ...more,
});

/** A store over FILES (name to value). */
const storeOf = (/** @type {Record<string, unknown>} */ files) => ({
  names: () => Object.keys(files),
  read: (/** @type {string} */ f) => (f in files ? JSON.stringify(files[f]) : null),
});
const store = /** @type {any} */ ({
  names: () => ["bakery.status.json", "cellar.status.json", "orchard.status.json"],
});
store.read = (/** @type {string} */ f) =>
  f === CLAIMS_FILE
    ? renderClaims({
        v: 1,
        claims: /** @type {any} */ ([
          claim("bakery", "dough-log"),
          claim("bakery", "crust-gauge", { machine: "galley", renewedAt: ago(60 * MIN) }),
          claim("bakery", "rye-sifter", { state: "landed" }),
          claim("orchard", "pear-log"),
        ]),
      })
    : storeOf({
        "bakery.status.json": digest("bakery", { action: "start", topic: "oven-timer", why: null }),
        "cellar.status.json": digest("cellar", { action: "none", topic: null, why: "nothing waits" }),
        "orchard.status.json": digest(
          "orchard",
          { action: "start", topic: "cider-press", why: null },
          DIGEST_STALE_MS + MIN,
        ),
      }).read(f);
const leads = { bakery: { machine: "galley" }, inbox: { machine: "galley" } };

describe("the fleet's queue", () => {
  const { queue } = queueNow({ store, now: NOW, leads, env: {} });
  const of = (/** @type {string} */ project) => queue.find((q) => q.project === project);

  it("names each project's lead, its next pick and its running claims by machine", () => {
    expect(queue.map((q) => q.project)).toEqual(["bakery", "cellar", "orchard"]);
    expect(of("bakery")).toMatchObject({ lead: "galley", next: { action: "start", topic: "oven-timer" } });
    expect(of("bakery")?.claims.map((c) => [c.topic, c.machine, c.stale])).toEqual([
      ["dough-log", "pantry", false],
      ["crust-gauge", "galley", true],
    ]);
    expect(of("cellar")).toMatchObject({ lead: null, claims: [] });
  });

  it("gives no next pick from a stale digest, and still lists the project for its running claim", () => {
    expect(of("orchard")).toMatchObject({ next: null, claims: [{ topic: "pear-log", machine: "pantry" }] });
  });

  it("is no project's line for the inbox lease, and none at all where no lease is in use", () => {
    expect(of("inbox")).toBeUndefined();
    const alone = queueNow({ store, now: NOW, leads: null, env: {} }).queue;
    expect(alone.every((q) => q.lead === null)).toBe(true);
  });

  it("prints a line a project and one a claim", () => {
    const text = formatQueue(queue, { now: NOW });
    expect(text.split("\n")).toHaveLength(queue.length + queue.reduce((n, q) => n + q.claims.length, 0));
    expect(formatQueue([], { now: NOW })).not.toBe("");
  });
});
