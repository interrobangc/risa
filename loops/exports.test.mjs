// exports.test.mjs: the parts a project imports by the package's name (package.json
// `exports`), each import in a child node run from the repo root, where Node resolves
// the package's own name; and the docs budget, as a module and as a script.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { BUDGETS, overBudget } from "./docs-budget.mjs";
import { runGroup, tempDir, removeTemp } from "./test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);

/** Runs an ES module snippet in a child node from the repo root. */
const node = (/** @type {string} */ code) =>
  spawnSync("node", ["--input-type=module", "-e", code], { cwd: ROOT, encoding: "utf8" });

const temps = /** @type {string[]} */ ([]);
const temp = () => {
  const dir = tempDir("risa-exports-");
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) removeTemp(dir);
});

describe("the package's exports", () => {
  it("risa/ci/ci-runs.mjs gives VERDICT_VERSION and isVerdict", () => {
    const r = node(
      'const m = await import("risa/ci/ci-runs.mjs");' +
        "console.log(JSON.stringify([m.VERDICT_VERSION, typeof m.isVerdict]));",
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([1, "function"]);
  });

  it("risa/loops/docs-budget.mjs gives BUDGETS, writes nothing and exits 0", () => {
    const r = node('const m = await import("risa/loops/docs-budget.mjs"); globalThis.b = m.BUDGETS;');
    expect(r).toMatchObject({ status: 0, stdout: "", stderr: "" });
    const keys = node(
      'const m = await import("risa/loops/docs-budget.mjs"); process.stdout.write(JSON.stringify(m.BUDGETS));',
    );
    expect(JSON.parse(keys.stdout)).toEqual(BUDGETS);
  });

  it("risa/ci/verdict.fixtures/* names a fixture isVerdict accepts", () => {
    const r = node(
      'import { existsSync, readFileSync } from "node:fs";' +
        'import { fileURLToPath } from "node:url";' +
        'const { isVerdict } = await import("risa/ci/ci-runs.mjs");' +
        'const file = fileURLToPath(import.meta.resolve("risa/ci/verdict.fixtures/candidate-green.json"));' +
        'console.log(JSON.stringify([file, existsSync(file), isVerdict(JSON.parse(readFileSync(file, "utf8")))]));',
    );
    expect(r.stderr).toBe("");
    const [file, exists, valid] = JSON.parse(r.stdout);
    expect(file).toBe(join(ROOT, "ci", "verdict.fixtures", "candidate-green.json"));
    expect(exists).toBe(true);
    expect(valid).toBe(true);
  });
});

describe("overBudget", () => {
  it("names a doc over its budget and a doc with no budget", () => {
    const dir = temp();
    writeFileSync(join(dir, "machinery.md"), "x".repeat(BUDGETS["machinery.md"] + 1));
    writeFileSync(join(dir, "inbox.md"), "within");
    writeFileSync(join(dir, "stray.md"), "no budget");
    writeFileSync(join(dir, "notes.txt"), "not a doc");
    expect(overBudget(dir, "docs")).toEqual([
      `docs/machinery.md: ${BUDGETS["machinery.md"] + 1} B, over its ${BUDGETS["machinery.md"]} B`,
      "docs/stray.md: no budget (add one to loops/docs-budget.mjs)",
    ]);
  });

  it("finds none in loops/docs", () => {
    expect(overBudget(join(HERE, "docs"))).toEqual([]);
  });
});

describe("docs-budget.mjs as a script", () => {
  /** A copy of the script beside its own docs folder, holding the given docs. */
  const script = (/** @type {Record<string, string>} */ docs) => {
    const dir = temp();
    copyFileSync(join(HERE, "docs-budget.mjs"), join(dir, "docs-budget.mjs"));
    mkdirSync(join(dir, "docs"));
    for (const [name, text] of Object.entries(docs)) writeFileSync(join(dir, "docs", name), text);
    return spawnSync("node", [join(dir, "docs-budget.mjs")], { cwd: dir, encoding: "utf8" });
  };

  it("warns with the lines on an over-budget doc, and exits 0 (RISA-2885)", () => {
    const r = script({ "orchestration.md": "x".repeat(BUDGETS["orchestration.md"] + 1) });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(
      `loops/docs/orchestration.md: ${BUDGETS["orchestration.md"] + 1} B, over its ${BUDGETS["orchestration.md"]} B (a warning)\n`,
    );
  });

  it("exits 0 with its one line otherwise", () => {
    const r = script({ "orchestration.md": "within" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("docs budget: every generic role doc is within its budget\n");
  });
});

describe("docs-budget.mjs as the docBudget hook (land <trunk> --head <ref> --repo <dir>)", () => {
  const HUB = BUDGETS["hub.md"];
  const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

  /** git ARGS in DIR, through runGroup; throws on a failure. */
  const git = (/** @type {string} */ dir, /** @type {string[]} */ args) => {
    const r = runGroup("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      cwd: dir,
      env: ENV,
      encoding: "utf8",
      limit: 30,
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return String(r.stdout);
  };

  /** Writes DOCS under loops/docs in REPO and commits them. */
  const commitDocs = (/** @type {string} */ repo, /** @type {Record<string, string>} */ docs) => {
    for (const [name, text] of Object.entries(docs)) writeFileSync(join(repo, "loops", "docs", name), text);
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "--allow-empty", "-m", "docs"]);
  };

  /** A throwaway repo whose main holds TRUNK's docs, on branch `slice` from it. */
  const repoWith = (/** @type {Record<string, string>} */ trunk) => {
    const repo = temp();
    git(repo, ["init", "-q", "-b", "main"]);
    mkdirSync(join(repo, "loops", "docs"), { recursive: true });
    commitDocs(repo, trunk);
    git(repo, ["checkout", "-q", "-b", "slice"]);
    return repo;
  };

  /** The script, as land runs the hook, from this checkout. */
  const hook = (/** @type {string} */ repo, head = "slice") =>
    runGroup("node", [join(HERE, "docs-budget.mjs"), "land", "main", "--head", head, "--repo", repo], {
      cwd: ROOT,
      env: ENV,
      encoding: "utf8",
      limit: 30,
    });

  it("warns naming the doc, its size and its budget when the branch grows it past its budget, and exits 0", () => {
    const repo = repoWith({ "hub.md": "x".repeat(HUB - 10) });
    commitDocs(repo, { "hub.md": "x".repeat(HUB + 2) });
    const r = hook(repo);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(
      `loops/docs/hub.md: ${HUB + 2} B, over its ${HUB} B (a warning: the branch grows it)\n`,
    );
  });

  it("exits 0 on a branch that doesn't touch the docs", () => {
    const repo = repoWith({ "hub.md": "within" });
    writeFileSync(join(repo, "code.mjs"), "export {};\n");
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "-m", "code"]);
    const r = hook(repo);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("over its");
  });

  it("warns, and exits 0, on a doc over its budget on the trunk that the branch doesn't grow or shrinks", () => {
    const repo = repoWith({ "hub.md": "x".repeat(HUB + 50) });
    commitDocs(repo, { "loop.md": "within" });
    const kept = hook(repo);
    expect(kept.status).toBe(0);
    expect(kept.stdout).toContain(`loops/docs/hub.md: ${HUB + 50} B, over its ${HUB} B (a warning`);
    commitDocs(repo, { "hub.md": "x".repeat(HUB + 20) });
    const shrunk = hook(repo);
    expect(shrunk.status).toBe(0);
    expect(shrunk.stdout).toContain(`loops/docs/hub.md: ${HUB + 20} B, over its ${HUB} B (a warning`);
  });

  it("warns of a doc with no budget at the head, and exits 0", () => {
    const repo = repoWith({ "hub.md": "within" });
    commitDocs(repo, { "stray.md": "no budget" });
    const r = hook(repo);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("loops/docs/stray.md: 9 B, no budget");
  });

  it("takes the head's own budgets, so a branch may raise one and grow the doc", () => {
    const repo = repoWith({ "hub.md": "within" });
    const raised = 'export const BUDGETS = { "hub.md": ' + (HUB + 100) + " };\n";
    writeFileSync(join(repo, "loops", "docs-budget.mjs"), raised);
    commitDocs(repo, { "hub.md": "x".repeat(HUB + 50) });
    const r = hook(repo);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("over its");
  });

  it("exits with a code other than 0 or 1, and a line, when the head doesn't resolve", () => {
    const repo = repoWith({ "hub.md": "within" });
    const r = hook(repo, "no-such-branch");
    expect([0, 1]).not.toContain(r.status);
    expect(r.stderr).toContain("docs budget: can't read no-such-branch");
  });
});
