// The digest (fleet-digest.ts): the builder and the due rule as unit cases, the step
// against a temp bare repo standing in for the inbox store, and the tick's call with a
// stand-in home and a stand-in digest module, in this process (as dispatch/dispatch-watcher.test.mjs
// runs one). All projects, machines, items and charters are fictional.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ledBy, leadDoor, leadsHere } from "../test-support/test-lead.ts";
import { storeFor } from "../store/private-store-write.ts";
import {
  ASK_TEXT_CAP,
  CHANGED_MS,
  CHARTER_CAP,
  DIGEST_MAX_BYTES,
  HEARTBEAT_MS,
  ITEM_TITLE_CAP,
  URGENT_MS,
  charterOf,
  digestDue,
  digestHashes,
  digestOf,
  DigestError,
  digestStep,
  digestsNow,
  publishedDigest,
  digestText,
  parseDigest,
  statusFileFor,
} from "./fleet-digest.ts";
import { basisOf } from "../commands/fleet-brief.ts";
import { machineRecordOf, machineStep } from "./fleet-machine.ts";
import { HubDown } from "../store/hub-db.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { formatFleet } from "../commands/fleet-text.ts";
import {
  env as fixtureEnv,
  main,
  rowsFile,
  scripts,
  setRows,
  useDispatchRepo,
} from "../dispatch/dispatch-fixture.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-11-29T12:00:00Z");

/** The tick's facts for a fictional project. */
const facts = (/** @type {Record<string, any>} */ over = {}) => ({
  rows: [
    { topic: "flavor-3", state: "running", flags: [], after: [], waiting: 2 },
    { topic: "pantry", state: "planned", flags: ["alone"], after: ["flavor-3"], waiting: 1 },
    {
      topic: "garnish",
      state: "hold",
      flags: ["hold"],
      after: [],
      waiting: 0,
      held: { date: "2026-11-20", why: "waits on the menu" },
    },
    { topic: "old-menu", state: "done", flags: [], after: [], waiting: 0 },
  ],
  asks: [
    {
      id: "a7",
      kind: "question",
      topic: "pantry",
      session: "prd-pantry",
      text: "Which shelf takes the jars?",
      options: ["top", "bottom"],
      recommended: "top",
      askedAt: "2026-11-29T11:50:00Z",
      defaultAt: "2026-11-29T12:20:00Z",
      answer: null,
      answeredAt: null,
    },
    {
      id: "a8",
      kind: "question",
      topic: "garnish",
      session: "prd-garnish",
      text: "Parsley or basil?",
      options: ["parsley", "basil"],
      recommended: "basil",
      askedAt: "2026-11-29T10:00:00Z",
      defaultAt: "2026-11-29T10:30:00Z",
      answer: "basil",
      answeredAt: "2026-11-29T10:30:00Z",
      defaulted: true,
    },
  ],
  paused: false,
  drain: { state: "normal", why: "five-hour 40%" },
  caps: { prds: 3, planners: 1, fixesMin: 3 },
  ...over,
});

const items = [
  { id: "SAMPLE-1", type: "feature", title: "Jars on the top shelf", status: "triaged", prd: "pantry" },
  { id: "SAMPLE-2", type: "bug", title: "The basil wilts", status: "in-progress", prd: "garnish" },
  { id: "SAMPLE-3", type: "chore", title: "Sweep the kitchen", status: "triaged", prd: "" },
  { id: "SAMPLE-4", type: "chore", title: "Shipped long ago", status: "done", prd: "" },
];

const usage = {
  known: true,
  fiveHour: { percent: 40, resetsAt: NOW + 3_600_000, at: NOW },
  sevenDay: { percent: 12, resetsAt: NOW + 86_400_000, at: NOW },
  resetsAt: NOW + 3_600_000,
};

const input = (/** @type {Record<string, any>} */ over = {}) => ({
  project: "sample",
  machine: "mac-a",
  account: "personal",
  release: "0.9.1",
  now: NOW,
  facts: facts(),
  choice: { action: "start", topic: "pantry", why: "a slot is free", reasons: [] },
  usage,
  items,
  charter: "Ship the pantry before the holidays.",
  ...over,
});

