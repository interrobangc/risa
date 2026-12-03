// The doc budget's hook form on a throwaway repo whose trunk already holds a role doc
// over its budget: a branch that leaves it alone passes with a warning, one that grows
// it (or another doc past its budget) fails. A slice check's static step leaves the
// plain, base-less form to the full gate (RISA-1751).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BUDGETS } from "./docs-budget.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const SCRIPT = fileURLToPath(new URL("./docs-budget.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

/** Git in REPO through a process group of its own; a failure throws. */
const git = (repo, ...args) => {
  const r = runGroup("git", ["-C", repo, ...args], { encoding: "utf8", env: ENV, limit: 30 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${String(r.stderr ?? "").trim()}`);
  return String(r.stdout ?? "").trim();
};

/** A repo on `main` whose loops/docs/loop.md is over its budget. */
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
const branch = (repo, name, files) => {
  git(repo, "checkout", "-q", "-b", name, "main");
  for (const [path, content] of Object.entries(files)) writeFileSync(join(repo, path), content);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", name);
  git(repo, "checkout", "-q", "main");
};

const land = (repo, head) =>
  runGroup("node", [SCRIPT, "land", "main", "--head", head, "--repo", repo], { encoding: "utf8", limit: 60 });

describe("docs-budget.mjs land", () => {
  it("passes a branch that leaves the trunk's overrun alone, with a warning", () => {
    const repo = overRepo();
    branch(repo, "leaves", { "notes.txt": "other work\n" });
    const r = land(repo, "leaves");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("loops/docs/loop.md");
    expect(r.stdout).toContain("doesn't grow it");
  });

  it("fails a branch that grows the over-budget doc", () => {
    const repo = overRepo();
    branch(repo, "grows", { "loops/docs/loop.md": "x".repeat(BUDGETS["loop.md"] + 200) });
    expect(land(repo, "grows").status).toBe(1);
  });

  it("fails a branch that grows another doc past its budget", () => {
    const repo = overRepo();
    branch(repo, "another", { "loops/docs/hub.md": "y".repeat(BUDGETS["hub.md"] + 1) });
    expect(land(repo, "another").status).toBe(1);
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
