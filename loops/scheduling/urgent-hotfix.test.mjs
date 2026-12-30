// The urgent topic's items and the urgent hotfixes' lanes (urgent-hotfix.ts) on fixture facts; one waiting item's
// start in the pick (RISA-6003), and the hotfixes' lanes and share; then through a tick on the dispatcher's
// throwaway repo (dispatch-fixture.mjs).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHARE_WHY } from "./pick-facts.ts";
import { pick } from "./pick.ts";
import { calls, ok, root, setRows, useDispatchRepo } from "../dispatch/dispatch-fixture.mjs";
import { URGENT_TOPIC } from "./caps.ts";
import { hotfixLanes, strandedClaims, urgentWaiting } from "./urgent-hotfix.ts";

useDispatchRepo();

const urgentRow = (extra = {}) => ({
  topic: URGENT_TOPIC,
  flags: ["standing"],
  state: "planned",
  waiting: 1,
  ...extra,
});
const triaged = (id) => ({ id, status: "triaged" });
const claimed = (id, hotfix) => ({
  id,
  status: "in-progress",
  notes: `- 2026-12-02 (agent): Hotfix hotfix-${hotfix} opened by agent on galley`,
});
/** Done by the hotfix's checklist (`risa backlog done`) before `risa rm` removes its worktree. */
const doneClaimed = (id, hotfix) => ({ ...claimed(id, hotfix), status: "done" });
const hotfixTree = (name) => ({ name: `hotfix-${name}`, branch: `hotfix/${name}` });
const facts = (extra = {}) => ({ rows: [urgentRow()], urgentItems: [triaged("RISA-5")], ...extra });

describe("the urgent items and their hotfixes", () => {
  it("counts a triaged item and a stranded claim as waiting, never one under a live hotfix", () => {
    const items = [claimed("RISA-5", "urgent-5"), triaged("RISA-6")];
    const live = facts({ urgentItems: items, worktrees: [hotfixTree("urgent-5"), hotfixTree("other")] });
    expect(urgentWaiting(live)).toEqual(["RISA-6"]);
    expect(strandedClaims(live)).toEqual([]);
    expect(hotfixLanes(live)).toEqual(["hotfix-urgent-5"]);
    const gone = facts({ urgentItems: items });
    expect(urgentWaiting(gone)).toEqual(["RISA-5", "RISA-6"]);
    expect(strandedClaims(gone)).toEqual(["RISA-5"]);
  });

  it("counts only a hotfix whose session opened: a failed open's worktree holds no lane (RISA-1739)", () => {
    // RISA-5's open failed after its worktree was made: unclaimed, it holds no lane.
    const failed = facts({ worktrees: [hotfixTree("urgent-5")] });
    expect(hotfixLanes(failed)).toEqual([]);
    // With no items given, every hotfix-urgent-* worktree counts, as before.
    expect(hotfixLanes({ worktrees: [hotfixTree("urgent-5")] })).toEqual(["hotfix-urgent-5"]);
  });

  it("a done item's hotfix keeps its lane until its worktree goes, and never waits (RISA-1746)", () => {
    const done = facts({
      urgentItems: [doneClaimed("RISA-5", "urgent-5")],
      worktrees: [hotfixTree("urgent-5")],
    });
    expect(hotfixLanes(done)).toEqual(["hotfix-urgent-5"]);
    const unclaimed = { id: "RISA-5", status: "done", notes: "- 2026-12-02 (agent): fixed" };
    expect(hotfixLanes(facts({ urgentItems: [unclaimed], worktrees: [hotfixTree("urgent-5")] }))).toEqual([]);
    const gone = facts({ urgentItems: [doneClaimed("RISA-5", "urgent-5")] });
    expect(hotfixLanes(gone)).toEqual([]);
    for (const f of [done, gone]) {
      expect(urgentWaiting(f)).toEqual([]);
      expect(strandedClaims(f)).toEqual([]);
    }
  });

  it("leaves a claim to the machine its hotfix was opened on (RISA-6003)", () => {
    const item = claimed("RISA-5", "urgent-5");
    const f = facts({ urgentItems: [item] });
    expect(strandedClaims({ ...f, machine: "galley" })).toEqual(["RISA-5"]);
    expect(strandedClaims({ ...f, machine: "pantry" })).toEqual([]);
    // Claimed again on another machine: the last claim is the one in force.
    const again = { ...item, notes: `${item.notes}\n- Hotfix hotfix-other opened by agent on pantry` };
    expect(strandedClaims({ ...f, urgentItems: [again], machine: "galley" })).toEqual([]);
    expect(strandedClaims({ ...f, urgentItems: [again], machine: "pantry" })).toEqual(["RISA-5"]);
    // An earlier claim's name, live again for another fix, holds nothing.
    const reused = { ...f, urgentItems: [again], worktrees: [hotfixTree("urgent-5")], machine: "pantry" };
    expect(strandedClaims(reused)).toEqual(["RISA-5"]);
    // An older release's note names no machine: nobody takes the item.
    const old = { ...item, notes: "- Hotfix hotfix-urgent-5 opened by agent" };
    expect(strandedClaims({ ...f, urgentItems: [old], machine: "galley" })).toEqual([]);
    const idle = { ...f, rows: [urgentRow({ state: "idle", waiting: 0 })] };
    expect(pick({ ...idle, machine: "pantry" }).action).toBe("none");
    expect(pick({ ...idle, machine: "galley" })).toMatchObject({ action: "start", topic: URGENT_TOPIC });
  });

  it("with no items given, reads the row's waiting ids", () => {
    expect(urgentWaiting({ rows: [urgentRow({ waitingIds: ["RISA-7"] })] })).toEqual(["RISA-7"]);
  });
});

