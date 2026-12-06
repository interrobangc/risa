import { RuleTester } from "eslint";
import { describe, it } from "vitest";
import { plugin } from "./lint-rules.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: "latest", sourceType: "module" } });

tester.run("run-group", plugin.rules["run-group"], {
  valid: [`import { runGroup } from "./test-temp.mjs";`],
  invalid: [
    { code: `import { spawnSync } from "node:child_process";`, errors: [{ messageId: "runGroup" }] },
    { code: `const cp = require("child_process");`, errors: [{ messageId: "runGroup" }] },
  ],
});

tester.run("fixture-copy", plugin.rules["fixture-copy"], {
  valid: [`cpSync(src, dest);`],
  invalid: [
    { code: `cpSync(join(ROOT, "loops"), dest);`, errors: [{ messageId: "fixtureCopy" }] },
    { code: `copyFileSync("backlog/x.mjs", d);`, errors: [{ messageId: "fixtureCopy" }] },
  ],
});