describe("digestOf", () => {
  it("carries each part from the tick's facts", () => {
    const d = digestOf(input());
    expect(d).toMatchObject({
      v: 1,
      project: "sample",
      machine: "mac-a",
      account: "personal",
      release: "0.9.1",
      at: "2026-11-29T12:00:00.000Z",
      dispatcher: { paused: false, drain: "normal", cap: 3 },
      usage: { fiveHour: 40, sevenDay: 12, resetsAt: new Date(NOW + 3_600_000).toISOString() },
      lanes: { running: ["flavor-3"], cap: 3 },
      next: { action: "start", topic: "pantry", why: "a slot is free" },
      charter: { text: "Ship the pantry before the holidays.", cut: false },
      cut: [],
    });
    expect(d.rows.map((r) => r.topic)).toEqual(["flavor-3", "pantry", "garnish"]);
    expect(d.rows[1]).toEqual({
      topic: "pantry",
      state: "planned",
      flags: ["alone"],
      after: ["flavor-3"],
      waiting: 1,
    });
    expect(d.rows[2].held).toEqual({ date: "2026-11-20", why: "waits on the menu" });
    expect(d.asks[0]).toEqual({
      id: "a7",
      kind: "question",
      card: false,
      topic: "pantry",
      session: "prd-pantry",
      text: "Which shelf takes the jars?",
      options: ["top", "bottom"],
      recommended: "top",
      askedAt: "2026-11-29T11:50:00Z",
      defaultAt: "2026-11-29T12:20:00Z",
      answer: null,
    });
    expect(d.asks[1].answer).toEqual({
      text: "basil",
      at: "2026-11-29T10:30:00Z",
      defaulted: true,
      settled: false,
    });
    // Whose a question is, as it is handed in; an older dispatcher's says nothing.
    const whose = [true, false, undefined].map((users) => ({ ...facts().asks[0], users }));
    const told = digestOf(input({ facts: facts({ asks: whose }) })).asks;
    expect(told.map((a) => a.users)).toEqual([true, false, undefined]);
    expect(d.items.counts).toEqual({ triaged: 2, "in-progress": 1 });
    expect(d.items.list).toEqual([
      { id: "SAMPLE-1", type: "feature", status: "triaged", topic: "pantry", title: "Jars on the top shelf" },
      { id: "SAMPLE-2", type: "bug", status: "in-progress", topic: "garnish", title: "The basil wilts" },
      { id: "SAMPLE-3", type: "chore", status: "triaged", topic: null, title: "Sweep the kitchen" },
    ]);
  });

  it("marks a triager-settled answer settled, and a user's answer neither (RISA-3095)", () => {
    const base = facts().asks[1];
    const user = { ...base, id: "a9", defaulted: undefined };
    const settled = { ...base, id: "a10", defaulted: undefined, settled: true };
    const d = digestOf(input({ facts: facts({ asks: [user, settled] }) }));
    expect(d.asks[0].answer).toMatchObject({ defaulted: false, settled: false });
    expect(d.asks[1].answer).toMatchObject({ defaulted: false, settled: true });
  });

  it("reads an unknown usage, no account, no release and no charter as such", () => {
    const d = digestOf(input({ usage: { known: false }, account: null, release: null, charter: null }));
    expect(d.usage).toBeNull();
    expect(d.account).toBe("default");
    expect(d.release).toBeNull();
    expect(d.charter).toBeNull();
  });

  it("caps an ask's text and an item's title", () => {
    const long = "x".repeat(1000);
    const d = digestOf(
      input({
        facts: facts({ asks: [{ ...facts().asks[0], text: long }] }),
        items: [{ ...items[0], title: long }],
      }),
    );
    expect(d.asks[0].text.length).toBe(ASK_TEXT_CAP);
    expect(d.items.list[0].title.length).toBe(ITEM_TITLE_CAP);
    expect(d.cut).toEqual([]);
  });

  it("cuts a charter over the cap and marks it", () => {
    const d = digestOf(input({ charter: "c".repeat(CHARTER_CAP + 50) }));
    expect(d.charter).toEqual({ text: "c".repeat(CHARTER_CAP), cut: true });
  });

  it("a digest over 64 KB loses its item titles first, keeps the counts and names the cut", () => {
    const many = Array.from({ length: 900 }, (_, i) => ({
      id: `SAMPLE-${i + 10}`,
      type: "chore",
      title: `A long fictional chore about the pantry shelves, number ${i}, ${"y".repeat(60)}`,
      status: "triaged",
      prd: "pantry",
    }));
    const d = digestOf(input({ items: many }));
    expect(Buffer.byteLength(digestText(d))).toBeLessThanOrEqual(DIGEST_MAX_BYTES);
    expect(d.cut).toEqual(["items"]);
    expect(d.items.counts).toEqual({ triaged: 900 });
    expect(d.items.list.every((i) => !("title" in i))).toBe(true);
    expect(d.asks[0].text).toBe("Which shelf takes the jars?");
    expect(d.rows).toHaveLength(3);
  });

  it("then shortens the ask texts, never the rows or the charter", () => {
    const asks = Array.from({ length: 120 }, (_, i) => ({
      ...facts().asks[0],
      id: `a${i + 10}`,
      text: "z".repeat(300),
    }));
    const d = digestOf(input({ facts: facts({ asks }), charter: "c".repeat(CHARTER_CAP) }));
    expect(d.cut).toEqual(["items", "asks"]);
    expect(Buffer.byteLength(digestText(d))).toBeLessThanOrEqual(DIGEST_MAX_BYTES);
    expect(d.asks[0].text.length).toBeLessThan(300);
    expect(d.rows).toHaveLength(3);
    expect(d.charter?.text.length).toBe(CHARTER_CAP);
  });

  it("cuts by worth: the question keeps its text, the newest reports keep theirs, the oldest are marked", () => {
    const reports = Array.from({ length: 300 }, (_, i) => ({
      id: `r${i + 10}`,
      kind: "report",
      topic: "pantry",
      session: "prd-pantry",
      text: `Report ${i}: ${"w".repeat(290)}`,
      askedAt: new Date(NOW - (300 - i) * 60_000).toISOString(),
    }));
    const question = { ...facts().asks[0], text: `Which shelf? ${"q".repeat(280)}` };
    const d = digestOf(input({ facts: facts({ asks: [question, ...reports] }) }));
    expect(Buffer.byteLength(digestText(d))).toBeLessThanOrEqual(DIGEST_MAX_BYTES);
    expect(d.cut).toEqual(["items", "asks"]);
    expect(d.asks[0].text).toBe(question.text);
    expect(d.asks[0].textCut).toBeUndefined();
    const out = d.asks.slice(1);
    const kept = out.filter((a) => !a.textCut);
    const cut = out.filter((a) => a.textCut);
    expect(kept.length).toBeGreaterThan(0);
    expect(cut.length).toBeGreaterThan(0);
    // the oldest lost their text, the newest kept it (shortened), and none sits between
    expect(cut.every((a) => a.text === "")).toBe(true);
    expect(out.findIndex((a) => !a.textCut)).toBe(cut.length);
    expect(out.at(-1)?.text).toMatch(/^Report 299: w+…$/);
    expect(out.at(-1)?.text.length).toBe(80);
  });

  it("leaves a digest that fits as it was", () => {
    const d = digestOf(input());
    expect(d.cut).toEqual([]);
    expect(d.asks.every((a) => !("textCut" in a))).toBe(true);
    expect(d.asks[0].text).toBe("Which shelf takes the jars?");
  });
});

