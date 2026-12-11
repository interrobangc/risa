// checks/rule-lint.ts: Risa's swallowed-catch rule run by a project's own ESLint (RISA-2328).
// The rule is TypeScript, so a project's lint config can't import it from node_modules;
// instead `risa rules` loads the project's own `eslint` (never Risa's), runs it over the
// project's code files under the project's own config, test files left out (as Risa's own
// config leaves them), adds `risa-rules/silent-catch` with no allowance (a namespace of its own: a project's
// config may define a `risa` plugin already, Risa's own does, and ESLint won't redefine one,
// RISA-3034), and runs only that rule
// (ESLint's `ruleFilter`; an ESLint without it runs them all, said once on stderr), keeping
// its messages and each fatal parse error: the project's own rules stay its own check's
// (RISA-3035).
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

const RULE = "risa-rules/silent-catch";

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
 * An ESLint over REPO that runs only the swallowed-catch rule; one that runs every rule,
 * said on stderr, when the project's ESLint refuses `ruleFilter` (older than 9.x's option).
 */
function newESLint(ESLint: ESLintClass, repo: string) {
  const options = {
    cwd: repo,
    ignorePatterns: ["**/*.test.*"],
    errorOnUnmatchedPattern: false,
    overrideConfig: [{ plugins: { "risa-rules": plugin }, rules: { [RULE]: ["error", {}] } }],
  };
  try {
    return new ESLint({ ...options, ruleFilter: ({ ruleId }: { ruleId: string }) => ruleId === RULE });
  } catch (e) {
    if (!(e as Error).message.includes("ruleFilter")) throw e;
    process.stderr.write(
      "risa rules: this project's ESLint has no ruleFilter option, so all its rules run\n",
    );
    return new ESLint(options);
  }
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
    results = await newESLint(ESLint, repo).lintFiles(["."]);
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
