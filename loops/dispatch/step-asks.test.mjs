// The asks' fallback (step-asks.ts) in a project that shares the main backlog chat: the step called with its facts, over
// a temp asks folder. As a tick runs it, with a chat of the project's own: asks-relay-tick.test.mjs. All is fictional.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { answerAsk, createAsk, getAsk } from "../attention/door.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { readState } from "./state.ts";
import { fallbackStep, keptAnswersStep } from "./step-asks.ts";

const NOW = Date.now();
const mainChatLive = vi.fn();
/** @type {string} */ let asks;
beforeEach(() => {
  asks = join(testTempDir("step-asks-"), ".loops", ".asks");
  mainChatLive.mockReset();
});

/** A question of a session that is gone, left with the go-between MIN minutes ago. */
const file = (/** @type {number} */ min, push = "go-between") =>
  createAsk(asks, {
    blocks: "soon",
    kind: "question",
    topic: "rye",
    text: "Proof overnight?",
    options: ["yes", "no"],
    session: "plan-rye",
    push,
    now: NOW - min * 60_000,
  }).id;
/** The step's lines; its own project's backlog session OWN live or not. */
const run = ({ shared = /** @type {any} */ ({ on: true, main: "oven" }), own = false } = {}) => {
  const records = own ? [{ name: "backlog", record: { kind: "backlog" }, live: true }] : [];
  const facts = { p: { asks }, g: { records, facts: { now: NOW } }, env: {}, handed: { mainChatLive } };
  const said = /** @type {string[]} */ ([]);
  fallbackStep.step(/** @type {any} */ (facts), { shared }, (l) => said.push(l));
  return said;
};

it("a stop answered for an area's lead stays that one lead's (RISA-5971)", () => {
  const state = join(testTempDir("step-asks-"), "state.json");
  const id = file(1);
  answerAsk(asks, id, "stop", { now: NOW });
  const entry = { deaths: 3, asked: { id } };
  writeFileSync(
    state,
    JSON.stringify({ keepAlive: { "lead-tides": { ...entry, request: "r1" }, backlog: entry } }),
  );
  const facts = { p: { asks, state }, g: { records: [], facts: { now: NOW } }, env: {}, handed: {} };
  keptAnswersStep.step(/** @type {any} */ (facts), {}, () => {});
  expect(readState(state).keepAlive).toEqual({
    "lead-tides": { stopped: true, request: "r1" },
    backlog: { stopped: true },
  });
});

describe("a question left with the main chat", () => {
  it("is handed back at once while that isn't live, one read of the hub for them all", () => {
    mainChatLive.mockReturnValue(false);
    const ids = [file(1), file(2)];
    expect(run({ own: true })).toHaveLength(2);
    for (const id of ids) expect(getAsk(asks, id)?.push).toBe("dispatcher");
    expect(mainChatLive.mock.calls).toEqual([["oven", { env: {} }]]);
  });

  it("waits on a live one, and is handed back once when that hasn't relayed it in time", () => {
    mainChatLive.mockReturnValue(true);
    const [fresh, late] = [file(5), file(11)];
    expect(run()).toEqual([expect.stringContaining(late)]);
    expect(getAsk(asks, fresh)?.push).toBe("go-between");
    expect(run()).toEqual([]);
  });

  it("the hub isn't read with no question waiting, nor in a project that doesn't share", () => {
    file(20, "dispatcher");
    expect(run()).toEqual([]);
    file(1);
    expect(run({ shared: { on: false }, own: true })).toEqual([]);
    expect(run({ shared: null })).toHaveLength(1);
    expect(mainChatLive).not.toHaveBeenCalled();
  });
});