describe("a blocked item in the digest (RISA-1268)", () => {
  const blocked = [
    ...items,
    {
      id: "SAMPLE-7",
      type: "feature",
      title: "Pickles once the jars ship",
      status: "blocked",
      prd: "pantry",
      waits: "OTHER-11",
    },
  ];

  it("carries the prefix, the highest id and the row's wait", () => {
    const d = digestOf(input({ items: blocked, prefix: "SAMPLE" }));
    expect(d.items.prefix).toBe("SAMPLE");
    expect(d.items.max).toBe(7);
    expect(d.items.counts).toEqual({ triaged: 2, "in-progress": 1, blocked: 1 });
    expect(d.items.list.at(-1)).toEqual({
      id: "SAMPLE-7",
      type: "feature",
      status: "blocked",
      topic: "pantry",
      title: "Pickles once the jars ship",
      waits: "OTHER-11",
    });
    expect(d.items.list.slice(0, -1).every((i) => !("waits" in i))).toBe(true);
    expect(parseDigest(digestText(d), "sample.status.json")).toEqual(d);
  });

  it("reads the highest id from every item given, closed ones too, and only the prefix's", () => {
    const mixed = [...blocked, { id: "SAMPLE-40", status: "done" }, { id: "OTHER-90", status: "triaged" }];
    expect(digestOf(input({ items: mixed, prefix: "SAMPLE" })).items.max).toBe(40);
    expect(digestOf(input({ items: [], prefix: "SAMPLE" })).items).toMatchObject({
      prefix: "SAMPLE",
      max: null,
    });
    expect(digestOf(input()).items.prefix).toBeNull();
  });

  it("a digest cut for size keeps the prefix and the highest id", () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({
      id: `SAMPLE-${i + 10}`,
      type: "chore",
      title: `A long fictional chore about the pantry shelves, number ${i}, ${"y".repeat(60)}`,
      status: "blocked",
      prd: "pantry",
      waits: "OTHER-11",
    }));
    const d = digestOf(input({ items: many, prefix: "SAMPLE" }));
    expect(Buffer.byteLength(digestText(d))).toBeLessThanOrEqual(DIGEST_MAX_BYTES);
    expect(d.cut).toContain("items");
    expect(d.items.list).toEqual([]);
    expect(d.items).toMatchObject({ prefix: "SAMPLE", max: 2009, counts: { blocked: 2000 } });
  });

  it("the brief's basis weighs a row's wait", () => {
    const d = digestOf(input({ items: blocked, prefix: "SAMPLE" }));
    const moved = digestOf(
      input({ items: blocked.map((i) => (i.waits ? { ...i, waits: "OTHER-12" } : i)), prefix: "SAMPLE" }),
    );
    expect(basisOf({ sample: d })).not.toBe(basisOf({ sample: moved }));
    // A digest with no blocked row hashes as before the field.
    const plain = digestOf(input());
    const { prefix: _p, max: _m, ...older } = plain.items;
    expect(basisOf({ sample: plain })).toBe(basisOf({ sample: { ...plain, items: older } }));
  });

  it("the fleet's text names what a blocked item waits on", () => {
    const d = digestOf(input({ items: blocked, prefix: "SAMPLE" }));
    const text = formatFleet(
      { store: "x", projects: { sample: d }, problems: [], outside: [] },
      { now: NOW, project: "sample" },
    );
    expect(text).toContain(
      "    SAMPLE-7 blocked, waits on OTHER-11  feature  pantry  Pickles once the jars ship",
    );
    expect(text).toContain("    SAMPLE-1  feature  triaged  pantry  Jars on the top shelf");
  });
});

