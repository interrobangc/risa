// checks/lint-silent-catch.ts: the ESLint rule risa/silent-catch (rule 7, fail loudly; RISA-2753).
// A catch is silent by shape: empty, or holding only `return`, a return or an assignment
// of a plain default, `continue` or `break`. One with a `// fallback: <reason>` comment
// inside it is deliberate. The rule's one option is the exceptions list (path from the
// repo root → how many silent catches that file may hold), a ceiling: over it the file gets
// one error naming how many it holds over (the rule can't tell which catch is new, RISA-3091),
// an unlisted file one error per silent catch. Under it, a file under its count at the
// merge-base too gets one error, the entry stale (this branch removed catches and left it,
// RISA-3456); one at the base's count, or under its entry with the base as low (a list made
// before the trunk lost a catch, RISA-2941), passes and never needs regenerating to land.
// A listed file under its ceiling is held to its count at HEAD's merge-base with
// origin/<trunk>, else <trunk> (the project's branches.trunk, main when no config loads),
// too: a branch may not spend a slack the trunk left (RISA-3056, RISA-3120). With
// neither ref the ceiling alone holds, and stderr says so once per repo.
import type { Rule } from "eslint";
import { execFileSync } from "node:child_process";
import { relative, sep } from "node:path";
import { configIn, loadConfig } from "../config/config.mjs";
import { firstRef } from "./git-refs.ts";

const MARK = /^\s*fallback:[ \t]*\S/;

/** Whether NODE is a value that says nothing of the failure. */
const isPlainDefault = (node: any): boolean => {
  switch (node.type) {
    case "Literal":
      return true;
    case "Identifier":
      return node.name === "undefined";
    case "UnaryExpression":
      return node.operator !== "delete" && isPlainDefault(node.argument);
    case "TemplateLiteral":
      return node.expressions.length === 0;
    case "ArrayExpression":
      return node.elements.length === 0;
    case "ObjectExpression":
      return node.properties.length === 0;
    case "NewExpression":
      return (
        node.callee.type === "Identifier" && /^(Set|Map)$/.test(node.callee.name) && !node.arguments.length
      );
    default:
      return false;
  }
};

const isSilentStatement = (node: any): boolean => {
  switch (node.type) {
    case "EmptyStatement":
    case "ContinueStatement":
    case "BreakStatement":
      return true;
    case "ReturnStatement":
      return !node.argument || isPlainDefault(node.argument);
    case "ExpressionStatement":
      return (
        node.expression.type === "AssignmentExpression" &&
        node.expression.operator === "=" &&
        isPlainDefault(node.expression.right)
      );
    default:
      return false;
  }
};

/** Whether the catch clause NODE is silent, COMMENTS being the comments inside its body. */
const isSilentCatch = (node: any, comments: any[]): boolean =>
  node.body.body.every(isSilentStatement) && !comments.some((c) => MARK.test(c.value));

/** git ARGS in REPO, its stdout; throws on a failure. */
const git = (repo: string, args: string[]): string =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });

type Base = { sha: string; paths: Set<string> } | null;
const bases = new Map<string, Base>();

/** The trunk of REPO's project (branches.trunk), "main" when no config loads. */
const trunkOf = (repo: string): string => {
  try {
    const path = configIn(repo); // the repo's own, never the environment's
    return path ? loadConfig({ path }).config.branches.trunk : "main";
  } catch (e) {
    console.error(`silent-catch: no config for ${repo}, trunk taken as main: ${(e as Error).message}`);
    return "main";
  }
};

/** REPO's merge-base of HEAD with origin/<trunk>, else <trunk>, and the paths it holds; null with neither. */
const baseOf = (repo: string): Base => {
  if (bases.has(repo)) return bases.get(repo) ?? null;
  let base: Base = null;
  const trunk = trunkOf(repo);
  const ref = firstRef(repo, [`origin/${trunk}`, trunk]);
  if (ref) {
    const sha = git(repo, ["merge-base", ref, "HEAD"]).trim();
    base = { sha, paths: new Set(git(repo, ["ls-tree", "-r", "-z", "--name-only", sha]).split("\0")) };
  } else
    console.error(
      `silent-catch: merge-base ratchet skipped in ${repo}, no origin/${trunk} or ${trunk} to compare HEAD with`,
    );
  bases.set(repo, base);
  return base;
};

