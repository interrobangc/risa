import js from "@eslint/js";
import globals from "globals";
import { KNOWN_EXCEPTIONS, plugin as risa } from "./loops/lint-rules.mjs";

// No *.test.ts: the config has no TypeScript parser, so a .test.ts with type
// syntax would fail lint with a parse error.
const TEST_FILES = ["**/*.test.mjs"];

export default [
  {
    ignores: [
      "node_modules/",
      ".loops/",
      "loops/codex-review.fixtures/",
      "ci/verdict.fixtures/",
      "**/*.scratch.test.mjs",
    ],
  },
  js.configs.recommended,
  {
    languageOptions: { globals: globals.node },
    rules: {
      "no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          caughtErrors: "none",
        },
      ],
    },
  },
  {
    files: TEST_FILES,
    plugins: { risa },
    rules: { "risa/run-group": "error", "risa/fixture-copy": "error" },
  },
  ...Object.entries(KNOWN_EXCEPTIONS)
    .filter(([, paths]) => paths.length > 0)
    .map(([rule, paths]) => ({ files: paths, rules: { [`risa/${rule}`]: "off" } })),
];