describe("parseDigest", () => {
  it("round-trips a digest", () => {
    const d = digestOf(input());
    expect(parseDigest(digestText(d), "sample.status.json")).toEqual(d);
  });

  it("refuses bad JSON and an unknown version, naming the file", () => {
    expect(() => parseDigest("{ not json", "sample.status.json")).toThrow(/^sample\.status\.json: not JSON/);
    expect(() => parseDigest("[1]", "sample.status.json")).toThrow(
      /sample\.status\.json: must hold one JSON object/,
    );
    expect(() => parseDigest(JSON.stringify({ v: 2, project: "sample" }), "sample.status.json")).toThrow(
      /sample\.status\.json: version 2/,
    );
  });

  it("names a project's file", () => expect(statusFileFor("sample")).toBe("sample.status.json"));
});

describe("digestDue", () => {
  const d = digestOf(input());
  const written = { at: NOW, ...digestHashes(d) };
  const later = (/** @type {number} */ ms) => NOW + ms;
  const askChanged = digestOf(
    input({ facts: facts({ asks: [{ ...facts().asks[0], text: "Which shelf now?" }] }) }),
  );
  const itemsChanged = digestOf(input({ items: items.slice(0, 2) }));

  it("urgent: the urgent parts changed and a minute passed", () => {
    expect(digestDue(undefined, d, NOW)).toBe("urgent");
    expect(digestDue(written, askChanged, later(URGENT_MS))).toBe("urgent");
    expect(digestDue(written, askChanged, later(URGENT_MS - 1))).toBeNull();
  });

  it("says a project shares the main backlog chat only when it does, and a change of it is urgent", () => {
    const shared = digestOf(input({ shared: true, sharedWith: "oven" }));
    expect([shared.shared, shared.sharedWith, "shared" in d]).toEqual([true, "oven", false]);
    const sharing = { on: true, main: "oven", at: NOW };
    expect(parseDigest(digestText(digestOf(input({ shared: true, sharing }))), "f")).toMatchObject({
      sharing,
    });
    expect(digestDue(written, shared, later(URGENT_MS))).toBe("urgent");
    expect(digestDue({ at: NOW, ...digestHashes(shared) }, d, later(URGENT_MS))).toBe("urgent");
  });

  it("changed: anything but `at` changed and 5 minutes passed", () => {
    expect(digestDue(written, itemsChanged, later(CHANGED_MS - 1))).toBeNull();
    expect(digestDue(written, itemsChanged, later(CHANGED_MS))).toBe("changed");
    // `at` alone is no change.
    expect(digestDue(written, digestOf(input({ now: later(CHANGED_MS) })), later(CHANGED_MS))).toBeNull();
  });

  it("heartbeat: 30 minutes passed with nothing changed", () => {
    expect(digestDue(written, d, later(HEARTBEAT_MS - 1))).toBeNull();
    expect(digestDue(written, d, later(HEARTBEAT_MS))).toBe("heartbeat");
  });
});

