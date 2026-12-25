// sync-changelog.ts: risa sync's merge keeps a branch's Unreleased CHANGELOG lines
// under Unreleased and the trunk's released sections as the trunk has them (RISA-1339).
// A throwaway git repo in the OS temp dir; the changelog is fictional.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  applyBudgetsInMerge,
  applyInMerge,
  applyTimesInMerge,
  budgetsResolveInMerge,
  rebuildChangelog,
  resolvesInMerge,
  timesResolveInMerge,
} from "./sync-changelog.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const HEAD = "# Changelog\n\nEach release's changes.\n\n";
const ACT = "### Changes a project may need to act on";
const OTHER = "### Other changes";
const V1 = "## v1.0.0\n\n### Changes a project may need to act on\n\n- **First release** (T-1).\n";

/** The fork point: main's Unreleased holds one line the branch already has. */
const BASE = `${HEAD}## Unreleased\n\n${ACT}\n\n- **Main's early line** (T-2).\n\n${V1}`;
/** Main released v1.1.0 with its early line and a line it added since. */
const V11 = `## v1.1.0\n\n${ACT}\n\n- **Main's early line** (T-2).\n- **Main's later line** (T-3).\n  Its install line: \`risa install 1.1.0\`.\n\n`;
const MAIN = `${HEAD}## Unreleased\n\n${V11}${V1}`;
/** The branch added its own lines under Unreleased, one in a new subsection. */
const BRANCH = `${HEAD}## Unreleased\n\n${ACT}\n\n- **Main's early line** (T-2).\n- **The branch's line** (T-4).\n\n${OTHER}\n\n- The branch's fix (T-5).\n\n${V1}`;

const EXPECTED = `${HEAD}## Unreleased\n\n${ACT}\n\n- **The branch's line** (T-4).\n\n${OTHER}\n\n- The branch's fix (T-5).\n\n${V11}${V1}`;

describe("rebuildChangelog", () => {
  it("keeps the branch's own lines under Unreleased and main's released sections byte for byte", () => {
    const out = rebuildChangelog({ branch: BRANCH, trunk: MAIN, base: BASE });
    expect(out).toBe(EXPECTED);
    expect(out?.slice(out.indexOf("## v1.1.0"))).toBe(MAIN.slice(MAIN.indexOf("## v1.1.0")));
  });

  it("doesn't duplicate a line main released, even without a merge base", () => {
    const out = rebuildChangelog({ branch: BRANCH, trunk: MAIN }) ?? "";
    expect(out.split("- **Main's early line** (T-2).").length).toBe(2);
    expect(out.indexOf("(T-4)")).toBeLessThan(out.indexOf("## v1.1.0"));
  });

  it("adds the branch's lines after main's own Unreleased lines", () => {
    const trunk = MAIN.replace(
      "## Unreleased\n\n",
      `## Unreleased\n\n${ACT}\n\n- Main's next line (T-6).\n\n`,
    );
    const out = rebuildChangelog({ branch: BRANCH, trunk, base: BASE }) ?? "";
    expect(out).toContain(`${ACT}\n\n- Main's next line (T-6).\n- **The branch's line** (T-4).\n\n${OTHER}`);
  });

  it("keeps the branch's line in a released section, and says one that conflicts with main's (RISA-5457)", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const late = (/** @type {string} */ line) => `${V1.trimEnd()}\n${line}\n`;
      const branch = BRANCH.replace(V1, late("- A late line (T-9)."));
      const out = rebuildChangelog({ branch, trunk: MAIN, base: BASE }) ?? "";
      expect(out.slice(out.indexOf(V1.trimEnd()))).toContain("- A late line (T-9).");
      expect(out.replace("- A late line (T-9).\n", "")).toBe(EXPECTED);
      expect(said).not.toHaveBeenCalled();
      const trunk = MAIN.replace(V1, late("- Main's late line (T-8)."));
      const kept = rebuildChangelog({ branch, trunk, base: BASE }) ?? "";
      expect(kept).toContain("- Main's late line (T-8).");
      expect(kept).not.toContain("(T-9)");
      expect(said.mock.calls.join("\n")).toContain("- A late line (T-9).");
      // A line another release holds too is still lost from this one.
      said.mockClear();
      const twice = BRANCH.replace(V1, late("- Main's early line (T-2)."));
      const released = MAIN.replace("## v1.1.0", "## v1.1.0\n\n- Main's early line (T-2).").replace(
        V1,
        late("- Another."),
      );
      rebuildChangelog({ branch: twice, trunk: released, base: BASE });
      expect(said.mock.calls.join("\n")).toContain("- Main's early line (T-2).");
      // The branch's first release, where the merge base had none.
      const none = BASE.replace(V1, "");
      const first =
        rebuildChangelog({
          branch: BRANCH,
          trunk: `${none.trimEnd()}\n- Main's next (T-7).\n`,
          base: none,
        }) ?? "";
      expect(first).toContain(V1.trimEnd());
    } finally {
      said.mockRestore();
    }
  });

  it("leaves a file without an Unreleased heading to git", () => {
    expect(rebuildChangelog({ branch: "# Changelog\n", trunk: MAIN })).toBeNull();
  });
});

