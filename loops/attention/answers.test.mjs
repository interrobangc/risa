// Asks through the hub (answers.ts, RISA-1159): the answers' codec and its
// refusals as unit cases; `risa fleet answer` through the fleet's front on one fictional machine
// (mac-b) and the home's step on another (mac-a), against a hub (freshHub), a temp bare repo standing in
// for the inbox store and a temp asks folder; and the tick's call with a stand-in lead and
// a stand-in fleet module, in this process (as fleet-digest.test.mjs runs one). Temp
// machine configs and clone folders per machine; never ~/.risa. The front and its hub calls run in this
// process, the first answer and the ask --wait on it as processes of their own. All projects, machines and
// asks are fictional.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { inProcHub } from "../../backlog/test-hub-inproc.mjs";
import { setAway } from "../sessions/away.ts";
import { hubCall } from "../store/hub.ts";
import { HubDown } from "../store/hub-db.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { createAsk, getAsk, isUsers, listAsks, settleAsk } from "./door.ts";
import { AnswerError, KEEP_MS, addAnswer, answersStep, applyAnswers, parseAnswers } from "./answers.ts";
import { digestOf } from "../fleet/fleet-digest.ts";
import {
  env as fixtureEnv,
  main as fixtureMain,
  scripts,
  useDispatchRepo,
} from "../dispatch/dispatch-fixture.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { tempDir, testTempDir, removeTemp } from "../test-support/test-temp.mjs";
import { ledBy, leadDoor, leadsHere } from "../test-support/test-lead.ts";
import { AS_CARDED, isLateCard } from "../planning/door.ts";
import { awayEnv } from "../test-support/away-env.ts";
import { lineWith } from "../test-support/line-with.ts";

// Node's own require: the runner must load the CLI, and the dispatcher, outside Vitest's module runner.
const load = createRequire(import.meta.url);
/** @type {typeof import("../../backlog/test-backlog-inproc.mjs")} */
const { runInProc } = load("../../backlog/test-backlog-inproc.mjs");
afterAll(inProcHub());

const NOW = Date.parse("2026-11-29T12:00:00Z");
const BY = { machine: "mac-b", project: "orchard", session: "backlog" };

/** A fictional digest listing ASKS. */
const digest = (/** @type {Record<string, any>[]} */ asks) =>
  digestOf({ project: "bakery", machine: "mac-a", now: NOW, facts: { rows: [], asks } });

const question = {
  id: "a1",
  kind: "question",
  topic: "pantry",
  text: "Which flour for the loaf?",
  options: ["rye", "spelt"],
  recommended: "rye",
  askedAt: "2026-11-29T11:50:00.000Z",
  defaultAt: "2026-11-29T12:20:00.000Z",
  answer: null,
  answeredAt: null,
};
const report = {
  id: "a2",
  kind: "report",
  topic: "pantry",
  text: "The oven is fixed.",
  askedAt: question.askedAt,
};
const answered = { ...question, id: "a3", answer: "spelt", answeredAt: "2026-11-29T11:55:00.000Z" };
const defaulted = { ...question, id: "a4", answer: "rye", answeredAt: question.defaultAt, defaulted: true };
const settled = {
  ...question,
  id: "a5",
  answer: "spelt",
  answeredAt: "2026-11-29T11:56:00.000Z",
  settled: true,
};
const d = digest([question, report, answered, defaulted, settled]);
const empty = parseAnswers(null);
const add = (/** @type {any} */ answers, /** @type {Record<string, any>} */ e) =>
  addAnswer(answers, d, { kind: "answer", reply: "1", by: BY, now: NOW, project: "bakery", ...e });

