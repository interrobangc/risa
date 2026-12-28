// What `risa start` starts (test-support/arms-logic-record.ts's harness: each case in a temp project
// of its own, every program it starts a stub, run through the front door, those in BOTH through bin/risa too). Tests ./arms.ts and ./arms-checkout.ts through
// bin/risa and ./cli.ts.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  installTool,
  listed,
  machine,
  nvmrc,
  project,
  runCases,
  runDoor,
} from "../test-support/arms-logic-record.ts";
import { scaledWait } from "../test-support/test-limits.mjs";

/** @typedef {import("../test-support/arms-logic-record.ts").LogicCase} LogicCase */
/** @typedef {import("../test-support/arms-logic-record.ts").Project} Project */

const workOff = machine((f) => ({ repos: [{ path: f.repo, work: false }] }));
const workOn = machine((f) => ({ repos: [{ path: f.repo, work: true }] }));
const selfConfig = (/** @type {any} */ c) => {
  c.tool.self = true;
};
const release = (/** @type {Project} */ f) => join(f.home, ".risa/releases/v9.9.9");

const SKEPTIC_DIR = "<root>/repo/.loops/.skeptic";
/** The design gate's start from FROM for ARG, given the skeptic folder DIR. */
const gate = (/** @type {string} */ arg, from = "repo", env = {}) => [
  "loops/commands/skeptic-front.ts",
  from,
  "gate",
  arg,
  { RISA_SKEPTIC_DIR: SKEPTIC_DIR, ...env },
];
/** The worktree script's start from FROM, its arguments after prd. */
const made = (/** @type {string} */ from, /** @type {any[]} */ ...rest) => [
  "loops/commands/new.sh",
  from,
  "prd",
  ...rest,
];
/** A start that passed the gate and made topic x's worktree, from FROM, ENV given both. */
const startedX = (from = "repo", env = {}) => ({
  code: 0,
  started: [made(from, "x", env)],
  logged: [gate("x", from, env)],
});

