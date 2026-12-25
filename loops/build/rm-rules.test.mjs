// rm's rules on literal facts (./rm-rules.ts): each refusal alone and in its order, what follows, the branch's
// fate. No repository, stack or session is on disk: a fact a rule reads late is a function here, and the tests
// say which were read.
import { describe, expect, it } from "vitest";
import * as rules from "./rm-rules.ts";

const prefixes = { prd: "prd/", slice: "slice/", plan: "plan/", hotfix: "hotfix/" };

/** The facts of a clean prd worktree `shelf`, every late fact answering, with what was read in `read`. @param {Partial<import("./rm-rules.ts").FirstFacts>} over */
const facts = (over = {}) => {
  /** @type {string[]} */
  const read = [];
  const late = (/** @type {string} */ name, /** @type {any} */ value) => () => (read.push(name), value);
  /** @type {import("./rm-rules.ts").FirstFacts} */
  const f = {
    name: "shelf",
    dir: "/r/.loops/shelf",
    main: "/r",
    parentOf: (branch) => (branch.startsWith("slice/shelf/") ? "prd/shelf" : "dev"),
    prefixes,
    prdCmd: "risa",
    backlogCmd: "risa backlog",
    force: false,
    keep: false,
    registry: true,
    replan: false,
    planning: false,
    hub: "",
    here: "/r",
    dirExists: true,
    gitLink: late("gitLink", true),
    listed: late("listed", true),
    repair: late("repair", undefined),
    branchHere: late("branchHere", "prd/shelf"),
    prdBranch: late("prdBranch", true),
    changes: late("changes", ""),
    removing: late("removing", false),
    restore: late("restore", undefined),
    say: (line) => void read.push(`say ${line}`),
    merged: late("merged", false),
    planStatus: late("planStatus", "saved"),
    dirty: late("dirty", ""),
    siblings: late("siblings", []),
    realDir: late("realDir", "/r/.loops/shelf"),
    caller: late("caller", null),
    ancestor: late("ancestor", false),
    ...over,
  };
  return { f, read };
};
/** rmFirst's refusal line, or what it found. @param {Parameters<typeof facts>[0]} over */
const first = (over) => rules.rmFirst(facts(over).f);

