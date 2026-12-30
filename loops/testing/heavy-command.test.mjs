// Which commands wait their turn for a check lease when a job starts them (RISA-5772).
import { describe, expect, it } from "vitest";
import { commandsOf, isHeavy } from "./heavy-command.ts";

const SCRIPTS = /** @type {Record<string, string>} */ ({
  lint: 'pnpm typegen && NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=8192" eslint .',
  "lint:files": "eslint --no-warn-ignored",
  "format:check": "node scripts/format.mjs",
  typegen: "react-router typegen",
  typecheck: "pnpm -r --no-sort typecheck",
  test: "vitest run",
  "test:tooling": "node scripts/tooling-tests.mjs",
  "check:static": "scripts/static.sh",
  "docs:budget": "node scripts/budget.mjs",
  dev: "vite dev",
  loop: "pnpm loop",
});
/** @type {(name: string, dir: string | null) => string | null} */
const scriptOf = (name, dir) => {
  if (dir === "apps/web") return name === "build" ? "vite build" : name === "docs" ? "echo" : null;
  return SCRIPTS[name] ?? null;
};
const project = { scriptOf, whole: ["pnpm whole"] };
const heavy = (/** @type {string} */ text) => isHeavy(["bash", "-c", text], project);

describe("a heavy command", () => {
  it.each([
    "pnpm exec vitest run",
    "pnpm vitest run apps/web/components",
    "npx vitest run --project web:components",
    "pnpm exec vitest run a.test.ts apps/web/components",
    "pnpm exec vitest related --run src/a.ts",
    `pnpm exec vitest run ${Array.from({ length: 11 }, (_, i) => `t${i}.test.ts`).join(" ")}`,
    "pnpm test",
    "pnpm run lint",
    "npm run lint",
    "pnpm --filter @lamps/web typecheck",
    "pnpm --filter @lamps/web build",
    "pnpm -r build",
    "pnpm test:tooling",
    "pnpm check:static",
    "pnpm whole",
    "npx tsc --noEmit",
    "cd apps/web && NODE_ENV=test nice -n 10 npx eslint .",
    "pnpm lint:files src",
    "vite build",
    "pnpm exec vitest run a.test.ts; pnpm lint",
    "(pnpm exec tsc -b) 2>&1 | tail -5",
    // What names no file: an option's value, a bare folder.
    "pnpm exec vitest run --config vitest.config.mjs",
    "pnpm exec vitest run --someday a.test.ts",
    "pnpm exec vitest run a.test.ts components",
    "pnpm exec eslint src/a.ts ci",
    'pnpm exec vitest run "$FILES"',
    "npm run --silent lint",
    "pnpm run --filter @lamps/web build",
    "pnpm exec --silent eslint .",
    // In the folder it moved to.
    "cd apps/web && pnpm build",
    "cd apps && cd web && pnpm build",
    "pnpm -C apps/web build",
    'cd "$WEB" && pnpm build',
    // Whole formatting.
    "pnpm exec prettier --check .",
    "npx prettier --write 'src/**/*.ts'",
    "pnpm format:check",
    'echo "$X"; pnpm lint',
    "echo ${X:-a} && pnpm lint",
    "echo $(pnpm lint)",
    // Beside one that waits its turn itself.
    "pnpm lint && risa lease run -- pnpm typecheck",
  ])("is %s", (text) => {
    expect(heavy(text)).toBe(true);
  });

  it("is the same typed as words", () => {
    expect(isHeavy(["pnpm", "exec", "vitest", "run", "apps/web"], project)).toBe(true);
    expect(isHeavy(["pnpm", "exec", "vitest", "run", "apps/web/a.test.ts"], project)).toBe(false);
  });
});

describe("any other", () => {
  it.each([
    "pnpm exec vitest run --maxWorkers 2 loops/a.test.mjs ci/b.test.ts:12",
    'pnpm exec vitest run a.test.ts -t "gives back; the lamp"',
    "pnpm test apps/web/a.test.tsx",
    "pnpm lint:files src/a.ts src/b.ts",
    "pnpm exec eslint src/a.ts > /tmp/out.txt",
    "pnpm exec prettier --check --ignore-unknown docs/a.md .github/ci.yml src/a.ts",
    "pnpm exec eslint --config eslint.config.js --no-warn-ignored src/a.ts",
    "cd apps/web && pnpm docs",
    "pnpm docs:budget",
    "pnpm dev",
    "pnpm install",
    "pnpm loop",
    "npx vitest --version",
    'git commit -m "test: run pnpm lint and vitest run"',
    "echo 'pnpm lint && pnpm test'",
    "gh run watch 5 --exit-status",
    "node scripts/one.mjs",
    // They wait their turn themselves.
    "risa check --quick hand-off",
    "risa lease run -- pnpm lint",
    "risa --no-pin check-and-land lamp -m 'feat: a lamp'",
    "pnpm typegen && risa lease run -- pnpm lint",
  ])("starts at once: %s", (text) => {
    expect(heavy(text)).toBe(false);
  });

  it("is read past quotes, escapes and redirections", () => {
    expect(commandsOf(`a 'b; c' "d \\"e\\"" f\\ g 2>&1 && h | i\nj`)).toEqual([
      ["a", "b; c", 'd "e"', "f g", "2>&1"],
      ["h"],
      ["i"],
      ["j"],
    ]);
  });
});