describe("the answers codec", () => {
  it("reads no text as the empty value and round-trips one", () => {
    expect(empty).toEqual({ v: 1, seq: 0, answers: [] });
    const one = add(empty, { id: "a1" });
    expect(parseAnswers(JSON.stringify(one))).toEqual(one);
    expect(one).toEqual({
      v: 1,
      seq: 1,
      answers: [
        {
          n: 1,
          id: "a1",
          askedAt: question.askedAt,
          kind: "answer",
          reply: "1",
          by: BY,
          at: new Date(NOW).toISOString(),
          applied: null,
        },
      ],
    });
  });

  it("refuses another version and a file that isn't JSON, naming the file", () => {
    expect(() => parseAnswers('{"v":2,"seq":0,"answers":[]}', "bakery.answers.json")).toThrow(
      /(?=.*bakery\.answers\.json)(?=.*\b2\b)(?=.*\b1\b)/,
    );
    expect(() => parseAnswers("{", "bakery.answers.json")).toThrow(/^bakery\.answers\.json: not JSON/);
  });

  it("refuses each case with one line", () => {
    const refused = (/** @type {() => unknown} */ f) => {
      try {
        f();
      } catch (e) {
        expect(e).toBeInstanceOf(AnswerError);
        return /** @type {Error} */ (e).message;
      }
      throw new Error("not refused");
    };
    expect(
      refused(() =>
        addAnswer(empty, null, { id: "a1", kind: "answer", reply: "1", by: BY, project: "bakery" }),
      ),
    ).toMatch(/(?=.*no digest)(?=.*bakery)/);
    expect(refused(() => add(empty, { id: "a9" }))).toMatch(
      /(?=.*bakery)(?=.*\ba9\b)(?=.*a1, a2, a3, a4, a5)/,
    );
    expect(refused(() => add(empty, { id: "a2" }))).toMatch(/(?=.*bakery a2\b)(?=.*--done)/);
    expect(refused(() => add(empty, { id: "a3" }))).toMatch(
      /(?=.*bakery a3\b)(?=.*already answered)(?=.*spelt)/,
    );
    expect(refused(() => add(empty, { id: "a4" }))).toMatch(/(?=.*bakery a4\b)(?=.*default)(?=.*"rye")/);
    // RISA-3095: a triager-settled answer is shown as settled, not as the user's own.
    expect(refused(() => add(empty, { id: "a5" }))).toMatch(
      /^(?=.*bakery a5\b)(?=.*triager)(?=.*"spelt")(?!.*default)/,
    );
    const one = add(empty, { id: "a1" });
    expect(refused(() => add(one, { id: "a1", reply: "spelt", now: NOW + 120_000 }))).toMatch(
      /(?=.*"1")(?=.*bakery a1\b)(?=.*already waits)(?=.*mac-b \(orchard, backlog\))(?=.*\b2m ago)/,
    );
  });

  it("takes --done for a report and for an answered ask", () => {
    const r = add(empty, { id: "a2", kind: "done", reply: null });
    expect(r.answers[0]).toMatchObject({ id: "a2", kind: "done", reply: null });
    const a = add(r, { id: "a3", kind: "done", reply: null });
    expect(a.answers.map((e) => e.id)).toEqual(["a2", "a3"]);
  });

  it("drops applied entries older than 7 days at the next add, keeping the rest", () => {
    const old = add(empty, { id: "a1" });
    old.answers[0].applied = { at: new Date(NOW).toISOString(), ok: true, line: "a1 answered: rye" };
    const kept = add(old, { id: "a2", kind: "done", now: NOW + KEEP_MS - 1000 });
    expect(kept.answers.map((e) => e.n)).toEqual([1, 2]);
    kept.answers[1].applied = { at: new Date(NOW).toISOString(), ok: true, line: "a2 dismissed" };
    const later = add(kept, { id: "a3", kind: "done", now: NOW + KEEP_MS + 1000 });
    expect(later.answers.map((e) => e.n)).toEqual([3]);
    expect(later.seq).toBe(3);
  });
});

