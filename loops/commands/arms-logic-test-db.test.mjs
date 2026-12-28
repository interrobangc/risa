// What `risa test-db` starts (test-support/arms-logic-record.ts's harness: each case in a temp project
// of its own, every program it starts a stub, run through the front door, those in BOTH through bin/risa too). Tests ./arms.ts and ./arms-checkout.ts through
// bin/risa and ./cli.ts.
import { describe, it } from "vitest";
import { nvmrc, runCases } from "../test-support/arms-logic-record.ts";
import { scaledWait } from "../test-support/test-limits.mjs";

/** @typedef {import("../test-support/arms-logic-record.ts").LogicCase} LogicCase */

/** The hook: reads STUB_HOOK_VAR (unset: what the strict options make of it), then the script. */
const HOOK = `printf 'hook var %s\\n' "$STUB_HOOK_VAR"; bash tools/test-db.sh`;

const withHook = (/** @type {any} */ c) => {
  c.hooks.testDb = HOOK;
};

/** The testDb hook's start with ARGS: its script run from the main checkout, the variable it read set. */
const hooked = (/** @type {string[]} */ ...args) => ({
  code: 0,
  started: [["tools/test-db.sh", "repo", ...args]],
  lines: ["hook var set"],
});

/** @type {LogicCase[]} */
const TEST_DB = [
  { name: "no hook in the config", want: { code: 127 }, args: ["test-db", "use"] },
  { name: "no hook in the config, the other spelling", want: { code: 127 }, args: ["testdb", "use"] },
  {
    name: "use with no name, in a worktree",
    want: hooked("use", "t"),
    args: ["test-db", "use"],
    at: "wt",
    config: withHook,
  },
  {
    name: "create with no name, in a worktree",
    want: hooked("create", "t"),
    args: ["test-db", "create"],
    at: "wt",
    config: withHook,
  },
  {
    name: "the other spelling, in a worktree",
    want: hooked("use", "t"),
    args: ["testdb", "use"],
    at: "wt",
    config: withHook,
  },
  {
    name: "use with no name, in the main checkout",
    want: hooked("use"),
    args: ["test-db", "use"],
    config: withHook,
  },
  {
    name: "create with no name, in the main checkout",
    want: hooked("create"),
    args: ["test-db", "create"],
    config: withHook,
  },
  {
    name: "use with a name",
    want: hooked("use", "other"),
    args: ["test-db", "use", "other"],
    at: "wt",
    config: withHook,
  },
  { name: "another word", want: hooked("drop"), args: ["test-db", "drop"], at: "wt", config: withHook },
  {
    name: "from a subfolder",
    want: hooked("status", "a b", ""),
    args: ["test-db", "status", "a b", ""],
    at: "sub",
    config: withHook,
  },
  {
    name: "stdin passed, the exit code returned",
    want: { ...hooked("load"), code: 3, lines: ["hook var set", "stdin line one", "stdin line two"] },
    args: ["test-db", "load"],
    config: withHook,
    stdin: "line one\nline two\n",
    env: () => ({ STUB_HOOK_EXIT: "3" }),
  },
  {
    // The hook runs under the strict options: an unset variable stops it before its script.
    name: "the hook reading an unset variable",
    want: { code: 1 },
    args: ["test-db", "status"],
    config: withHook,
    env: () => ({ STUB_HOOK_VAR: undefined }),
  },
  {
    name: "an .nvmrc naming another Node",
    want: { ...hooked("status"), first: "v23.1.0" },
    args: ["test-db", "status"],
    config: withHook,
    setup: nvmrc("23"),
  },
  {
    name: "an .nvmrc naming a Node not installed",
    want: hooked("status"),
    args: ["test-db", "status"],
    config: withHook,
    setup: nvmrc("19"),
  },
];

/** Run through bin/risa too: arguments with a space and an empty one, stdin and the exit code. */
/** @type {[string, ...string[]]} */
const BOTH = ["from a subfolder", "stdin passed, the exit code returned"];

describe("what test-db starts", () => {
  it(
    "each case starts what it should, those in BOTH the same through bin/risa",
    async () => {
      await runCases("test-db", TEST_DB, BOTH);
    },
    scaledWait(120_000),
  );
});