describe("rm's first refusals, in the script's order", () => {
  it("finds a clean topic's worktree and asks its registry and cost checks, reading only what it needs", () => {
    const { f, read } = facts();
    expect(rules.rmFirst(f)).toEqual({
      gone: false,
      branch: "prd/shelf",
      record: "prd-shelf",
      detachedPlan: "",
      planTopic: "shelf",
      costTopic: "shelf",
      homeTopic: "shelf",
      sliceMerged: false,
      planStatus: "",
      realDir: "/r/.loops/shelf",
      endSelf: "",
      checks: { topic: "shelf", planAt: "file", registry: true, cost: true, says: "" },
    });
    expect(read).toEqual(["gitLink", "branchHere", "changes", "dirty", "siblings", "realDir"]);
  });

  it("a lost .git link: repaired when git lists the worktree, refused when the repair leaves none, left alone unlisted", () => {
    let link = false;
    const mended = facts({ gitLink: () => link, repair: () => void (link = true) });
    expect(rules.rmFirst(mended.f)).toMatchObject({ branch: "prd/shelf" });
    const broken = first({ gitLink: () => false });
    expect(broken).toEqual({
      refuse: "rm: shelf's worktree has lost its .git link and git couldn't repair it; nothing was removed",
      left: false,
    });
    const unlisted = facts({ gitLink: () => false, listed: () => false });
    expect(rules.rmFirst(unlisted.f)).toMatchObject({ branch: "prd/shelf" });
    expect(unlisted.read).not.toContain("repair");
  });

  it("no worktree: the topic's branch stands in for it, and anything else refuses, releasing what was left where today's does", () => {
    expect(first({ dirExists: false })).toMatchObject({
      gone: true,
      branch: "prd/shelf",
      costTopic: "",
      realDir: "",
    });
    expect(first({ dirExists: false, prdBranch: () => false })).toEqual({
      refuse: "no worktree at /r/.loops/shelf",
      left: true,
    });
    expect(first({ dirExists: false, registry: false })).toEqual({
      refuse:
        "rm: shelf has no worktree at /r/.loops/shelf, and with --no-registry there is nothing else to do",
      left: true,
    });
    // --replan's line comes before --no-registry's, and releases nothing.
    expect(first({ dirExists: false, registry: false, replan: true })).toEqual({
      refuse: "rm --replan: shelf has no worktree at /r/.loops/shelf (run `risa start shelf` first)",
      left: false,
    });
  });

  it("with no worktree reads nothing of one, but the folders beside it: a slice's worktree still refuses", () => {
    const { f, read } = facts({ dirExists: false });
    rules.rmFirst(f);
    expect(read).toEqual(["prdBranch", "siblings"]);
    const live = facts({ dirExists: false, siblings: () => [{ name: "shelf-2", branch: "slice/shelf/2" }] });
    expect(rules.rmFirst(live.f)).toEqual({
      refuse: "slice worktree shelf-2 still exists (remove it first, or pass --force)",
      left: false,
    });
  });

  it("a removal cut off earlier: its deleted files are put back only when deletions are all that differs and the record is marked", () => {
    const cut = facts({ changes: () => " D a.ts\n D b.ts", removing: () => true });
    expect(rules.rmFirst(cut.f)).toMatchObject({ branch: "prd/shelf" });
    expect(cut.read).toContain("restore");
    expect(cut.read).toContain(
      "say rm: an earlier removal of shelf was cut off; finishing it (2 file(s) it had deleted put back first)",
    );
    for (const over of [
      { changes: () => " D a.ts\n M b.ts", removing: () => true },
      { changes: () => " D a.ts\n?? new.ts", removing: () => true },
      { changes: () => " D a.ts", removing: () => false },
      { changes: () => "", removing: () => true },
    ])
      expect(facts(over).read.includes("restore") || (rules.rmFirst(facts(over).f), false)).toBe(false);
    const edited = facts({ changes: () => " D a.ts\n M b.ts", removing: () => true });
    rules.rmFirst(edited.f);
    expect(edited.read).not.toContain("restore");
    // --force, no worktree and a worktree with no record (a slice's) never read the changes for it.
    for (const over of [{ force: true }, { branchHere: () => "slice/shelf/2", name: "shelf-2" }]) {
      const none = facts(over);
      rules.rmFirst(none.f);
      expect(none.read).not.toContain("changes");
    }
  });

  it("--replan refuses a branch that is no topic's, --no-registry and --keep-branch, in that order", () => {
    const on = { replan: true, name: "plan-shelf", branchHere: () => "plan/shelf" };
    expect(first(on)).toMatchObject({
      refuse: "rm --replan: plan-shelf is on plan/shelf, not a prd/ branch",
    });
    expect(first({ ...on, branchHere: () => "" })).toMatchObject({
      refuse: "rm --replan: plan-shelf is on no branch, not a prd/ branch",
    });
    expect(first({ replan: true, registry: false, keep: true })).toMatchObject({
      refuse: "rm --replan: not with --no-registry (it reads the registry's done check)",
    });
    expect(first({ replan: true, keep: true })).toMatchObject({
      refuse: "rm --replan: not with --keep-branch (the merged branch goes)",
    });
    expect(first({ replan: true })).toMatchObject({ branch: "prd/shelf" });
  });

  it("uncommitted changes refuse, but under --force, which doesn't read them", () => {
    expect(first({ dirty: () => "?? wip.txt" })).toEqual({
      refuse: "/r/.loops/shelf has uncommitted changes (commit them, or pass --force)",
      left: false,
    });
    const forced = facts({ force: true, dirty: () => "?? wip.txt" });
    expect(rules.rmFirst(forced.f)).toMatchObject({ branch: "prd/shelf" });
    expect(forced.read).not.toContain("dirty");
  });

  it("an unsaved plan copy refuses, --force too, with the safe step when the store's copy moved", () => {
    const planning = { planning: true, force: true };
    expect(first({ ...planning, planStatus: () => "unsaved: edited" })).toMatchObject({
      refuse: "rm: shelf has unsaved plan edits: risa backlog plans save shelf first",
    });
    expect(
      first({ ...planning, planStatus: () => "unsaved: behind\nrisa backlog plans pull shelf" }),
    ).toMatchObject({
      refuse: "rm: shelf has unsaved plan edits (unsaved: behind): risa backlog plans pull shelf",
    });
    expect(first({ ...planning, planStatus: () => "saved" })).toMatchObject({
      planStatus: "saved",
      checks: { planAt: "home" },
    });
    expect(first({ ...planning, planStatus: () => "" })).toMatchObject({ checks: { planAt: "file" } });
  });

  it("asks the plan copy's state only of a store's plans, a worktree that is here, and no merged slice (RISA-2185)", () => {
    const asked = (/** @type {Parameters<typeof facts>[0]} */ over) => {
      const got = facts({ planning: true, ...over });
      rules.rmFirst(got.f);
      return got.read.includes("planStatus");
    };
    expect(asked({})).toBe(true);
    expect(asked({ planning: false })).toBe(false);
    expect(asked({ dirExists: false })).toBe(false);
    expect(asked({ name: "x", branchHere: () => "wip" })).toBe(false);
    const slice = { name: "shelf-2", branchHere: () => "slice/shelf/2" };
    expect(asked({ ...slice, merged: () => false })).toBe(true);
    expect(asked({ ...slice, merged: () => true })).toBe(false);
  });

  it("a slice's merge is asked against its topic's branch, any other branch's never", () => {
    /** @type {string[][]} */
    const asked = [];
    const merged = (/** @type {string} */ b, /** @type {string} */ p) => (asked.push([b, p]), true);
    expect(first({ name: "shelf-2", branchHere: () => "slice/shelf/2", merged })).toMatchObject({
      sliceMerged: true,
      record: "",
      planTopic: "shelf",
      costTopic: "",
      checks: { topic: "", cost: false, registry: false },
    });
    expect(first({ merged })).toMatchObject({ sliceMerged: false });
    expect(asked).toEqual([["slice/shelf/2", "prd/shelf"]]);
  });

  it("a topic whose slices still have worktrees refuses, naming the first, but under --force", () => {
    const siblings = () => [
      { name: "mill-1", branch: "slice/mill/1" },
      { name: "shelf-10", branch: "slice/shelf/10" },
      { name: "shelf-2", branch: "slice/shelf/2" },
      { name: "shelfish", branch: "prd/shelfish" },
    ];
    expect(first({ siblings })).toEqual({
      refuse: "slice worktree shelf-10 still exists (remove it first, or pass --force)",
      left: false,
    });
    expect(first({ siblings, force: true })).toMatchObject({ branch: "prd/shelf" });
    expect(first({ siblings: () => [{ name: "shelfish-1", branch: "slice/shelfish/1" }] })).toMatchObject({
      branch: "prd/shelf",
    });
    // A slice's own rm reads no folder beside it.
    const slice = facts({ name: "shelf-2", branchHere: () => "slice/shelf/2", siblings });
    rules.rmFirst(slice.f);
    expect(slice.read).not.toContain("siblings");
  });

  it("called from inside: its own session is ended last; any other caller gets the line to run instead", () => {
    const inside = { here: "/r/.loops/shelf/src" };
    expect(first({ ...inside, caller: () => ({ name: "prd-shelf", pid: "41" }) })).toMatchObject({
      endSelf: "41",
    });
    const refused = (/** @type {Parameters<typeof facts>[0]} */ over) =>
      /** @type {{ refuse: string }} */ (first({ ...inside, ...over })).refuse;
    const head =
      "rm: this shell is inside shelf, which rm would delete under it; run instead: cd /r && risa rm shelf";
    expect(refused({ caller: () => ({ name: "prd-mill", pid: "41" }) })).toBe(head);
    expect(refused({ force: true, keep: true, registry: false })).toBe(
      `${head} --force --keep-branch --no-registry`,
    );
    expect(refused({ ancestor: () => true })).toBe(`${head} && risa end`);
    // A hotfix's own session is never ended by rm, and no `end` is offered for it.
    const hotfix = { name: "hotfix-leak", here: "/r/.loops/hotfix-leak", dir: "/r/.loops/hotfix-leak", realDir: () => "/r/.loops/hotfix-leak", branchHere: () => "hotfix/leak" }; // prettier-ignore
    expect(first({ ...hotfix, caller: () => ({ name: "hotfix-leak", pid: "41" }) })).toMatchObject({
      refuse: expect.stringContaining("run instead: cd /r && risa rm hotfix-leak"),
    });
    expect(/** @type {any} */ (first({ ...hotfix, ancestor: () => true })).refuse).not.toContain("risa end");
    // Beside it, or in a folder whose name only starts alike, is not inside.
    const beside = facts({ here: "/r/.loops/shelf-2" });
    expect(rules.rmFirst(beside.f)).toMatchObject({ endSelf: "" });
    expect(beside.read).not.toContain("caller");
  });

  it("two refusals at once give the first of the script's order", () => {
    const all = {
      replan: true,
      keep: true,
      dirty: () => "?? wip.txt",
      planning: true,
      planStatus: () => "unsaved: edited",
      siblings: () => [{ name: "shelf-2", branch: "slice/shelf/2" }],
      here: "/r/.loops/shelf",
    };
    const line = (/** @type {Parameters<typeof facts>[0]} */ over) => /** @type {any} */ (first(over)).refuse;
    expect(line(all)).toContain("--keep-branch");
    expect(line({ ...all, replan: false })).toContain("uncommitted changes");
    expect(line({ ...all, replan: false, dirty: () => "" })).toContain("unsaved plan edits");
    expect(line({ ...all, replan: false, dirty: () => "", planning: false })).toContain(
      "slice worktree shelf-2",
    );
    expect(line({ ...all, replan: false, dirty: () => "", planning: false, siblings: () => [] })).toContain(
      "this shell is inside shelf",
    );
  });
});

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
  it("drops a tail of its own plan or of nothing with the branch, merged or not, origin's copy of it too", () => {
    const unmerged = { merged: () => false, tailN: "2", planName: "plans/shelf-plan.md" };
    expect(fate({ ...unmerged, dropTail: "plan" })).toEqual({
      act: "delete",
      says: "Removed shelf and its branch prd/shelf, dropping its 2 commit(s) past its last landing in dev (they change only plans/shelf-plan.md)",
      origin: true,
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
    // The very commit the local branch was removed at (a dropped tail the dispatcher had pushed) goes unmerged too.
    expect(rules.originFate({ ...at, tip: "abc", same: true, tipMerged: () => false })?.act).toBe("delete");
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