describe("applying what waits (applyAnswers)", () => {
  it("refuses a missing ask, and leaves a busy one for the next tick", () => {
    const dir = join(testTempDir("apply-"), "asks");
    const a = createAsk(dir, { kind: "question", topic: "pantry", text: "Which flour?", options: ["rye"] });
    const entry = { askedAt: a.askedAt, kind: "answer", reply: "1", by: BY, at: a.askedAt, applied: null };
    /** @type {any} */
    const waiting = {
      v: 1,
      seq: 2,
      answers: [
        { ...entry, n: 1, id: "a9" },
        { ...entry, n: 2, id: a.id },
      ],
    };
    const lock = join(dir, `.${a.id}.lock`);
    writeFileSync(lock, `${process.pid} held`);
    const first = applyAnswers(waiting, { asksDir: dir, now: NOW });
    expect(first.marks).toEqual([{ n: 1, at: new Date(NOW).toISOString(), ok: false, line: lineWith("a9") }]);
    for (const word of ["fleet: ", a.id, "busy", "mac-b (orchard, backlog)"])
      expect(first.lines[1]).toContain(word);
    expect(getAsk(dir, a.id)?.answeredAt).toBeNull();
    rmSync(lock);
    const second = applyAnswers({ ...waiting, answers: [waiting.answers[1]] }, { asksDir: dir, now: NOW });
    expect(second.marks).toEqual([expect.objectContaining({ n: 2, ok: true })]);
    expect(getAsk(dir, a.id)?.answer).toBe("rye");
  });
});

describe("what a session answered in away mode", () => {
  const taster = { project: "orchard", session: "taster" };
  const planner = { project: "orchard", session: "plan-row" };

  /** One entry with MARKS applied to an ask, a card or not: the ask, and its mark. */
  function applied(/** @type {boolean} */ card, /** @type {Record<string, any>} */ marks) {
    const dir = join(testTempDir("apply-away-"), "asks");
    const a = createAsk(dir, { kind: "question", topic: "pantry", text: "Bake it?", options: ["Go"], card });
    // Filed through addAnswer, by a digest that says nothing of cards, as an older release's.
    const { card: _, ...old } = /** @type {any} */ (digest([a]).asks[0]);
    const filed = addAnswer(parseAnswers(null), /** @type {any} */ ({ asks: [old] }), {
      id: a.id,
      kind: "answer",
      reply: "1",
      by: BY,
      now: NOW,
      ...marks,
    });
    const { marks: got } = applyAnswers(filed, { asksDir: dir, now: NOW });
    return { ask: getAsk(dir, a.id), ok: got[0].ok };
  }

  it("keeps a card's acceptor, and refuses a card any other session answered", () => {
    const own = { by: { ...BY, ...taster }, acceptedBy: taster };
    expect(applied(true, own)).toMatchObject({ ok: true, ask: { acceptedBy: taster } });
    // One written in another session's name.
    expect(applied(true, { by: { ...BY, ...planner }, acceptedBy: taster }).ok).toBe(false);
    // A question that is no card is accepted by nobody.
    expect(applied(false, own).ok).toBe(false);
    const no = applied(true, { awayBy: planner });
    expect([no.ok, no.ask?.answeredAt]).toEqual([false, null]);
    const broken = applied(true, { awayBy: planner, acceptedBy: { project: "orchard" } });
    expect([broken.ok, broken.ask?.answeredAt]).toEqual([false, null]);
  });

  it("an acceptance is of the card asked at its time alone, and an older dispatcher takes it for another ask's", () => {
    const dir = join(testTempDir("apply-away-"), "asks");
    const a = createAsk(dir, {
      kind: "question",
      topic: "pantry",
      text: "Bake it?",
      options: ["Go"],
      card: true,
    });
    const given = /** @type {const} */ ({
      id: a.id,
      kind: "answer",
      reply: "Go",
      now: NOW,
      acceptedBy: taster,
    });
    const by = { ...BY, ...taster };
    const filed = addAnswer(parseAnswers(null), digest([a]), { ...given, by });
    // What an older release compares with the ask's own.
    expect(filed.answers[0].askedAt).not.toBe(a.askedAt);
    // One waits: no second entry for the card, the user's neither.
    expect(() => addAnswer(filed, digest([a]), { id: a.id, kind: "answer", reply: "No", by: BY })).toThrow(
      /already waits/,
    );
    // Nor is its answer to any other question.
    const plain = { ...a, card: false };
    const { acceptedBy: _, ...rest } = given;
    const said = addAnswer(parseAnswers(null), digest([plain]), { ...rest, by, awayBy: taster });
    expect(said.answers[0].askedAt).not.toBe(a.askedAt);
    const other = { ...a, askedAt: "2026-11-30T09:00:00.000Z" };
    const stale = addAnswer(parseAnswers(null), digest([other]), { ...given, by });
    expect(applyAnswers(stale, { asksDir: dir, now: NOW }).marks[0].ok).toBe(false);
    expect(getAsk(dir, a.id)?.answeredAt).toBeNull();
  });

  it("marks any other question's, and applies the user's own and an older release's as before", () => {
    expect(applied(false, { awayBy: planner })).toMatchObject({ ok: true, ask: { awayBy: planner } });
    const own = applied(true, {});
    expect(own).toMatchObject({ ok: true, ask: { answer: "Go" } });
    expect(own.ask).not.toHaveProperty("acceptedBy");
  });
});

