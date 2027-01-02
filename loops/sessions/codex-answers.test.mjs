// The answers to a Codex session's questions reach its idle thread (RISA-6042): over the real driver on the fake
// app-server (codex-session-fixture.ts), the asks in a folder of the throwaway project's.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { put as putQueued } from "../attention/asks-queue.ts";
import { answerAsk, createAsk, dismissAsk } from "../attention/door.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { NAME, completed, endSessions, startSession, wait } from "../test-support/codex-session-fixture.ts";
import { codexAnswers } from "./codex-answers.ts";
import { heardFile, recordHeard } from "./heard.ts";

const CASE = { timeout: scaledWait(60_000) };
const ENDS = [1, 2, 3].map((n) => ({ on: "turn/start", send: [completed(`turn-${n}`)] }));
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

afterEach(endSessions);

const ask = (/** @type {string} */ dir, /** @type {object} */ fields = {}) =>
  createAsk(dir, {
    kind: "question",
    topic: "demo",
    text: "Which blue?",
    options: ["Navy", "Sky"],
    session: NAME,
    asker: NAME,
    ...fields,
  }).id;
const heardIn = (/** @type {string} */ main) =>
  existsSync(heardFile(main, NAME))
    ? Object.keys(JSON.parse(readFileSync(heardFile(main, NAME), "utf8")).heard)
    : [];

describe("an idle Codex session's question", CASE, () => {
  it("starts a turn with its answer once it is given, once, and no other session's does", async () => {
    const main = join(testTempDir("ca-"), "m");
    const asks = join(main, ".loops", ".asks");
    const s = startSession({ cues: ENDS, main, env: { RISA_ASKS_DIR: asks } });
    s.writeRecord();
    const mine = ask(asks);
    const other = ask(asks, { text: "Whose?", session: "lead-other", asker: "lead-other" });
    await s.idle();
    answerAsk(asks, other, "1");
    await sleep(300);
    expect(s.sent("turn/start")).toHaveLength(1);
    answerAsk(asks, mine, "2");
    await wait(() => heardIn(main).includes(mine), "the answer recorded as heard");
    await sleep(300);
    const given = s.texts("turn/start").slice(1);
    expect(given).toHaveLength(1);
    expect(given[0]).toContain(mine);
    expect(given[0]).toContain("Sky");
    expect(heardIn(main)).toEqual([mine]);
  });
});

describe("the answers' look", () => {
  /** A session's answers, its asks in a folder: what it said to the driver, and a look waited out. */
  const open = (
    /** @type {{ started?: string | null, main?: string }} */ {
      started = "2026-01-01T00:00:00Z",
      main = testTempDir("ca-"),
    } = {},
  ) => {
    const asks = join(main, ".loops", ".asks");
    /** @type {any[]} */ const said = [];
    const a = codexAnswers({
      main,
      session: NAME,
      env: { RISA_ASKS_DIR: asks },
      started: () => started,
      say: (x) => said.push(x),
      log: () => {},
      retryMs: () => 0,
    });
    const look = async () => {
      a.look();
      await sleep(100);
      return said.filter((x) => x.say === "take");
    };
    return { main, asks, said, a, look };
  };

  it("hands nothing over in a turn, nor while the record isn't the session's", async () => {
    const busy = open();
    answerAsk(busy.asks, ask(busy.asks), "1");
    expect(await busy.look()).toEqual([]);
    const stranger = open({ started: null });
    answerAsk(stranger.asks, ask(stranger.asks), "1");
    stranger.a.idle();
    expect(await stranger.look()).toEqual([]);
  });

  it("leaves out what the one wait told, and tells a dismissal", async () => {
    const { main, asks, a, look } = open();
    const [told, gone] = [ask(asks), ask(asks, { text: "Which red?" })];
    answerAsk(asks, told, "1");
    recordHeard(heardFile(main, NAME), [told], "2026-01-01T00:00:00Z");
    dismissAsk(asks, gone);
    a.idle();
    const [take, ...more] = await look();
    expect(more).toEqual([]);
    expect(take.text).toContain("dismissed without an answer");
    expect(take.text).not.toContain(told);
  });

  it("tries a refused hand-over again, the answer unheard until the thread has it", async () => {
    const { main, asks, a, look } = open();
    const id = ask(asks);
    answerAsk(asks, id, "1");
    a.idle();
    const [first] = await look();
    a.heard(first.id, { error: "refused" });
    await sleep(20);
    expect(heardIn(main)).toEqual([]);
    const second = (await look()).at(-1);
    expect(second.id).not.toBe(first.id);
    a.heard(second.id, { via: "turn/start" });
    await sleep(20);
    expect(heardIn(main)).toEqual([id]);
  });

  it("settles what a companion before it left: heard if the thread took it, else still to tell", async () => {
    const { main, said, a } = open();
    const note = { answers: ["a7"], since: "2026-01-01T00:00:00Z" };
    expect(a.owns({ id: "t", note, state: "held" })).toBe(true);
    await a.recover({ id: "t", note, state: "held" });
    expect(heardIn(main)).toEqual([]);
    await a.recover({ id: "u", note, state: "taken", via: "turn/start" });
    expect(heardIn(main)).toEqual(["a7"]);
    expect(said.map((x) => [x.say, x.id])).toEqual([
      ["settled", "t"],
      ["settled", "u"],
    ]);
  });

  it("hands over once what a companion before it is still handing over", async () => {
    const { asks, a, look } = open();
    const id = ask(asks);
    answerAsk(asks, id, "1");
    void a.recover({ id: "t", note: { answers: [id], since: "2026-01-01T00:00:00Z" }, state: "taking" });
    a.idle();
    expect(await look()).toEqual([]);
    a.heard("t", { error: "refused" });
    await sleep(20);
    expect(await look()).toHaveLength(1);
  });

  it("tells once that the hub refused a question queued here", async () => {
    const { main, asks, a, look } = open();
    const doc = { kind: "question", topic: "demo", text: "Which green?", options: [], asker: NAME };
    const { id } = putQueued(asks, doc, { machine: "fake-machine" });
    const file = join(asks, ".queue", `${id}.json`);
    const entry = JSON.parse(readFileSync(file, "utf8"));
    const refused = { refused: "no such topic", refusedAt: new Date().toISOString() };
    writeFileSync(file, JSON.stringify({ ...entry, ...refused }));
    a.idle();
    const [take] = await look();
    expect(take.text).toContain("no such topic");
    a.heard(take.id, { via: "turn/start" });
    await sleep(20);
    expect(heardIn(main)).toEqual([id]);
    a.idle();
    expect(await look()).toHaveLength(1);
  });

  it("hands over once an answer whose record couldn't be written, and writes it later", async () => {
    const { main, asks, a, look } = open();
    const id = ask(asks);
    a.idle();
    await look();
    answerAsk(asks, id, "1");
    const [take] = await look();
    // The heard file's folder taken away: a file stands in its place.
    const waits = dirname(heardFile(main, NAME));
    rmSync(waits, { recursive: true });
    writeFileSync(waits, "");
    a.heard(take.id, { via: "turn/start" });
    await sleep(20);
    rmSync(waits);
    expect(await look()).toHaveLength(1);
    expect(heardIn(main)).toEqual([id]);
  });

  it("tells an answer given while the session was down, its next record's start after it", async () => {
    const first = open({ started: "2026-01-01T00:00:00Z" });
    const id = ask(first.asks);
    first.a.look();
    answerAsk(first.asks, id, "1");
    const next = open({ started: new Date(Date.now() + 60_000).toISOString(), main: first.main });
    next.a.idle();
    expect((await next.look())[0].text).toContain(id);
  });
});
