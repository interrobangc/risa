// What a landing makes of its gate's answer, its unsynced merge, its sync and its turn in the queue, on
// plain values.
import { describe, expect, it } from "vitest";

import { NO_BRAKE } from "./dev-brake.ts";
import { localCheck, owedRun } from "./local-check.ts";
import { gateRead, gateSays, landUnsynced, typecheckMerge } from "./tip-gate.ts";
import { FRESH } from "./tip-judge.ts";
import { commitSays, joinSays, placeSays } from "./tip-queue.ts";
import { syncTip } from "./tip-sync.ts";

const tip = (over = {}) => ({
  ...{ branch: "prd/parrot-1", what: "parrot-1", topic: "parrot-1", kind: "prd", path: "pr" },
  ...{ trunk: "dev", base: "dev", main: "/m", worktree: "/w", risa: "risa", row: "topic" },
  ...{ force: false, byUser: false, fixes: "", onlySynced: false },
  ...over,
});
const refused = (cause, why, exit = 1) => ({
  outcome: "refuse",
  cause,
  exit,
  why: expect.stringContaining(why),
});
const synced = (reason) => ({ outcome: "sync", reason: expect.stringContaining(reason) });

describe("gateSays", () => {
  const lines = (over = {}) =>
    Object.entries({ land: "1", kind: "green", ranTier: "unit", commit: "abcdef0123", run: "9", ...over })
      .map(([k, v]) => `${k}=${v}\n`)
      .join("");
  const says = (code, over, ask = {}, l = {}) =>
    gateSays(tip(l), gateRead(code, lines(over)), {
      ...{ tier: "unit", reruns: 0, syncs: 0, drifted: () => true, say: () => {}, warn: () => {} },
      standIn: () => ({ word: "never asked" }),
      ...ask,
    });

  it("lands a green verdict", () => {
    expect(says(0)).toEqual({ outcome: "go", values: { checkline: "CI green at unit on abcdef0 (run 9)" } });
  });
  it("asks one fresh run for a flake, and refuses the second", () => {
    expect(says(5, { land: "", kind: "flake" })).toEqual({ rerun: "9" });
    expect(says(5, { land: "", kind: "flake" }, { reruns: 1 })).toMatchObject(refused("ci", "(flake)", 5));
  });
  it("syncs once for a red on a tip that lacks the trunk's changes", () => {
    const red = { land: "", kind: "file" };
    expect(says(5, red)).toEqual(synced("failed on a tip that lacks dev's changes"));
    expect(says(5, red, { syncs: 1 }).outcome).toBe("refuse");
    expect(says(5, red, { drifted: () => false }).outcome).toBe("refuse");
    expect(says(5, red, {}, { fixes: "B-1" }).outcome).toBe("refuse");
    expect(says(5, red, {}, { onlySynced: true }).outcome).toBe("refuse");
    expect(says(5, { ...red, trunkPassed: "7" })).toMatchObject(
      refused("ci", "(run 7), so a sync can't fix them", 5),
    );
  });
  it.each([
    [1, { land: "", kind: "brake" }, "brake", 1],
    [6, { land: "", kind: "" }, "time-gate", 6],
    [5, { land: "", kind: "time" }, "time-gate", 5],
    [5, { land: "", kind: "unknown" }, "ci", 5],
    [0, { land: "" }, "ci", 5],
  ])("refuses exit %i, %o with cause %s and exit %i", (code, over, cause, exit) => {
    expect(says(code, over, { syncs: 1 })).toMatchObject({ outcome: "refuse", cause, exit });
  });
  it("a run GitHub refused is left to what stands in for it; any other never is (RISA-6077)", () => {
    const out = { land: "", kind: "", refused: "12" };
    expect(says(5, out, { standIn: (run) => ({ word: `in place of ${run}` }) })).toEqual({
      outcome: "go",
      values: { checkline: "in place of 12" },
    });
    expect(says(5, out, { standIn: () => ({ no: "no order" }) })).toMatchObject(refused("ci", "no order", 5));
    expect(says(5, { land: "", kind: "" }).outcome).toBe("refuse");
  });
  it("a gate that wrote nothing is no go", () => {
    expect(gateRead(0, "").land).toBe(false);
  });
});

