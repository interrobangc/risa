// RISA-1268 (slice 6 of backlog-blocked): a topic with no slice left whose only items left are
// blocked is closed but not done: the dispatcher counts it landed (no orchestrator reopened),
// finish frees its worktree, and rm removes it without --force, marking nothing done.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { pick } from "./dispatch/dispatch-pick.ts";
import { withItemsLanded } from "./dispatch.mjs";
import { finishDecision } from "./landing/finish.ts";
import { blockedOf, inProgressOf, itemsLeft, parkedPhrase, workItemsLeft } from "./landing/landed.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { runGroup } from "./test-support/test-temp.mjs";
import {
  git,
  plan,
  MERGED,
  main,
  loops,
  run,
  backlog,
  useRotateRepo,
} from "./test-support/rotate-fixture.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const blocked = { id: "RC-16", status: "blocked", waits: "R-1245" };
const inProgress = { id: "RC-14", status: "in-progress" };
const triaged = { id: "RC-15", status: "triaged" };
const landedItem = { id: "RC-13", status: "landed" };

describe("blockedOf", () => {
  it("lists the blocked items' ids only", () => {
    expect(blockedOf([landedItem, blocked, triaged, { ...blocked, id: "RC-17" }])).toEqual([
      "RC-16",
      "RC-17",
    ]);
    expect(blockedOf([landedItem, triaged])).toEqual([]);
  });
});

describe("parkedPhrase", () => {
  it("names blocked and triaged ids by status, landed ones left out", () => {
    expect(parkedPhrase([landedItem, blocked])).toBe("RC-16 blocked");
    expect(parkedPhrase([landedItem, triaged])).toBe("RC-15 triaged");
    expect(parkedPhrase([triaged, landedItem, blocked])).toBe("RC-16 blocked; RC-15 triaged");
    expect(parkedPhrase([blocked, { ...blocked, id: "RC-17" }, triaged])).toBe(
      "RC-16, RC-17 blocked; RC-15 triaged",
    );
  });
});

describe("workItemsLeft with blocked items", () => {
  const items = [landedItem, inProgress, blocked];
  const left = itemsLeft(items);

  it("leaves blocked ids out with no slice left", () => {
    expect(workItemsLeft(left, inProgressOf(items), [], blockedOf(items))).toEqual([]);
  });

  it("keeps them while a slice is left, or with no table to read", () => {
    expect(workItemsLeft(left, inProgressOf(items), ["5"], blockedOf(items))).toEqual(["RC-14", "RC-16"]);
    expect(workItemsLeft(left, inProgressOf(items), null, blockedOf(items))).toEqual(["RC-14", "RC-16"]);
  });

  it("keeps a triaged item beside a blocked one", () => {
    const all = [...items, triaged];
    expect(workItemsLeft(itemsLeft(all), inProgressOf(all), [], blockedOf(all))).toEqual(["RC-15"]);
  });

  it("leaves itemsLeft unchanged: a blocked item still keeps the topic from done", () => {
    expect(left).toEqual(["RC-14", "RC-16"]);
  });
});

describe("landing/landed.ts work-left", () => {
  const cli = (/** @type {string} */ mode, /** @type {object[]} */ items) =>
    runGroup(process.execPath, [join(import.meta.dirname, "landing", "landed.ts"), mode], {
      input: JSON.stringify(items),
      encoding: "utf8",
    });

  it("prints nothing with only blocked and in-progress items left", () => {
    const r = cli("work-left", [landedItem, inProgress, blocked]);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });

  it("prints the work left and exits 1", () => {
    const r = cli("work-left", [blocked, { id: "RC-18", status: "inbox" }]);
    expect(r.status).toBe(1);
    expect(r.stdout.trim()).toBe("RC-18");
  });

  it("leaves items-left as it was: blocked counts", () => {
    const r = cli("items-left", [landedItem, blocked]);
    expect(r.status).toBe(1);
    expect(r.stdout.trim()).toBe("RC-16");
  });
});

describe("withItemsLanded with blocked items", () => {
  const LANDED = { t: { sha: "aaa" } };

  it("keeps a landed topic whose only item left is blocked", () => {
    expect(withItemsLanded("/r", LANDED, () => [landedItem, blocked])).toEqual(LANDED);
  });

  it("keeps one whose items left are blocked and triaged (RISA-4080)", () => {
    expect(withItemsLanded("/r", LANDED, () => [blocked, triaged])).toEqual(LANDED);
  });
});

describe("the pick on a landed topic with only blocked items left", () => {
  it("explains it as parked, never offering to mark it done", () => {
    const p = pick({
      now: Date.parse("2026-03-01T12:00:00Z"),
      rows: [{ topic: "t", state: "planned", flags: [], waiting: 0, open: 0, blocked: 1 }],
      landed: { t: { sha: "aaaaaaaa" } },
    });
    expect(p.action).toBe("none");
    const why = p.reasons.find((r) => r.topic === "t")?.why;
    expect(why).toBe("only blocked items");
    expect(why).not.toContain("done");
  });
});

