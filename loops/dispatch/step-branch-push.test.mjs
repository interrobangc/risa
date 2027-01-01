// The branch push (step-branch-push.ts, RISA-4171) against a bare temp origin: a topic's prd/ and slice/
// branches reach origin within a step, nothing is pushed twice, and a branch origin has moved past is never
// forced, reported once, and left alone until its local tip moves. The topic (rye) is fictional.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { HANDED } from "../test-support/dispatch-calls.ts";
import { runGroup, runShort, testTempDir } from "../test-support/test-temp.mjs";
import { branchPushStep, branchRefs, pushable, pushBranches, unpushed } from "./step-branch-push.ts";

const PREFIXES = { prd: "prd/", slice: "slice/" };
const NOW = 1767261600000;

const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => {
  const r = runShort("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
    limit: 30,
  });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
  return String(r.stdout ?? "").trim();
};

const commit = (/** @type {string} */ dir, /** @type {string} */ file) => {
  writeFileSync(join(dir, file), `${file}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", file);
};

/** A checkout with a bare origin (ORIGIN false: none), its trunk pushed, and a `.loops/rye` worktree on prd/rye. */
function scene({ origin = true } = {}) {
  const root = testTempDir("branch-push-");
  const main = join(root, "bakery");
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  commit(main, "README.md");
  const bare = join(root, "bakery.git");
  if (origin) {
    git(root, "clone", "-q", "--bare", main, bare);
    git(main, "remote", "add", "origin", bare);
    git(main, "fetch", "-q", "origin");
  }
  const tree = join(main, ".loops", "rye");
  git(main, "worktree", "add", "-q", "--no-track", "-b", "prd/rye", tree, "main");
  /** @type {any} */
  const state = {};
  /** @type {string[]} */
  const filed = [];
  /** @type {string[]} */
  const said = [];
  const door = {
    update: (/** @type {(s: any) => void} */ change) => change(state),
    file: (/** @type {string} */ text) => (filed.push(text), { id: `a${filed.length}`, at: NOW }),
  };
  /** One step: the branches pushed. */
  const step = () => {
    const refs = branchRefs(main, "main");
    if (!refs) return null;
    return pushBranches(
      unpushed(["prd/rye"], refs, PREFIXES),
      { main, machine: "galley", refs, prev: state.pushNotice ?? {}, now: NOW },
      door,
      (l) => void said.push(l),
    );
  };
  const tipAt = (/** @type {string} */ dir, /** @type {string} */ ref) => git(dir, "rev-parse", ref);
  return { root, main, bare, tree, state, filed, said, step, tipAt };
}

describe("the branch push", () => {
  it("leaves a branch to its landing, whatever is committed meanwhile, until the landing's own branch is gone (RISA-4996)", () => {
    const s = scene();
    commit(s.tree, "loaf.txt");
    expect(s.step()).toEqual(["prd/rye"]);
    const landed = s.tipAt(s.main, "prd/rye");
    git(s.main, "branch", "landing/prd/rye", landed);
    commit(s.tree, "later.txt");
    expect(s.step()).toEqual([]);
    expect(s.tipAt(s.bare, "prd/rye")).toBe(landed);
    git(s.main, "branch", "-D", "landing/prd/rye");
    expect(s.step()).toEqual(["prd/rye"]);
    expect([s.tipAt(s.bare, "prd/rye"), s.filed]).toEqual([s.tipAt(s.main, "prd/rye"), []]);
  });

  it("pushes the commit it read, not one made since (RISA-4996)", () => {
    const s = scene();
    commit(s.tree, "loaf.txt");
    const [read, refs] = [s.tipAt(s.main, "prd/rye"), branchRefs(s.main, "main")];
    commit(s.tree, "later.txt");
    const at = { main: s.main, machine: "galley", refs: /** @type {any} */ (refs), prev: {}, now: NOW };
    const door = { update: () => {}, file: () => ({ id: "a1", at: NOW }) };
    pushBranches(["prd/rye"], at, /** @type {any} */ (door), () => {});
    expect(s.tipAt(s.bare, "prd/rye")).toBe(read);
  });

  it("leaves origin's prd/ and slice/ branches at the local tips, and pushes nothing a second time", () => {
    const s = scene();
    commit(s.tree, "loaf.txt");
    git(s.main, "branch", "slice/rye/1", "prd/rye");
    git(s.main, "branch", "slice/oats/1", "main");
    expect(s.step()).toEqual(["prd/rye", "slice/rye/1"]);
    for (const b of ["prd/rye", "slice/rye/1"]) expect(s.tipAt(s.bare, b)).toBe(s.tipAt(s.main, b));
    // Another topic's slice, with no worktree of its topic here, isn't this step's.
    expect(runGroup("git", ["-C", s.bare, "rev-parse", "--verify", "-q", "slice/oats/1"]).status).not.toBe(0);
    expect(s.step()).toEqual([]);
    expect(s.filed).toEqual([]);
    expect(s.state.pushNotice).toBeUndefined();
  });

  it("leaves a branch alone that origin's trunk holds, whatever another machine pushed to it since (RISA-6336)", () => {
    const s = scene();
    commit(s.tree, "loaf.txt");
    s.step();
    git(s.main, "merge", "-q", "--ff-only", "prd/rye");
    git(s.main, "push", "-q", "origin", "main");
    // The other machine goes on from there, then its landing removes the branch.
    const other = join(s.root, "other");
    git(s.root, "clone", "-q", "-b", "prd/rye", s.bare, other);
    commit(other, "crumb.txt");
    git(other, "push", "-q", "origin", "prd/rye");
    git(s.main, "fetch", "-q", "origin");
    expect(s.step()).toEqual([]);
    git(other, "push", "-q", "origin", "--delete", "prd/rye");
    git(s.main, "fetch", "-q", "--prune", "origin");
    expect([s.step(), s.filed]).toEqual([[], []]);
    // Work here again goes out.
    commit(s.tree, "later.txt");
    expect(s.step()).toEqual(["prd/rye"]);
  });

  it("never forces a branch origin has moved past: one report, then quiet until the local tip moves", () => {
    const s = scene();
    commit(s.tree, "loaf.txt");
    expect(s.step()).toEqual(["prd/rye"]);
    // Another clone moves origin's prd/rye; this checkout commits too.
    const other = join(s.root, "pantry");
    git(s.root, "clone", "-q", s.bare, other);
    git(other, "checkout", "-q", "prd/rye");
    commit(other, "crumb.txt");
    git(other, "push", "-q", "origin", "prd/rye");
    const theirs = s.tipAt(s.bare, "prd/rye");
    commit(s.tree, "crust.txt");

    expect(s.step()).toEqual([]);
    expect(s.tipAt(s.bare, "prd/rye")).toBe(theirs);
    expect(s.filed).toHaveLength(1);
    expect(s.filed[0]).toContain("prd/rye");
    expect(s.filed[0]).toContain("galley");
    expect(s.state.pushNotice).toEqual({ "prd/rye": { tip: s.tipAt(s.main, "prd/rye"), told: true } });

    expect(s.step()).toEqual([]);
    expect(s.filed).toHaveLength(1);

    // The local tip moves, still not a fast-forward of origin's: tried, refused and reported anew.
    commit(s.tree, "seed.txt");
    expect(s.step()).toEqual([]);
    expect(s.filed).toHaveLength(2);
    expect(s.tipAt(s.bare, "prd/rye")).toBe(theirs);

    // Merged with origin's, it goes through and the mark is dropped.
    git(s.tree, "fetch", "-q", "origin");
    git(s.tree, "merge", "-q", "--no-edit", "origin/prd/rye");
    expect(s.step()).toEqual(["prd/rye"]);
    expect(s.tipAt(s.bare, "prd/rye")).toBe(s.tipAt(s.main, "prd/rye"));
    expect(s.state.pushNotice).toBeUndefined();
  });

  it("says a push that fails another way and marks nothing, so the next step tries again", () => {
    const s = scene();
    commit(s.tree, "loaf.txt");
    git(s.main, "remote", "set-url", "origin", join(s.root, "nowhere.git"));
    expect(s.step()).toEqual([]);
    expect(s.filed).toEqual([]);
    expect(s.state.pushNotice).toBeUndefined();
    expect(s.said.some((l) => l.includes("prd/rye") && l.includes("next tick"))).toBe(true);
    git(s.main, "remote", "set-url", "origin", s.bare);
    expect(s.step()).toEqual(["prd/rye"]);
  });

  it("holds back a topic whose row says hold-pushes, its slices too, and no other's (RISA-6231)", () => {
    const s = scene();
    commit(s.tree, "loaf.txt");
    git(s.main, "branch", "slice/rye/1", "prd/rye");
    git(s.main, "branch", "prd/rye-2", "prd/rye");
    const refs = /** @type {any} */ (branchRefs(s.main, "main"));
    const held = [
      { topic: "rye", flags: ["builder", "hold-pushes"] },
      { topic: "rye-2", flags: ["hold"] },
    ];
    const free = [{ topic: "rye", flags: ["builder"] }];
    const ask = (/** @type {any[]} */ rows, /** @type {() => any[]} */ now) =>
      pushable(["prd/rye", "prd/rye-2"], refs, PREFIXES, rows, now);
    const split = { push: ["prd/rye-2"], held: ["prd/rye", "slice/rye/1"] };
    expect(ask(held, () => held)).toEqual(split);
    // Set since the tick gathered its rows: the rows read last decide.
    expect(ask(free, () => held)).toEqual(split);
    expect(ask(free, () => free).push).toEqual(["prd/rye", "prd/rye-2", "slice/rye/1"]);
  });

  it("keeps a held branch's mark, so its refusal isn't reported anew once the hold is off (RISA-6231)", () => {
    const s = scene();
    commit(s.tree, "loaf.txt");
    const refs = /** @type {any} */ (branchRefs(s.main, "main"));
    s.state.pushNotice = { "prd/rye": { tip: s.tipAt(s.main, "prd/rye"), told: true } };
    const at = {
      main: s.main,
      machine: "galley",
      refs,
      prev: s.state.pushNotice,
      held: ["prd/rye"],
      now: NOW,
    };
    const door = {
      update: (/** @type {(s: any) => void} */ change) => change(s.state),
      file: () => ({ id: "a1", at: NOW }),
    };
    pushBranches([], at, /** @type {any} */ (door), () => {});
    expect(s.state.pushNotice["prd/rye"].told).toBe(true);
  });

  it("the step reads the flag off the topic's own row, and pushes nothing while it can't be read (RISA-6231)", () => {
    const s = scene();
    commit(s.tree, "loaf.txt");
    const own = JSON.parse(readFileSync(new URL("../fixture-project/risa.json", import.meta.url), "utf8"));
    const paths = { ...own.paths, backlog: "plans/backlog.md" };
    const branches = {
      ...own.branches,
      trunk: "main",
      protected: ["staging"],
      prefixes: { ...own.branches?.prefixes, ...PREFIXES },
    };
    mkdirSync(join(s.main, "plans"));
    writeFileSync(join(s.main, "risa.json"), JSON.stringify({ ...own, paths, branches }));
    vi.stubEnv("RISA_CONFIG", join(s.main, "risa.json"));
    onTestFinished(() => void vi.unstubAllEnvs());
    /** One step with FLAGS in the row on disk; the rows gathered before it know of none. */
    const step = (/** @type {string | null} */ flags) => {
      const row = `| \`rye\` | ${flags} | — | — | bread |`;
      const table = `| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n${row}`;
      const file = join(s.main, "plans/backlog.md");
      if (flags === null) rmSync(file);
      else writeFileSync(file, `# Backlog\n\n${own.backlog.prdsHeading}\n\n${table}\n\n## Items\n`);
      const facts = { worktrees: [{ branch: "prd/rye" }], rows: [], machine: "galley", now: NOW };
      const p = { main: s.main, state: join(s.root, "state.json"), asks: join(s.root, "asks") };
      const all = /** @type {any} */ ({ p, g: { facts }, env: process.env, handed: HANDED });
      return branchPushStep.step(all, { hub: null }, (l) => void s.said.push(l));
    };
    expect(step("hold-pushes")).toEqual([]);
    expect(s.said).toEqual([]);
    expect(step(null)).toEqual([]);
    expect(s.said.join()).toContain("no branch pushed");
    expect(runGroup("git", ["-C", s.bare, "rev-parse", "--verify", "-q", "prd/rye"]).status).not.toBe(0);
    expect(step("—")).toEqual(["prd/rye"]);
  });

  it("is nothing where the repository has no origin", () => {
    const s = scene({ origin: false });
    commit(s.tree, "loaf.txt");
    expect(branchRefs(s.main, "main")).toBeNull();
  });
});