describe("a recorded check in the place of CI (RISA-6077)", () => {
  const says = (over = {}, facts = {}) =>
    localCheck(
      { order: "p9", tip: "abcdef0123", tier: "unit", run: "12", base: "dev", risa: "risa", ...over },
      { orderRefused: () => null, checked: () => true, holdsTrunk: () => true, ...facts },
    );

  it("stands in on the user's order, naming the order, the commit and the refused run", () => {
    const { word } = says();
    for (const said of ["p9", "abcdef0", "run 12", "unit"]) expect(word).toContain(said);
  });
  it.each([
    ["no order named", { order: "" }, {}, "--local-check"],
    ["an order that doesn't hold", {}, { orderRefused: () => "it was dropped" }, "it was dropped"],
    ["a tip behind the trunk", {}, { holdsTrunk: () => false }, "lacks some of dev"],
    ["no check recorded on it", {}, { checked: () => false }, "no full `risa check`"],
  ])("never with %s", (_, over, facts, why) => {
    expect(says(over, facts)).toEqual({ no: expect.stringContaining(why) });
  });

  const stood = (branch, tier, run) => ({ kind: "land-local", branch, tier, run });
  const end = (branch, landed = true) => ({ kind: "land-end", branch, landed });
  const log = [stood("prd/a", "unit", "12"), end("prd/a"), stood("prd/b", "full", "14"), end("prd/b")];

  it("owes the trunk one run, at the highest tier stood in for, once GitHub ran a newer one", () => {
    expect(owedRun(log, "15")).toEqual({ tier: "full", branches: ["prd/a", "prd/b"] });
    expect(owedRun(log, "13")).toBeNull();
    expect(owedRun([...log, { kind: "land-local-run" }], "15")).toBeNull();
  });
  it("owes none for a landing that didn't land on the check", () => {
    expect(owedRun([stood("prd/a", "unit", "12"), end("prd/a", false), end("prd/a")], "15")).toBeNull();
    expect(owedRun([], "15")).toBeNull();
  });
});

/** Facts of a tip that lands unsynced; LOG has each read and check in order. */
function facts(over = {}) {
  const log = [];
  return {
    log,
    state: { ...structuredClone(FRESH), unsynced: "typecheck" },
    ...{
      hasWorktree: () => true,
      docsOnly: () => false,
      noneOwed: () => false,
      tail: () => "code",
      keepPlace: () => "",
    },
    brought: () => ({ goes: true, dev: "d1", base: "b0", lint: false, markdown: [] }),
    brake: () => (log.push("brake"), NO_BRAKE),
    typecheck: async () => (log.push("typecheck"), 0),
    trunkAgain: () => "d1",
    ...{ tip: () => "t1", commits: () => 2, say: () => {}, warn: (line) => void log.push(line) },
    ...over,
  };
}