describe("applyInMerge", () => {
  const run = (/** @type {string} */ dir, /** @type {string[]} */ ...args) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "T",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "T",
        GIT_COMMITTER_EMAIL: "t@example.com",
      },
    });
  const save = (/** @type {string} */ dir, /** @type {string} */ text, /** @type {string} */ msg) => {
    writeFileSync(join(dir, "CHANGELOG.md"), text);
    run(dir, "add", "CHANGELOG.md");
    run(dir, "commit", "-qm", msg);
  };

  it("rebuilds the CHANGELOG mid-merge, staged, so the merge commits it", () => {
    const dir = testTempDir("sync-changelog-");
    run(dir, "init", "-q", "-b", "main");
    save(dir, BASE, "base");
    run(dir, "checkout", "-qb", "prd/x");
    save(dir, BRANCH, "branch lines");
    run(dir, "checkout", "-q", "main");
    save(dir, MAIN, "release v1.1.0");
    run(dir, "checkout", "-q", "prd/x");
    try {
      run(dir, "merge", "--no-ff", "--no-commit", "main");
    } catch {
      /* a conflict leaves the merge started, as sync_merge expects */
    }
    expect(applyInMerge(dir)).toBe(true);
    expect(run(dir, "diff", "--name-only", "--diff-filter=U")).toBe("");
    run(dir, "commit", "-q", "--no-edit");
    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf8")).toBe(EXPECTED);
    expect(run(dir, "show", "HEAD:CHANGELOG.md")).toBe(EXPECTED);
  });

  it("says which git call failed, and changes nothing", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(applyInMerge(join(testTempDir("sync-changelog-"), "gone"))).toBe(false);
      expect(said.mock.calls.join("\n")).toContain("sync-changelog: git show");
    } finally {
      said.mockRestore();
    }
  });

  it("does nothing when main didn't change the CHANGELOG", () => {
    const dir = testTempDir("sync-changelog-");
    run(dir, "init", "-q", "-b", "main");
    save(dir, BASE, "base");
    run(dir, "checkout", "-qb", "prd/x");
    save(dir, BRANCH, "branch lines");
    run(dir, "checkout", "-q", "main");
    writeFileSync(join(dir, "other.txt"), "x\n");
    run(dir, "add", "other.txt");
    run(dir, "commit", "-qm", "other");
    run(dir, "checkout", "-q", "prd/x");
    run(dir, "merge", "--no-ff", "--no-commit", "main");
    expect(applyInMerge(dir)).toBe(false);
    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf8")).toBe(BRANCH);
  });

  it("resolves a branch that only added Unreleased lines, and refuses one that edited a line", () => {
    const dir = testTempDir("sync-changelog-");
    run(dir, "init", "-q", "-b", "main");
    save(dir, BASE, "base");
    run(dir, "checkout", "-qb", "prd/x");
    save(dir, BRANCH, "branch lines");
    run(dir, "checkout", "-qb", "prd/y", "main");
    save(dir, BASE.replace("- **Main's early line** (T-2).", "- **Main's corrected line** (T-2)."), "edit");
    run(dir, "checkout", "-q", "main");
    save(dir, MAIN, "release v1.1.0");
    expect(resolvesInMerge(dir, "main", "prd/x")).toBe(true);
    expect(resolvesInMerge(dir, "main", "prd/y")).toBe(false);
  });
});