describe("finishDecision with only a blocked item left", () => {
  const NOW = Date.parse("2026-03-01T12:00:00Z");
  const ago = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();
  const idle = { running: {}, firstAt: ago(60), lastEnd: ago(30), stoppedAt: ago(20) };
  const facts = (/** @type {object} */ over) => ({
    topic: "t",
    landed: true,
    sha: "aaa",
    tail: "merged",
    tailCommits: 0,
    branch: "prd/t",
    tip: "tip1",
    worktree: { name: "t", dir: "/r/.loops/t", dirty: false },
    slot: "/r/.loops/.slots/2",
    sliceWorktrees: [],
    row: { topic: "t", flags: [] },
    sessions: [{ name: "prd-t", pid: 11, heartbeats: [idle] }],
    unrecorded: [],
    journal: null,
    now: NOW,
    idleMin: 10,
    reported: [],
    slicesLeft: [],
    itemsLeft: ["RC-16"],
    itemsInProgress: [],
    itemsBlocked: ["RC-16"],
    ...over,
  });

  it("acts (removing the worktree), naming the blocked item as not marked done", () => {
    const d = finishDecision(facts({}));
    expect(d?.kind).toBe("act");
    expect(d?.why).toContain("RC-16 blocked: not marked done");
  });

  it("with no worktree left, is clean and offers no line to mark the row done", () => {
    const d = finishDecision(facts({ worktree: null, slot: null, sessions: [] }));
    expect(d?.kind).toBe("clean");
    expect(d?.why).toBe("landed; RC-16 blocked: not marked done");
  });

  it("stays running with a slice left", () => {
    const d = finishDecision(facts({ slicesLeft: ["5"] }));
    expect(d?.kind).toBe("running");
    expect(d?.why).toContain("RC-16 aren't landed yet");
  });

  it("stays running with a triaged item beside it", () => {
    const d = finishDecision(facts({ itemsLeft: ["RC-15", "RC-16"] }));
    expect(d?.kind).toBe("running");
    expect(d?.why).toMatch(/RC-15 aren't landed yet$/);
  });
});

describe("rm on a topic with no slice left and only a blocked item", () => {
  useRotateRepo();
  const REGISTRY = `# Backlog tracker

Intro.

## PRDs

The registry.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`blk\` | — | — | — | a blocked item left |

## Items

### B-1 · bug · Done already

- status: landed
- prd: blk

### B-2 · bug · Waits on another project

- status: blocked
- prd: blk
- waits: RC-11
`;

  beforeAll(() => {
    writeFileSync(join(main, "plans/backlog.md"), REGISTRY);
    writeFileSync(join(main, "plans/blk-plan.md"), plan(MERGED));
    git(main, "add", "plans/backlog.md", "plans/blk-plan.md");
    git(main, "commit", "-q", "-m", "chore: fixture");
    git(main, "worktree", "add", "-q", "-b", "prd/blk", join(loops, "blk"), "dev");
  }, scaledWait(60_000));

  it("removes the worktree without --force and leaves the row not done", () => {
    const r = run("commands/rm.sh", ["blk"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Not marking blk done: B-2 blocked");
    // Its branch stays for the dispatcher's landed guard (RISA-4141).
    expect(r.stdout).toContain("Removed blk (branch prd/blk kept: it marks blk landed");
    expect(existsSync(join(loops, "blk"))).toBe(false);
    const row = JSON.parse(backlog("prd", "list", "--json")).find(
      (/** @type {any} */ x) => x.topic === "blk",
    );
    expect(row.flags).not.toContain("done");
    expect(JSON.parse(backlog("list", "--all", "--prd", "blk", "--json"))).toContainEqual(
      expect.objectContaining({ id: "B-2", status: "blocked" }),
    );
  });
});

describe("rm on a topic with no slice left and blocked or triaged items (RISA-3930)", () => {
  useRotateRepo();
  const REGISTRY = `# Backlog tracker

Intro.

## PRDs

The registry.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`mix\` | — | — | — | a blocked and a triaged item left |
| \`tri\` | — | — | — | a triaged item left |

## Items

### B-1 · bug · Done already

- status: landed
- prd: mix

### B-2 · bug · Waits on another project

- status: blocked
- prd: mix
- waits: RC-11

### B-3 · bug · A follow-up to rehome

- status: triaged
- prd: mix

### B-4 · bug · Another follow-up

- status: triaged
- prd: tri
`;

  beforeAll(() => {
    writeFileSync(join(main, "plans/backlog.md"), REGISTRY);
    writeFileSync(join(main, "plans/mix-plan.md"), plan(MERGED));
    writeFileSync(join(main, "plans/tri-plan.md"), plan(MERGED));
    git(main, "add", "plans/backlog.md", "plans/mix-plan.md", "plans/tri-plan.md");
    git(main, "commit", "-q", "-m", "chore: fixture");
    git(main, "worktree", "add", "-q", "-b", "prd/mix", join(loops, "mix"), "dev");
    git(main, "worktree", "add", "-q", "-b", "prd/tri", join(loops, "tri"), "dev");
  }, scaledWait(60_000));

  const notDone = (/** @type {string} */ topic) =>
    expect(
      JSON.parse(backlog("prd", "list", "--json")).find((/** @type {any} */ x) => x.topic === topic).flags,
    ).not.toContain("done");

  it("names the blocked item blocked and the triaged one triaged", () => {
    const r = run("commands/rm.sh", ["mix"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/B-2 blocked/);
    expect(r.stdout).toMatch(/blocked.*B-3 triaged/);
    expect(r.stdout).not.toMatch(/B-3[^\n]*blocked/);
    expect(existsSync(join(loops, "mix"))).toBe(false);
    notDone("mix");
  });

  it("never calls a lone triaged item blocked", () => {
    const r = run("commands/rm.sh", ["tri"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("B-4 triaged");
    expect(r.stdout).not.toContain("B-4 blocked");
    expect(existsSync(join(loops, "tri"))).toBe(false);
    notDone("tri");
  });
});