describe("landUnsynced", () => {
  it("reads the brake on both sides of the typecheck, and says what ran", async () => {
    const f = facts();
    const r = await landUnsynced(tip(), f);
    expect(f.log).toEqual(["brake", "typecheck", "brake"]);
    expect(r.values.unsynced_report).toContain("had 2 commits since the last sync, sharing no file with it");
    expect(r.values.unsynced_line).not.toContain("typecheck");
  });
  it("names the Markdown the merge took, and a lint of it", async () => {
    const brought = () => ({ goes: true, dev: "d1", base: "b0", lint: true, markdown: ["a.md", "b.md"] });
    const { values } = await landUnsynced(tip(), facts({ brought }));
    expect(values.unsynced_report).toContain("the merge also took 2 Markdown files both changed: a.md)");
    expect(values.unsynced_line).toContain("typecheck and lint ran");
  });
  it("says on the trunk's log and in the report when no second test run was made (RISA-5785)", async () => {
    const brought = () => ({ ...facts().brought(), over: "dev changed a.ts, which the branch touches" });
    const f = facts({ brought });
    const { values } = await landUnsynced(tip(), f);
    expect(f.log).toContain("typecheck");
    for (const said of [values.unsynced_line, values.unsynced_report])
      expect(said).toContain("no second test run though dev changed a.ts");
    // A prompt's Markdown both sides changed is code, though the branch is Markdown only.
    const docs = facts({ brought, state: { ...structuredClone(FRESH), unsynced: "docs" } });
    await landUnsynced(tip(), docs);
    expect(docs.log).toContain("typecheck");
  });
  it("typechecks nothing for a Markdown-only diff", async () => {
    const f = facts({ state: { ...structuredClone(FRESH), unsynced: "docs" } });
    expect((await landUnsynced(tip(), f)).values.unsynced_report).toContain("no typecheck ran");
    expect(f.log).toEqual(["brake"]);
  });
  it("judges a trunk that moved once more, and syncs when it moves again", async () => {
    const heads = ["d2", "d1"];
    const f = facts({ trunkAgain: () => heads.shift() });
    expect((await landUnsynced(tip(), f)).outcome).toBe("go");
    const moves = facts({ trunkAgain: () => "d9" });
    expect(await landUnsynced(tip(), moves)).toEqual(synced("it moved again"));
    // Moved onto a file the branch changed: the second judgement syncs, after the one typecheck.
    const news = [facts().brought(), { goes: false, why: "dev changed a.ts" }];
    const shared = facts({ trunkAgain: () => "d2", brought: () => news.shift() });
    expect(await landUnsynced(tip(), shared)).toEqual(synced("dev changed a.ts"));
    expect(shared.log).toEqual(["brake", "typecheck"]);
  });
  it("refuses a brake, a tip that moved and a trunk it can't read; syncs for a fixed brake", async () => {
    const braked = { ...NO_BRAKE, why: "braked" };
    expect(await landUnsynced(tip(), facts({ brake: () => braked }))).toEqual(refused("brake", "braked"));
    expect(await landUnsynced(tip(), facts({ brake: () => ({ ...braked, fixed: true }) }))).toEqual(
      synced("its fix is on dev"),
    );
    const tips = ["t1", "t2"];
    expect(await landUnsynced(tip(), facts({ tip: () => tips.shift() }))).toEqual(
      refused("tip-moved", "during the typecheck"),
    );
    expect(await landUnsynced(tip(), facts({ trunkAgain: () => null }))).toEqual(
      refused("drift", "couldn't read origin/dev again"),
    );
    const gated = facts();
    gated.state.gate = "brake";
    expect(await landUnsynced(tip(), gated)).toEqual(refused("brake", "lands only synced"));
  });
  it("warns once of a brake it couldn't read, and goes on; the user's --force reads none", async () => {
    const f = facts({ brake: () => ({ ...NO_BRAKE, unread: "no GitHub" }) });
    expect((await landUnsynced(tip(), f)).outcome).toBe("go");
    expect(f.log.filter((line) => line.includes("no GitHub"))).toHaveLength(1);
    const forced = facts();
    await landUnsynced(tip({ force: true, byUser: true }), forced);
    expect(forced.log).toEqual(["typecheck"]);
  });
});

describe("typecheckMerge", () => {
  it.each([
    [3, "drift", "conflicts"],
    [5, "drift", "holds a check or browser lease"],
    [6, "drift", "isn't clean"],
    [143, "drift", "(exit 143)"],
  ])("refuses exit %i", async (code, cause, why) => {
    expect(await typecheckMerge(tip(), facts({ typecheck: async () => code }), "d1", false)).toEqual(
      refused(cause, why),
    );
  });
  it("syncs for a failed one and for no lease", async () => {
    const of = (code, lint) => typecheckMerge(tip(), facts({ typecheck: async () => code }), "d1", lint);
    expect(await of(0, false)).toBeNull();
    expect(await of(4, false)).toEqual(synced("doesn't typecheck"));
    expect(await of(4, true)).toEqual(synced("typecheck and lint"));
    expect(await of(75, false)).toEqual(synced("no check lease"));
  });
});

