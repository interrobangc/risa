// Which of a branch's changed files a test reaches by import (test-reach.mjs), in a real git repo of a
// small workspace; and what `ci file` writes on a flake whose test reaches one (RISA-4133).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeTemp, runGroup, tempDir } from "../loops/test-support/test-temp.mjs";
import { fileFlakes } from "./ci-file.mjs";
import { EXIT } from "./ci-io.mjs";
import { testReach } from "./test-reach.mjs";

const TEST = "packages/till/src/signIn.int.test.ts";
const SERVICE = "packages/stock/src/services/copy.ts";
/** A till whose test reaches the stock's service through the stock's own door, over a multi-line import. */
const FILES = {
  "package.json": { name: "bakery" },
  "packages/till/package.json": { name: "@bakery/till", exports: { ".": "./src/index.ts" } },
  "packages/till/src/index.ts": `export * from "./signIn.js";\n`,
  "packages/till/src/signIn.ts": `import {\n  copy,\n} from "@bakery/stock";\nexport const signIn = copy;\n`,
  [TEST]: `import { signIn } from "./signIn";\nimport { it } from "vitest";\n`,
  "packages/till/src/alone.test.ts": `import { it } from "vitest";\n`,
  "packages/stock/package.json": {
    name: "@bakery/stock",
    exports: {
      ".": { import: "./src/index.ts" },
      "./labels/*": "./src/labels/*.ts",
      "./built": "./dist/built.js",
    },
  },
  "packages/stock/src/index.ts": `export * from "./services";\n`,
  "packages/stock/src/services/index.ts": `export { copy } from './copy';\n`,
  [SERVICE]: `import "@bakery/till";\nimport "@bakery/stock/labels/bread";\nimport "@bakery/stock/built";\nexport const copy = 1;\n`,
  "packages/stock/src/labels/bread.ts": "export const bread = 1;\n",
  "packages/stock/src/built.ts": "export const built = 1;\n",
  "packages/stock/src/unused.ts": "export const unused = 1;\n",
};

let root = "";
let sha = "";
const git = (/** @type {string[]} */ args) => {
  const r = runGroup("git", ["-C", root, ...args], { encoding: "utf8" });
  return { ok: r.status === 0, out: String(r.stdout).trim(), err: String(r.stderr).trim() };
};
beforeAll(() => {
  root = tempDir("test-reach-");
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), typeof text === "string" ? text : JSON.stringify(text));
  }
  git(["init", "-q"]);
  git(["add", "-A"]);
  git(["-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "a bakery"]);
  sha = git(["rev-parse", "HEAD"]).out;
});
afterAll(() => removeTemp(root));

describe("the changed files a test reaches", () => {
  it("follows relative imports and the repo's own packages, nearest first, round a cycle", () => {
    const labels = "packages/stock/src/labels/bread.ts";
    const built = "packages/stock/src/built.ts";
    const changed = [built, labels, SERVICE, "packages/till/src/signIn.ts", "packages/stock/src/unused.ts"];
    const found = testReach({ git }, sha, changed).reached(TEST);
    expect(found?.slice(0, 2)).toEqual(["packages/till/src/signIn.ts", SERVICE]);
    expect(found?.slice(2).sort()).toEqual([built, labels]);
  });

  it("is none for a test that imports nothing of the repo's", () => {
    expect(testReach({ git }, sha, [SERVICE]).reached("packages/till/src/alone.test.ts")).toEqual([]);
  });

  it("is null, never none, where git can't be read, with git's own words", () => {
    const reach = testReach({ git }, "0".repeat(40), [SERVICE]);
    expect(reach.reached(TEST)).toBeNull();
    expect(reach.err()).not.toBe("");
  });
});

describe("a flake whose test reaches what the branch changed", () => {
  /** `ci file` for a flake of FILE on a branch that changed CHANGED: its lines, and the filed notes. */
  const filed = (/** @type {string} */ file, /** @type {string} */ changed, read = git) => {
    const flaky = [{ job: "int", file, name: "signs in" }];
    const verdict = { version: 1, commit: sha, tier: "int", kind: "flake", flaky };
    /** @type {string[]} */ const lines = [];
    /** @type {any[]} */ const findings = [];
    const io = /** @type {any} */ ({
      git: (/** @type {string[]} */ args) => (args[0] === "diff" ? { ok: true, out: changed } : read(args)),
      gh: (/** @type {string[]} */ args) => {
        if (args[1] === "view") return { ok: false, out: "" };
        writeFileSync(join(args[args.indexOf("--dir") + 1] ?? "", "verdict.json"), JSON.stringify(verdict));
        return { ok: true, out: "" };
      },
      log: (/** @type {string} */ line) => lines.push(line),
      fileFindings: (/** @type {any[]} */ f) => (
        findings.push(...f),
        { filed: [], removed: [], pushed: true }
      ),
    });
    const code = fileFlakes({ branch: "prd/copies", sha, base: sha, runId: "9", noPush: true }, io);
    return { code, lines, notes: findings.map((f) => f.note) };
  };

  it("is still filed, its note and the landing's line naming the changed file", () => {
    const { code, lines, notes } = filed(TEST, SERVICE);
    expect(code).toBe(EXIT.green);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(SERVICE);
    expect(lines.some((l) => l.includes(TEST) && l.includes(SERVICE))).toBe(true);
  });

  it("names nothing where the test reaches none", () => {
    const { lines, notes } = filed("packages/till/src/alone.test.ts", SERVICE);
    expect(notes[0]).not.toContain(SERVICE);
    expect(lines.some((l) => l.includes(SERVICE))).toBe(false);
  });

  it("is filed all the same when the imports can't be read, and says so", () => {
    const { code, lines, notes } = filed(TEST, SERVICE, () => ({ ok: false, out: "", err: "bad object" }));
    expect(code).toBe(EXIT.green);
    expect(notes).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith("warning:") && l.includes("bad object"))).toHaveLength(1);
  });
});
