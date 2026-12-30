// check-plan-format.ts through check-hook.sh, on the sample project with its check a bare
// `prettier --check .`: a slice worktree holding an unformatted store plan copy, untracked
// and in the repo's info/exclude with its base recorded, passes the check, and the copy is
// still saved after (RISA-1343, RISA-1348). Prettier is this checkout's, linked in.
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyStatus as status } from "./planning/door.ts";
import { formatPlanCopies } from "./check-plan-format.ts";
import { loadPrettier } from "./shared/prettier.ts";
import { loadConfig } from "./config/config.ts";
import { SAMPLE_CONFIG, makeRepo, sampleData } from "./sample-project/repo.mjs";
import { main } from "./planning/status-trim.ts";
import { removeTemp, tempDir } from "./test-support/test-temp.mjs";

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

  it("never writes over a copy a pull brought while it formatted the one before, and formats that one (RISA-5744)", async () => {
    const wt = slice("pulled");
    const file = join(wt, PLANS, "t-plan.md");
    const prettier = await import(join(PRETTIER, "index.mjs"));
    const newer = `${UNFORMATTED}\n\n\nsaved since\n`;
    let pulled = false;
    const slow = {
      ...prettier,
      format: async (/** @type {string} */ text, /** @type {any} */ options) => {
        const out = await prettier.format(text, options);
        if (!pulled) writeFileSync(file, newer);
        pulled = true;
        return out;
      },
    };
    expect(await formatPlanCopies(wt, PLANS, { prettier: slow })).toEqual(["work/plans/t-plan.md"]);
    expect(readFileSync(file, "utf8")).toContain("saved since");
    expect(readFileSync(file, "utf8")).not.toBe(newer);
    // One that never stops changing is given up, and named.
    let n = 0;
    const restless = {
      ...prettier,
      format: async () => {
        writeFileSync(file, `${UNFORMATTED}${++n}`);
        return "# T\n";
      },
    };
    await expect(formatPlanCopies(wt, PLANS, { prettier: restless })).rejects.toThrow(
      /t-plan\.md kept changing/,
    );
  });

  it("skips a copy the project's own ignore files skip", async () => {
    const wt = slice("ignored");
    writeFileSync(join(wt, ".prettierignore"), "/*\n!/work/\n/work/plans/\n");
    expect(await formatPlanCopies(wt, PLANS)).toEqual([]);
    expect(readFileSync(join(wt, PLANS, "t-plan.md"), "utf8")).toBe(UNFORMATTED);
  });
});

/** The sample project's config, and a fixes plan for the trim that loadPrettier formats. */
const SAMPLE = loadConfig({ path: SAMPLE_CONFIG }).config;

const plan = (rows) => `# Plan: Fixes (x)

Topic \`fixes-x\`.

## Status

**Landing mode: run everything through** (land each green wave).

**Hand-off (2026-11-20, after the wave 1 landing).** Wave 1 landed as aaaa1111.

**Wave 1 (2026-11-19, this session).** Slices 1-3 started.

**Hand-off (2026-11-22, after the wave 2 landing).** The latest one.

**Hand-over (2026-11-21, mid-wave).** Open things:

- one open thing
- another

**Wave 3 (2026-11-22).** Slices 4 and 5 started.

**Later waves:** keep this.

- Gotchas: the table's columns stay.

| Slice | Item | State | Merge |
| ----- | ---- | ----- | ----- |
${rows}

## Wave 1

### Slice 1: one (B-1)

### Slice 2: two (B-2)

### Slice 3: three (B-3)

## Wave 2

### Slice 6: six (B-6)

## Wave 3

### Slice 4: four (B-4)

### Slice 5: five (B-5)
`;

const ROWS = [
  "| 1 | B-1 | merged | aaaa1111 |",
  "| 2 | B-2 | merged (note) | bbbb2222 (cafe0001) |",
  "| 3 | B-3 | handed off (no commits) | — |",
  "| 6 | B-6 | done (no commits) | — |",
  "| 4 | B-4 | merged | cccc3333 |",
  "| 5 | B-5 | started (opus) | — |",
].join("\n");

describe("loadPrettier (RISA-1023)", () => {
  const none = async () => {
    throw Object.assign(new Error("Cannot find package 'prettier'"), { code: "ERR_MODULE_NOT_FOUND" });
  };
  const real = dirname(createRequire(import.meta.url).resolve("prettier/package.json"));
  let bare;
  let project;
  beforeAll(() => {
    bare = tempDir("status-trim-bare-");
    project = tempDir("status-trim-project-");
    mkdirSync(join(project, "node_modules"));
    symlinkSync(real, join(project, "node_modules", "prettier"), "dir");
  });
  afterAll(() => {
    for (const d of [bare, project]) rmSync(d, { recursive: true, force: true });
  });

  it("is null with Prettier neither in the project nor in Risa's install", async () => {
    expect(await loadPrettier(bare, none)).toBeNull();
  });

  it("finds the project's Prettier, which formats as before", async () => {
    const prettier = await loadPrettier(project, none);
    expect(typeof prettier?.format).toBe("function");
    const file = join(project, SAMPLE.paths.plans, "fixes-x-plan.md");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, plan(ROWS));
    const code = await main(["fixes-x", "--repo", project, "--date", "2026-11-24"], {
      config: SAMPLE,
      out: () => {},
      err: () => {},
      prettier: (dir) => loadPrettier(dir, none),
    });
    expect(code).toBe(0);
    expect(readFileSync(file, "utf8")).toMatch(/^\| 5 {5}\| B-5 {2}\| started \(opus\) +\| — +\|$/m);
  });

  it("writes nothing over a plan that changed while the trim formatted it (RISA-5744)", async () => {
    const file = join(project, SAMPLE.paths.plans, "fixes-x-plan.md");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, plan(ROWS));
    const newer = `${plan(ROWS)}\nsaved since\n`;
    const real = await loadPrettier(project, none);
    const slow = {
      resolveConfig: async () => null,
      format: async (/** @type {string} */ text, /** @type {any} */ options) => {
        writeFileSync(file, newer);
        return await real?.format(text, options);
      },
    };
    const trim = main(["fixes-x", "--repo", project, "--date", "2026-11-24"], {
      config: SAMPLE,
      out: () => {},
      err: () => {},
      prettier: async () => slow,
    });
    await expect(trim).rejects.toThrow("changed as it was trimmed");
    expect(readFileSync(file, "utf8")).toBe(newer);
  });

  it("falls back to Risa's own Prettier", async () => {
    expect(typeof (await loadPrettier(bare))?.format).toBe("function");
  });
});