describe("the user's word on a session's answer (RISA-5747)", () => {
  /** An entry with WORD (undefined: none said) for a question of the user's, a card or not, applied. */
  function applied(/** @type {any} */ word, /** @type {Record<string, any>} */ over = {}, card = false) {
    const dir = join(testTempDir("apply-word-"), "asks");
    const a = createAsk(dir, { kind: "question", topic: "pantry", text: "Bake it?", options: ["Go"], card });
    const asked = { id: a.id, kind: /** @type {const} */ ("answer"), reply: "1", by: BY, now: NOW, word };
    const filed = addAnswer(empty, digest([a]), { ...asked, ...over });
    const { marks } = applyAnswers(filed, { asksDir: dir, now: NOW });
    return { ok: marks[0].ok, ask: getAsk(dir, a.id) };
  }

  it("refuses one that gave none, named or not, and keeps the words or the order of one that did", () => {
    for (const by of [BY, { machine: "mac-b", project: "orchard", session: null }]) {
      const none = applied(null, { by });
      expect([none.ok, none.ask?.answeredAt]).toEqual([false, null]);
    }
    expect(applied({ said: "go on, bake" })).toMatchObject({
      ok: true,
      ask: { answer: "Go", said: "go on, bake" },
    });
    expect(applied({ order: "p7" })).toMatchObject({
      ok: true,
      ask: { answer: "Go", onOrder: "p7", settled: true },
    });
    expect(applied({ order: "p7" }, {}, true).ok).toBe(false);
    // A yes to a tag proposal, given by its text: v0.60.0 ships on that alone.
    expect(applied({ order: "p7" }, { reply: "Tag v0.2.0" }).ok).toBe(false);
    expect(applied({ said: "tag it" }, { reply: "Tag v0.2.0" }).ok).toBe(true);
    expect(applied({ order: "p7" }, { reply: "Not yet" }).ok).toBe(true);
  });

  it("one with an order or none is another ask's to v0.60.0's dispatcher, which would drop the word", () => {
    const asked = { id: "a1", kind: /** @type {const} */ ("answer"), reply: "1", by: BY, now: NOW };
    // The time that release looks the ask up by.
    const timeThere = (/** @type {any} */ word, over = {}) => {
      const e = addAnswer(empty, d, { ...asked, word, ...over }).answers[0];
      return e.sessionAskedAt ?? e.askedAt;
    };
    expect([null, { order: "p7" }].map((w) => timeThere(w))).toEqual([null, null]);
    expect([{ said: "go on" }, undefined].map((w) => timeThere(w))).toEqual([
      question.askedAt,
      question.askedAt,
    ]);
    // It reads an acceptance itself.
    expect(timeThere(null, { acceptedBy: { project: "orchard", session: "backlog" } })).toBe(
      question.askedAt,
    );
    const waits = addAnswer(empty, d, { ...asked, word: { order: "p7" } });
    expect(() => addAnswer(waits, d, { ...asked, word: null })).toThrow(/already waits/);
  });

  it("applies a card's acceptance with none, and the console's or an older release's entry as before", () => {
    const taster = { project: "orchard", session: "taster" };
    const accepted = { by: { ...BY, ...taster }, acceptedBy: taster };
    expect(applied(null, accepted, true)).toMatchObject({ ok: true, ask: { acceptedBy: taster } });
    const own = applied(undefined, { by: { machine: "mac-b", project: "orchard", session: null } });
    expect(own).toMatchObject({ ok: true, ask: { answer: "Go" } });
    expect(applied(undefined).ok).toBe(true);
  });
});

