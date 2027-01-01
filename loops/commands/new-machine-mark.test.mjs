// commands/new.sh's prd start takes off the row's mark that keeps its topic for one machine (RISA-6299): once it is
// started there, its next start may be anywhere. Tests ./new.sh
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { git, makeRepo, newShEnv, runNewSh } from "../test-support/new-sh-fixture.ts";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";

const compileCache = useCompileCache();
const REGISTRY = `# Backlog

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | --- | --- | --- | --- |
| \`rye\` | needs-safari, on-galley, slices | — | — | a loaf |

## Items
`;

/** @type {string} */
let root;
beforeAll(() => {
  root = realpathSync(tempDir("new-sh-mark-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("takes the machine's mark off once the worktree is made, and leaves the needs", () => {
  const main = join(root, "repo");
  const env = newShEnv(root, { ...compileCache(root), TRUNK: "dev" });
  env.RISA_CONFIG = makeRepo(main, { tool: true });
  const { paths } = JSON.parse(readFileSync(env.RISA_CONFIG, "utf8"));
  const file = join(main, paths.backlog ?? "plans/backlog.md");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, REGISTRY);
  git(main, "add", ".");
  git(main, "commit", "-qm", "docs: the registry");

  const r = runNewSh(main, env, ["prd", "rye"]);
  expect(existsSync(join(main, ".loops/rye")), r.out).toBe(true);
  expect(r.out).not.toContain("couldn't take");
  const row = runGroup(
    "node",
    [join(main, "loops/commands/backlog-front.ts"), "prd", "show", "rye", "--json"],
    {
      cwd: main,
      env: /** @type {NodeJS.ProcessEnv} */ (env),
      encoding: "utf8",
    },
  );
  expect(JSON.parse(String(row.stdout)).flags).toEqual(["needs-safari", "slices"]);
});
