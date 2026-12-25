// pnpm prd anchors (anchors.ts): reading a plan and checking its file and symbol anchors, and
// the output lines; the command line is anchors-cli.test.mjs.
import { describe, expect, it } from "vitest";
import {
  anchorsOf,
  asPath,
  checkAnchors,
  codeSpans,
  foreignLines,
  mergedSlices,
  missLines,
  summaryLine,
  warningLines,
} from "./anchors.ts";
import { plan } from "./anchors-fixture.ts";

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
  "scripts/loops/commands/slice.sh": "fields_cli=x\n",
  "src/app/root.tsx": "export function HydrateFallback() { return null; }\n",
});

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
        "Change `scripts/loops/land.sh` `land_branch` and `slice-fields.mjs` (`sliceFields`, `FIELDS`), in `scripts/loops/`; `commands/slice.sh`; `.loops/.sessions/x.json`; `root.tsx`'s `HydrateFallback` returns `null`.",
      ),
      base,
    });
    expect(r).toEqual({
      checked: [1],
      misses: [],
      warnings: [],
      ignored: [{ slice: 1, path: ".loops/.sessions/x.json" }],
      otherRepo: [],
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

  it("warns of a Check file that is neither there nor said to be new (RISA-4501)", () => {
    const plan = (/** @type {string} */ check, body = "Fix it.") =>
      `# T\n\n## Slice 1: s\n\nStack: no · Reads: x.md · Tests: unit · Check: ${check}\n\n**Build:** ${body}\n`;
    const base = { files: ["src/here.test.mjs"], read: () => "", ignored: () => false };
    const texts = (/** @type {string} */ check, body = undefined) =>
      checkAnchors({ planText: plan(check, body), historyText: "", subjects: "", topic: "t", base })
        .warnings.map((w) => w.text)
        .filter((t) => t.includes("Check field names"));
    expect(texts("src/gone.test.mjs")).toEqual([expect.stringContaining("`src/gone.test.mjs`")]);
    expect(texts("src/gone.test.mjs (new)")).toEqual([]);
    expect(texts("src/gone.test.mjs", "Add a new `src/gone.test.mjs`.")).toEqual([]);
    expect(texts("src/here.test.mjs")).toEqual([]);
    expect(texts("pnpm docs:budget")).toEqual([]);
  });

  it("warns of a point asking for a whole-suite command, not of prose or one test file (RISA-3802)", () => {
    const base = { files: [], read: () => "", ignored: () => false };
    const said = (/** @type {string} */ line) =>
      checkAnchors({ planText: `# T\n\n## Slice 1: s\n\n${line}\n`, whole: ["pnpm test:tooling"], base })
        .warnings.map((w) => w.text)
        .filter((t) => t.includes("the whole suite"));
    for (const point of ["- [ ]", "1.", "+"])
      expect(said(`${point} \`pnpm test:tooling\` passes`)).toHaveLength(1);
    expect(said("- [ ] `pnpm test:tooling loops/x.test.mjs` passes")).toEqual([]);
    expect(said("It changes what `pnpm test:tooling` runs.")).toEqual([]);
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

  it("passes a path a slice moves, splits or extracts into, but still checks the source (RISA-2330)", () => {
    const moves = fakeBase({ "loops/a.mjs": "" });
    for (const body of [
      "Move `loops/a.mjs` to `loops/sessions/a.mjs`; `loops/sessions/a.mjs` exports it.",
      "Split `loops/a.mjs` into `loops/a1.mjs` and `loops/a2.mjs`.",
      "`loops/b.mjs` (moved from `loops/a.mjs`).",
      "`loops/b.mjs`, extracted from `loops/a.mjs`.",
    ])
      expect(checkAnchors({ planText: plan(body), base: moves }).misses).toEqual([]);
    const gone = "Move `loops/z.mjs` to `loops/sessions/z.mjs`.";
    expect(checkAnchors({ planText: plan(gone), base: moves }).misses).toEqual([
      { slice: 1, kind: "path", path: "loops/z.mjs" },
    ]);
    const read = "Read `loops/x.mjs` to check it; read it to `loops/y.mjs` too.";
    expect(checkAnchors({ planText: plan(read), base: moves }).misses).toEqual([
      { slice: 1, kind: "path", path: "loops/x.mjs" },
      { slice: 1, kind: "path", path: "loops/y.mjs" },
    ]);
  });

  it("takes a dependency's installed file as ignored even when the repo doesn't ignore it (RISA-2330)", () => {
    const r = checkAnchors({ planText: plan("Read `node_modules/@react-router/dev/dist/x.js`."), base });
    expect(r.misses).toEqual([]);
    expect(r.ignored).toEqual([{ slice: 1, path: "node_modules/@react-router/dev/dist/x.js" }]);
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

  it("counts a loose name that is a file's stem as found, never a directory's (RISA-1750)", () => {
    const b = {
      ...fakeBase({
        "packages/data/src/services/todoLeaver.int.test.ts": "describe('leaver', () => {});\n",
        "packages/data/src/oldHelpers/index.ts": "export {};\n",
      }),
      grep: () => false,
    };
    const body = "Fix `todoLeaver` in the services; drop `oldHelpers` and `goneHelper()`.";
    expect(checkAnchors({ planText: plan(body), base: b }).warnings).toEqual([
      { slice: 1, text: "`oldHelpers` is found nowhere in the tree: removed or renamed?" },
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
      otherRepo: [],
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

  it("tries a relative path against every earlier repo path's folder, newest first, when the nearest misses (RISA-2641)", () => {
    const files = {
      "loops/landing/land.ts": "export function land() {}\n",
      "loops/landing/merge.ts": "export function mergeAll() {}\n",
      "loops/store/hub-kinds.ts": "export const hubKinds = [];\n",
    };
    // `./merge.ts` means the landing folder: the nearest base gives a missing `loops/store/merge.ts`
    const body =
      "Read `loops/landing/land.ts`, then `loops/store/hub-kinds.ts`, then `./merge.ts` `mergeAll`.";
    expect(checkAnchors({ planText: plan(body), base: fakeBase(files) }).misses).toEqual([]);
    // the symbol is checked in the file the alt names, not the nearest resolution
    const gone = { ...files, "loops/landing/merge.ts": "export {};\n" };
    expect(checkAnchors({ planText: plan(body), base: fakeBase(gone) }).misses).toEqual([
      { slice: 1, kind: "symbol", path: "loops/landing/merge.ts", symbol: "mergeAll" },
    ]);
    // a real typo still misses, naming the nearest resolution
    const { "loops/landing/merge.ts": _, ...without } = files;
    expect(checkAnchors({ planText: plan(body), base: fakeBase(without) }).misses).toEqual([
      { slice: 1, kind: "path", path: "loops/store/merge.ts" },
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

  it("counts a path a later slice creates when the slice is blocked by it, transitively (RISA-1923)", () => {
    const head = (n, blocked) =>
      `### Slice ${n}: s${n}\n\nStack: no · Reads: x.md · Tests: unit · Blocked by: ${blocked} · Check: none\n\n`;
    const uses = "Call `loops/new-thing.mjs`.\n";
    const makes = "Add a new `loops/new-thing.mjs`.\n";
    const misses = (/** @type {string[]} */ parts) =>
      checkAnchors({ planText: `# Plan\n\n## Wave 1\n\n${parts.join("\n")}`, base }).misses;
    expect(misses([head(1, "2") + uses, head(2, "none") + makes])).toEqual([]);
    expect(misses([head(1, "none") + uses, head(2, "none") + makes])).toEqual([
      { slice: 1, kind: "path", path: "loops/new-thing.mjs" },
    ]);
    expect(misses([head(1, "3") + uses, head(2, "none") + makes, head(3, "2") + "Then.\n"])).toEqual([]);
    const cycle = [head(1, "3") + uses, head(2, "1") + "Then.\n", head(3, "2") + "Then.\n"];
    expect(misses(cycle)).toEqual([{ slice: 1, kind: "path", path: "loops/new-thing.mjs" }]);
  });

  it("does not check a path on a line naming another repo, that line only (RISA-1982)", () => {
    const body = "Reads the clone's `.claude/settings.json`.\nThen edit `.claude/settings.json` here.";
    const r = checkAnchors({ planText: plan(body), base });
    expect(r.misses).toEqual([{ slice: 1, kind: "path", path: ".claude/settings.json" }]);
    expect(r.otherRepo).toEqual([{ slice: 1, path: ".claude/settings.json", why: "another repo" }]);
    const alone = checkAnchors({ planText: plan("Reads the clone's `.claude/settings.json`."), base });
    expect(alone.misses).toEqual([]);
    expect(foreignLines(alone.otherRepo)).toEqual([
      "slice 1: not checked (another repo): `.claude/settings.json`",
    ]);
  });

  it("does not check or warn on paths a line calls fictional, but checks them without the word (RISA-2054)", () => {
    const fictional = checkAnchors({
      planText: plan("A fictional plan naming `loops/a/b/c.ts` and `../loops.mjs`."),
      base,
    });
    expect(fictional.misses).toEqual([]);
    expect(fictional.warnings).toEqual([]);
    expect(fictional.otherRepo.map((o) => [o.path, o.why])).toEqual([
      ["loops/a/b/c.ts", "fictional"],
      ["../loops.mjs", "fictional"],
    ]);
    const real = checkAnchors({ planText: plan("A plan naming `loops/a/b/c.ts` and `../loops.mjs`."), base });
    expect(real.misses).toEqual([
      { slice: 1, kind: "path", path: "loops/a/b/c.ts" },
      { slice: 1, kind: "path", path: "loops/a/loops.mjs" },
    ]);
    expect(real.otherRepo).toEqual([]);
  });

  it("skips a slice with no table row that a merge subject for its topic names", () => {
    const planText = `${plan("`scripts/loops/gone.mjs`", 3)}\n### Slice 4: other\n\n\`scripts/loops/gone.mjs\`\n`;
    const subjects = "feat(t): thing (slice 3, RISA-9)\nfeat(u): theirs (slice 4)\n";
    const r = checkAnchors({ planText, subjects, topic: "t", base });
    expect(r.checked).toEqual([4]);
    expect(r.misses).toEqual([{ slice: 4, kind: "path", path: "scripts/loops/gone.mjs" }]);
  });
});

describe("an item with commits on the base (RISA-2186)", () => {
  const subject = "fix(x): the core of it (RISA-2186)";
  const build = (rest = "") => `**Build (RISA-2186):** fix the thing.${rest}`;
  const warned = (/** @type {string} */ planText, subjects = subject) =>
    checkAnchors({ planText, subjects, topic: "t", base }).warnings.map((w) => w.text);

  it("warns once naming the id and its subject, unless the body says what is there", () => {
    const texts = warned(plan(build()));
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("RISA-2186 already has a commit on the base");
    expect(texts[0]).toContain(subject);
    expect(warned(plan(build(" Commit abc1234 fixed the core.")))).toEqual([]);
    expect(warned(plan(build(" Its core is on main; the rest still fails.")))).toEqual([]);
  });

  it("cuts a long subject to 80 characters", () => {
    const long = `fix(x): ${"a".repeat(100)} (RISA-2186)`;
    const [text] = warned(plan(build()), long);
    const inside = text.slice(text.indexOf("(") + 1, text.indexOf("): run"));
    expect(inside).toHaveLength(80);
  });

  it("matches the whole id, skips a merged slice, and warns for each id under also", () => {
    expect(warned(plan(build()), "fix(x): other (RISA-21860)")).toEqual([]);
    const status = "## Status\n\n| Slice | State | Merge |\n| - | - | - |\n| 1 | merged | abc1234 |\n";
    expect(warned(plan(build()).replace("## Status\n", status))).toEqual([]);
    const both = plan("**Build (RISA-2186; also RISA-77):** fix both.");
    const texts = warned(both, `${subject}\nfix(y): other (RISA-77)\nfix(y): again (RISA-77)`);
    expect(texts).toHaveLength(2);
    expect(texts[0]).toMatch(/^RISA-2186 /);
    expect(texts[1]).toMatch(/^RISA-77 .*fix\(y\): other/);
  });

  it("warns nothing with no subjects or no Build header", () => {
    expect(warned(plan(build()), "")).toEqual([]);
    expect(warned(plan("Fix RISA-2186 somehow."))).toEqual([]);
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

describe("a plan of parts (RISA-4686)", () => {
  const parts = (state, ...bodies) =>
    `# Plan\n\n## Status\n\n| Part | Title | Wave | State | Merge |\n| - | - | - | - | - |\n${bodies
      .map((_, i) => `| ${i + 1} | Lamp | 1 | ${i ? "to do" : state} | |`)
      .join("\n")}\n\n${bodies.map((b, i) => `## Part ${i + 1}: Lamp\n\n${b}\n`).join("\n")}`;
  const missed = (planText) =>
    checkAnchors({ planText, base }).misses.map((m) => [m.slice, m.path, m.symbol]);

  it("finds a missing file and a missing symbol in a part", () => {
    expect(
      missed(
        parts("to do", "Change `scripts/loops/gone.sh`.", "Change `scripts/loops/land.sh` `no_such_fn`."),
      ),
    ).toEqual([
      [1, "scripts/loops/gone.sh", undefined],
      [2, "scripts/loops/land.sh", "no_such_fn"],
    ]);
  });

  it("a file an earlier part creates is no miss, also once that part is done and not landed", () => {
    const bodies = ["Add a new `scripts/loops/lamp.ts`.", "Change `scripts/loops/lamp.ts`."];
    expect(missed(parts("to do", ...bodies))).toEqual([]);
    expect(missed(parts("done", ...bodies))).toEqual([]);
    // Landed, the base would hold it: gone there, it is a miss.
    expect(missed(parts("landed", ...bodies))).toEqual([[2, "scripts/loops/lamp.ts", undefined]]);
  });
});