/** git ARGS in DIR, as a fictional committer, its stdout. */
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) =>
  execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  });

// Two topics raising different docs' budgets on adjacent lines of BUDGETS conflict at
// sync; apply keeps each doc's higher budget (RISA-2250). The budgets are fictional.
describe("applyBudgetsInMerge", () => {
  const FILE = "loops/docs-budget.ts";
  const run = git;
  const budgets = (/** @type {Record<string, string>} */ b, tail = "") =>
    `const KB = 1024;\n\nexport const BUDGETS = {\n${Object.entries(b)
      .map(([k, v]) => `  "${k}": ${v},`)
      .join("\n")}\n};\n\nexport const tail = "${tail}";\n`;
  const BASE = { "alpha.md": "2 * KB", "beta.md": "3000", "gamma.md": "1 * KB + 100" };
  const save = (/** @type {string} */ dir, /** @type {string} */ text, /** @type {string} */ msg) => {
    writeFileSync(join(dir, FILE), text);
    run(dir, "add", FILE);
    run(dir, "commit", "-qm", msg);
  };
  /** A repo whose prd/x and main changed the file from a common base, mid-merge of main into prd/x. */
  const merging = (/** @type {string} */ branch, /** @type {string} */ trunk) => {
    const dir = testTempDir("sync-budgets-");
    run(dir, "init", "-q", "-b", "main");
    mkdirSync(join(dir, "loops"));
    save(dir, budgets(BASE), "base");
    run(dir, "checkout", "-qb", "prd/x");
    save(dir, branch, "branch raise");
    run(dir, "checkout", "-q", "main");
    save(dir, trunk, "trunk raise");
    run(dir, "checkout", "-q", "prd/x");
    try {
      run(dir, "merge", "--no-ff", "--no-commit", "main");
    } catch {
      /* the conflict leaves the merge started */
    }
    expect(run(dir, "diff", "--name-only", "--diff-filter=U")).toContain(FILE);
    return dir;
  };
  const resolves = (/** @type {string} */ dir) => budgetsResolveInMerge(dir, "main", "prd/x");

  it("keeps both raises on adjacent docs, staged, so the merge commits it", () => {
    const dir = merging(
      budgets({ ...BASE, "alpha.md": "2 * KB + 300" }),
      budgets({ ...BASE, "beta.md": "3400", "delta.md": "500" }),
    );
    expect(resolves(dir)).toBe(true);
    expect(applyBudgetsInMerge(dir)).toBe(true);
    expect(run(dir, "diff", "--name-only", "--diff-filter=U")).toBe("");
    run(dir, "commit", "-q", "--no-edit");
    expect(run(dir, "show", `HEAD:${FILE}`)).toBe(
      budgets({
        "alpha.md": "2 * KB + 300",
        "beta.md": "3400",
        "delta.md": "500",
        "gamma.md": "1 * KB + 100",
      }),
    );
  });

  it("takes the higher budget when both sides raised the same doc", () => {
    const dir = merging(
      budgets({ ...BASE, "beta.md": "3 * KB + 200" }),
      budgets({ ...BASE, "beta.md": "3100" }),
    );
    expect(applyBudgetsInMerge(dir)).toBe(true);
    expect(readFileSync(join(dir, FILE), "utf8")).toBe(budgets({ ...BASE, "beta.md": "3 * KB + 200" }));
  });

  it("leaves a conflict outside BUDGETS in place, and resolves refuses it", () => {
    const dir = merging(
      budgets({ ...BASE, "alpha.md": "2 * KB + 300" }, "branch"),
      budgets({ ...BASE, "beta.md": "3400" }, "trunk"),
    );
    expect(resolves(dir)).toBe(false);
    expect(applyBudgetsInMerge(dir)).toBe(false);
    expect(run(dir, "diff", "--name-only", "--diff-filter=U")).toContain(FILE);
    expect(readFileSync(join(dir, FILE), "utf8")).toContain("<<<<<<<");
  });
});

