import { RuleTester } from "eslint";
import { describe, it } from "vitest";
import { plugin } from "./lint-silent-catch.ts";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: "latest", sourceType: "module" } });

/** A function whose one catch holds BODY, in a loop so continue and break parse. */
const caught = (body) => `function f() { let x; for (;;) { try { g(); } catch (e) { ${body} } } }`;
const silent = { messageId: "silent" };

/** A listed file: two silent catches allowed in loops/a.mjs. */
const listed = (count, extra = {}) => ({
  code: Array(count).fill("try { g(); } catch {}").join("\n") || "g();",
  filename: "loops/a.mjs",
  options: [{ "loops/a.mjs": 2 }],
  ...extra,
});

tester.run("silent-catch", plugin.rules["silent-catch"], {
  valid: [
    caught("log(e);"),
    caught("return fallback(e);"),
    caught("if (e.code) return null;"),
    caught("throw e;"),
    caught("x = e; return null;"),
    caught("return [e];"),
    caught("return new Set([1]);"),
    caught("// fallback: missing file is normal\n return null;"),
    caught("/* fallback: missing file is normal */"),
    listed(2),
  ],
  invalid: [
    ...[
      "",
      "return;",
      "return null;",
      "return undefined;",
      "return [];",
      "return {};",
      "return new Set();",
      "return new Map();",
      "return false;",
      "return -1;",
      "x = null;",
      "x = []; return;",
      "continue;",
      "break;",
      "// the file may be gone\n return null;",
      "// fallback:\n return null;",
      "// fallback:\n // next line\n return null;",
    ].map((body) => ({ code: caught(body), errors: [silent] })),
    listed(3, { errors: [silent, silent, silent] }),
    listed(1, { errors: [{ messageId: "lower", data: { count: "1", listed: "2" } }] }),
    listed(0, { errors: [{ messageId: "drop", data: { listed: "2" } }] }),
  ],
});
