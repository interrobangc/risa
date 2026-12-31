// The open questions' order, urgency, reasons and push mark, which reach a reader two ways (hub-ask-views-2,
// RISA-5543, RISA-5544): from the command (`risa asks --relay`: relayFacts, rankedQuestions, relayPlan) and from the
// hub (rankScan, the tender's publish, the view fleet_read.asks_ranked). One table of cases goes through both,
// over the same asks on a hub and the same fictional checkout's records, heartbeats and backlog.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createReader } from "../../types/hub-read.mjs";
import { listStored, rankedQuestions, relayPlan } from "../attention/door.ts";
import { publishFacts } from "../fleet/state-facts.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { storeFor } from "../store/private-store-write.ts";
import { makeRemote } from "../test-support/private-store-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { relayFacts } from "./ask-facts.ts";
import { rankScan } from "./ask-rank-scan.ts";
import { sharedOf } from "./shared-facts.ts";

vi.mock("./shared-facts.ts", async (importOriginal) => {
  const own = /** @type {typeof import("./shared-facts.ts")} */ (await importOriginal());
  return { ...own, sharedOf: vi.fn(own.sharedOf) };
});

const NOW = Date.now();
const ago = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();
const STARTED = new Date(NOW - process.uptime() * 1000).toISOString();
/** Records: a live one by this process's own pid, and one whose process is gone. */
const live = (/** @type {string} */ kind) => ({ kind, pid: process.pid, started: STARTED });
const gone = (/** @type {string} */ kind) => ({ kind, pid: 999_999, started: STARTED });
const GO_BETWEEN = { backlog: live("backlog") };

/**
 * Each case: ASKS, filed in turn as a1, a2, … by `plan-bun` an hour ago and judged `now` unless they say otherwise; the session
 * RECORDS; INGIT: the backlog is a file of a git store, fetched just now; TYPED, minutes since the user typed to the go-between, on this machine; AFTER, topics that come after `oven`; and what both
 * must give, in order, as [id, urgency, how many reasons, push].
 */
const CASES = {
  "each `blocks` value, and none given": {
    asks: [{ blocks: "no" }, { blocks: "soon" }, { blocks: "now" }, { blocks: undefined, askedAt: ago(90) }],
    records: GO_BETWEEN,
    want: [
      ["a4", "now", 0, true],
      ["a3", "now", 0, true],
      ["a2", "soon", 0, true],
      ["a1", "no", 0, true],
    ],
  },
  "one unjudged past its time that blocks now, and one judged able to wait": {
    asks: [{ verdict: undefined, showAt: ago(50) }, { verdict: "later" }, { blocks: "soon" }],
    records: GO_BETWEEN,
    want: [
      ["a1", "now", 0, false],
      ["a2", "now", 0, false],
      ["a3", "soon", 0, true],
    ],
  },
  "a live prd asker": {
    asks: [
      { session: "prd-oven", blocks: "no" },
      { session: "prd-oven", blocks: "soon" },
    ],
    records: { ...GO_BETWEEN, "prd-oven": live("prd") },
    want: [
      ["a2", "now", 1, true],
      ["a1", "no", 1, true],
    ],
  },
  "an asker that has ended": {
    asks: [{ blocks: "soon" }],
    records: { ...GO_BETWEEN, "plan-bun": gone("plan") },
    want: [["a1", "soon", 1, true]],
  },
  "a topic others come after": {
    asks: [
      { topic: "tray", blocks: "now" },
      { topic: "oven", blocks: "soon" },
    ],
    records: GO_BETWEEN,
    after: ["bread", "cake"],
    want: [
      ["a2", "now", 2, true],
      ["a1", "now", 0, true],
    ],
  },
  "a topic others come after, the backlog in the store's git": {
    asks: [
      { topic: "tray", blocks: "now" },
      { topic: "oven", blocks: "soon" },
    ],
    records: GO_BETWEEN,
    after: ["bread"],
    inGit: true,
    want: [
      ["a2", "now", 1, true],
      ["a1", "now", 0, true],
    ],
  },
  "a session waiting on its ask": {
    asks: [{ blocks: "soon" }, { blocks: "soon" }],
    records: { ...GO_BETWEEN, "plan-bun": live("plan") },
    waits: "a2",
    want: [
      ["a2", "now", 1, true],
      ["a1", "soon", 0, true],
    ],
  },
  "another machine's ask, its asker's name an ended one's here": {
    asks: [{ machine: "pantry" }],
    records: { ...GO_BETWEEN, "plan-bun": gone("plan") },
    want: [["a1", "now", 0, true]],
  },
  "no go-between": {
    asks: [{}, { push: null }],
    records: {},
    want: [
      ["a1", "now", 0, true],
      ["a2", "now", 0, true],
    ],
  },
  "the user typing just now": { asks: [{}], records: GO_BETWEEN, typed: 1, want: [["a1", "now", 0, false]] },
  "the user gone a while": { asks: [{}], records: GO_BETWEEN, typed: 30, want: [["a1", "now", 0, true]] },
  "a question held for the tender, and one past its window": {
    asks: [
      { session: "dispatch-stuck", for: "tender", askedAt: ago(5) },
      { session: "dispatch-stuck", for: "tender", askedAt: ago(31) },
    ],
    records: { ...GO_BETWEEN, tender: live("tender") },
    want: [
      ["a2", "now", 0, true],
      ["a1", "now", 0, false],
    ],
  },
  "a question held for the coordinator": {
    asks: [{ session: "dispatch-stuck", for: "coordinator", handedAt: ago(5) }],
    records: { ...GO_BETWEEN, coordinator: live("coordinator") },
    want: [["a1", "now", 0, false]],
  },
  "a relayed one, a pushed one, and ones no longer open": {
    asks: [
      { relayedAt: ago(1) },
      { pushedAt: ago(1) },
      { answer: "rye", answeredAt: ago(1) },
      { doneAt: ago(1) },
      { kind: "report" },
      { kind: "report", notice: true },
    ],
    records: GO_BETWEEN,
    want: [
      ["a1", "now", 0, true],
      ["a2", "now", 0, true],
    ],
  },
  "nothing open": { asks: [{ kind: "report" }], records: GO_BETWEEN, want: [] },
};

