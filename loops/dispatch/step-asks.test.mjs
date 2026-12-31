// The answers to the dispatcher's own questions (step-asks.ts): the step called with its facts, over a temp asks
// folder. All is fictional.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { answerAsk, createAsk } from "../attention/door.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { readState } from "./state.ts";
import { keptAnswersStep } from "./step-asks.ts";

const NOW = Date.now();

it("a stop answered for an area's lead stays that one lead's (RISA-5971)", () => {
  const state = join(testTempDir("step-asks-"), "state.json");
  const asks = join(testTempDir("step-asks-"), ".loops", ".asks");
  const { id } = createAsk(asks, {
    kind: "question",
    topic: "tides",
    text: "Stop opening it?",
    options: ["stop", "reopen"],
    now: NOW - 60_000,
  });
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