// ---- two machines ------------------------------------------------------------

const FLEET = fileURLToPath(new URL("../commands/fleet-front.ts", import.meta.url));
const ASK = fileURLToPath(new URL("../commands/ask-front.ts", import.meta.url));
const root = realpathSync(tempDir("answers-"));
afterAll(() => removeTemp(root));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const remote = join(root, "store.git");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);

let hubUrl = "";
let dropHub = async () => {};
beforeAll(async () => {
  ({ url: hubUrl, drop: dropHub } = await freshHub(join(root, "hub")));
});
afterAll(() => dropHub());
const hub = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: hubUrl } });

// mac-a holds bakery's home: its asks folder.
const asksDir = join(root, "bakery-asks");
/** mac-a's home dispatcher writes bakery's digest from its asks. */
const publish = () => {
  const record = digestOf({
    project: "bakery",
    machine: "mac-a",
    now: Date.now(),
    facts: {
      rows: [],
      asks: listAsks(asksDir, { owed: isLateCard }).map((a) => ({ ...a, users: isUsers(a) })),
    },
  });
  hub("records.put", { kind: "digest", key: "bakery", record, at: record.at });
};
/** mac-a's tick step. */
const step = (/** @type {Record<string, any>} */ over = {}) =>
  answersStep({
    project: "bakery",
    asksDir,
    now: Date.now(),
    hub,
    dir: join(root, "state-a"),
    log: () => {},
    ...over,
  });
const entries = () => hub("answers.list", { project: "bakery" }).bakery.answers;
const entryFor = (/** @type {string} */ id) => entries().find((/** @type {any} */ e) => e.id === id);

// mac-b: orchard's checkout, from which the user answers.
const orchard = join(root, "orchard");
mkdirSync(orchard, { recursive: true });
writeFileSync(
  join(orchard, "risa.json"),
  JSON.stringify({ ...sample, name: "orchard", inbox: { repo: remote } }),
);
const machineB = join(root, "machine-b.json");
writeFileSync(machineB, JSON.stringify({ repos: [{ path: orchard }] }));
const envB = {
  ...process.env,
  HOME: join(root, "home-b"),
  // The store's commits need a git identity: the temp HOME hides the user's (and CI's
  // \`git config --global\`), and git on Linux won't guess one from the host name.
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
  RISA_MACHINE_CONFIG: machineB,
  RISA_MACHINE_NAME: "mac-b",
  RISA_INBOX_STORE: join(root, "mac-b-clones"),
  RISA_SESSION: "backlog",
};
/** The front as a process of its own. */
const fleetChild = (/** @type {string[]} */ args) =>
  spawnSync("node", [FLEET, "--main", orchard, ...args], {
    encoding: "utf8",
    env: { ...envB, RISA_HUB_URL: hubUrl },
  });
let runs = 0;
const fleet = async (/** @type {string[]} */ args, more = {}) => {
  // The digests a run read are remembered in this process by the store's folder: one of its own each.
  const RISA_INBOX_STORE = join(root, `mac-b-clones-${++runs}`);
  const env = { ...envB, RISA_HUB_URL: hubUrl, RISA_INBOX_STORE, ...more };
  const { status, out, err } = await runInProc(FLEET, ["--main", orchard, ...args], { cwd: root, env });
  return { status, stdout: out, stderr: err };
};
const answer = (/** @type {string[]} */ args) => fleet(["answer", "bakery", ...args]);

