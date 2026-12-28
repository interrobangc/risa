// What `risa tier` starts (test-support/arms-logic-record.ts's harness: each case in a temp project
// of its own, every program it starts a stub, run through the front door, those in BOTH through bin/risa too). Tests ./arms.ts through
// bin/risa and ./cli.ts.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";
import { git, listed, machine, nvmrc, runCases } from "../test-support/arms-logic-record.ts";
import { scaledWait } from "../test-support/test-limits.mjs";

/** @typedef {import("../test-support/arms-logic-record.ts").LogicCase} LogicCase */

const unlisted = machine((f) => {
  mkdirSync(join(f.root, "elsewhere"), { recursive: true });
  return { repos: [{ path: join(f.root, "elsewhere") }] };
});
const broken = machine(() => "{ this is not json\n");

/** The backlog's row list, read from the main checkout. */
const rows = (env = {}) => ["loops/commands/backlog-front.ts", "repo", "prd", "list", "--json", env];
/** The plan checker asked for a tier from FROM against BASE, then REST (the branch, --standing). */
const propose = (/** @type {string} */ from, /** @type {string} */ base, /** @type {any[]} */ ...rest) => [
  "loops/check-plan.mjs",
  from,
  ...["--propose", "--repo", "repo", "--base", base, "--head", "<sha>"],
  ...rest,
];
const WT = "repo/.loops/t";
const BRANCH = ["--branch", "topic/t"];
/** A tier proposed in the topic's worktree against main, the row list read first. */
const proposed = (/** @type {any[]} */ ...rest) => ({
  code: 0,
  logged: [rows(), propose(WT, "main", ...BRANCH, ...rest)],
});

/** @type {LogicCase[]} */
const TIER = [
  {
    name: "--base with a ref",
    want: { code: 0, logged: [rows(), propose(WT, "some/ref", ...BRANCH)] },
    args: ["tier", "--base", "some/ref"],
    at: "wt",
  },
  { name: "--base with no value", want: { code: 1 }, args: ["tier", "--base"], at: "wt", stderrSet: true },
  { name: "an unknown flag", want: { code: 1 }, args: ["tier", "--bogus"], at: "wt" },
  { name: "outside a git worktree", want: { code: 1 }, args: ["tier"], at: "outside" },
  {
    name: "the topic's row standing",
    want: proposed("--standing"),
    args: ["tier"],
    at: "wt",
    env: () => ({ STUB_ROWS: "standing" }),
  },
  { name: "the topic's row not standing", want: proposed(), args: ["tier"], at: "wt" },
  {
    // The row list failing reads as the row standing.
    name: "the row list failing",
    want: proposed("--standing"),
    args: ["tier"],
    at: "wt",
    env: () => ({ STUB_ROWS: "fail" }),
  },
  {
    name: "a machine config listing the project",
    want: {
      code: 0,
      logged: [
        rows({ RISA_CONFIG: "<root>/repo/risa.json" }),
        propose(WT, "main", ...BRANCH, { RISA_CONFIG: "<root>/repo/.loops/t/risa.json" }),
      ],
    },
    args: ["tier"],
    at: "wt",
    env: listed,
  },
  {
    name: "a machine config not listing the project",
    want: proposed(),
    args: ["tier"],
    at: "wt",
    env: unlisted,
  },
  {
    name: "RISA_CONFIG pinned, the project listed",
    want: {
      code: 0,
      logged: [
        rows({ RISA_CONFIG: "<root>/repo/risa.json" }),
        propose(WT, "main", ...BRANCH, { RISA_CONFIG: "<root>/repo/risa.json" }),
      ],
    },
    args: ["tier"],
    at: "wt",
    env: (f) => ({ ...listed(f), RISA_CONFIG: join(f.repo, "risa.json") }),
  },
  { name: "a machine config that doesn't load", want: { code: 2 }, args: ["tier"], at: "wt", env: broken },
  {
    // Proposed for the branch it lands, its row read: a standing topic's cap holds there too (RISA-4996).
    name: "in a landing's own worktree, the row standing",
    want: {
      code: 0,
      logged: [rows(), propose("repo/.loops/.land-t", "main", ...BRANCH, "--standing")],
    },
    args: ["tier"],
    at: ".loops/.land-t",
    env: () => ({ STUB_ROWS: "standing" }),
    setup: (f) =>
      git(
        f.repo,
        "worktree",
        "add",
        "-q",
        "-b",
        "landing/topic/t",
        join(f.repo, ".loops/.land-t"),
        "topic/t",
      ),
  },
  {
    name: "a branch without the topic prefix",
    want: { code: 0, logged: [propose("repo", "main", "--branch", "main")] },
    args: ["tier"],
  },
  {
    name: "detached",
    want: { code: 0, logged: [propose("repo/.loops/d", "main")] },
    args: ["tier"],
    at: ".loops/d",
    setup: (f) => git(f.repo, "worktree", "add", "-q", "--detach", join(f.repo, ".loops/d")),
  },
  {
    // As while a landing's checks run: which branch it is of is told by name.
    name: "detached, a landing's branch named, the row standing",
    want: { code: 0, logged: [rows(), propose("repo/.loops/d", "main", ...BRANCH, "--standing")] },
    args: ["tier"],
    at: ".loops/d",
    env: () => ({ STUB_ROWS: "standing", RISA_LANDING_BRANCH: "topic/t" }),
    setup: (f) => git(f.repo, "worktree", "add", "-q", "--detach", join(f.repo, ".loops/d"), "topic/t"),
  },
  {
    name: "the checker failing",
    want: { ...proposed(), code: 1 },
    args: ["tier"],
    at: "wt",
    env: () => ({ STUB_PLAN: "fail" }),
  },
  {
    name: "uncommitted changes",
    want: proposed(),
    args: ["tier"],
    at: "wt",
    setup: (f) => writeFileSync(join(f.wt, "scratch.txt"), "x\n"),
  },
  {
    name: "TRUNK set",
    want: {
      code: 0,
      logged: [
        rows({ TRUNK: "release-base" }),
        propose(WT, "release-base", ...BRANCH, { TRUNK: "release-base" }),
      ],
    },
    args: ["tier"],
    at: "wt",
    env: () => ({ TRUNK: "release-base" }),
  },
  {
    name: "an .nvmrc naming another Node",
    want: { ...proposed(), first: "v23.1.0" },
    args: ["tier"],
    at: "wt",
    setup: nvmrc("23"),
  },
  {
    name: "an .nvmrc naming a Node not installed",
    want: proposed(),
    args: ["tier"],
    at: "wt",
    setup: nvmrc("19"),
  },
];

/** Run through bin/risa too: a plain run, and a machine config its launch reads first and can't. */
/** @type {[string, ...string[]]} */
const BOTH = ["the topic's row not standing", "a machine config that doesn't load"];

describe("what tier starts", () => {
  it(
    "each case starts what it should, those in BOTH the same through bin/risa",
    async () => {
      await runCases("tier", TIER, BOTH);
    },
    scaledWait(120_000),
  );
});