/** Every catch clause under NODE, in AST order. */
const catchesIn = (node: any, out: any[] = []): any[] => {
  if (node?.type === "CatchClause") out.push(node);
  for (const [key, value] of Object.entries(node ?? {})) {
    if (key === "parent" || !value || typeof value !== "object") continue;
    for (const child of Array.isArray(value) ? value : [value]) if (child?.type) catchesIn(child, out);
  }
  return out;
};

/** PATH's silent catches at REPO's base, by CONTEXT's parser; null when the base or the file isn't there. */
const countAtBase = (context: Rule.RuleContext, repo: string, path: string): number | null => {
  const base = baseOf(repo);
  if (!base?.paths.has(path)) return null;
  const text = git(repo, ["cat-file", "blob", `${base.sha}:${path}`]);
  const parser: any = context.languageOptions.parser;
  const options = {
    ecmaVersion: "latest",
    sourceType: "module",
    range: true,
    loc: true,
    comment: true,
    tokens: true,
  };
  const ast = parser.parseForESLint ? parser.parseForESLint(text, options).ast : parser.parse(text, options);
  const comments: any[] = ast.comments ?? [];
  return catchesIn(ast).filter((node) =>
    isSilentCatch(
      node,
      comments.filter((c) => c.range[0] >= node.body.range[0] && c.range[1] <= node.body.range[1]),
    ),
  ).length;
};

const silentCatch: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "a catch logs, rethrows or says why it falls back (rule 7)" },
    messages: {
      silent:
        "rule 7, fail loudly: this catch drops the error. Log it, rethrow it, or mark it " +
        "`// fallback: <reason>` inside the catch (a moved or renamed file carries its " +
        "exceptions entry to the new path at the same count; a listed file may not gain a " +
        "silent catch over its count at the trunk's merge-base)",
      over:
        "rule 7, fail loudly: {{found}} silent catches (lines {{lines}}), {{over}} over this file's " +
        "allowance of {{ceiling}}. Log, rethrow or mark `// fallback: <reason>` the new one (the " +
        "allowance is the exceptions list's count, or the count at the trunk's merge-base when lower)",
      stale:
        "rule 7, fail loudly: this file holds {{found}} silent catches, under its exceptions entry of " +
        "{{listed}} and its count at the trunk's merge-base: the entry is stale, {{fix}}",
    },
    schema: [{ type: "object", additionalProperties: { type: "integer", minimum: 1 } }],
  },
  create(context) {
    const path = relative(context.cwd, context.filename).split(sep).join("/");
    const listed: number = (context.options[0] as Record<string, number> | undefined)?.[path] ?? 0;
    const found: any[] = [];
    return {
      CatchClause(node) {
        if (isSilentCatch(node, context.sourceCode.getCommentsInside(node.body))) found.push(node);
      },
      "Program:exit"(program: any) {
        let ceiling = listed;
        const base = found.length <= listed && listed ? countAtBase(context, context.cwd, path) : null;
        if (base !== null) ceiling = Math.min(listed, base);
        if (found.length <= ceiling) {
          // Under its entry and its count at the merge-base: this branch removed catches and
          // left the entry (RISA-3456). Under the entry with the base as low: a merge-from-main's
          // (RISA-2941), passing.
          if (base !== null && found.length < listed && found.length < base)
            context.report({
              loc: program.loc.start,
              messageId: "stale",
              data: {
                found: String(found.length),
                listed: String(listed),
                fix: found.length ? `lower it to ${found.length}` : "delete it",
              },
            });
          return;
        }
        if (!ceiling) {
          for (const node of found) context.report({ node, messageId: "silent" });
          return;
        }
        context.report({
          loc: found[0].loc,
          messageId: "over",
          data: {
            found: String(found.length),
            over: String(found.length - ceiling),
            ceiling: String(ceiling),
            lines: found.map((node) => node.loc.start.line).join(", "),
          },
        });
      },
    };
  },
};

export const plugin = { rules: { "silent-catch": silentCatch } };
