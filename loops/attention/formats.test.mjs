// What older releases and risa-console read of an ask (PAGE.md, "Formats that must not change"), field
// by field: asks as release v0.41.0 wrote them are read, answered and dismissed here, and this
// release's hold the same fields, on files, on the hub and through the outage queue. Then an answer given
// elsewhere, in its file and its row, and the run log's report and signal events.
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { hubCallNow } from "../store/tick-hub.ts";
import { dropCalls } from "../test-support/held-calls.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { answerAsk, createAsk, dismissAsk, getAsk, settleAsk } from "./asks.ts";
import { ON_HUB, drainQueue } from "./asks-store.ts";
import { addAnswer, parseAnswers } from "./answers.ts";
import { runReport } from "./report.ts";
import { signalReport } from "./signal.ts";

// The hub calls go over one kept connection, not a Node process each.
vi.mock("../store/tick-hub.ts", async (real) =>
  (await import("../test-support/held-calls.ts")).heldCalls(await real()),
);

const T = Date.parse("2026-12-22T09:00:00.000Z");
const at = (/** @type {number} */ s) => new Date(T + s * 1000).toISOString();
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const CASE_MS = scaledWait(60_000);

/** The fields v0.41.0 wrote on every ask. */
const BASE = {
  session: "prd-oven",
  topic: "oven",
  options: [],
  recommended: null,
  defaults: false,
  defaultAt: null,
  askedAt: at(0),
  answer: null,
  answeredAt: null,
  defaulted: false,
  doneAt: null,
};
const QUESTION = { ...BASE, kind: "question", options: ["rye", "spelt"], blocks: "now", relayedAt: null };
/** The asks v0.41.0 wrote for FILED, by kind. @type {Record<string, any>} */
const OLD = {
  question: {
    ...QUESTION,
    asker: "baker",
    text: "Which flour?",
    recommended: "rye",
    defaults: true,
    defaultAt: at(1800),
    push: "go-between",
    blocks: "soon",
  },
  card: { ...QUESTION, text: "Build it?", card: true, unwaited: true, needsUser: true, needsUserAt: at(0) },
  report: { ...BASE, kind: "report", text: "Loaves out", notice: true },
  decided: {
    ...QUESTION,
    text: "Which tin?",
    skeptic: { id: "s1", verdict: "decide", why: "clear" },
    answer: "spelt",
    answeredAt: at(0),
    defaulted: true,
  },
};
const ask = { kind: "question", session: "prd-oven", topic: "oven", options: ["rye", "spelt"], now: T };
/** What files each of OLD. @type {Record<string, any>} */
const FILED = {
  question: {
    ...ask,
    asker: "baker",
    text: "Which flour?",
    recommended: "rye",
    defaults: true,
    waitMin: 30,
    push: "go-between",
    blocks: "soon",
  },
  card: { ...ask, text: "Build it?", card: true, unwaited: true },
  report: { ...ask, kind: "report", options: [], text: "Loaves out", notice: true },
  decided: {
    ...ask,
    text: "Which tin?",
    skeptic: { id: "s1", verdict: "decide", why: "clear" },
    chose: "spelt",
  },
};
const KINDS = Object.keys(OLD);
/** What this release writes beside OLD's: when a question nobody judged is shown (RISA-6249), and its options that need the user's own words (RISA-6110). @type {Record<string, any>} */
const SINCE = {
  a1: { showAt: at(600), ownWords: [] },
  a2: { showAt: at(0), ownWords: [] },
  a4: { ownWords: [] },
};
const since = (/** @type {string} */ id) => SINCE[id] ?? {};

const root = realpathSync(tempDir("ask-formats-"));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
beforeAll(async () => {
  hub = await freshHub(join(root, "hub"));
  vi.stubEnv("RISA_MACHINE", "galley");
  vi.stubEnv("RISA_HUB_URL", hub.url);
}, CASE_MS);
afterAll(async () => {
  vi.unstubAllEnvs();
  dropCalls();
  await hub?.drop();
  removeTemp(root);
});

