import js from "@eslint/js";
import globals from "globals";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { KNOWN_EXCEPTIONS, plugin as risa } from "./loops/lint-rules.mjs";

// No *.test.ts: tests stay .mjs (AGENTS.md).
const TEST_FILES = ["**/*.test.mjs"];

// The .ts parser, with no new dependency: Node strips the types to whitespace
// (tsconfig's erasableSyntaxOnly keeps every .ts strippable), so every position
// holds, and ESLint's own espree parses what is left. A value import used only
// as a type reads as unused, as verbatimModuleSyntax wants it (`import type`).
const espree = createRequire(createRequire(import.meta.url).resolve("eslint"))("espree");
const tsParser = {
  meta: { name: "risa-strip-types" },
  parse: (code, options) =>
    espree.parse(stripTypeScriptTypes(code, { mode: "strip" }), {
      ...options,
      ecmaVersion: "latest",
      sourceType: "module",
      range: true,
      loc: true,
      comment: true,
      tokens: true,
    }),
};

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
  { files: ["**/*.ts"], languageOptions: { parser: tsParser } },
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
