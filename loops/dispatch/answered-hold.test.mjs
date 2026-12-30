// The answers step (step-asks.ts) on a backlog command that isn't run: what a hold the user answered
// with says. What the command itself lists is backlog/held-orders.test.mjs's.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { answeredStep } from "./step-asks.ts";

vi.mock("./run.ts", async (original) => ({
  .../** @type {any} */ (await original()),
  backlog: () => ({ ok: true, code: 0, out: "updated ebb", err: "B-2 waits in ebb\nB-3 waits in ebb" }),
}));
vi.mock("../attention/door.ts", async (original) => ({
  .../** @type {any} */ (await original()),
  getAsk: () => ({ id: "a1", topic: "ebb", answeredAt: "x", answer: "hold ebb" }),
}));

it("a hold on an answer says the order items the command listed, after its own line", () => {
  const state = join(testTempDir("answered-hold-"), "state.json");
  const asked = { "prd-ebb": { id: "a1", topic: "ebb" } };
  writeFileSync(state, JSON.stringify({ asked }));
  const read = { rows: [{ topic: "ebb", flags: [] }], asks: [], reopens: {} };
  /** @type {string[]} */ const lines = [];
  const facts = { p: { state, main: "/none", asks: "/none" }, g: { state: { asked }, facts: read } };
  answeredStep.step(/** @type {any} */ (facts), {}, (l) => lines.push(l));
  expect(lines.slice(1)).toEqual(["B-2 waits in ebb", "B-3 waits in ebb"]);
  expect(lines[0]).toContain("ebb flagged hold");
});
