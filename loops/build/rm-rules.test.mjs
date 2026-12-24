// rm's rules on literal facts (./rm-rules.ts): each refusal alone and in its order, what follows, the branch's
// fate. No repository, stack or session is on disk: a fact a rule reads late is a function here, and the tests
// say which were read.
import { describe, expect, it } from "vitest";
import * as rules from "./rm-rules.ts";

const prefixes = { prd: "prd/", slice: "slice/", plan: "plan/", hotfix: "hotfix/" };

describe("what a name and its branch make it", () => {
  const of = (/** @type {string} */ name, /** @type {string} */ branch, gone = false) =>
    rules.namesOf({ name, branch, gone, prefixes });
  it("gives each kind its record, plan topic and cost topic", () => {
    expect(of("shelf", "prd/shelf")).toMatchObject({
      record: "prd-shelf",
      planTopic: "shelf",
      costTopic: "shelf",
    });
    expect(of("plan-shelf", "plan/shelf")).toMatchObject({ record: "plan-shelf", planTopic: "shelf", costTopic: "shelf" }); // prettier-ignore
    expect(of("hotfix-leak", "hotfix/leak")).toMatchObject({
      record: "hotfix-leak",
      planTopic: "",
      costTopic: "",
    });
    expect(of("shelf-2", "slice/shelf/2")).toMatchObject({ record: "", planTopic: "shelf", costTopic: "" });
    expect(of("odd", "wip")).toMatchObject({ record: "", planTopic: "", costTopic: "", homeTopic: "wip" });
  });
  it("reads a detached plan-<topic> checkout as its planner's, and nothing else detached", () => {
    expect(of("plan-shelf", "")).toMatchObject({ detachedPlan: "shelf", record: "plan-shelf", planTopic: "shelf", costTopic: "shelf" }); // prettier-ignore
    expect(of("shelf", "")).toMatchObject({ detachedPlan: "", record: "" });
  });
  it("has no cost ledger to record with the worktree gone", () => {
    expect(of("shelf", "prd/shelf", true)).toMatchObject({ record: "prd-shelf", costTopic: "" });
  });
});

describe("the checks that follow", () => {
  const base = { branch: "prd/shelf", hub: "", registry: true, planning: false, gone: false, planStatus: "", costTopic: "shelf", prefixes }; // prettier-ignore
  it("a side's rm (the home's hub answer handed in) checks no hub, and no plan without the registry", () => {
    expect(rules.checksAsked({ ...base, hub: "ok", registry: false })).toEqual({ topic: "", planAt: "file", registry: false, cost: false, says: "" }); // prettier-ignore
    expect(rules.checksAsked({ ...base, hub: "none", registry: false }).says).toBe(
      "cost ledger: no hub configured, not recorded",
    );
    expect(rules.checksAsked({ ...base, hub: "ok" })).toMatchObject({
      topic: "shelf",
      registry: true,
      cost: false,
    });
  });
  it("--no-registry still reads the plan for its sides, and the cost hub", () => {
    expect(rules.checksAsked({ ...base, registry: false })).toMatchObject({ topic: "shelf", registry: false, cost: true }); // prettier-ignore
  });
  it("reads the plan from the branch with the worktree gone, from its home with a store's plans", () => {
    expect(rules.checksAsked({ ...base, gone: true, costTopic: "" })).toMatchObject({
      planAt: "branch",
      cost: false,
    });
    expect(rules.checksAsked({ ...base, gone: true, planning: true })).toMatchObject({ planAt: "home" });
    expect(rules.checksAsked({ ...base, planning: true, planStatus: "in the repo" })).toMatchObject({
      planAt: "file",
    });
  });
  it("a plan/ worktree has a cost ledger and no registry step", () => {
    expect(rules.checksAsked({ ...base, branch: "plan/shelf" })).toMatchObject({ topic: "", registry: false, cost: true }); // prettier-ignore
  });
});