describe("the pick", () => {
  const fixesBug = (waiting) => ({ topic: "fixes-bug", flags: ["standing"], state: "planned", waiting });

  it("starts the urgent topic with one item waiting and no go, and no other fixes topic (RISA-6003)", () => {
    const p = pick(facts({ rows: [fixesBug(1), urgentRow()] }));
    expect(p).toMatchObject({ action: "start", topic: URGENT_TOPIC });
    expect(p.reasons.find((r) => r.topic === "fixes-bug")?.why).toContain("under the wave minimum of 3");
  });

  it("starts it beside a live urgent hotfix, and for a stranded claim alone", () => {
    const beside = { urgentItems: [claimed("RISA-5", "urgent-5"), triaged("RISA-6")] };
    expect(pick(facts({ ...beside, worktrees: [hotfixTree("urgent-5")] }))).toMatchObject({
      action: "start",
      topic: URGENT_TOPIC,
    });
    const idle = { rows: [urgentRow({ state: "idle", waiting: 0 })] };
    expect(pick(facts({ ...idle, urgentItems: [claimed("RISA-5", "urgent-5")] }))).toMatchObject({
      action: "start",
      topic: URGENT_TOPIC,
    });
  });

  it("on the next tick (the item in progress, its hotfix live) starts nothing for the urgent topic", () => {
    const p = pick({
      rows: [urgentRow({ state: "idle", waiting: 0 })],
      urgentItems: [claimed("RISA-5", "urgent-5")],
      worktrees: [hotfixTree("urgent-5")],
    });
    expect(p.action).toBe("none");
  });

  it("counts a live urgent hotfix as a lane: at the cap, no other start", () => {
    const p = pick({
      rows: [
        { topic: "a", state: "running" },
        { topic: "b", state: "planned", waiting: 1 },
      ],
      worktrees: [hotfixTree("urgent-5")],
      caps: { prds: 2 },
    });
    expect(p.action).toBe("none");
    expect(p.reasons.find((r) => r.topic === "b")?.why).toBe("no free slot (2 of 2 running)");
  });

  it("at the cap, a failed open's leftover worktree holds no lane (RISA-1739)", () => {
    const p = pick(
      facts({
        rows: [{ topic: "a", state: "running" }, urgentRow()],
        worktrees: [hotfixTree("urgent-5")],
        caps: { prds: 2 },
      }),
    );
    expect(p).toMatchObject({ action: "start", topic: URGENT_TOPIC });
  });

  it("an alone topic gives way to a live urgent hotfix (RISA-1741)", () => {
    const p = pick({
      rows: [{ topic: "big", flags: ["alone"], state: "planned", waiting: 1 }],
      worktrees: [hotfixTree("urgent-5")],
      caps: { prds: 4 },
    });
    expect(p.action).toBe("none");
    expect(p.reasons.find((r) => r.topic === "big")?.why).toBe("runs alone, and hotfix-urgent-5 is running");
  });

  it("at the cap, an alone topic and another fixes topic give way to a done but unremoved hotfix (RISA-1746)", () => {
    const done = {
      urgentItems: [doneClaimed("RISA-5", "urgent-5")],
      worktrees: [hotfixTree("urgent-5")],
    };
    const idle = urgentRow({ state: "idle", waiting: 0 });
    const alone = pick({
      ...done,
      rows: [idle, { topic: "big", flags: ["alone"], state: "planned", waiting: 1 }],
      caps: { prds: 4 },
    });
    expect(alone.action).toBe("none");
    expect(alone.reasons.find((r) => r.topic === "big")?.why).toBe(
      "runs alone, and hotfix-urgent-5 is running",
    );
    const share = pick({ ...done, rows: [idle, fixesBug(5)], caps: { prds: 2 } });
    expect(share.action).toBe("none");
    expect(share.reasons.find((r) => r.topic === "fixes-bug")?.why).toContain(`${SHARE_WHY} 1 of the 1 lane`);
    const full = pick({
      ...done,
      rows: [idle, { topic: "a", state: "running" }, { topic: "b", state: "planned", waiting: 1 }],
      caps: { prds: 2 },
    });
    expect(full.action).toBe("none");
    expect(full.reasons.find((r) => r.topic === "b")?.why).toBe("no free slot (2 of 2 running)");
  });

  it("with an urgent hotfix live, another fixes topic gives way, as to the urgent orchestrator", () => {
    const p = pick({ rows: [fixesBug(5)], worktrees: [hotfixTree("urgent-5")], caps: { prds: 2 } });
    expect(p.action).toBe("none");
    expect(p.reasons.find((r) => r.topic === "fixes-bug")?.why).toContain(`${SHARE_WHY} 1 of the 1 lane`);
  });
});

describe("through a tick", () => {
  it("one urgent item starts the topic in its own worktree and opens no hotfix (RISA-6003)", () => {
    const items = join(root, "items.json");
    setRows([urgentRow()]);
    writeFileSync(
      items,
      JSON.stringify([{ type: "bug", title: "x", prd: URGENT_TOPIC, ...triaged("RISA-5") }]),
    );
    // commands/new.sh's stand-in makes the worktree the start launches in.
    ok(undefined, { STUB_ITEMS: items, STUB_NEW_MAKE: "1" });
    expect(calls("new")).toEqual([`prd ${URGENT_TOPIC}`]);
    expect(calls("session")).toHaveLength(1);
    expect(calls("prd").filter((c) => c.startsWith("hotfix"))).toEqual([]);
  });
});
