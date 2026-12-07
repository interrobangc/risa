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
  valid: [
    `cpSync(src, dest);`,
    `for (const d of ["bin", "ci"]) cpSync(join(HERE, d), join(repo, d));`,
    `for (const recursive of ["loops"]) {} cpSync(a, b, { recursive: true });`,
    `for (const recursive of ["loops"]) cpSync(a, b, { recursive: true });`,
    `for (const d of ["loops"]) cpSync(x.d, y);`,
    `copyLoops(repo, { roots: ["loops/dispatch.mjs"] });`,
    `const BIN = join(ROOT, "bin"); cpSync(BIN, join(repo, "bin"));`,
    `cpSync(\`\${ROOT}/ci/x.mjs\`, dest);`,
    {
      code: `const HERE = import.meta.dirname; cpSync(join(HERE, "../ci/x.mjs"), d);`,
      filename: "loops/x.test.mjs",
    },
    { code: `const HERE = import.meta.dirname; cpSync(join(HERE, "x.mjs"), d);`, filename: "ci/x.test.mjs" },
    { code: `cpSync(join(import.meta.dirname, "fixture-project"), d);`, filename: "loops/x.test.mjs" },
    {
      code: `cpSync(join(dirname(dirname(fileURLToPath(import.meta.url))), "ci"), d);`,
      filename: "loops/x.test.mjs",
    },
  ],
  invalid: [
    { code: `cpSync(join(ROOT, "loops"), dest);`, errors: [{ messageId: "fixtureCopy" }] },
    { code: `copyFileSync("backlog/x.mjs", d);`, errors: [{ messageId: "fixtureCopy" }] },
    {
      code: `for (const d of ["bin", "loops", "ci"]) cpSync(join(HERE, d), join(repo, d));`,
      errors: [{ messageId: "fixtureCopy" }],
    },
    { code: `for (const d of ["loops"]) cpSync(x[d], y);`, errors: [{ messageId: "fixtureCopy" }] },
    { code: `for (const d of ["loops"]) cpSync(join(r, d), y);`, errors: [{ messageId: "fixtureCopy" }] },
    { code: `copyFileSync(\`\${ROOT}/loops/x.mjs\`, d);`, errors: [{ messageId: "fixtureCopy" }] },
    {
      code: `const LOOPS = join(ROOT, "loops"); cpSync(LOOPS, d, { recursive: true });`,
      errors: [{ messageId: "fixtureCopy" }],
    },
    {
      code: `const HERE = dirname(fileURLToPath(import.meta.url)); copyFileSync(join(HERE, "x.mjs"), d);`,
      filename: "loops/x.test.mjs",
      errors: [{ messageId: "fixtureCopy" }],
    },
    {
      code: `cpSync(join(import.meta.dirname, "x.mjs"), d);`,
      filename: "backlog/x.test.mjs",
      errors: [{ messageId: "fixtureCopy" }],
    },
    {
      code: `import { HERE } from "./dispatch-fixture.mjs"; cpSync(join(HERE, "lander.mjs"), d);`,
      filename: "loops/x.test.mjs",
      errors: [{ messageId: "fixtureCopy" }],
    },
  ],
});