describe("before and after the removal", () => {
  it("proves git's two admin folders writable for a linked worktree only", () => {
    const parent = (/** @type {string} */ p) => p.slice(0, p.lastIndexOf("/"));
    expect(rules.adminFolders("/r/.git/worktrees/shelf", parent)).toEqual(["/r/.git/worktrees/shelf", "/r/.git/worktrees"]); // prettier-ignore
    expect(rules.adminFolders("/r/.git", parent)).toEqual([]);
    expect(rules.adminFolders("", parent)).toEqual([]);
    expect(rules.cantWriteRefusal("shelf", "/r/.git/worktrees")).toContain("can't write /r/.git/worktrees (git's admin folder for shelf)"); // prettier-ignore
  });
  it("marks a record that is there, readable or not, and none with the worktree gone", () => {
    const marks = (/** @type {any} */ state, gone = false, record = "prd-shelf") =>
      rules.marksRemoving({ gone, record, state: () => state });
    expect([marks("read"), marks("unreadable"), marks("none")]).toEqual([true, true, false]);
    expect([marks("read", true), marks("read", false, "")]).toEqual([false, false]);
  });
  it("trades a config inside the worktree for the main checkout's, or for none", () => {
    const at = {
      config: "/r/.loops/shelf/risa.json",
      configFolder: "/r/.loops/shelf",
      realDir: "/r/.loops/shelf",
    };
    expect(rules.configRepoint({ ...at, mainConfig: () => "/r/risa.json" })).toEqual({ set: "/r/risa.json" });
    expect(rules.configRepoint({ ...at, configFolder: "/r/.loops/shelf/.risa", mainConfig: () => null })).toEqual({ unset: true }); // prettier-ignore
    expect(rules.configRepoint({ ...at, configFolder: "/r", mainConfig: () => "/r/risa.json" })).toBeNull();
    expect(
      rules.configRepoint({ ...at, configFolder: "/r/.loops/shelf-2", mainConfig: () => "x" }),
    ).toBeNull();
    expect(rules.configRepoint({ ...at, config: "", mainConfig: () => "x" })).toBeNull();
    expect(rules.configRepoint({ ...at, configFolder: "", mainConfig: () => "x" })).toBeNull();
  });
  it("with no worktree left, trades any config set for the main checkout's: today's answer, kept", () => {
    const anywhere = { config: "/etc/risa.json", configFolder: "/etc", realDir: "" };
    expect(rules.configRepoint({ ...anywhere, mainConfig: () => "/r/risa.json" })).toEqual({
      set: "/r/risa.json",
    });
  });
  it("takes a side's slice folders: numbered, and on the branch the side gives that slice", () => {
    const folders = [
      { name: "home-shelf-1", branch: "slice/home-shelf/1" },
      { name: "home-shelf-2", branch: "wip" },
      { name: "home-shelf-x", branch: "slice/home-shelf/x" },
      { name: "home-shelf-10", branch: "slice/home-shelf/10" },
    ];
    const sliceBranch = (/** @type {string} */ n) => `slice/home-shelf/${n}`;
    expect(rules.sideDirs({ sideTopic: "home-shelf", folders, sliceBranch })).toEqual([
      "home-shelf-1",
      "home-shelf-10",
    ]);
  });
  it("lands a docs tail, drops an empty or plan-only one, and leaves the rest", () => {
    expect(["empty", "plan", "docs", "code", ""].map(rules.tailAct)).toEqual([
      "drop",
      "drop",
      "land",
      "",
      "",
    ]);
  });
});