// Two topics refreshing the durations table conflict at sync; apply keeps both sides'
// rows and the lower ceilings (RISA-3708). The test files and seconds are fictional.
describe("applyTimesInMerge", () => {
  const FILE = "ci/test-times.json";
  const run = git;
  const table = (/** @type {any} */ t) => `${JSON.stringify(t, null, 2)}\n`;
  const BASE = {
    ceiling: 120,
    tiers: { "core:unit": { ceiling: 100 } },
    files: { "src/old.test.mjs": 5, "src/re.test.mjs": 7 },
  };
  const save = (/** @type {string} */ dir, /** @type {string} */ text, /** @type {string} */ msg) => {
    writeFileSync(join(dir, FILE), text);
    run(dir, "add", FILE);
    run(dir, "commit", "-qm", msg);
  };
  /** A repo whose prd/x and main changed the table from BASE, mid-merge of main into prd/x. */
  const merging = (/** @type {string} */ branch, /** @type {string} */ trunk) => {
    const dir = testTempDir("sync-times-");
    run(dir, "init", "-q", "-b", "main");
    mkdirSync(join(dir, "ci"));
    save(dir, table(BASE), "base");
    run(dir, "checkout", "-qb", "prd/x");
    save(dir, branch, "branch refresh");
    run(dir, "checkout", "-q", "main");
    save(dir, trunk, "trunk refresh");
    run(dir, "checkout", "-q", "prd/x");
    try {
      run(dir, "merge", "--no-ff", "--no-commit", "main");
    } catch {
      /* the conflict leaves the merge started */
    }
    expect(run(dir, "diff", "--name-only", "--diff-filter=U")).toContain(FILE);
    return dir;
  };
  const resolves = (/** @type {string} */ dir) => timesResolveInMerge(dir, "main", "prd/x");

  it("keeps both sides' new rows, the branch's re-measured row and the lower ceilings, staged", () => {
    const dir = merging(
      table({
        ceiling: 110,
        tiers: { "core:unit": { ceiling: 90 } },
        files: { "src/a.test.mjs": 3, "src/old.test.mjs": 5, "src/re.test.mjs": 9 },
      }),
      table({
        ceiling: 120,
        tiers: { "core:unit": { ceiling: 80 } },
        files: { "src/b.test.mjs": 4, "src/old.test.mjs": 6, "src/re.test.mjs": 8 },
      }),
    );
    expect(resolves(dir)).toBe(true);
    expect(applyTimesInMerge(dir)).toBe(true);
    expect(run(dir, "diff", "--name-only", "--diff-filter=U")).toBe("");
    run(dir, "commit", "-q", "--no-edit");
    expect(JSON.parse(run(dir, "show", `HEAD:${FILE}`))).toEqual({
      ceiling: 110,
      tiers: { "core:unit": { ceiling: 80 } },
      files: { "src/a.test.mjs": 3, "src/b.test.mjs": 4, "src/old.test.mjs": 6, "src/re.test.mjs": 9 },
    });
  });

  it("leaves a table that doesn't parse conflicted, and resolves refuses it", () => {
    const dir = merging(
      `${table({ ...BASE, ceiling: 110 }).slice(0, -3)}\n`,
      table({ ...BASE, ceiling: 100, files: { ...BASE.files, "src/b.test.mjs": 4 } }),
    );
    expect(resolves(dir)).toBe(false);
    expect(applyTimesInMerge(dir)).toBe(false);
    expect(run(dir, "diff", "--name-only", "--diff-filter=U")).toContain(FILE);
  });
});