describe("the open questions, by the command's rule and by the hub's view", () => {
  /** @type {string} */ let folder;
  /** @type {any} */ let db;
  /** @type {() => Promise<void>} */ let drop;
  beforeAll(async () => {
    folder = realpathSync(tempDir("ranked-view-"));
    const hub = await freshHub(join(folder, "hub"));
    drop = hub.drop;
    db = await connect(hub.url);
  });
  afterAll(async () => {
    await db?.end();
    await drop?.();
    removeTemp(folder);
  });
  afterEach(() => vi.unstubAllEnvs());

  /** The checkout of a case, named PROJECT, its asks filed on the hub; its main folder. */
  async function checkout(project, { asks, records, typed, after = [], inGit = false }) {
    const main = join(folder, project);
    const loops = join(main, ".loops");
    for (const d of [".asks", ".sessions", ".heartbeat/backlog"])
      mkdirSync(join(loops, d), { recursive: true });
    mkdirSync(join(main, "work"));
    const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    delete sample.inbox;
    const remote = join(folder, `${project}.git`);
    const inbox = inGit ? { inbox: { repo: remote, planning: true } } : {};
    writeFileSync(join(main, "risa.json"), JSON.stringify({ ...sample, name: project, ...inbox }));
    writeFileSync(join(loops, ".asks/.on-hub"), "");
    const backlog = [
      "## Topics\n",
      "| PRD | Flags | After | Hot files | Doc and notes |",
      "| --- | ----- | ----- | --------- | ------------- |",
      "| `oven` | — | — | — | — |",
      ...after.map((t) => `| \`${t}\` | — | \`oven\` | — | — |`),
      "\n## Items\n",
    ].join("\n");
    if (inGit) {
      makeRemote(remote);
      const store = storeFor(remote);
      store.write(`${project}/backlog.md`, () => backlog, "seed", { log: () => {} });
      store.renew();
    } else writeFileSync(join(main, "work/backlog.md"), backlog);
    for (const [name, record] of Object.entries(records))
      writeFileSync(join(loops, ".sessions", `${name}.json`), JSON.stringify(record));
    if (typed !== undefined)
      writeFileSync(
        join(loops, ".heartbeat/backlog/session.json"),
        JSON.stringify({ pid: process.pid, promptAt: ago(typed) }),
      );
    for (const [i, { machine = "galley", ...ask }] of asks.entries())
      await OPS["asks.create"](db, {
        project,
        machine,
        ask: {
          kind: "question",
          session: "plan-bun",
          topic: "bun",
          text: `Question ${i + 1}?`,
          options: [],
          blocks: "now",
          push: "go-between",
          verdict: "now",
          askedAt: ago(60 - i),
          ...ask,
        },
      });
    return main;
  }

  /** A process under this one that runs `ask --wait ID`, until the test ends. */
  const waiter = async (/** @type {string} */ id) => {
    const child = spawnGroup(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000); console.log(1)", "ask", "--wait", id],
      { stdio: ["ignore", "pipe", "ignore"], limit: 30 },
    );
    await new Promise((resolve) => child.stdout?.once("data", resolve));
    return child;
  };

  it.each(Object.entries(CASES))("agree on %s", async (name, c) => {
    const project = `case-${Object.keys(CASES).indexOf(name)}`;
    vi.stubEnv("RISA_INBOX_STORE", join(folder, "clones"));
    for (const role of ["AUTHOR", "COMMITTER"]) {
      vi.stubEnv(`GIT_${role}_NAME`, "T");
      vi.stubEnv(`GIT_${role}_EMAIL`, "t@example.com");
    }
    const main = await checkout(project, c);
    const child = c.waits ? await waiter(c.waits) : null;
    vi.stubEnv("RISA_MACHINE_NAME", "galley");
    vi.stubEnv("RISA_CONFIG", join(main, "risa.json"));
    const call = (/** @type {string} */ op, /** @type {any} */ args) => OPS[op](db, args);
    try {
      const dir = join(main, ".loops/.asks");
      const facts = await relayFacts(dir);
      const asks = (await listStored(dir, { hub: call })).map((s) => s.ask);
      const text = new Map(asks.map((a) => [a.id, a.text]));
      const byCommand = rankedQuestions(asks, facts, NOW).map((q) => ({ ...q, text: text.get(q.id) }));
      // The list a session relays from marks each it has the same way.
      for (const a of relayPlan(asks, facts, NOW).questions.filter((q) => q.kind === "question"))
        expect([a.id, a.push]).toEqual([a.id, byCommand.find((q) => q.id === a.id)?.push]);

      /** @type {string[]} */
      const log = [];
      const ranked = await rankScan({
        checkouts: [[`${project}-repo`, main]],
        machine: "galley",
        now: NOW,
        env: { HOME: folder, RISA_INBOX_STORE: join(folder, "clones") },
        call,
        log: (line) => log.push(line),
      });
      expect(log).toEqual([]);
      await publishFacts(db, { machine: "galley", facts: ranked, ttlSec: 60 });
      const rows = await createReader((text) => db.query(text)).asks_ranked({ project });
      expect(rows.map((r) => [r.project, r.machine])).toEqual([[project, "galley"]]);
      expect(rows[0].questions).toEqual(byCommand);
      expect(rows[0].questions.map((q) => [q.id, q.urgency, q.reasons.length, q.push])).toEqual(c.want);
    } finally {
      child?.kill();
    }
  });

  /** The marks of one question judged now, in a project that shares the main chat of `mill`, its hub's PRESENCE as given. */
  async function sharedMarks(/** @type {string} */ project, /** @type {() => any} */ presence) {
    const main = await checkout(project, { asks: [{}], records: {} });
    vi.stubEnv("RISA_MACHINE_NAME", "galley");
    vi.stubEnv("RISA_CONFIG", join(main, "risa.json"));
    vi.mocked(sharedOf).mockReturnValue({ on: true, main: "mill" });
    /** @type {string[]} */
    const log = [];
    try {
      const ranked = await rankScan({
        checkouts: [[`${project}-repo`, main]],
        machine: "galley",
        now: NOW,
        env: { HOME: folder, RISA_INBOX_STORE: join(folder, "clones") },
        call: async (/** @type {string} */ op, /** @type {any} */ args) =>
          op === "facts.list" ? presence() : OPS[op](db, args),
        log: (line) => log.push(line),
      });
      return { log, marks: ranked.map((f) => f.fact.questions.map((/** @type {any} */ q) => q.push)) };
    } finally {
      vi.mocked(sharedOf).mockReset();
    }
  }
  const chat = (/** @type {any} */ fact) => () => ({
    ready: true,
    rows: [{ machine: "pantry", fact: { store: "mill", session: "backlog", ...fact } }],
  });

  it("in a project that shares the main chat, nothing rings while the user types there, on another machine too", async () => {
    expect((await sharedMarks("shared-typing", chat({ userAt: ago(1) }))).marks).toEqual([[false]]);
    expect((await sharedMarks("shared-quiet", chat({ userAt: ago(30) }))).marks).toEqual([[true]]);
  });

  it("rings with that chat gone, or its time unknown", async () => {
    expect((await sharedMarks("shared-gone", () => ({ ready: true, rows: [] }))).marks).toEqual([[true]]);
    expect((await sharedMarks("shared-older", chat({}))).marks).toEqual([[true]]);
    expect((await sharedMarks("shared-other", chat({ store: "forge", userAt: ago(1) }))).marks).toEqual([
      [true],
    ]);
  });

  it("leaves the project unranked, and says so, when the hub can't give that chat", async () => {
    const { marks, log } = await sharedMarks("shared-unread", () => ({ ready: false }));
    expect(marks).toEqual([]);
    expect(log.join()).toContain("session list");
  });
});
