// lint-silent-catch.ts: the ESLint rule risa/silent-catch (rule 7, fail loudly; RISA-2753).
// A catch is silent by shape: empty, or holding only `return`, a return or an assignment
// of a plain default, `continue` or `break`. One with a `// fallback: <reason>` comment
// inside it is deliberate. The rule's one option is the exceptions list (path from the
// repo root → how many silent catches that file may hold), a ceiling: over it every silent
// catch is reported; under it nothing is, so a list made before the trunk lost a catch, or
// a stale entry, never fails a branch and never needs regenerating to land (RISA-2941).
import type { Rule } from "eslint";
import { relative, sep } from "node:path";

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

const silentCatch: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "a catch logs, rethrows or says why it falls back (rule 7)" },
    messages: {
      silent:
        "rule 7, fail loudly: this catch drops the error. Log it, rethrow it, or mark it " +
        "`// fallback: <reason>` inside the catch (a moved or renamed file carries its " +
        "exceptions entry to the new path at the same count)",
    },
    schema: [{ type: "object", additionalProperties: { type: "integer", minimum: 1 } }],
  },
  create(context) {
    const path = relative(context.cwd, context.filename).split(sep).join("/");
    const listed: number = (context.options[0] as Record<string, number> | undefined)?.[path] ?? 0;
    const found: any[] = [];
    return {
      CatchClause(node) {
        if (!node.body.body.every(isSilentStatement)) return;
        if (context.sourceCode.getCommentsInside(node.body).some((c) => MARK.test(c.value))) return;
        found.push(node);
      },
      "Program:exit"() {
        if (found.length > listed) for (const node of found) context.report({ node, messageId: "silent" });
      },
    };
  },
};

export const plugin = { rules: { "silent-catch": silentCatch } };