describe("digestStep against a temp bare store", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let remote;
  /** @type {ReturnType<typeof storeFor>} */ let store;
  /** @type {ReturnType<typeof storeFor>} */ let reader;

  beforeAll(() => {
    root = realpathSync(tempDir("fleet-digest-"));
    remote = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    store = storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "clones-mac-a") } });
    reader = storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "clones-mac-b") } });
  });
  afterAll(() => removeTemp(root));

  it("publishedDigest reads the one there is now, whatever was fetched, and throws where it can't", () => {
    const other = storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "clones-mac-c") } });
    const put = (/** @type {string} */ text) =>
      store.write("mill.status.json", () => text, "mill", { log: () => {} });
    const at = (/** @type {string} */ now) => JSON.stringify({ v: 1, project: "mill", at: now });
    const read = (over = {}) => publishedDigest({ store: { ...other, ...over }, project: "mill" });
    expect(read()).toBeNull();
    for (const now of ["one", "two"]) {
      put(at(now));
      expect(read()?.at).toBe(now);
    }
    expect(() => read({ renew: () => false })).toThrow(/fetched/);
    const unread = (/** @type {string} */ file, /** @type {any} */ opts) => {
      if (file !== "mill.status.json") return other.read(file, opts);
      if (opts.strict) throw new Error("git show failed");
      return null;
    };
    expect(() => read({ read: unread })).toThrow("git show failed");
    put("{");
    expect(() => read()).toThrow(DigestError);
  });

  it("publishedDigest asks the hub anew, past what a list just read", () => {
    const marker = JSON.stringify({ v: 1, kinds: ["digests"] });
    const moved = { read: () => marker, names: () => [], renew: () => expect.fail("fetched") };
    let now = "one";
    const hub = () => [{ key: "mill", record: { v: 1, project: "mill", at: now } }];
    expect(digestsNow({ store: moved, hub }).mill?.at).toBe("one");
    now = "two";
    expect(publishedDigest({ store: moved, project: "mill", hub })?.at).toBe("two");
    expect(publishedDigest({ store: moved, project: "well", hub })).toBeNull();
  });

  /** One step at NOW+MS with the digest INPUT builds; how often build ran. */
  const step = (/** @type {any} */ state, /** @type {number} */ ms, over = {}, opts = {}) => {
    let built = 0;
    const r = digestStep({
      store,
      project: "sample",
      state,
      build: () => (built++, digestOf(input({ now: NOW + ms, ...over }))),
      now: NOW + ms,
      ...opts,
    });
    return { ...r, built };
  };
  const stored = () =>
    parseDigest(/** @type {string} */ (reader.read("sample.status.json")), "sample.status.json");

  it("writes the file on the first step, then only when one is due", () => {
    const first = step(undefined, 0);
    expect(first.lines).toEqual([
      expect.stringMatching(/^fleet: wrote sample\.status\.json \(urgent, \d+ bytes\)$/),
    ]);
    expect(first.state.at).toBe(NOW);
    expect(stored().asks[0].text).toBe("Which shelf takes the jars?");

    // A changed ask: not before a minute, and build isn't called before then.
    const askOver = { facts: facts({ asks: [{ ...facts().asks[0], text: "Which shelf now?" }] }) };
    const early = step(first.state, URGENT_MS - 1, askOver);
    expect(early).toEqual({ lines: [], state: first.state, built: 0 });
    const urgent = step(first.state, URGENT_MS, askOver);
    expect(urgent.lines[0]).toMatch(/^fleet: wrote sample\.status\.json \(urgent/);
    expect(stored().asks[0].text).toBe("Which shelf now?");

    // A changed item count waits 5 minutes.
    const itemsOver = { ...askOver, items: items.slice(0, 1) };
    const quiet = step(urgent.state, URGENT_MS + 2 * 60_000, itemsOver);
    expect(quiet.built).toBe(1);
    expect(quiet.lines).toEqual([]);
    expect(quiet.state).toBe(urgent.state);
    expect(stored().items.counts).toEqual({ triaged: 2, "in-progress": 1 });
    const changed = step(urgent.state, URGENT_MS + CHANGED_MS, itemsOver);
    expect(changed.lines[0]).toMatch(/^fleet: wrote sample\.status\.json \(changed/);
    expect(stored().items.counts).toEqual({ triaged: 1 });

    // Nothing changed: written again at 30 minutes.
    const base = URGENT_MS + CHANGED_MS;
    expect(step(changed.state, base + HEARTBEAT_MS - 1, itemsOver).lines).toEqual([]);
    const beat = step(changed.state, base + HEARTBEAT_MS, itemsOver);
    expect(beat.lines[0]).toMatch(/^fleet: wrote sample\.status\.json \(heartbeat/);
    expect(stored().at).toBe(new Date(NOW + base + HEARTBEAT_MS).toISOString());
  });

  it("a dry run writes nothing and prints one line", () => {
    const head = reader.head();
    const r = step(undefined, 0, { charter: "Dry run's charter." }, { dryRun: true });
    expect(r.lines).toEqual([expect.stringMatching(/^fleet: would write sample\.status\.json \(urgent/)]);
    expect(r.state).toEqual({});
    expect(reader.head()).toBe(head);
    expect(stored().charter?.text).not.toBe("Dry run's charter.");
  });

  it("an unreachable store returns one line and the old state", () => {
    const gone = storeFor(join(root, "no-such-store.git"), {
      env: { RISA_INBOX_STORE: join(root, "clones-gone") },
    });
    const old = { at: NOW - HEARTBEAT_MS, urgent: "u", all: "a" };
    const r = digestStep({
      store: gone,
      project: "sample",
      state: old,
      build: () => digestOf(input()),
      now: NOW,
    });
    expect(r.lines).toEqual([
      expect.stringMatching(/^fleet: couldn't write sample\.status\.json \(.*\); tried again next due tick$/),
    ]);
    expect(r.state).toBe(old);
  });
});

describe("the dispatcher's steps before the digests and machines cutover (RISA-2933)", () => {
  /** @type {string} */ let root;
  /** @type {ReturnType<typeof storeFor>} */ let store;
  /** @type {ReturnType<typeof storeFor>} */ let reader;
  let homes = 0;

  beforeAll(() => {
    root = realpathSync(tempDir("fleet-mirror-"));
    const remote = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    store = storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "clones-mac-a") } });
    reader = storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "clones-mac-b") } });
    // The marker as the fleet's store has it: claims and messages moved, digests and machines not.
    store.write(MARKER_FILE, () => markerText(["claims", "messages"]), "marker", { log: () => {} });
  });
  afterAll(() => removeTemp(root));

  /** A hub URL (its own HOME, so its own hub state file) and a fake hub keeping its rows. */
  const hubAt = (/** @type {string} */ url, { down = false } = {}) => {
    /** @type {Map<string, any>} */
    const rows = new Map();
    const hub = (/** @type {string} */ op, /** @type {any} */ a) => {
      if (down) throw new HubDown("connect ECONNREFUSED 127.0.0.1:1");
      if (op !== "records.put") throw new Error(`unexpected hub call ${op}`);
      rows.set(`${a.kind}/${a.key}`, a.record);
      return { written: true };
    };
    const env = { HOME: join(root, `home-${++homes}`), RISA_HUB_URL: url };
    /** @type {string[]} */
    const logged = [];
    return {
      rows,
      opts: { hub, env, log: (/** @type {string} */ l) => logged.push(l), mirror: true },
      logged,
    };
  };
  const steps = (/** @type {Record<string, any>} */ opts, /** @type {number} */ ms) => {
    const now = NOW + ms;
    const digest = digestStep({
      store,
      project: "sample",
      build: () => digestOf(input({ now })),
      now,
      ...opts,
    });
    const machine = machineStep({
      store,
      machine: "mac-a",
      now,
      build: () =>
        machineRecordOf({
          machine: "mac-a",
          now,
          load: { load: 1, cores: 8, busy: false },
          lanes: { cap: 3, running: 1 },
          accounts: [],
          tags: [],
          projects: [],
        }),
      ...opts,
    });
    return { digest, machine, now };
  };

  it("with a hub, writes the store files and the digest and machine rows on the hub", () => {
    const h = hubAt("postgres://fleet@hub.example.invalid/fleet");
    const { digest, machine, now } = steps(h.opts, 0);
    const at = new Date(now).toISOString();
    expect(h.rows.get("digest/sample")).toMatchObject({ project: "sample", at });
    expect(h.rows.get("machine/mac-a")).toMatchObject({ machine: "mac-a", at });
    expect(parseDigest(/** @type {string} */ (reader.read("sample.status.json")), "s").at).toBe(at);
    expect(JSON.parse(/** @type {string} */ (reader.read("mac-a.machine.json"))).at).toBe(at);
    expect([digest.state.at, machine.state.at]).toEqual([now, now]);
  });

  it("with the hub down, the store files are the records and the state moves on", () => {
    const h = hubAt("postgres://fleet@127.0.0.1:1/fleet", { down: true });
    const { digest, machine, now } = steps(h.opts, HEARTBEAT_MS);
    const at = new Date(now).toISOString();
    expect(parseDigest(/** @type {string} */ (reader.read("sample.status.json")), "s").at).toBe(at);
    expect(JSON.parse(/** @type {string} */ (reader.read("mac-a.machine.json"))).at).toBe(at);
    expect([digest.state.at, machine.state.at]).toEqual([now, now]);
    expect(h.logged).toHaveLength(1);
  });

  it("with no hub configured, nothing is put on one", () => {
    const h = hubAt("");
    steps(h.opts, 2 * HEARTBEAT_MS);
    expect(h.rows.size).toBe(0);
  });
});