const ask = (/** @type {Record<string, any>} */ over = {}) =>
  createAsk(asksDir, {
    kind: "question",
    topic: "pantry",
    session: "prd-pantry",
    text: "Which flour for the loaf?",
    options: ["rye", "spelt"],
    recommended: "rye",
    defaults: true,
    // Not the user's: a session may answer it with no word of theirs.
    push: "go-between",
    ...over,
  });

describe("an answer over the hub, from mac-b to mac-a", () => {
  it("answers the local ask by option number, ask --wait prints it, and the entry is marked ok", async () => {
    const a = ask();
    publish();
    const r = fleetChild(["answer", "bakery", a.id, "2"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`(?=.*"spelt")(?=.*bakery ${a.id}\\b)(?=.*entry \\d+)`));
    expect(entryFor(a.id)).toMatchObject({ reply: "2", by: BY, wordAskedAt: a.askedAt, applied: null });
    const s = step();
    expect(s.applied).toBe(1);
    expect(s.lines).toEqual([
      expect.stringMatching(
        new RegExp(`^fleet: (?=.*\\b${a.id}\\b)(?=.*mac-b \\(orchard, backlog\\))(?=.*\\bspelt\\b)`),
      ),
    ]);
    expect(getAsk(asksDir, a.id)).toMatchObject({ answer: "spelt", defaulted: false });
    const w = spawnSync("node", [ASK, "ask", "--wait", a.id, "--timeout", "5"], {
      encoding: "utf8",
      env: { ...process.env, RISA_ASKS_DIR: asksDir },
    });
    expect(w.status).toBe(0);
    expect(w.stdout).toBe("spelt\n");
    expect(entryFor(a.id)?.applied).toMatchObject({
      ok: true,
      line: expect.stringMatching(new RegExp(`^${a.id}\\b.*spelt`)),
    });
    expect(step().lines).toEqual([]);
  });

  it("refuses a second entry while one waits, and one for an ask answered since (no longer listed)", async () => {
    const a = ask();
    publish();
    expect((await answer([a.id, "rye"])).status).toBe(0);
    const again = await answer([a.id, "spelt"]);
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(
      /(?=.*not filed)(?=.*"rye")(?=.*bakery a\d+)(?=.*already waits)(?=.*mac-b \(orchard, backlog\))/,
    );
    step();
    publish();
    const late = await answer([a.id, "spelt"]);
    expect(late.status).toBe(1);
    expect(late.stderr).toMatch(new RegExp(`(?=.*not filed)(?=.*bakery)(?=.*no ask ${a.id}\\b)`));
    expect((await answer(["a99", "rye"])).stderr).toMatch(/(?=.*not filed)(?=.*bakery)(?=.*no ask a99\b)/);
    expect((await fleet(["answer", "pantry", "a1", "rye"])).stderr).toMatch(
      /(?=.*not filed)(?=.*no digest)(?=.*pantry)/,
    );
  });

  it("in away mode files a card's answer from the session named for cards alone, whose name reaches the ask", async () => {
    awayEnv(envB.HOME, null, null);
    const copy = join(envB.HOME, ".risa", "away.json");
    const cards = { project: "orchard", session: "taster" };
    const row = { ...JSON.parse(readFileSync(copy, "utf8")), cards };
    const env = { ...envB, RISA_HUB_URL: hubUrl };
    expect(setAway(row, null, { env })).toBe(true);
    try {
      const a = ask({ card: true, defaults: false, options: [AS_CARDED, "Steer"], recommended: AS_CARDED });
      publish();
      const as = async (/** @type {string} */ RISA_SESSION_NAME) =>
        await fleet(["answer", "bakery", a.id, "1"], { RISA_SESSION_NAME });
      expect((await as("plan-row")).status).toBe(1);
      expect(entryFor(a.id)).toBeUndefined();
      expect((await as("taster")).stderr).toBe("");
      step();
      expect(getAsk(asksDir, a.id)).toMatchObject({ answer: AS_CARDED, acceptedBy: cards });
    } finally {
      setAway({ ...row, on: false, cards: null, at: new Date().toISOString() }, row, { env });
    }
  });

  it("--done dismisses a report", async () => {
    const r = createAsk(asksDir, { kind: "report", topic: "pantry", text: "The oven is fixed." });
    publish();
    expect((await answer([r.id, "thanks"])).stderr).toMatch(
      new RegExp(`(?=.*bakery ${r.id}\\b)(?=.*--done)`),
    );
    const done = await answer([r.id, "--done"]);
    expect(done.stderr).toBe("");
    expect(done.stdout).toMatch(new RegExp(`(?=.*dismiss)(?=.*bakery ${r.id}\\b)`));
    expect(step().lines).toEqual([
      expect.stringMatching(
        new RegExp(`^fleet: (?=.*\\b${r.id} dismissed)(?=.*mac-b \\(orchard, backlog\\))`),
      ),
    ]);
    expect(getAsk(asksDir, r.id)?.doneAt).toBeTruthy();
    expect(entryFor(r.id)?.applied?.ok).toBe(true);
  });

  it("an entry whose askedAt isn't the local ask's applies nothing", async () => {
    const a = ask();
    publish();
    expect((await answer([a.id, "rye"])).status).toBe(0);
    // The asks folder was emptied and the id reused by a later ask.
    const file = join(asksDir, `${a.id}.json`);
    writeFileSync(file, JSON.stringify({ ...a, askedAt: "2026-11-30T09:00:00.000Z" }));
    const s = step();
    expect(s.applied).toBe(0);
    expect(getAsk(asksDir, a.id)?.answeredAt).toBeNull();
    expect(entryFor(a.id)?.applied).toMatchObject({
      ok: false,
      line: expect.stringContaining("another ask"),
    });
  });

  it("an answer to an ask that has since defaulted is refused with the queue's line, and risa fleet prints it", async () => {
    const a = ask();
    publish();
    expect((await answer([a.id, "spelt"])).status).toBe(0);
    expect(settleAsk(asksDir, a.id, { now: Date.now() + 31 * 60_000 }).settled).toBe(true);
    const s = step();
    expect(s.applied).toBe(0);
    expect(getAsk(asksDir, a.id)?.answer).toBe("rye");
    const mark = entryFor(a.id)?.applied;
    expect(mark).toMatchObject({
      ok: false,
      line: expect.stringMatching(new RegExp(`^${a.id}\\b.*decided`)),
    });
    const view = await fleet(["bakery"]);
    expect(view.status).toBe(0);
    const shown = view.stdout.split("\n").find((l) => new RegExp(`^ +refused\\b.*\\b${a.id}\\b`).test(l));
    for (const word of ['"spelt"', "mac-b (orchard, backlog)", "decided"]) expect(shown).toContain(word);
  });

  it("a step whose marks fail applies nothing twice on the next run", async () => {
    const a = ask();
    publish();
    expect((await answer([a.id, "rye"])).status).toBe(0);
    const failing = (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "answers.applied") throw new HubDown("no answer");
      return hub(op, args);
    };
    const first = step({ hub: failing, dir: join(root, "state-failing") });
    expect(first.lines.at(-1)).toMatch(/^fleet: couldn't (?=.*bakery)/);
    const at = getAsk(asksDir, a.id)?.answeredAt;
    expect(at).toBeTruthy();
    expect(entryFor(a.id)?.applied).toBeNull();
    const second = step({ now: Date.now() + 60_000 });
    expect(second.lines).toEqual([
      expect.stringMatching(
        new RegExp(`^fleet: (?=.*\\b${a.id}\\b)(?=.*mac-b \\(orchard, backlog\\))(?=.*\\brye\\b)`),
      ),
    ]);
    expect(getAsk(asksDir, a.id)?.answeredAt).toBe(at);
    expect(entryFor(a.id)?.applied?.ok).toBe(true);
  });

  it("shows an answer not yet applied, and a dry run changes nothing", async () => {
    const a = ask();
    publish();
    expect((await answer([a.id, "spelt"])).status).toBe(0);
    expect((await fleet(["bakery"])).stdout).toMatch(
      new RegExp(
        `^ +not yet applied(?=.*\\b${a.id}\\b)(?=.*"spelt")(?=.*mac-b \\(orchard, backlog\\))(?=.*\\d+s ago)`,
        "m",
      ),
    );
    const s = step({ dryRun: true });
    expect(s.lines).toEqual([
      expect.stringMatching(
        new RegExp(`^fleet: would (?=.*"spelt")(?=.*\\b${a.id}\\b)(?=.*mac-b \\(orchard, backlog\\))`),
      ),
    ]);
    expect(getAsk(asksDir, a.id)?.answeredAt).toBeNull();
    expect(entryFor(a.id)?.applied).toBeNull();
  });
});

