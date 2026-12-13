import { ESLint, RuleTester } from "eslint";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { plugin } from "./lint-silent-catch.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: "latest", sourceType: "module" } });

/** A function whose one catch holds BODY, in a loop so continue and break parse. */
const caught = (body) => `function f() { let x; for (;;) { try { g(); } catch (e) { ${body} } } }`;
const silent = { messageId: "silent" };

/** A listed file: two silent catches allowed in loops/a.mjs. */
const listed = (count, extra = {}) => ({
  code: Array(count).fill("try { g(); } catch {}").join("\n") || "g();",
  filename: "loops/a.mjs",
  options: [{ "loops/a.mjs": 2 }],
  ...extra,
});

tester.run("silent-catch", plugin.rules["silent-catch"], {
  valid: [
    caught("log(e);"),
    caught("return fallback(e);"),
    caught("if (e.code) return null;"),
    caught("throw e;"),
    caught("x = e; return null;"),
    caught("return [e];"),
    caught("return new Set([1]);"),
    caught("// fallback: missing file is normal\n return null;"),
    caught("/* fallback: missing file is normal */"),
    listed(2),
    listed(1),
    listed(0),
  ],
  invalid: [
    ...[
      "",
      "return;",
      "return null;",
      "return undefined;",
      "return [];",
      "return {};",
      "return new Set();",
      "return new Map();",
      "return false;",
      "return -1;",
      "x = null;",
      "x = []; return;",
      "continue;",
      "break;",
      "// the file may be gone\n return null;",
      "// fallback:\n return null;",
      "// fallback:\n // next line\n return null;",
    ].map((body) => ({ code: caught(body), errors: [silent] })),
    // One new catch over a listed file's allowance is one error, not one per catch (RISA-3091).
    listed(3, { errors: [{ messageId: "over" }] }),
  ],
});

/** A temp folder holding FILES (path to text). */
const folder = (files) => {
  const dir = testTempDir("silent-catch-");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
};

describe("the silent-catch list on a branch (RISA-2941)", () => {
  const SILENT = "try { g(); } catch {}\n";
  const git = (repo, ...args) => {
    const run = runGroup("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(run.status, run.stderr).toBe(0);
  };
  const write = (repo, files) => {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(repo, path), text);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "change");
  };
  /** The files REPO's list fails, linted as Risa's config lints them. */
  const failing = async (repo) => {
    const listed = JSON.parse(readFileSync(join(repo, "silent-catches.json"), "utf8"));
    const eslint = new ESLint({
      cwd: repo,
      overrideConfigFile: true,
      overrideConfig: [{ plugins: { risa: plugin }, rules: { "risa/silent-catch": ["error", listed] } }],
    });
    const results = await eslint.lintFiles(["*.mjs"]);
    return results.filter((r) => r.errorCount).map((r) => r.filePath.slice(repo.length + 1));
  };

  it("passes after main gains or loses an unrelated catch, and fails a new catch on the branch", async () => {
    const repo = folder({});
    git(repo, "init", "-q", "-b", "main");
    write(repo, {
      "a.mjs": SILENT,
      "m.mjs": SILENT + SILENT,
      "z.mjs": "g();\n",
      "silent-catches.json": '{\n  "a.mjs": 1,\n  "m.mjs": 2\n}\n',
    });
    git(repo, "checkout", "-qb", "slice");
    write(repo, { "a.mjs": "g();\n" });
    git(repo, "checkout", "-q", "main");
    write(repo, {
      "m.mjs": SILENT,
      "z.mjs": SILENT,
      "silent-catches.json": '{\n  "a.mjs": 1,\n  "m.mjs": 2,\n  "z.mjs": 1\n}\n',
    });
    git(repo, "checkout", "-q", "slice");
    git(repo, "merge", "-q", "--no-edit", "main");
    // m.mjs, left under its entry by main with the base as low, passes; a.mjs's entry is the
    // slice's own to drop (RISA-3456).
    expect(await failing(repo)).toEqual(["a.mjs"]);
    write(repo, { "silent-catches.json": '{\n  "m.mjs": 2,\n  "z.mjs": 1\n}\n' });
    expect(await failing(repo)).toEqual([]);
    write(repo, { "z.mjs": SILENT + SILENT });
    expect(await failing(repo)).toEqual(["z.mjs"]);
  });

  it("fails a branch spending a listed file's slack, and passes one removing a catch (RISA-3056)", async () => {
    const repo = folder({});
    git(repo, "init", "-q", "-b", "main");
    write(repo, { "a.mjs": SILENT, "silent-catches.json": '{\n  "a.mjs": 2\n}\n' });
    git(repo, "checkout", "-qb", "slice");
    write(repo, { "a.mjs": SILENT + SILENT });
    expect(await failing(repo)).toEqual(["a.mjs"]);
    write(repo, { "a.mjs": "g();\n", "silent-catches.json": "{}\n" });
    expect(await failing(repo)).toEqual([]);
  });

  it("fails a branch removing a listed file's catches and leaving its entry, until it lowers or deletes it (RISA-3456)", async () => {
    const repo = folder({});
    git(repo, "init", "-q", "-b", "main");
    write(repo, { "a.mjs": SILENT + SILENT, "silent-catches.json": '{\n  "a.mjs": 2\n}\n' });
    git(repo, "checkout", "-qb", "slice");
    write(repo, { "a.mjs": SILENT });
    expect(await failing(repo)).toEqual(["a.mjs"]);
    write(repo, { "silent-catches.json": '{\n  "a.mjs": 1\n}\n' });
    expect(await failing(repo)).toEqual([]);
    write(repo, { "a.mjs": "g();\n" });
    expect(await failing(repo)).toEqual(["a.mjs"]);
    write(repo, { "silent-catches.json": "{}\n" });
    expect(await failing(repo)).toEqual([]);
  });

  /** A config naming `trunk` as the trunk. */
  const trunkConfig = () => {
    const config = JSON.parse(readFileSync(new URL("../fixture-project/risa.json", import.meta.url), "utf8"));
    config.branches.trunk = "trunk";
    return JSON.stringify(config);
  };

  it("holds a branch to the configured trunk's merge-base, with no main (RISA-3120)", async () => {
    const repo = folder({});
    git(repo, "init", "-q", "-b", "trunk");
    write(repo, {
      "risa.json": trunkConfig(),
      "a.mjs": SILENT,
      "silent-catches.json": '{\n  "a.mjs": 2\n}\n',
    });
    git(repo, "checkout", "-qb", "slice");
    write(repo, { "a.mjs": SILENT + SILENT });
    expect(await failing(repo)).toEqual(["a.mjs"]);
  });

  it("says once on stderr that it skips the ratchet, naming the configured trunk (RISA-3056)", async () => {
    const repo = folder({});
    git(repo, "init", "-q", "-b", "other");
    write(repo, {
      "risa.json": trunkConfig(),
      "a.mjs": SILENT,
      "b.mjs": SILENT,
      "silent-catches.json": '{\n  "a.mjs": 2,\n  "b.mjs": 2\n}\n',
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await failing(repo)).toEqual([]);
      const said = errors.mock.calls.map((c) => String(c[0])).filter((m) => m.includes("ratchet skipped"));
      expect(said).toEqual([expect.stringContaining("no origin/trunk or trunk")]);
    } finally {
      errors.mockRestore();
    }
  });
});
