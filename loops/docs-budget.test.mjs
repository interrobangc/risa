// The doc budget, as a module (overBudget), as a plain script and as the docBudget hook
// on a throwaway repo whose trunk already holds a role doc over its budget: the script
// fails only on a doc the tests enforce (RISA-3694); in the hook every
// overrun is a warning and the hook exits 0, whether the branch leaves it alone, grows
// it, grows another doc past its budget or adds a doc with no budget (RISA-2885). The
// cases check outcomes, the exit code and which files a run flags, never wording. A
// slice check's static step leaves the plain, base-less form to the full gate (RISA-1751).
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BUDGETS, ENFORCED, overBudget } from "./docs-budget.ts";
import { nodeModulesCopy } from "./test-support/node-modules-copy.ts";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const SCRIPT = fileURLToPath(new URL("./docs-budget.ts", import.meta.url));
/** The door, the path the docBudget hook runs. */
const DOOR = fileURLToPath(new URL("./docs-budget.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

/** The docs a run flags: each line's leading path, up to its colon. */
const flagged = (/** @type {string | string[]} */ out) =>
  (Array.isArray(out) ? out : out.split("\n"))
    .filter((line) => /^\S+\.md: /.test(line))
    .map((line) => line.slice(0, line.indexOf(":")));

/** Git in REPO through a process group of its own; a failure throws. */
const git = (/** @type {string} */ repo, /** @type {string[]} */ ...args) => {
  const r = runGroup("git", ["-C", repo, ...args], { encoding: "utf8", env: ENV, limit: 30 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${String(r.stderr ?? "").trim()}`);
  return String(r.stdout ?? "").trim();
};

/** A repo on `main` whose loops/docs/loop.md is over its budget and hub.md within. */
const overRepo = () => {
  const repo = testTempDir("risa-docs-budget-");
  git(repo, "init", "-q", "-b", "main");
  mkdirSync(join(repo, "loops/docs"), { recursive: true });
  writeFileSync(join(repo, "loops/docs/loop.md"), "x".repeat(BUDGETS["loop.md"] + 100));
  writeFileSync(join(repo, "loops/docs/hub.md"), "small\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "trunk");
  return repo;
};

/** A branch NAME off main with FILES (path -> content) committed. */
const branch = (
  /** @type {string} */ repo,
  /** @type {string} */ name,
  /** @type {Record<string, string>} */ files,
) => {
  git(repo, "checkout", "-q", "-b", name, "main");
  for (const [path, content] of Object.entries(files)) writeFileSync(join(repo, path), content);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", name);
  git(repo, "checkout", "-q", "main");
};

const land = (/** @type {string} */ repo, /** @type {string} */ head) =>
  runGroup("node", [DOOR, "land", "main", "--head", head, "--repo", repo], {
    cwd: ROOT,
    env: ENV,
    encoding: "utf8",
    limit: 60,
  });

describe("overBudget", () => {
  it("flags a doc over its budget and a doc with no budget, and nothing else", () => {
    const dir = testTempDir("risa-docs-budget-");
    writeFileSync(join(dir, "machinery.md"), "x".repeat(BUDGETS["machinery.md"] + 1));
    writeFileSync(join(dir, "inbox.md"), "within");
    writeFileSync(join(dir, "stray.md"), "no budget");
    writeFileSync(join(dir, "notes.txt"), "not a doc");
    expect(flagged(overBudget(dir, "docs"))).toEqual(["docs/machinery.md", "docs/stray.md"]);
  });
});

describe("docs-budget.ts as a script", () => {
  /** A copy of the script beside its own docs folder, holding the given docs. */
  const script = (/** @type {Record<string, string>} */ docs) => {
    const dir = testTempDir("risa-docs-budget-");
    copyFileSync(SCRIPT, join(dir, "docs-budget.ts"));
    mkdirSync(join(dir, "docs"));
    for (const [name, text] of Object.entries(docs)) writeFileSync(join(dir, "docs", name), text);
    return runGroup("node", [join(dir, "docs-budget.ts")], { cwd: dir, encoding: "utf8", limit: 30 });
  };

  it("fails on an enforced doc over its budget, naming the test, and warns on another (RISA-3694)", () => {
    const loop = script({ "loop.md": "x".repeat(BUDGETS["loop.md"] + 1) });
    expect(loop.status).toBe(1);
    expect(String(loop.stdout)).toContain("loops/prompts/doc.test.mjs");
    expect(flagged(String(loop.stdout))).toEqual(["loops/docs/loop.md"]);
    const hub = script({ "hub.md": "x".repeat(BUDGETS["hub.md"] + 1) });
    expect(hub.status).toBe(0);
    expect(String(hub.stdout)).not.toContain("loops/prompts/doc.test.mjs");
    expect(flagged(String(hub.stdout))).toEqual(["loops/docs/hub.md"]);
  });

  it("flags an over-budget doc and exits 0, and flags nothing within (RISA-2885)", () => {
    const over = script({ "orchestration.md": "x".repeat(BUDGETS["orchestration.md"] + 1) });
    expect(over.status).toBe(0);
    expect(flagged(String(over.stdout))).toEqual(["loops/docs/orchestration.md"]);
    const within = script({ "orchestration.md": "within" });
    expect(within.status).toBe(0);
    expect(flagged(String(within.stdout))).toEqual([]);
  });

  it("runs and imports the same through its door under node_modules, where Node strips no types", () => {
    const docs = { "loop.md": "x".repeat(BUDGETS["loop.md"] + 1), "stray.md": "no budget" };
    const copy = nodeModulesCopy(["loops/docs-budget.mjs"]);
    mkdirSync(join(copy, "loops/docs"));
    for (const [name, text] of Object.entries(docs)) writeFileSync(join(copy, "loops/docs", name), text);
    const run = (/** @type {string[]} */ ...args) =>
      runGroup("node", args, { cwd: join(copy, "../.."), encoding: "utf8", limit: 30 });

    const direct = script(docs);
    expect(flagged(String(direct.stdout))).toEqual(["loops/docs/loop.md", "loops/docs/stray.md"]);
    const door = run(join(copy, "loops/docs-budget.mjs"));
    expect([door.status, door.stdout, door.stderr]).toEqual([direct.status, direct.stdout, direct.stderr]);

    const code =
      'const m = await import("risa/loops/docs-budget.mjs"); console.log(JSON.stringify([m.BUDGETS, m.ENFORCED, m.overBudget("node_modules/risa/loops/docs", "docs")]));';
    const imported = run("--input-type=module", "-e", code);
    expect(imported.stderr).toBe("");
    const [budgets, enforced, over] = JSON.parse(String(imported.stdout));
    expect(budgets).toEqual(BUDGETS);
    expect(enforced).toEqual(ENFORCED);
    expect(flagged(over)).toEqual(["docs/loop.md", "docs/stray.md"]);
  });
});

describe("docs-budget.mjs land", () => {
  it("passes a branch that leaves the trunk's overrun alone or shrinks it, flagging only that doc", () => {
    const repo = overRepo();
    branch(repo, "leaves", { "notes.txt": "other work\n" });
    branch(repo, "shrinks", { "loops/docs/loop.md": "x".repeat(BUDGETS["loop.md"] + 50) });
    for (const head of ["leaves", "shrinks"]) {
      const r = land(repo, head);
      expect(r.status).toBe(0);
      expect(flagged(String(r.stdout))).toEqual(["loops/docs/loop.md"]);
    }
  });

  it("passes a branch that grows the over-budget doc, flagging it", () => {
    const repo = overRepo();
    branch(repo, "grows", { "loops/docs/loop.md": "x".repeat(BUDGETS["loop.md"] + 200) });
    const r = land(repo, "grows");
    expect(r.status).toBe(0);
    expect(flagged(String(r.stdout))).toEqual(["loops/docs/loop.md"]);
  });

  it("passes a branch that grows another doc past its budget, flagging both", () => {
    const repo = overRepo();
    branch(repo, "another", { "loops/docs/hub.md": "y".repeat(BUDGETS["hub.md"] + 1) });
    const r = land(repo, "another");
    expect(r.status).toBe(0);
    expect(flagged(String(r.stdout))).toEqual(["loops/docs/hub.md", "loops/docs/loop.md"]);
  });

  it("passes a branch adding a doc with no budget, flagging it", () => {
    const repo = overRepo();
    branch(repo, "unbudgeted", { "loops/docs/new-role.md": "z".repeat(40) });
    const r = land(repo, "unbudgeted");
    expect(r.status).toBe(0);
    expect(flagged(String(r.stdout))).toEqual(["loops/docs/loop.md", "loops/docs/new-role.md"]);
  });

  it("takes the head's own budgets, so a branch may raise one and grow the doc", () => {
    const repo = overRepo();
    const raised = { ...BUDGETS, "hub.md": BUDGETS["hub.md"] + 100 };
    branch(repo, "raises", {
      "loops/docs-budget.mjs": `export const BUDGETS = ${JSON.stringify(raised)};\n`,
      "loops/docs/hub.md": "y".repeat(BUDGETS["hub.md"] + 50),
    });
    const r = land(repo, "raises");
    expect(r.status).toBe(0);
    expect(flagged(String(r.stdout))).toEqual(["loops/docs/loop.md"]);
  });

  it("takes the head's docs-budget.ts when its .mjs is a door importing neighbours (RISA-3795)", () => {
    const repo = overRepo();
    const raised = { ...BUDGETS, "hub.md": BUDGETS["hub.md"] + 100 };
    branch(repo, "door", {
      "loops/docs-budget.mjs": `import { isMain } from "./shared/is-main.mjs";\nexport const BUDGETS = {};\n`,
      "loops/docs-budget.ts": `export const BUDGETS: Record<string, number> = ${JSON.stringify(raised)};\n`,
      "loops/docs/hub.md": "y".repeat(BUDGETS["hub.md"] + 50),
    });
    const r = land(repo, "door");
    expect(r.status).toBe(0);
    expect(flagged(String(r.stdout))).toEqual(["loops/docs/loop.md"]);
  });

  it("exits 2 when git can't read the head", () => {
    const repo = overRepo();
    const r = land(repo, "no-such-branch");
    expect(r.status).toBe(2);
  });
});

describe("the slice check's static step", () => {
  it("leaves the base-less doc budget to the full gate", () => {
    const risa = JSON.parse(readFileSync(join(ROOT, "risa.json"), "utf8"));
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    expect(risa.commands.staticCheck).not.toContain("docs:budget");
    expect(risa.hooks.docBudget).toContain("docs-budget.mjs");
    expect(pkg.scripts.check).toContain("pnpm docs:budget");
  });
});