/** @type {LogicCase[]} */
const START = [
  { name: "no topic", want: { code: 1 }, args: ["start"], stderrSet: true },
  { name: "the work switch off", want: { code: 3 }, args: ["start", "x"], env: workOff },
  {
    name: "the work switch off, from a worktree",
    want: { code: 3 },
    args: ["start", "x"],
    at: "wt",
    env: workOff,
  },
  {
    name: "the work switch on",
    want: startedX("repo", { RISA_CONFIG: "<root>/repo/risa.json" }),
    args: ["start", "x"],
    env: workOn,
  },
  {
    name: "the work switch on, from a worktree",
    want: startedX("repo/.loops/t", { RISA_CONFIG: "<root>/repo/.loops/t/risa.json" }),
    args: ["start", "x"],
    at: "wt",
    env: workOn,
  },
  {
    name: "off by the tool.self default",
    want: { code: 3 },
    args: ["start", "x"],
    env: listed,
    config: selfConfig,
  },
  {
    name: "off by the tool.self default, from a worktree",
    want: { code: 3 },
    args: ["start", "x"],
    at: "wt",
    env: listed,
    config: selfConfig,
  },
  {
    // No start: the orchestrator's command printed for the user.
    name: "the topic's worktree exists",
    want: { code: 0, launch: ["hint", "repo/.loops/t", "prd-t", "opus", ["orchestrator", "t"]] },
    args: ["start", "t", "a"],
  },
  {
    name: "a folder at the topic's place that isn't a worktree, holding a file (RISA-2232)",
    want: { code: 1 },
    args: ["start", "x"],
    setup: (f) => {
      mkdirSync(join(f.repo, ".loops/x"), { recursive: true });
      writeFileSync(join(f.repo, ".loops/x/notes.txt"), "mine\n");
    },
  },
  {
    name: "a topic with a path in it, refused before any folder is cleared (PR #574)",
    want: { code: 1 },
    args: ["start", "../outside"],
    setup: (f) => mkdirSync(join(f.repo, "outside/node_modules/p"), { recursive: true }),
  },
  {
    name: "the gate passes",
    want: { code: 0, started: [made("repo", "x", "a b", "")], logged: [gate("x")] },
    args: ["start", "x", "a b", ""],
  },
  {
    name: "the gate refuses",
    want: { code: 1, logged: [gate("x")] },
    args: ["start", "x", "a"],
    env: () => ({ STUB_GATE: "refuse" }),
  },
  {
    // The gate is asked about the topic started, not --by-user (RISA-2989).
    name: "the gate refuses, --by-user first",
    want: { code: 0, started: [made("repo", "x", "a")], logged: [gate("x")] },
    args: ["start", "--by-user", "x", "a"],
    env: () => ({ STUB_GATE: "refuse" }),
  },
  {
    name: "the gate refuses, --by-user last",
    want: { code: 0, started: [made("repo", "x", "a")], logged: [gate("x")] },
    args: ["start", "x", "a", "--by-user"],
    env: () => ({ STUB_GATE: "refuse" }),
  },
  {
    name: "the gate fails silent",
    want: { code: 1, logged: [gate("x")] },
    args: ["start", "x"],
    env: () => ({ STUB_GATE: "silent" }),
  },
  {
    name: "RISA_SKEPTIC_DIR preset",
    want: startedX("repo", { RISA_SKEPTIC_DIR: "<root>/skeptic-dir" }),
    args: ["start", "x"],
    env: (f) => ({ RISA_SKEPTIC_DIR: join(f.root, "skeptic-dir") }),
  },
  {
    name: "RISA_SKEPTIC_DIR preset empty",
    want: { code: 0, started: [made("repo", "x", { RISA_SKEPTIC_DIR: "" })], logged: [gate("x")] },
    args: ["start", "x"],
    env: () => ({ RISA_SKEPTIC_DIR: "" }),
  },
  {
    name: "an installed copy",
    want: { ...startedX("repo", { RISA_CONFIG: "<root>/repo/risa.json" }), installed: true },
    args: ["start", "x"],
    env: listed,
    tool: release,
    setup: (f) => installTool(release(f)),
  },
  {
    name: "a folder removed after the shell entered it",
    want: startedX("repo", { RISA_GONE_CWD: "<root>/repo/gone" }),
    args: ["start", "x"],
    at: "gone",
  },
  {
    name: "an .nvmrc naming another Node",
    want: { ...startedX(), first: "v23.1.0" },
    args: ["start", "x"],
    setup: nvmrc("23"),
  },
  {
    name: "an .nvmrc naming a Node not installed",
    want: startedX(),
    args: ["start", "x"],
    setup: nvmrc("19"),
  },
];

describe("start with a path for a topic (PR #574)", () => {
  it(
    "refuses it before clearing a node_modules-only folder outside .loops, through both doors",
    async () => {
      const c = /** @type {LogicCase} */ (START.find((x) => x.args[1] === "../outside"));
      const f = project({});
      c.setup?.(f);
      try {
        for (const door of ["risa", "cli.ts"]) {
          const r = /** @type {any} */ (await runDoor(f, c, door, join(f.root, `${door}.log`)));
          expect(r.code).toBe(1);
          expect(existsSync(join(f.repo, "outside/node_modules/p"))).toBe(true);
        }
      } finally {
        rmSync(f.root, { recursive: true, force: true });
      }
    },
    scaledWait(60_000),
  );
});

/** Run through bin/risa too: arguments with a space and an empty one, a config found from a worktree, an installed copy, a folder that is gone. */
/** @type {[string, ...string[]]} */
const BOTH = [
  "the gate passes",
  "the work switch on, from a worktree",
  "an installed copy",
  "a folder removed after the shell entered it",
];

describe("what start starts", () => {
  it(
    "each case starts what it should, those in BOTH the same through bin/risa",
    async () => {
      await runCases("start", START, BOTH);
    },
    scaledWait(120_000),
  );
});
