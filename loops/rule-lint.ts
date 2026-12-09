// rule-lint.ts: Risa's swallowed-catch rule run by a project's own ESLint (RISA-2328).
// The rule is TypeScript, so a project's lint config can't import it from node_modules;
// instead `risa rules` loads the project's own `eslint` (never Risa's), runs it over the
// project's code files under the project's own config, test files left out (as Risa's own
// config leaves them), adds `risa/silent-catch` with no allowance, and keeps only that
// rule's messages and each fatal parse error: the project's own rules stay its own check's.
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import { plugin } from "./lint-silent-catch.ts";

export type LintFailure = { check: "silent-catch"; path: string; why: string };

/** What projectLint reads: the `checks.off` names, and where `eslint` resolves from. */
export type LintOptions = {
  off?: readonly string[];
  /** A file whose folder `eslint` resolves from; the project's package.json when unset. */
  eslintFrom?: string;
};

const RULE = "risa/silent-catch";

/** The ESLint Node API's parts read here. */
type Message = { ruleId: string | null; fatal?: boolean; line?: number; message: string };
type Result = { filePath: string; messages: Message[] };
type ESLintClass = new (options: object) => { lintFiles(patterns: string[]): Promise<Result[]> };

/** The `ESLint` class that resolves from FROM's folder, or the reason none does. */
function loadESLint(from: string): ESLintClass | string {
  let found: { ESLint?: ESLintClass };
  try {
    found = createRequire(from)("eslint") as { ESLint?: ESLintClass };
  } catch (e) {
    return `no ESLint resolves from ${from}: ${(e as Error).message.split("\n")[0]}`;
  }
  return found.ESLint ?? `the eslint resolved from ${from} has no ESLint class`;
}

/**
 * The swallowed-catch rule's failures in REPO, under its own ESLint and lint config: one per
 * silent catch and per file that fails to parse; none when OFF names `silent-catch`; one
 * when no ESLint resolves or the run itself fails.
 */
export async function projectLint(
  repo: string,
  { off = [], eslintFrom }: LintOptions = {},
): Promise<LintFailure[]> {
  if (off.includes("silent-catch")) return [];
  const fail = (path: string, why: string): LintFailure => ({ check: "silent-catch", path, why });
  const from = eslintFrom ?? join(repo, "package.json");
  const ESLint = loadESLint(from);
  if (typeof ESLint === "string") return [fail(".", ESLint)];
  let results: Result[];
  try {
    const eslint = new ESLint({
      cwd: repo,
      ignorePatterns: ["**/*.test.*"],
      errorOnUnmatchedPattern: false,
      overrideConfig: [{ plugins: { risa: plugin }, rules: { [RULE]: ["error", {}] } }],
    });
    results = await eslint.lintFiles(["."]);
  } catch (e) {
    return [fail(".", `the project's ESLint could not run: ${(e as Error).message.split("\n")[0]}`)];
  }
  const failures: LintFailure[] = [];
  for (const { filePath, messages } of results) {
    const path = relative(repo, filePath).split(sep).join("/");
    for (const m of messages)
      if (m.fatal) failures.push(fail(path, `does not parse: ${m.message}`));
      else if (m.ruleId === RULE) failures.push(fail(path, `line ${m.line}: a silent catch`));
  }
  return failures;
}