describe("the branch's fate", () => {
  /** @param {Partial<import("./rm-rules.ts").FateFacts>} over */
  const fate = (over = {}) =>
    rules.branchFate({ name: "shelf", branch: "prd/shelf", parent: "dev", gone: false, detachedPlan: "", keep: false, rowLeft: false, parked: "", dropTail: "", tailN: "0", planName: "", merged: () => true, ...over }); // prettier-ignore
  it("deletes a merged branch, origin's leftover too, and keeps an unmerged one", () => {
    expect(fate()).toEqual({
      act: "delete",
      says: "Removed shelf and its branch prd/shelf (merged into dev)",
      origin: true,
    });
    expect(fate({ merged: () => false })).toEqual({ act: "keep", says: "Removed shelf; kept prd/shelf: it isn't merged into dev yet" }); // prettier-ignore
    expect(fate({ gone: true }).says).toBe("Removed shelf (its worktree was already gone) and its branch prd/shelf (merged into dev)"); // prettier-ignore
  });
  it("keeps it, in this order: a detached plan checkout, --keep-branch, a row left, a parked topic", () => {
    const every = { detachedPlan: "shelf", keep: true, rowLeft: true, parked: "shelf", dropTail: "plan" };
    expect(fate({ ...every, branch: "" }).says).toBe(
      "Removed shelf (a detached plan checkout: no branch to delete)",
    );
    expect(fate({ ...every, detachedPlan: "" }).says).toBe("Removed shelf (branch prd/shelf kept)");
    expect(fate({ branch: "" }).says).toBe("Removed shelf (branch ? kept)");
    expect(fate({ ...every, detachedPlan: "", keep: false }).says).toBe(
      "Removed shelf (branch prd/shelf kept: its row isn't marked done, and the branch's landing keeps the dispatcher from starting it again)",
    );
    expect(fate({ parked: "shelf", dropTail: "plan" }).says).toBe(
      "Removed shelf (branch prd/shelf kept: it marks shelf landed, so the dispatcher never starts it again while its parked items wait)",
    );
    for (const kept of [fate(every), fate({ rowLeft: true }), fate({ parked: "shelf" })])
      expect(kept.act).toBe("keep");
  });
  it("drops a tail of its own plan or of nothing with the branch, merged or not, and leaves origin", () => {
    const unmerged = { merged: () => false, tailN: "2", planName: "plans/shelf-plan.md" };
    expect(fate({ ...unmerged, dropTail: "plan" })).toEqual({
      act: "delete",
      says: "Removed shelf and its branch prd/shelf, dropping its 2 commit(s) past its last landing in dev (they change only plans/shelf-plan.md)",
      origin: false,
    });
    expect(fate({ ...unmerged, dropTail: "empty" }).says).toContain("(they change nothing)");
  });
  it("deletes origin's leftover only when its tip is merged too, and says nothing with no tip", () => {
    const at = { branch: "prd/shelf", parent: "dev" };
    expect(rules.originFate({ ...at, tip: "", tipMerged: () => true })).toBeNull();
    expect(rules.originFate({ ...at, tip: "abc", tipMerged: () => false })).toEqual({
      act: "keep",
      says: "Kept origin/prd/shelf: its tip isn't merged into dev (or isn't fetched yet)",
    });
    expect(rules.originFate({ ...at, tip: "abc", tipMerged: () => true })).toEqual({
      act: "delete",
      said: "Deleted origin/prd/shelf (merged into dev)",
      failed: "couldn't delete origin/prd/shelf (git push origin --delete prd/shelf)",
    });
  });
  it("ends rm non-zero for a row left, telling its own session it isn't ended", () => {
    const at = {
      name: "shelf",
      main: "/r",
      markDone: "shelf",
      flags: "done",
      prdCmd: "risa",
      backlogCmd: "risa backlog",
    };
    expect(rules.rowLeftRefusal({ ...at, rowLeft: false, endsRecord: "prd-shelf" })).toBe("");
    const how =
      "mark it with `cd /r && risa rm shelf` (it marks the row and deletes the kept branch; or `risa backlog prd set shelf flags=done`)";
    expect(rules.rowLeftRefusal({ ...at, rowLeft: true, endsRecord: "" })).toBe(
      `rm: shelf's worktree is gone but shelf's row isn't marked done (above): ${how}`,
    );
    expect(rules.rowLeftRefusal({ ...at, rowLeft: true, endsRecord: "prd-shelf" })).toBe(
      `rm: shelf's worktree is gone but shelf's row isn't marked done (above), so prd-shelf isn't ended: ${how}, then \`risa end\``,
    );
  });
});
