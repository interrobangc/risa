// pairs-merge.ts: two branches' changes to the context pairs' counts added up (RISA-4819), and
// sync-changelog.ts writing them in a sync's merge. The contexts are fictional.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { PAIRS_FILE, pairsAddUp, rebuildPairs } from "./pairs-merge.ts";
import { applyPairsInMerge, pairsResolveInMerge } from "./sync-changelog.ts";

const pairs = (allowed) => `${JSON.stringify({ allowed }, null, 2)}\n`;
const BASE = { "a -> b": 5, "c -> d": 2, "e -> f": 1, "k -> l": 3 };
const sides = (branch, trunk, base = BASE) => ({
  branch: pairs(branch),
  trunk: pairs(trunk),
  base: pairs(base),
});
const allowed = (text) => JSON.parse(text ?? "null")?.allowed;

describe("rebuildPairs", () => {
  it("adds both sides' changes to a pair, and keeps a pair either side added", () => {
    const s = sides({ ...BASE, "a -> b": 6, "m -> n": 1 }, { ...BASE, "a -> b": 3, "b -> c": 2 });
    const out = rebuildPairs(s);
    expect(allowed(out)).toEqual({ ...BASE, "a -> b": 4, "b -> c": 2, "m -> n": 1 });
    expect(Object.keys(allowed(out))).toEqual(["a -> b", "b -> c", "c -> d", "e -> f", "k -> l", "m -> n"]);
  });

  it("drops a pair the two sides emptied between them, and keeps what one side added to one the other emptied", () => {
    const { "e -> f": _, ...noE } = BASE;
    expect(allowed(rebuildPairs(sides({ ...BASE, "c -> d": 1 }, { ...noE, "c -> d": 1 })))).toEqual({
      "a -> b": 5,
      "k -> l": 3,
    });
    expect(allowed(rebuildPairs(sides(noE, { ...BASE, "e -> f": 2 })))["e -> f"]).toBe(1);
    expect(allowed(rebuildPairs(sides(noE, noE)))).toEqual(noE);
  });

  it("settles nothing where a number would go below none, or a side doesn't read", () => {
    const few = { ...BASE, "a -> b": 2 };
    expect(rebuildPairs(sides(few, few))).toBeNull();
    expect(rebuildPairs({ ...sides(BASE, BASE), trunk: "<<<<<<< ours\n" })).toBeNull();
    expect(rebuildPairs({ ...sides(BASE, BASE), base: "" })).toBeNull();
  });
});

it("pairsAddUp takes the sum in any order, and no other number", () => {
  const s = sides({ ...BASE, "a -> b": 6 }, { ...BASE, "a -> b": 7 });
  expect(pairsAddUp(s, pairs({ "k -> l": 3, "e -> f": 1, "c -> d": 2, "a -> b": 8 }))).toBe(true);
  expect(pairsAddUp(s, pairs({ ...BASE, "a -> b": 7 }))).toBe(false);
  expect(pairsAddUp(s, pairs({ ...BASE, "a -> b": 8, "x -> y": 1 }))).toBe(false);
  expect(pairsAddUp(s, "")).toBe(false);
});

describe("applyPairsInMerge", () => {
  /** git ARGS in DIR, its stdout; a failure throws. */
  const git = (dir, ...args) => {
    const by = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
    const r = runGroup("git", ["-C", dir, ...by, ...args], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  let saves = 0;
  const save = (dir, text, file = PAIRS_FILE) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
    git(dir, "add", file);
    // Its own message: two sides' same change in one second would else be one commit.
    git(dir, "commit", "-qm", `change ${++saves}`);
  };
  /** A repo mid-merge of main into prd/x, each having changed FILE from BASE. */
  const merging = (branch, trunk, file = PAIRS_FILE) => {
    const dir = testTempDir("sync-pairs-");
    git(dir, "init", "-q", "-b", "main");
    save(dir, pairs(BASE), file);
    git(dir, "checkout", "-qb", "prd/x");
    save(dir, branch, file);
    git(dir, "checkout", "-q", "main");
    save(dir, trunk, file);
    git(dir, "checkout", "-q", "prd/x");
    let clean = true;
    try {
      git(dir, "merge", "--no-ff", "--no-commit", "main");
    } catch {
      clean = false; // the conflict leaves the merge started
    }
    return { dir, clean };
  };
  const unmerged = (dir) => git(dir, "diff", "--name-only", "--diff-filter=U").trim();

  it("settles a conflict, staged, so the merge commits it", () => {
    const { dir, clean } = merging(pairs({ ...BASE, "a -> b": 6 }), pairs({ ...BASE, "a -> b": 4 }));
    expect(clean).toBe(false);
    expect(pairsResolveInMerge(dir, "main", "prd/x")).toBe(true);
    expect(applyPairsInMerge(dir)).toBe(true);
    expect(unmerged(dir)).toBe("");
    git(dir, "commit", "-q", "--no-edit");
    expect(allowed(git(dir, "show", `HEAD:${PAIRS_FILE}`))).toEqual(BASE);
  });

  it("adds up a pair both sides moved to one number, which git merges cleanly to it", () => {
    const same = pairs({ ...BASE, "a -> b": 6 });
    const { dir, clean } = merging(same, same);
    expect(clean).toBe(true);
    expect(applyPairsInMerge(dir)).toBe(true);
    expect(allowed(git(dir, "show", `:${PAIRS_FILE}`))["a -> b"]).toBe(7);
  });

  it("leaves a list that doesn't read conflicted, and a project with none alone", () => {
    const bad = merging("not the list\n", pairs({ ...BASE, "a -> b": 6 }));
    expect(pairsResolveInMerge(bad.dir, "main", "prd/x")).toBe(false);
    expect(applyPairsInMerge(bad.dir)).toBe(false);
    expect(unmerged(bad.dir)).toBe(PAIRS_FILE);
    const none = merging(pairs({ x: 1 }), pairs({ y: 1 }), "other.json");
    expect(applyPairsInMerge(none.dir)).toBe(false);
  });
});