/** The asks folder of a fixture checkout NAME, on the hub when MARKED. */
function folder(/** @type {string} */ name, marked = false) {
  const main = join(root, name);
  const dir = join(main, ".loops", ".asks");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(main, "risa.json"), `${JSON.stringify({ ...sample, name }, null, 2)}\n`);
  if (marked) writeFileSync(join(dir, ON_HUB), "");
  return dir;
}
/** An ask as it lies in DIR, by a plain read of the file or the row. */
const stored = (/** @type {string} */ dir, /** @type {string} */ id, project = "") =>
  project
    ? hubCallNow("asks.get", { project, id }, { env: { ...process.env, RISA_HUB_URL: hub.url } }).ask
    : JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));

/** What answering, settling and dismissing write, over OLD's asks in DIR, each with ALSO(id) kept beside its fields. */
function use(/** @type {string} */ dir, project = "", also = (/** @type {string} */ _id) => ({})) {
  const read = (/** @type {string} */ id) => stored(dir, id, project);
  settleAsk(dir, "a1", { now: T + 1_900_000 });
  expect(read("a1")).toEqual({
    ...OLD.question,
    id: "a1",
    ...also("a1"),
    answer: "rye",
    answeredAt: at(1900),
    defaulted: true,
  });
  answerAsk(dir, "a2", "2", { now: T + 1000 });
  expect(read("a2")).toEqual({ ...OLD.card, id: "a2", ...also("a2"), answer: "spelt", answeredAt: at(1) });
  for (const [id, kind] of [
    ["a3", "report"],
    ["a4", "decided"],
  ]) {
    dismissAsk(dir, id, { now: T + 2000 });
    expect(read(id)).toEqual({ ...OLD[kind], id, ...also(id), doneAt: at(2) });
  }
}

describe("an ask as the last release wrote it", () => {
  it("is what this release writes, field by field, answered, settled and dismissed on files", () => {
    const dir = folder("rye-files");
    KINDS.forEach((kind, i) => {
      const { id } = createAsk(dir, FILED[kind]);
      expect(id).toBe(`a${i + 1}`);
      expect(stored(dir, id)).toEqual({ ...OLD[kind], id, ...since(id) });
    });
    use(dir, "", since);
    expect(
      readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .sort(),
    ).toEqual(["a1.json", "a2.json", "a3.json", "a4.json"]);
  });

  it("is read, answered and dismissed here on files", () => {
    const dir = folder("spelt-files");
    KINDS.forEach((kind, i) => {
      const id = `a${i + 1}`;
      writeFileSync(join(dir, `${id}.json`), `${JSON.stringify({ id, ...OLD[kind] }, null, 2)}\n`);
      expect(getAsk(dir, id)).toMatchObject({ id, ...OLD[kind] });
    });
    use(dir);
  });

  it(
    "is what this release writes on the hub",
    () => {
      const dir = folder("rye-hub", true);
      KINDS.forEach((kind, i) => {
        const { id } = createAsk(dir, FILED[kind]);
        expect(id).toBe(`a${i + 1}`);
        expect(stored(dir, id, "rye-hub")).toEqual({ ...OLD[kind], id, ...since(id) });
      });
      use(dir, "rye-hub", since);
    },
    CASE_MS,
  );

  it(
    "is read, answered and dismissed here on the hub",
    () => {
      const dir = folder("spelt-hub", true);
      const asks = KINDS.map((kind, i) => ({ id: `a${i + 1}`, ...OLD[kind] }));
      hubCallNow(
        "asks.import",
        { project: "spelt-hub", machine: "galley", home: true, asks, highest: 4 },
        { env: { ...process.env, RISA_HUB_URL: hub.url } },
      );
      for (const a of asks) expect(getAsk(dir, a.id)).toMatchObject(a);
      use(dir, "spelt-hub");
    },
    CASE_MS,
  );

  it(
    "keeps its fields through the outage queue, with the queue's key and time, and is used after",
    () => {
      const dir = folder("oat-hub", true);
      vi.stubEnv("RISA_HUB_URL", DEAD);
      KINDS.forEach((kind, i) =>
        expect(createAsk(dir, { ...FILED[kind], queue: true })).toMatchObject({
          id: `q${i + 1}`,
          queued: true,
        }),
      );
      vi.stubEnv("RISA_HUB_URL", hub.url);
      // One drain files as many as its time allows.
      const filed = [];
      while (filed.length < KINDS.length) {
        const drained = drainQueue(dir, { now: T });
        expect(drained.out).toBeNull();
        filed.push(...drained.filed);
      }
      /** What the queue adds. @type {Record<string, any>} */
      const added = {};
      KINDS.forEach((kind, i) => {
        const id = `a${i + 1}`;
        const { queueKey, queuedAt, ...kept } = stored(dir, id, "oat-hub");
        expect(queueKey).toEqual(expect.any(String));
        expect(queuedAt).toBe(at(0));
        expect(kept).toEqual({ ...OLD[kind], id, ...since(id) });
        added[id] = { queueKey, queuedAt, ...since(id) };
      });
      use(dir, "oat-hub", (id) => added[id]);
    },
    CASE_MS,
  );
});

