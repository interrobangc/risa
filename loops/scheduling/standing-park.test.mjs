// A standing fix topic that closed with nothing runnable while no topic held hot files
// (RISA-2630): its items wait on the user or a CI diagnostic no declared wait names. The
// dispatcher's memory (standingRun, standingMemory) parks it until a new item or a wave go.
import { describe, expect, it } from "vitest";
import { goUnparks, outsideWaits, standingMemory, standingRun, waitedItems } from "./pick-standing.ts";
import { pick } from "./pick.ts";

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

describe("a commit: wait's ids are the work awaited, not a waiting item (RISA-2569)", () => {
  const tell = "orchestrator:fixes-tooling";
  const commitWait = { id: "j1", watch: { condition: "commit:RISA-2560" }, data: { watch: { tell } } };
  const cmdWait = (note) => ({
    id: "j2",
    watch: { condition: "cmd -- ./x.sh" },
    data: { watch: { tell, note } },
  });

  it("a commit:RISA-n condition names no item, so the row's startable count is unchanged", () => {
    const waited = waitedItems([commitWait]);
    expect(waited).toEqual({});
    expect(outsideWaits(fixes(["RISA-2560"]), waited)).toEqual([]);
  });

  it("its note still names items, and a cmd wait's note still does (RISA-1972)", () => {
    const noted = waitedItems([{ ...commitWait, data: { watch: { tell, note: "RISA-2561: needs it" } } }]);
    expect(Object.keys(noted)).toEqual(["RISA-2561"]);
    expect(Object.keys(waitedItems([cmdWait("RISA-2560")]))).toEqual(["RISA-2560"]);
  });

  it("a standing row whose one item a commit: wait names is started; a cmd wait noting it leaves it unstarted", () => {
    const facts = (w) => ({
      now: NOW,
      rows: [fixes(["RISA-2560"])],
      worktrees: [],
      waveGo: { "fixes-tooling": userGo },
      waited: waitedItems([w]),
    });
    expect(pick(facts(commitWait))).toMatchObject({ action: "start", topic: "fixes-tooling" });
    expect(pick(facts(cmdWait("RISA-2560")))).not.toMatchObject({ action: "start", topic: "fixes-tooling" });
  });

  /** The pick with RISA-2560 alone waiting, its topic told to go, and wait W live. */
  const pickWith = (w) => {
    const rows = [fixes(["RISA-2560"])];
    const waited = waitedItems([w], undefined, rows);
    return pick({ now: NOW, rows, worktrees: [], waveGo: { "fixes-tooling": userGo }, waited });
  };
  const noting = (to) => ({
    ...cmdWait("once RISA-2560 is in"),
    data: { watch: { tell: to, note: "once RISA-2560 is in" } },
  });
  const starts = { action: "start", topic: "fixes-tooling" };

  it("a wait that only tells somebody of an item doesn't hold it (RISA-6359)", () => {
    expect(pickWith(noting("coordinator"))).toMatchObject(starts);
    expect(pickWith(noting("orchestrator:fixes-ui"))).toMatchObject(starts);
    expect(pickWith({ ...cmdWait(""), label: "RISA-2560 started" })).toMatchObject(starts);
  });

  it("the hold an orchestrator leaves for after its close, which tells the backlog session, holds it", () => {
    expect(pickWith(noting("backlog"))).not.toMatchObject(starts);
  });
});