describe("charterOf", () => {
  /** @type {string} */ let dir;
  beforeEach(() => (dir = realpathSync(tempDir("fleet-charter-"))));
  afterEach(() => removeTemp(dir));

  it("reads charter.md beside the backlog file, else null", () => {
    const config = { paths: { backlog: "work/backlog.md" } };
    expect(charterOf(dir, config)).toBeNull();
    mkdirSync(join(dir, "work"));
    writeFileSync(join(dir, "work/charter.md"), "Feed the town.\n");
    expect(charterOf(dir, config)).toBe("Feed the town.\n");
  });
});

describe("the tick's digest step", () => {
  useDispatchRepo();

  /** A stand-in for fleet's door: this machine leads the project, or (AWAY) another does. */
  const leadIs = ({ away = false } = {}) =>
    leadDoor(
      {
        INBOX_LEAD: "inbox",
        targetOf: () => ({ store: { read: () => null, write: () => null }, project: "fictional" }),
        inboxKeeper: () => null,
      },
      { fictional: away ? ledBy("mac-b") : leadsHere },
      "mac-a",
    );

  /** A stand-in fleet-digest.ts: records each step call and runs its build. */
  const fleetOf = () => {
    /** @type {any[]} */
    const calls = [];
    return {
      calls,
      targetOf: () => ({ store: { write: () => null }, project: "fictional" }),
      charterOf: () => "The fictional charter.",
      digestOf: (/** @type {any} */ i) => i,
      digestStep: (/** @type {any} */ o) => {
        calls.push({ ...o, built: o.build() });
        return { lines: ["fleet: wrote fictional.status.json (urgent, 1 bytes)"], state: { at: o.now } };
      },
    };
  };

  /** @type {NodeJS.ProcessEnv} */
  let saved;
  /** @type {string} */
  let cwd;
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, fixtureEnv);
    cwd = process.cwd();
    process.chdir(main);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  const tickWith = async (/** @type {Record<string, any>} */ opts, extra = {}) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const e = { ...fixtureEnv, RISA_MACHINE_NAME: "mac-a", ...extra };
    // The backlog helper runs with the process's own env.
    Object.assign(process.env, extra);
    return tick(pathsOf(main, e), { env: e, say: () => {}, ...opts }).lines;
  };

  it("calls the step once with a build that returns the fixture's rows on the project's lead", async () => {
    setRows([{ topic: "flavor-3", state: "running" }]);
    const itemsFile = join(rowsFile, "..", "items.json");
    writeFileSync(itemsFile, JSON.stringify(items.slice(0, 1)));
    const fleet = fleetOf();
    const lines = await tickWith({ home: leadIs(), fleet }, { STUB_ITEMS: itemsFile });
    expect(fleet.calls).toHaveLength(1);
    const [c] = fleet.calls;
    expect(c.project).toBe("fictional");
    expect(c.dryRun).toBe(false);
    expect(c.built.facts.rows.map((/** @type {any} */ r) => r.topic)).toEqual(["flavor-3"]);
    expect(c.built).toMatchObject({
      project: "fictional",
      machine: "mac-a",
      items: items.slice(0, 1),
      charter: "The fictional charter.",
    });
    expect(lines).toContain("fleet: wrote fictional.status.json (urgent, 1 bytes)");
  });

  it("isn't called on a machine that isn't the lead", async () => {
    const fleet = fleetOf();
    await tickWith({ home: leadIs({ away: true }), fleet });
    expect(fleet.calls).toHaveLength(0);
  });

  it("a throw is one fleet: line", async () => {
    const fleet = {
      ...fleetOf(),
      digestStep: () => {
        throw new Error("the store refused");
      },
    };
    const lines = await tickWith({ home: leadIs(), fleet });
    expect(lines).toContain("fleet: the store refused");
  });
});