describe("an answer given elsewhere", () => {
  const ANSWER = {
    n: 1,
    id: "a1",
    askedAt: at(0),
    kind: "answer",
    reply: "2",
    by: { machine: "galley", project: "bakery", session: "backlog", role: "backlog" },
    at: at(60),
    applied: null,
  };
  const APPLIED = { at: at(90), ok: true, line: "a1 answered: spelt" };
  const ask = { ...OLD.question, id: "a1", answer: null, defaulted: false };
  const digest = { project: "oven", asks: [ask] };
  const given = { project: "oven", id: "a1", kind: "answer", reply: "2", by: ANSWER.by, now: T + 60_000 };

  it("holds the fields v0.41.0 wrote", () => {
    const now = addAnswer(parseAnswers(null), digest, given);
    expect(JSON.parse(JSON.stringify(now))).toEqual({ v: 1, seq: 1, answers: [ANSWER] });
    const old = JSON.stringify({ v: 1, seq: 1, answers: [{ ...ANSWER, applied: APPLIED }] });
    expect(parseAnswers(old)).toEqual(JSON.parse(old));
  });

  it(
    "holds them in the hub's row too",
    () => {
      const call = (/** @type {string} */ op, /** @type {any} */ args) =>
        hubCallNow(op, { project: "oven", ...args }, { env: { ...process.env, RISA_HUB_URL: hub.url } });
      expect(call("answers.add", { entry: ANSWER, now: at(60) })).toEqual({ n: 1 });
      expect(call("answers.list", {})).toEqual({ oven: { v: 1, seq: 1, answers: [ANSWER] } });
      expect(call("answers.applied", { marks: [{ n: 1, ...APPLIED }] })).toEqual({ marked: 1 });
      expect(call("answers.list", {}).oven.answers).toEqual([{ ...ANSWER, applied: APPLIED }]);
    },
    CASE_MS,
  );
});

describe("the run log's events", () => {
  it("a report and a signal hold the fields v0.41.0 wrote", () => {
    const main = join(root, "logged");
    mkdirSync(join(main, ".git"), { recursive: true });
    writeFileSync(join(main, "risa.json"), JSON.stringify({ ...sample, name: "logged" }));
    /** @type {{ file: string, kind: string, fields: object, at: Date }[]} */
    const log = [];
    const ports = {
      send: () => "queued",
      log: {
        read: () => [],
        append: (
          /** @type {string} */ file,
          /** @type {string} */ kind,
          /** @type {object} */ fields,
          /** @type {{ now: Date }} */ { now },
        ) => log.push({ file, kind, fields, at: now }),
      },
    };
    const env = { RISA_CONFIG: join(main, "risa.json"), RISA_MACHINE_NAME: "galley" };
    runReport(["the oven door sticks", "--session", "prd-oven"], { ports, env, cwd: main, now: T });
    const send = () => {
      throw new Error("no line\nmore");
    };
    const lost = { source: "jobs", key: "job-lost:x", what: "a job was lost" };
    signalReport(lost, { ports: { ...ports, send }, env, cwd: main, now: T });
    const file = join(main, ".loops", ".run-log.jsonl");
    expect(log).toEqual([
      {
        file,
        kind: "report",
        fields: {
          report: "fault",
          hash: expect.stringMatching(/^[0-9a-f]{16}$/),
          target: "logged",
          session: "prd-oven",
          machine: "galley",
        },
        at: new Date(T),
      },
      {
        file,
        kind: "signal",
        fields: { key: "job-lost:x", source: "jobs", outcome: "error", why: "no line" },
        at: new Date(T),
      },
    ]);
  });
});
