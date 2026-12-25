// A topic parked on a declared wait (RISA-5242, rotate.sh --park): the live waits that tell an
// orchestrator (sessionWaits) hold their topic's next start in the pick until they end.
import { describe, expect, it } from "vitest";
import { sessionWaits } from "./pick-standing.ts";
import { pick } from "./pick.ts";

const NOW = Date.parse("2026-11-21T12:00:00Z");
const row = (/** @type {string} */ topic) => ({
  topic,
  flags: [],
  after: [],
  hot: [],
  state: "planned",
  waiting: 1,
});
/** A wait's job record, as `job watch` writes it. */
const wait = (
  /** @type {string} */ id,
  /** @type {string} */ tell,
  condition = "time:2026-11-22T09:00:00Z",
) => /** @type {any} */ ({ id, watch: { condition }, data: { watch: { tell } } });

describe("sessionWaits", () => {
  it("names each topic whose orchestrator a wait tells, the first wait of each", () => {
    const waits = [
      wait("w1", "orchestrator:garden"),
      wait("w2", "orchestrator:garden"),
      wait("w3", "backlog"),
      wait("w4", "planner:orchard"),
    ];
    expect(sessionWaits(waits)).toEqual({ garden: "wait w1 (time:2026-11-22T09:00:00Z)" });
    expect(sessionWaits([])).toEqual({});
  });
});

describe("the pick, for a topic with no worktree", () => {
  const facts = { now: NOW, rows: [row("garden"), row("orchard")], worktrees: [] };

  it("starts it with no wait, and holds it while a wait telling its orchestrator runs", () => {
    expect(pick(facts)).toMatchObject({ action: "start", topic: "garden" });
    const held = pick({ ...facts, sessionWaits: sessionWaits([wait("w1", "orchestrator:garden")]) });
    expect(held).toMatchObject({ action: "start", topic: "orchard" });
    expect(held.reasons.find((r) => r.topic === "garden")?.why).toBe(
      "is parked on its wait w1 (time:2026-11-22T09:00:00Z)",
    );
  });

  it("starts it again once the wait is gone", () => {
    expect(pick({ ...facts, sessionWaits: sessionWaits([]) })).toMatchObject({
      action: "start",
      topic: "garden",
    });
  });
});
