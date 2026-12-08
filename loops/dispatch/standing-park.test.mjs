// A standing fix topic that closed with nothing runnable while no topic held hot files
// (RISA-2630): its items wait on the user or a CI diagnostic no declared wait names. The
// dispatcher's memory (standingRun, standingMemory) parks it until a new item or a wave go.
import { describe, expect, it } from "vitest";
import { goUnparks, pick, standingMemory, standingRun } from "./dispatch-pick.mjs";

const NOW = Date.parse("2026-11-21T12:00:00Z");
const row = (topic, state, extra = {}) => ({
  topic,
  flags: [],
  after: [],
  hot: [],
  state,
  waiting: state === "planned" ? 1 : 0,
  ...extra,
});
const prdWt = (topic) => ({ name: topic, branch: `prd/${topic}` });
const fixes = (ids) =>
  row("fixes-tooling", "planned", { flags: ["standing"], waiting: ids.length, waitingIds: ids });
const ITEMS = ["RISA-1573", "RISA-1579", "RISA-1580", "RISA-1581"];
const userGo = { by: "user", why: "try again", at: "2026-11-21T11:00:00Z" };

/** The memory after a start on START's facts and a close on CLOSED's (no prd/ worktree): the pick then. */
function afterClose(start, closed) {
  const run = standingRun(start, "fixes-tooling");
  const { parked } = standingMemory(run ? { "fixes-tooling": run } : {}, closed);
  return pick({ now: NOW, ...closed, parked });
}

describe("a standing topic parked with nothing runnable (RISA-2630)", () => {
  const start = { rows: [fixes(ITEMS)], worktrees: [] };

  it("closed with the same four items untouched and no topic holding hot files, it isn't started again", () => {
    const p = afterClose(start, { rows: [fixes(ITEMS)], worktrees: [] });
    expect(p.action).toBe("none");
    expect(p.reasons.find((r) => r.topic === "fixes-tooling")?.why).toMatch(
      /^parked: it closed with nothing runnable/,
    );
  });

  it("a new item or a wave go starts it, and only a go-started one spends the go", () => {
    const filed = afterClose(start, { rows: [fixes([...ITEMS, "RISA-1700"])], worktrees: [] });
    expect(filed).toMatchObject({ action: "start", topic: "fixes-tooling" });
    const closed = { rows: [fixes(ITEMS)], worktrees: [] };
    const run = /** @type {any} */ (standingRun(start, "fixes-tooling"));
    const { parked } = standingMemory({ "fixes-tooling": run }, closed);
    const facts = { now: NOW, ...closed, parked, waveGo: { "fixes-tooling": userGo } };
    expect(pick(facts)).toMatchObject({ action: "start", topic: "fixes-tooling" });
    expect(goUnparks(facts, "fixes-tooling")).toBe(true);
    const newer = { ...facts, rows: [fixes([...ITEMS, "RISA-1700"])] };
    expect(goUnparks(newer, "fixes-tooling")).toBe(false);
  });

  it("one that did work before closing isn't parked", () => {
    const p = afterClose(start, { rows: [fixes(ITEMS.slice(1))], worktrees: [] });
    expect(p).toMatchObject({ action: "start", topic: "fixes-tooling" });
  });

  it("hot-file parking behaves as before: freed when the holding topic ends", () => {
    const med = row("med", "running", { hot: ["loops/land.sh"] });
    const hot = { rows: [med, fixes(ITEMS)], worktrees: [prdWt("med")] };
    const held = afterClose(hot, hot);
    expect(held.action).toBe("none");
    expect(held.reasons.find((r) => r.topic === "fixes-tooling")?.why).toMatch(/on med's hot files/);
    const run = /** @type {any} */ (standingRun(hot, "fixes-tooling"));
    const { parked } = standingMemory({ "fixes-tooling": run }, hot);
    const ended = { rows: [row("med", "done"), fixes(ITEMS)], worktrees: [] };
    expect(pick({ now: NOW, ...ended, parked })).toMatchObject({ action: "start", topic: "fixes-tooling" });
  });
});
