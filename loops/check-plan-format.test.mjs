// check-plan-format.mjs through check-hook.sh, on the sample project with its check a bare
// `prettier --check .`: a slice worktree holding an unformatted store plan copy, untracked
// and in the repo's info/exclude with its base recorded, passes the check, and the copy is
// still saved after (RISA-1343, RISA-1348). Prettier is this checkout's, linked in.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { status } from "../backlog/plan-copy.mjs";
import { formatPlanCopies } from "./check-plan-format.mjs";
import { SAMPLE_CONFIG, makeRepo, sampleData } from "./sample-project/repo.mjs";
import { removeTemp, tempDir } from "./test-temp.mjs";

const HOOK = fileURLToPath(new URL("./check-hook.sh", import.meta.url));
const PRETTIER = dirname(createRequire(import.meta.url).resolve("prettier/package.json"));
// A _Status_ row wider than its column: what Prettier pads the table for.
const UNFORMATTED =
  "# Plan: t\n\n## Status\n\n| Slice | Merge |\n| ----- | ----- |\n| 1 | 0123456789abcdef |\n";
const PLANS = "work/plans";
const CONFIG = { paths: { plans: PLANS } };
const git = (/** @type {string} */ cwd, /** @type {string[]} */ a) =>
  execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
/** git's blob id of TEXT. */
const blob = (/** @type {string} */ text) =>
  execFileSync("git", ["hash-object", "--stdin"], { input: text, encoding: "utf8" }).trim();

/** @type {string} */ let root;
/** @type {string} */ let repo;
const { RISA_CONFIG: _, ...env } = process.env;

beforeAll(() => {
  root = realpathSync(tempDir("check-plan-format-"));
  repo = join(root, "repo");
  const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  config.hooks.check = "bash tools/fmt.sh";
  const path = join(root, "risa.json");
  writeFileSync(path, JSON.stringify(config, null, 2));
  makeRepo(repo, {
    config: path,
    files: {
      ...sampleData(),
      ".gitignore": ".loops/\nnode_modules\n",
      // Only the project's Markdown under work/ is the fixture's to format.
      ".prettierignore": "/*\n!/work/\n",
      "tools/fmt.sh": "exec node_modules/.bin/prettier --check .\n",
    },
  });
  mkdirSync(join(repo, "node_modules", ".bin"), { recursive: true });
  symlinkSync(join(PRETTIER, "bin", "prettier.cjs"), join(repo, "node_modules", ".bin", "prettier"));
});
afterAll(() => removeTemp(root));

/** A slice worktree with the store topic T's plan copy (TEXT), pulled: excluded, its base recorded. */
function slice(/** @type {string} */ name, text = UNFORMATTED) {
  const wt = join(repo, ".loops", name);
  git(repo, ["worktree", "add", "-q", "-b", `part/t/${name}`, wt]);
  symlinkSync(join(repo, "node_modules"), join(wt, "node_modules"));
  writeFileSync(join(wt, PLANS, "t-plan.md"), text);
  const exclude = join(resolve(wt, git(wt, ["rev-parse", "--git-common-dir"])), "info", "exclude");
  if (!readFileSync(exclude, "utf8").includes(`/${PLANS}/t-plan.md`))
    appendFileSync(exclude, `/${PLANS}/t-plan.md\n/${PLANS}/t-prd.md\n/${PLANS}/t-history.md\n`);
  const base = resolve(wt, git(wt, ["rev-parse", "--git-path", "risa-plans/t.base"]));
  mkdirSync(dirname(base), { recursive: true });
  writeFileSync(base, `prd -\nplan ${blob(text)}\nhistory -\n`);
  return wt;
}
const check = (/** @type {string} */ wt) =>
  spawnSync("bash", [HOOK, "slice", "main", "0"], {
    cwd: wt,
    encoding: "utf8",
    env: { ...env, RISA_CONFIG: join(wt, "risa.json") },
  });
const prettierCheck = (/** @type {string} */ wt) =>
  spawnSync("node_modules/.bin/prettier", ["--check", "."], { cwd: wt, encoding: "utf8" });

describe("the store's plan copies in a project's own format check", () => {
  it("fails without the format: Prettier reads no info/exclude", () => {
    const wt = slice("bare");
    const r = prettierCheck(wt);
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain("t-plan.md");
  });

  it("passes a slice's check, and the copy stays saved", () => {
    const wt = slice("hook");
    const r = check(wt);
    expect(r.stdout + r.stderr).toContain("work/plans/t-plan.md");
    expect(r.status).toBe(0);
    expect(readFileSync(join(wt, PLANS, "t-plan.md"), "utf8")).not.toBe(UNFORMATTED);
    expect(status(CONFIG, "t", wt).lines).toEqual(["saved"]);
    expect(git(wt, ["status", "--porcelain"])).toBe("");
    // A second check has nothing to format.
    expect(check(wt).stdout).not.toContain("Formatted the store's plan copy");
  });

  it("leaves an unsaved copy unsaved", async () => {
    const wt = slice("edited");
    writeFileSync(join(wt, PLANS, "t-plan.md"), `${UNFORMATTED}\n\n\nan edit\n`);
    expect(await formatPlanCopies(wt, PLANS)).toEqual(["work/plans/t-plan.md"]);
    expect(status(CONFIG, "t", wt).lines).toEqual(["unsaved: plan"]);
  });

  it("skips a copy the project's own ignore files skip", async () => {
    const wt = slice("ignored");
    writeFileSync(join(wt, ".prettierignore"), "/*\n!/work/\n/work/plans/\n");
    expect(await formatPlanCopies(wt, PLANS)).toEqual([]);
    expect(readFileSync(join(wt, PLANS, "t-plan.md"), "utf8")).toBe(UNFORMATTED);
  });
});
