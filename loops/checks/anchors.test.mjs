// pnpm prd anchors (anchors.ts): a plan's file and symbol anchors against the base.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anchorsOf,
  asPath,
  checkAnchors,
  codeSpans,
  gitBase,
  mergedSlices,
  missLines,
  summaryLine,
  warningLines,
} from "./anchors.ts";
import { runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./anchors.ts", import.meta.url).pathname;

/** A base of these files and contents, nothing ignored but under .loops/. */
function fakeBase(/** @type {Record<string, string>} */ files) {
  return {
    files: Object.keys(files),
    read: (/** @type {string} */ p) => files[p] ?? null,
    ignored: (/** @type {string} */ p) => p.startsWith(".loops/"),
  };
}

const base = fakeBase({
  "scripts/loops/land.sh": "land_branch() {\n  :\n}\n",
  "scripts/loops/slice-fields.mjs": "export function sliceFields() {}\nexport const FIELDS = [];\n",
  "scripts/loops/prompts/slice.sh": "fields_cli=x\n",
  "src/app/root.tsx": "export function HydrateFallback() { return null; }\n",
});

const plan = (/** @type {string} */ body, n = 1) =>
  `# Plan\n\n## Status\n\n## Wave 1\n\n### Slice ${n}: thing\n\n${body}\n`;

describe("codeSpans and asPath", () => {
  it("reads backticked spans and keeps only path-like ones", () => {
    expect(codeSpans("a `x` b ``y`` c").map((s) => s.text)).toEqual(["x", "y"]);
    const tops = new Set(["scripts", "src"]);
    expect(asPath("scripts/loops/", tops)).toBe("scripts/loops");
    expect(asPath("slice-fields.mjs", tops)).toBe("slice-fields.mjs");
    for (const not of [
      "prd/fixes-tooling",
      "slice/<topic>/<n>",
      "pnpm prd anchors",
      "--base",
      "d.errors",
      "e2e:invites",
    ])
      expect(asPath(not, tops)).toBeNull();
  });

  it("takes a bare dotfile name as no path, but a dotted folder with a slash still (RISA-1387)", () => {
    const tops = new Set(["scripts", ".github"]);
    expect(asPath(".claude.json", tops)).toBeNull();
    expect(asPath("./.env", tops)).toBeNull();
    expect(asPath(".github/workflows/ci.yml", tops)).toBe(".github/workflows/ci.yml");
  });
});

describe("anchorsOf", () => {
  const tops = new Set(["scripts"]);
  it("attaches symbols beside a path, and a list of them, but not ones further on", () => {
    const { symbols } = anchorsOf(
      "`scripts/loops/land.sh`'s `land_branch`, `other` and `third`; then `notMine`.\n`land.sh` (`a`), returns `b`",
      tops,
    );
    expect(symbols).toEqual([
      { path: "scripts/loops/land.sh", symbol: "land_branch" },
      { path: "scripts/loops/land.sh", symbol: "other" },
      { path: "scripts/loops/land.sh", symbol: "third" },
      { path: "land.sh", symbol: "a" },
    ]);
  });

  it("marks paths and symbols the slice creates", () => {
    const { paths, symbols } = anchorsOf(
      "A new `scripts/loops/anchors.mjs` and `scripts/loops/anchors.test.mjs`; `scripts/x.mjs` (new); `scripts/loops/land.sh` gains a new `fn`.",
      tops,
    );
    expect(paths.map((p) => [p.path, p.isNew])).toEqual([
      ["scripts/loops/anchors.mjs", true],
      ["scripts/loops/anchors.test.mjs", true],
      ["scripts/x.mjs", true],
      ["scripts/loops/land.sh", false],
    ]);
    expect(symbols).toEqual([]);
  });

  it('marks a path followed by ", new;" as new, but not one followed by ", new" and a symbol (RISA-1387)', () => {
    const { paths, symbols } = anchorsOf(
      "Test in `scripts/loops/t.test.mjs`, new; `scripts/loops/land.sh`, new `land_tip`; `scripts/u.mjs`, new.",
      tops,
    );
    expect(paths.map((p) => [p.path, p.isNew])).toEqual([
      ["scripts/loops/t.test.mjs", true],
      ["scripts/loops/land.sh", false],
      ["scripts/u.mjs", true],
    ]);
    expect(symbols).toEqual([]);
  });

  it("attaches no symbol after a comma in the gap beside a path (RISA-1387)", () => {
    const { symbols } = anchorsOf("Read (`package.json`) version, `pid`, `startedAt`, `scanSec`.", tops);
    expect(symbols).toEqual([]);
  });

  it("attaches no symbol across a clause's conjunction (RISA-1387)", () => {
    for (const text of [
      "`console` is a key of `services` in `.risa/config.json`, and `UPDATED` contains the same command",
      "`console` is a key of `services` in `.risa/config.json` and `UPDATED` contains the same command",
      "`loops/x.mjs` and `fn`",
    ]) {
      const { symbols } = anchorsOf(text, tops);
      expect(symbols).toEqual([]);
    }
  });
});

describe("mergedSlices", () => {
  it("reads merge SHAs and done states from the plan's and history's tables", () => {
    const status =
      "| Slice | Item | State | Merge |\n| --- | --- | --- | --- |\n| 1 | B-1 | merged (opus) | abc1234 |\n| 2 | B-2 | started | |\n| 3 | B-3 | landed | |";
    const other =
      "| Slice | Wave | State | Merge into `prd/x` (slice commits) |\n| - | - | - | - |\n| 4 | 1 | planned | — |\n| 5 | 1 | ok | `deadbeef` (`1234567`) |";
    expect([...mergedSlices([status, other])].sort()).toEqual([1, 3, 5]);
  });

  it("counts a slice a merge subject scoped to the topic names, not another topic's", () => {
    const subjects = [
      "feat(t): a thing (slice 3, RISA-9)",
      "fix(t)!: another (slice 6)",
      "feat(other): theirs (slice 4, RISA-9)",
      "docs(t): status: slice 7 merged",
      "feat: no scope (slice 8)",
    ].join("\n");
    const status = "| Slice | State | Merge |\n| - | - | - |\n| 1 | merged | abc1234 |\n| 2 | started | |";
    const merged = mergedSlices([status], { subjects, topic: "t" });
    expect([...merged].sort()).toEqual([1, 3, 6]);
    expect([...mergedSlices([status], { subjects, topic: "other" })].sort()).toEqual([1, 4]);
    expect([...mergedSlices([status], { subjects })]).toEqual([1]);
  });

  it("ignores a subject whose items the slice doesn't name (an older run's slice of that number)", () => {
    const planText = `${plan("Build (RISA-12): x.", 3)}\n### Slice 4: other\n\nBuild: y.\n`;
    const subjects = "feat(t): old run (slice 3, B-875)\nfeat(t): new (slice 4, RISA-40)\n";
    expect([...mergedSlices([planText], { subjects, topic: "t" })]).toEqual([4]);
    const now = `${subjects}fix(t): this run (slice 3, RISA-12)\n`;
    expect([...mergedSlices([planText], { subjects: now, topic: "t" })].sort()).toEqual([3, 4]);
  });
});

describe("checkAnchors", () => {
  it("passes a slice whose paths and symbols are on the base", () => {
    const r = checkAnchors({
      planText: plan(
        "Change `scripts/loops/land.sh` `land_branch` and `slice-fields.mjs` (`sliceFields`, `FIELDS`), in `scripts/loops/`; `prompts/slice.sh`; `.loops/.sessions/x.json`; `root.tsx`'s `HydrateFallback` returns `null`.",
      ),
      base,
    });
    expect(r).toEqual({
      checked: [1],
      misses: [],
      warnings: [],
      ignored: [{ slice: 1, path: ".loops/.sessions/x.json" }],
    });
  });

  it("names a missing path and a missing symbol", () => {
    const r = checkAnchors({
      planText: plan("Edit `scripts/loops/gone.mjs` `x` and `scripts/loops/land.sh` `land_tip`."),
      base,
    });
    expect(r.misses).toEqual([
      { slice: 1, kind: "path", path: "scripts/loops/gone.mjs" },
      { slice: 1, kind: "symbol", path: "scripts/loops/land.sh", symbol: "land_tip" },
    ]);
  });

  it("skips merged slices and warns on a line-number anchor", () => {
    const planText = `${plan("`scripts/loops/gone.mjs`")}\n### Slice 2: other\n\nSee \`land.sh ~158\`, 3 files.\n\n## Status\n\n| Slice | State | Merge |\n| - | - | - |\n| 1 | merged | abcdef1 |\n`;
    const r = checkAnchors({ planText, base });
    expect(r.checked).toEqual([2]);
    expect(r.misses).toEqual([]);
    expect(r.warnings).toEqual([
      { slice: 2, text: 'line-number anchor "land.sh ~158": name the file and function instead' },
    ]);
  });

  it("counts a path, and a symbol in it, an earlier unmerged slice creates, but not a later one's", () => {
    const planText = [
      plan("Adds `scripts/loops/x.mjs`.", 2),
      "### Slice 4: reads it\n\nCall `x.mjs` `runX` and `scripts/loops/x.mjs`.\n",
      "### Slice 5: too early\n\nRead `scripts/loops/y.mjs`.\n",
      "### Slice 6: makes it\n\nA new `scripts/loops/y.mjs`.\n",
    ].join("\n");
    const r = checkAnchors({ planText, base });
    expect(r.checked).toEqual([2, 4, 5, 6]);
    expect(r.misses).toEqual([{ slice: 5, kind: "path", path: "scripts/loops/y.mjs" }]);
    const alone = checkAnchors({ planText: plan("Call `x.mjs` `runX` and `scripts/loops/x.mjs`.", 4), base });
    expect(alone.misses).toEqual([
      { slice: 4, kind: "path", path: "x.mjs" },
      { slice: 4, kind: "path", path: "scripts/loops/x.mjs" },
    ]);
  });

  it("passes a symbol missing from an existing file when an earlier unmerged slice backticks its name", () => {
    const planText = [
      plan("`scripts/loops/land.sh` gains a new `land_tip`.", 1),
      "### Slice 2: uses it\n\nCall `scripts/loops/land.sh` `land_tip` and `land_gone`.\n",
      "### Slice 3: earlier in name only\n\nCall `scripts/loops/land.sh` `land_late`.\n",
      "### Slice 4: names it late\n\nThen `land_late`.\n",
    ].join("\n");
    expect(checkAnchors({ planText, base }).misses).toEqual([
      { slice: 2, kind: "symbol", path: "scripts/loops/land.sh", symbol: "land_gone" },
      { slice: 3, kind: "symbol", path: "scripts/loops/land.sh", symbol: "land_late" },
    ]);
  });

  it("passes a slice's own Check file the base lacks, but not another slice's (RISA-1387)", () => {
    const fields = (/** @type {string} */ check) =>
      `Stack: no · Reads: x.md · Tests: unit · Blocked by: none · Check: ${check}\n\n`;
    const body = "Test it in `loops/t.test.mjs`; edit `scripts/loops/land.sh`.";
    let r = checkAnchors({ planText: plan(`${fields("scripts/loops/t.test.mjs")}${body}`), base });
    expect(r.misses).toEqual([]);
    r = checkAnchors({ planText: plan(`${fields("scripts/loops/other.test.mjs")}${body}`), base });
    expect(r.misses).toEqual([{ slice: 1, kind: "path", path: "loops/t.test.mjs" }]);
  });

  it("passes a file the slice's own code writes, at every mention, but not a plain mention (RISA-1428)", () => {
    const writes = [
      "- It writes `landed.json` (`{ id, sha, at }`, atomically) under `<main>/.loops/.services/` and spawns `wait`.",
      "- It exits 0 when `landed.json`'s `id` differs from its own.",
    ].join("\n");
    expect(checkAnchors({ planText: plan(writes), base }).misses).toEqual([]);
    const under = "Keep `state.json` (`{ id }`) under `<main>/.loops/.services/`; read `state.json` again.";
    expect(checkAnchors({ planText: plan(under), base }).misses).toEqual([]);
    const plain = "Read `landed.json`'s `id` before each restart.";
    expect(checkAnchors({ planText: plan(plain), base }).misses).toEqual([
      { slice: 1, kind: "path", path: "landed.json" },
    ]);
    const repoDir = "Keep `state.json` under `scripts/loops/`.";
    expect(checkAnchors({ planText: plan(repoDir), base }).misses).toEqual([
      { slice: 1, kind: "path", path: "state.json" },
    ]);
  });

  it("drops every name a slice is told to create from the symbol and loose checks (RISA-1597)", () => {
    const b = {
      ...fakeBase({
        "src/careRecipient.ts": "export const careRecipient = {};\n",
        "src/es/profile.ts": "export const profile = {};\n",
        "src/catalog.ts": "export const groups = [];\n",
      }),
      grep: () => false,
    };
    const body = [
      "Build (RISA-9): new columns `routineMeals`, `routineSleep`, `routineActivities` and `dislikes` on `careRecipient.ts`.",
      "- `src/careRecipient.ts`: add `routineMeals`, `routineSleep`, `routineActivities`, `dislikes`.",
      "- `src/careRecipient.ts` gains new columns `routineMeals`, `routineSleep`, `routineActivities`, `likesAndDislikes` and `dislikes`.",
      "- A new catalog group `routine` in `src/es/profile.ts`; `src/es/profile.ts` `routine` holds the labels.",
      "- `src/catalog.ts` adds `routineLines()` and `ROUTINE_FIELDS`, and the view calls `routineLines()`.",
      "- `src/catalog.ts` `ROUTINE_FIELDS` lists them; `careRecipient.ts`'s `dislikes` is shown last.",
    ].join("\n");
    const r = checkAnchors({ planText: plan(body), base: b });
    expect(r.misses).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it("still misses a symbol a slice only reads from an existing file (RISA-1597)", () => {
    const b = {
      ...fakeBase({ "src/careRecipient.ts": "export const careRecipient = {};\n" }),
      grep: () => false,
    };
    const body = [
      "Read `src/careRecipient.ts` `routineMeals` and show it; add a check to `src/careRecipient.ts` `dislikes`.",
      "Then call `goneHelper()` from the view.",
    ].join("\n");
    const r = checkAnchors({ planText: plan(body), base: b });
    expect(r.misses).toEqual([
      { slice: 1, kind: "symbol", path: "src/careRecipient.ts", symbol: "routineMeals" },
      { slice: 1, kind: "symbol", path: "src/careRecipient.ts", symbol: "dislikes" },
    ]);
    expect(r.warnings).toEqual([
      { slice: 1, text: "`goneHelper()` is found nowhere in the tree: removed or renamed?" },
    ]);
  });

  it("resolves a module-relative path against the nearest repo path before it, never the repo root (RISA-2161)", () => {
    const files = {
      "loops/backlog/x.mjs": "export const x = 1;\n",
      "loops/db-cli.mjs": "export function dbCli() {}\n",
      "backlog/backlog.mjs": "export const b = 1;\n",
    };
    const body = "Move `loops/backlog/x.mjs` to call `../db-cli.mjs`; then `../../backlog/backlog.mjs`.";
    expect(checkAnchors({ planText: plan(body), base: fakeBase(files) })).toEqual({
      checked: [1],
      misses: [],
      warnings: [],
      ignored: [],
    });
    const { "loops/db-cli.mjs": _, ...without } = files;
    expect(checkAnchors({ planText: plan(body), base: fakeBase(without) }).misses).toEqual([
      { slice: 1, kind: "path", path: "loops/db-cli.mjs" },
    ]);
    const dir = "Under `loops/backlog/`, read `../../backlog/backlog.mjs`.";
    expect(checkAnchors({ planText: plan(dir), base: fakeBase(files) }).misses).toEqual([]);
    const lone = checkAnchors({ planText: plan("Call `../db-cli.mjs` first."), base: fakeBase(files) });
    expect(lone.misses).toEqual([]);
    expect(lone.warnings.map((w) => w.text)).toEqual([
      "relative path `../db-cli.mjs` has no repo path before it to resolve against",
    ]);
  });

  it("reads a tsconfig key beside a module path as no symbol of the module, but still misses a real one (RISA-2161)", () => {
    const files = {
      "loops/db-dump.mjs": "export function dumpDb() {}\n",
      "tsconfig.json": '{ "checkJsSkip": ["loops/db-dump.mjs"] }\n',
    };
    for (const body of [
      "Take `loops/db-dump.mjs` off `checkJsSkip` once it type-checks.",
      "Remove `loops/db-dump.mjs` from `checkJsSkip`.",
      "Fix `loops/db-dump.mjs` (`checkJsSkip`) so it type-checks.",
    ])
      expect(checkAnchors({ planText: plan(body), base: fakeBase(files) }).misses).toEqual([]);
    const noConfig = { ...files, "tsconfig.json": "{}\n" };
    const named = "Fix `loops/db-dump.mjs` (`checkJsSkip`); its entry in `tsconfig.json` goes.";
    expect(checkAnchors({ planText: plan(named), base: fakeBase(files) }).misses).toEqual([]);
    const gone = "Edit `loops/db-dump.mjs` `dumpGone`; its entry in `tsconfig.json` goes.";
    expect(checkAnchors({ planText: plan(gone), base: fakeBase(noConfig) }).misses).toEqual([
      { slice: 1, kind: "symbol", path: "loops/db-dump.mjs", symbol: "dumpGone" },
    ]);
    expect(
      checkAnchors({ planText: plan("Edit `loops/db-dump.mjs` `dumpGone`."), base: fakeBase(files) }).misses,
    ).toEqual([{ slice: 1, kind: "symbol", path: "loops/db-dump.mjs", symbol: "dumpGone" }]);
    const valued = { ...files, "tsconfig.json": '{ "checkJsSkip": ["loops/dumpGone.mjs"] }\n' };
    expect(
      checkAnchors({ planText: plan("Edit `loops/db-dump.mjs` `dumpGone`."), base: fakeBase(valued) }).misses,
    ).toEqual([{ slice: 1, kind: "symbol", path: "loops/db-dump.mjs", symbol: "dumpGone" }]);
  });

  it("passes a key the slice adds beside a path and a prose word after one, but misses a real absent symbol (RISA-3075)", () => {
    const files = {
      "tsconfig.json": '{ "checkJsSkip": [] }\n',
      "loops/check-plan.mjs": "export function planBudget() {}\n",
    };
    for (const body of [
      "Add to `tsconfig.json` a `strictContexts` list; `tsconfig.json` `strictContexts` names them.",
      "`tsconfig.json` `strictContexts` (new) lists the strict contexts.",
      "`tsconfig.json` `strictContexts`, new; the check reads it.",
      "`loops/check-plan.mjs` skips anything under `node_modules` when it walks.",
    ])
      expect(checkAnchors({ planText: plan(body), base: fakeBase(files) }).misses).toEqual([]);
    expect(
      checkAnchors({ planText: plan("Read `tsconfig.json` `strictContexts`."), base: fakeBase(files) })
        .misses,
    ).toEqual([{ slice: 1, kind: "symbol", path: "tsconfig.json", symbol: "strictContexts" }]);
  });

  it("keeps the where-word guard after 'add to' and reads only a bare '(new)' after a symbol (RISA-3077, RISA-3090)", () => {
    const files = { "loops/x.mjs": "export function other() {}\n" };
    const misses = (body) => checkAnchors({ planText: plan(body), base: fakeBase(files) }).misses;
    expect(misses("Add to `loops/x.mjs` a branch in `realFn`.")).toEqual([
      { slice: 1, kind: "symbol", path: "loops/x.mjs", symbol: "realFn" },
    ]);
    expect(misses("`loops/x.mjs` `fn` (new test case) covers it.")).toEqual([
      { slice: 1, kind: "symbol", path: "loops/x.mjs", symbol: "fn" },
    ]);
    expect(misses("Add to `loops/x.mjs` `newFn`.")).toEqual([]);
    expect(misses("Add to `loops/x.mjs` a call to `listMessages`.")).toEqual([]);
    expect(misses("Add to `loops/x.mjs` a branch inside the `realFn`.")).toEqual([
      { slice: 1, kind: "symbol", path: "loops/x.mjs", symbol: "realFn" },
    ]);
    expect(misses("`loops/x.mjs` `fn` (new) covers it.")).toEqual([]);
  });

  it("skips a slice with no table row that a merge subject for its topic names", () => {
    const planText = `${plan("`scripts/loops/gone.mjs`", 3)}\n### Slice 4: other\n\n\`scripts/loops/gone.mjs\`\n`;
    const subjects = "feat(t): thing (slice 3, RISA-9)\nfeat(u): theirs (slice 4)\n";
    const r = checkAnchors({ planText, subjects, topic: "t", base });
    expect(r.checked).toEqual([4]);
    expect(r.misses).toEqual([{ slice: 4, kind: "path", path: "scripts/loops/gone.mjs" }]);
  });
});

describe("the output lines", () => {
  it("names each warning's text once, its slices together", () => {
    expect(
      warningLines([
        { slice: 2, text: "no Check field" },
        { slice: 3, text: "too big" },
        { slice: 3, text: "no Check field" },
        { slice: 3, text: "no Check field" },
      ]),
    ).toEqual(["warning: slices 2, 3: no Check field", "warning: slice 3: too big"]);
  });

  it("puts a slice's missing paths on one line and a file's missing symbols on one", () => {
    expect(
      missLines(
        [
          { slice: 1, kind: "path", path: "a.mjs" },
          { slice: 1, kind: "symbol", path: "b.mjs", symbol: "f" },
          { slice: 1, kind: "path", path: "c.mjs" },
          { slice: 2, kind: "symbol", path: "b.mjs", symbol: "g" },
        ],
        "main",
      ),
    ).toEqual([
      "slice 1: not on main: `a.mjs`, `c.mjs`",
      "slice 1: not in `b.mjs` on main: `f`",
      "slice 2: not in `b.mjs` on main: `g`",
    ]);
  });

  it("counts the slices in the summary", () => {
    const budget = { warnings: [], wavesFrom: "w" };
    expect(summaryLine({ ref: "main", checked: [], misses: 0, budget })).toBe(
      "anchors ok on main (no unmerged slices)",
    );
    expect(
      summaryLine({ ref: "main", checked: [1, 2], misses: 1, budget: { warnings: [1], wavesFrom: "w" } }),
    ).toBe("1 anchor(s) missing on main (2 unmerged slices; budget w): fix the plan before the first slice");
  });
});

describe("the command line", () => {
  /** @type {string} */
  let repo;
  const git = (/** @type {string[]} */ ...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
  beforeAll(() => {
    repo = tempDir("anchors-");
    git("init", "-q", "-b", "dev");
    mkdirSync(join(repo, "scripts"));
    writeFileSync(join(repo, "scripts/a.mjs"), "export function here() {}\n");
    // The slices' Check file: an untracked one is a budget warning (RISA-3641).
    for (const f of ["a", "a1", "a2"]) writeFileSync(join(repo, `scripts/${f}.test.mjs`), "");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
    mkdirSync(join(repo, "plans"));
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  const withCheck = (/** @type {string} */ body, n = 1) =>
    `### Slice ${n}: thing\n\nStack: no · Reads: x.md · Tests: unit · Blocked by: none · Check: scripts/a.test.mjs\n\n${body}\n`;

  it("prints the single summary line when every anchor resolves, nothing per anchor found", () => {
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      `# Plan\n\n## Wave 1\n\n${withCheck("Edit `scripts/a.mjs` `here`, `scripts/a.mjs` and `scripts/`.")}`,
    );
    const r = spawnSync("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("anchors ok on dev (1 unmerged slice)\n");
  });

  it("prints a miss and the summary, exiting 0 whether or not an anchor is missing", () => {
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      `# Plan\n\n## Wave 1\n\n${withCheck("`scripts/a.mjs` `gone` and `scripts/b.mjs`, `scripts/c.mjs`")}`,
    );
    const r = spawnSync("node", [CLI, "t", "--repo", repo, "--base", "dev"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe(
      "slice 1: not on dev: `scripts/b.mjs`, `scripts/c.mjs`\n" +
        "slice 1: not in `scripts/a.mjs` on dev: `gone`\n" +
        "3 anchor(s) missing on dev (1 unmerged slice): fix the plan before the first slice\n",
    );
  });

  it("prints a budget warning once, naming each slice it holds for, and where the waves came from in the summary", () => {
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      `${plan("`scripts/a.mjs`")}\n### Slice 2: more\n\n\`scripts/a.mjs\`\n`,
    );
    const r = spawnSync("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("warning: slices 1, 2: no Check field (its one test file)\n");
    expect(r.stdout).toMatch(/^anchors ok on dev \(2 unmerged slices; budget .+\)\n$/);
  });

  it("doesn't flag a slice's budget for a glob as its fifth name (RISA-1770)", () => {
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      `# Plan\n\n## Wave 1\n\n${withCheck("**Build:** edit `scripts/a.mjs` and new `scripts/b.mjs`, `scripts/c.mjs`, `scripts/d.mjs` for `*.scratch.test.mjs`.")}`,
    );
    const r = runGroup("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).not.toMatch(/Build changes/);
  });

  it("prints an unmerged slice's unknown Model after the anchor lines and exits 1", () => {
    const withModel = (/** @type {string} */ m) =>
      plan(
        `Stack: no · Reads: x.md · Tests: unit · Check: scripts/a.test.mjs · Model: ${m}\n\n\`scripts/a.mjs\` \`here\``,
      );
    writeFileSync(join(repo, "plans/t-plan.md"), withModel("haiku"));
    let r = spawnSync("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("anchors ok on dev (1 unmerged slice)\n");
    expect(r.stderr).toMatch(/^error: slice 1: .*opus.*sonnet.*"haiku"$/m);
    writeFileSync(join(repo, "plans/t-plan.md"), withModel("sonnet"));
    r = spawnSync("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("anchors ok on dev (1 unmerged slice)\n");
    expect(r.stderr).not.toMatch(/error/);
  });

  it("warns about a backticked identifier found nowhere in the tree, exiting 0 (RISA-1447)", () => {
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      `# Plan\n\n## Wave 1\n\n${withCheck("Call `goneHelper()` and then `here()` from the loop.")}`,
    );
    const r = spawnSync("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe(
      "warning: slice 1: `goneHelper()` is found nowhere in the tree: removed or renamed?\n",
    );
    expect(r.stdout).toBe("anchors ok on dev (1 unmerged slice)\n");
  });

  it("warns about no added, plain or earlier-named identifier, nor one in its own Check field (RISA-1447)", () => {
    const body = (/** @type {string} */ text, n = 1, check = `scripts/a${n}.test.mjs`) =>
      `### Slice ${n}: thing\n\nStack: no · Reads: x.md · Tests: unit · Blocked by: none · Check: ${check}\n\n${text}\n`;
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      [
        "# Plan\n\n## Wave 1\n",
        body("Add `newThing` and a new `other_thing`; keep `gone` and `plain`; call `laterGone`."),
        body("Then `laterGone()` and `newThing.run`.", 2),
        body("Run `gone_case` once.", 3, "scripts/a3.test.mjs -t gone_case"),
      ].join("\n"),
    );
    const r = spawnSync("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe(
      "warning: slice 1: `laterGone` is found nowhere in the tree: removed or renamed?\n",
    );
  });

  it("greps a word through the base's tree, outside the excluded directories (RISA-1447)", () => {
    const b = gitBase(repo, "dev", { exclude: ["scripts"] });
    expect(b.grep("here")).toBe(false);
    expect(b.grep("goneHelper")).toBe(false);
    const all = gitBase(repo, "dev");
    expect(all.grep("here")).toBe(true);
    expect(all.grep("her")).toBe(false);
    expect(all.grep("goneHelper")).toBe(false);
  });

  it("skips a slice the base's history names merged for this topic", () => {
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      `${plan("`scripts/gone.mjs`")}\n### Slice 2: next\n\n\`scripts/a.mjs\`\n`,
    );
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "feat(t): a thing (slice 1, RISA-9)",
    );
    const r = spawnSync("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^anchors ok on dev \(1 unmerged slice[;)]/);
  });

  it("prints a gitignored path, linked in by a symlink, as not checked, and a tracked missing path still as a miss (RISA-2730)", () => {
    const own = testTempDir("anchors-ignored-");
    const g = (/** @type {string[]} */ ...a) => runGroup("git", ["-C", own, ...a], { encoding: "utf8" });
    g("init", "-q", "-b", "main");
    mkdirSync(join(own, "scripts"));
    writeFileSync(join(own, "scripts/a.mjs"), "export function here() {}\n");
    writeFileSync(join(own, "scripts/a.test.mjs"), "");
    writeFileSync(join(own, ".gitignore"), "/.risa-types\n");
    g("add", ".");
    g("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
    // The types pin links the generated folder in; check-ignore fails on a path past a symlink.
    const types = testTempDir("anchors-types-");
    writeFileSync(join(types, "hub-read.mjs"), "");
    symlinkSync(types, join(own, ".risa-types"));
    mkdirSync(join(own, "plans"));
    writeFileSync(
      join(own, "plans/t-plan.md"),
      `# Plan\n\n## Wave 1\n\n${withCheck("Read `.risa-types/hub-read.mjs`; edit `scripts/a.mjs` and `scripts/gone.mjs`.")}`,
    );
    const r = runGroup("node", [CLI, "t", "--repo", own, "--base", "main"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(
      "slice 1: ignored, not checked: `.risa-types/hub-read.mjs`\n" +
        "slice 1: not on main: `scripts/gone.mjs`\n" +
        "1 anchor(s) missing on main (1 unmerged slice): fix the plan before the first slice\n",
    );
  });

  it("refuses a missing plan or ref with exit 2", () => {
    expect(spawnSync("node", [CLI, "nope", "--repo", repo]).status).toBe(2);
    writeFileSync(join(repo, "plans/t-plan.md"), plan("x"));
    expect(spawnSync("node", [CLI, "t", "--repo", repo, "--base", "no-such"]).status).toBe(2);
    expect(spawnSync("node", [CLI]).status).toBe(2);
  });
});