describe("syncTip", () => {
  const ask = (over = {}) => ({ reason: "news", tier: "unit", forTooling: false, most: 3, ...over });
  const with_ = (over = {}) => {
    const f = facts({
      ...{ trunkTip: () => "d1", atTip: () => true, isClean: () => true, clash: () => "", push: () => "" },
      ...{ sync: async () => (f.log.push("sync"), { ok: true, said: "" }), tip: () => "t2" },
      ...over,
    });
    return f;
  };
  it("syncs, pushes on the PR path, counts it and names it for the report", async () => {
    const f = with_({ push: () => (f.log.push("push"), "") });
    const r = await syncTip(tip(), ask(), f);
    expect(f.log).toEqual(["brake", "sync", "push"]);
    expect(r).toMatchObject({ outcome: "go", values: { syncs: "1" } });
    expect(f.state).toMatchObject({ syncs: 1, unsynced: "" });
    const local = with_({ push: () => "never asked" });
    expect((await syncTip(tip({ path: "local" }), ask(), local)).outcome).toBe("go");
  });
  it.each([
    ["a plan", { kind: "plan" }, {}, {}, "(news)"],
    ["--force", { force: true, byUser: true }, {}, {}, "(news)"],
    ["no tier", {}, { tier: "" }, {}, "(news)"],
    ["tier none on code", {}, { tier: "none" }, {}, "(news)"],
    ["no worktree", {}, {}, { hasWorktree: () => false }, "worktree is gone"],
    ["a worktree off the tip", {}, {}, { atTip: () => false }, "isn't at prd/parrot-1's tip"],
    ["a dirty one", {}, {}, { isClean: () => false }, "uncommitted changes"],
  ])("refuses %s, syncing nothing", async (_, l, a, f, why) => {
    const read = with_(f);
    expect(await syncTip(tip(l), ask(a), read)).toEqual(refused("drift", why));
    expect(read.log).not.toContain("sync");
  });
  it("syncs at tier none for the tooling tests, and for a Markdown-only diff", async () => {
    expect(
      (await syncTip(tip(), ask({ tier: "none", forTooling: true }), with_())).values.synced_report,
    ).toContain("tooling tests ran");
    expect(
      (await syncTip(tip(), ask({ tier: "none" }), with_({ docsOnly: () => true }))).values.synced_report,
    ).toContain("Markdown only");
  });
  it("stops at the bound", async () => {
    const f = with_();
    f.state.syncs = 3;
    expect(await syncTip(tip(), ask(), f)).toEqual(refused("drift", "land synced it 3 times already"));
  });
  it("a sync that stops names the clash and the kept place; a push that fails, git's reason", async () => {
    const stops = with_({
      sync: async () => ({ ok: false, said: "CONFLICT" }),
      clash: () => "abc fix",
      keepPlace: () => "kept",
    });
    expect(await syncTip(tip(), ask(), stops)).toEqual(refused("drift", "the clash: abc fix"));
    expect(stops.log).toContain("CONFLICT");
    expect(await syncTip(tip(), ask(), with_({ push: () => "rejected" }))).toEqual(
      refused("stale-head", "couldn't push it: rejected"),
    );
  });
  it("with no commit to name, a sync that stops says nothing of a clash", async () => {
    const { why } = await syncTip(tip(), ask(), with_({ sync: async () => ({ ok: false, said: "" }) }));
    expect(why).toContain("land's sync stopped: finish the merge in /w");
    expect(why).not.toContain("the clash");
  });
  it("syncs past a brake whose fix is on the trunk", async () => {
    const f = with_({ brake: () => ({ ...NO_BRAKE, why: "braked", fixed: true }) });
    expect((await syncTip(tip(), ask(), f)).outcome).toBe("go");
    expect(f.log).toContain("sync");
  });
  it("a live brake refuses before any sync", async () => {
    const f = with_({ brake: () => ({ ...NO_BRAKE, why: "braked" }) });
    expect(await syncTip(tip(), ask(), f)).toEqual(refused("brake", "braked"));
    expect(f.log).toEqual([]);
  });
});

describe("the landing queue's answers", () => {
  it("joins, or is skipped on the user's word alone when the hub is down", () => {
    expect(joinSays("b", { code: 0, id: "7", line: "" }, { skips: false }).values).toMatchObject({
      queue_id: "7",
    });
    const down = { code: 75, id: "", line: "hub down" };
    expect(joinSays("b", down, { skips: false })).toMatchObject({
      cause: "fence",
      exit: 75,
      why: "hub down",
      values: { said: "1" },
    });
    expect(joinSays("b", down, { skips: true }).values.queue_skipped).toContain("hub down");
    expect(joinSays("b", { code: 1, id: "", line: "" }, { skips: true })).toMatchObject(
      refused("queue", "exit 1"),
    );
  });
  it("says why it is no longer the head, and nothing when the hub can't", () => {
    expect([0, 1, 2, 75].map((code) => Boolean(placeSays("b", code)))).toEqual([false, true, true, false]);
  });
  it("counts the lost places, refusing at the third", () => {
    const state = { losses: 0 };
    expect(commitSays("b", 0, state)).toEqual({ outcome: "go" });
    expect(commitSays("b", 1, state)).toHaveProperty("lost");
    expect(commitSays("b", 1, state)).toHaveProperty("lost");
    expect(commitSays("b", 1, state)).toMatchObject(refused("queue", "it lost it 3 times"));
    expect(commitSays("b", 75, state)).toMatchObject({ cause: "fence", exit: 75 });
  });
});