// ---- the tick ----------------------------------------------------------------

describe("the tick's answers step", () => {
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

  /** A stand-in fleet module: records each answers step's call; the digest step does nothing. */
  const fleetOf = () => {
    /** @type {any[]} */
    const calls = [];
    return {
      calls,
      targetOf: () => ({ store: { read: () => null, write: () => null }, project: "fictional" }),
      charterOf: () => null,
      digestOf: (/** @type {any} */ i) => i,
      digestStep: (/** @type {any} */ o) => ({ lines: [], state: o.state ?? {} }),
      answersStep: (/** @type {any} */ o) => {
        calls.push(o);
        return { lines: ["fleet: answer of a1 from mac-b: a1 answered: rye"], applied: 0, marks: [] };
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
    process.chdir(fixtureMain);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  const tickWith = async (/** @type {Record<string, any>} */ opts) => {
    const { pathsOf, tick } = load(scripts("dispatch.mjs"));
    const p = pathsOf(fixtureMain, fixtureEnv);
    return { p, lines: tick(p, { env: fixtureEnv, say: () => {}, ...opts }).lines };
  };

  it("where this machine leads, calls the step once with the asks folder and prints its lines", async () => {
    const f = fleetOf();
    const { p, lines } = await tickWith({ home: leadIs(), fleet: f });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toMatchObject({ project: "fictional", asksDir: p.asks, dryRun: false });
    expect(lines).toContain("fleet: answer of a1 from mac-b: a1 answered: rye");
  });

  it("builds the digest with whose each open question is, for an answer given elsewhere", async () => {
    const f = fleetOf();
    /** @type {any[]} */
    let told = [];
    f.digestStep = (/** @type {any} */ o) => ((told = o.build().facts.asks), { lines: [], state: {} });
    const { pathsOf } = load(scripts("dispatch.mjs"));
    const { asks } = pathsOf(fixtureMain, fixtureEnv);
    const file = (/** @type {Record<string, any>} */ over) =>
      createAsk(asks, {
        kind: "question",
        topic: "pantry",
        text: "Which flour?",
        options: ["rye"],
        ...over,
      }).id;
    const theirs = file({});
    const open = file({ defaults: true, recommended: "rye", push: "go-between", waitMin: 1e6 });
    await tickWith({ home: leadIs(), fleet: f });
    const whose = (/** @type {string} */ id) => told.find((a) => a.id === id)?.users;
    expect([whose(theirs), whose(open)]).toEqual([true, false]);
  });

  it("where another machine leads, isn't called", async () => {
    const f = fleetOf();
    await tickWith({ home: leadIs({ away: true }), fleet: f });
    expect(f.calls).toHaveLength(0);
  });

  it("a throw is one fleet: line", async () => {
    const f = {
      ...fleetOf(),
      answersStep: () => {
        throw new Error("the answers broke");
      },
    };
    const { lines } = await tickWith({ home: leadIs(), fleet: f });
    expect(lines).toContain("fleet: the answers broke");
  });
});
