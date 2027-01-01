// What `risa start` starts (test-support/arms-logic-record.ts's harness: each case in a temp project
// of its own, every program it starts a stub, run through the front door, those in BOTH through bin/risa too). Tests ./arms.ts and ./arms-checkout.ts through
// bin/risa and ./cli.ts.
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
import { startsIn } from "../test-support/arms-record.ts";
import { runGroup } from "../test-support/test-temp.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { freshHub, linkHubClients } from "../test-support/test-hub.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { scaledWait } from "../test-support/test-limits.mjs";

/** @typedef {import("../test-support/arms-logic-record.ts").LogicCase} LogicCase */
/** @typedef {import("../test-support/arms-logic-record.ts").Project} Project */

const workOff = machine((f) => ({ repos: [{ path: f.repo, work: false }] }));
const workOn = machine((f) => ({ repos: [{ path: f.repo, work: true }] }));
const selfConfig = (/** @type {any} */ c) => {
  c.tool.self = true;
};
const release = (/** @type {Project} */ f) => join(f.home, ".risa/releases/v9.9.9");

/** The hub's migrations, which a copy of the tool needs to call one. */
const MIGRATIONS = fileURLToPath(new URL("../../db", import.meta.url));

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
    name: "a need this machine lacks",
    want: { code: 1, logged: [gate("x")] },
    args: ["start", "x"],
    env: () => ({ STUB_FLAGS: '{"x":["needs-safari"]}' }),
  },
  {
    name: "this machine named by --on, for a topic kept for another: the argument isn't the worktree script's",
    want: startedX(),
    args: ["start", "--on=galley", "x"],
    env: () => ({ STUB_FLAGS: '{"x":["on-pantry"]}', RISA_MACHINE_NAME: "galley" }),
  },
  { name: "--on with no machine", want: { code: 1 }, args: ["start", "x", "--on"] },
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

/**
 * A start claimed on a hub, and a topic kept for another machine (RISA-6299): the steps' order, by what each leaves.
 * The gate's own rules: hand-start.test.mjs.
 */
describe("start on a project with a store", () => {
  it(
    "claims before the worktree, gives a failed start's claim back, and marks a topic for the machine named",
    async () => {
      const f = project({
        config: (c) => {
          c.name = "bakery";
          c.inbox = { repo: "git@example.invalid:bakery/store.git" };
        },
      });
      linkHubClients(f.repo);
      symlinkSync(MIGRATIONS, join(f.repo, "db"));
      const { url, drop } = await freshHub(join(f.root, "hub"));
      const onHub = async (/** @type {(db: any) => Promise<any>} */ fn) => {
        const db = await connect(url);
        try {
          return await fn(db);
        } finally {
          await db.end();
        }
      };
      const claims = async () =>
        (await onHub((db) => OPS["claims.list"](db, { project: "bakery" }))).claims.map(
          (/** @type {any} */ c) => `${c.topic}:${c.machine}:${c.kind}`,
        );
      let runs = 0;
      const start = async (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) => {
        const r = await runDoor(
          f,
          {
            name: "",
            args: ["start", ...args],
            env: () => ({ RISA_MACHINE_NAME: "galley", RISA_HUB_URL: url, ...env }),
          },
          "cli.ts",
          join(f.root, `hub-${++runs}.log`),
        );
        const ran = [...startsIn(r.out).starts, ...startsIn(r.log).starts];
        const of = (/** @type {string} */ file) =>
          ran.filter((s) => s.file.endsWith(file)).map((s) => s.args);
        return {
          ...r,
          made: of("/commands/new.sh"),
          set: of("/backlog-front.ts").filter((a) => a[1] === "set"),
        };
      };
      try {
        const failed = await start(["rye"], { STUB_NEW_EXIT: "4" });
        expect([failed.code, failed.made], failed.err).toEqual([4, [["prd", "rye"]]]);
        expect(await claims()).toEqual([]);

        const made = await start(["rye"]);
        expect([made.code, made.made], made.err).toEqual([0, [["prd", "rye"]]]);
        expect(await claims()).toEqual(["rye:galley:lane"]);

        const held = await start(["rye"], { RISA_MACHINE_NAME: "pantry" });
        expect([held.code, held.made]).toEqual([1, []]);
        expect(held.err).toContain("galley");

        // The gate by itself, as a rotation that makes a lost worktree again calls it: claimed, then given back.
        const gate = (/** @type {string} */ word) =>
          runGroup("node", [join(f.repo, "loops/commands/hand-start.ts"), word, "corn"], {
            cwd: f.repo,
            encoding: "utf8",
            env: toolChildEnv({
              ...{ PATH: process.env.PATH, HOME: f.home, RISA_MAIN: f.repo },
              ...{ RISA_CONFIG: join(f.repo, "risa.json"), RISA_MACHINE_NAME: "galley", RISA_HUB_URL: url },
            }),
          });
        const claimed = gate("claim");
        expect([claimed.status, claimed.stdout], String(claimed.stderr)).toEqual([0, "claimed\n"]);
        expect((await claims()).sort()).toEqual(["corn:galley:lane", "rye:galley:lane"]);
        expect(gate("give-back").status).toBe(0);
        expect(await claims()).toEqual(["rye:galley:lane"]);

        // Another machine named: its mark, and nothing started here.
        const pantry = {
          ...{ v: 1, machine: "pantry", at: new Date().toISOString(), tags: ["safari"] },
          projects: [{ project: "bakery", ready: true, why: [] }],
        };
        await onHub((db) =>
          OPS["records.put"](db, { kind: "machine", key: "pantry", record: pantry, at: pantry.at }),
        );
        const flags = { STUB_FLAGS: JSON.stringify({ oat: ["needs-safari"] }) };
        const kept = await start(["oat", "--on", "pantry"], flags);
        expect([kept.code, kept.made], kept.err).toEqual([0, []]);
        expect(kept.set).toEqual([["prd", "set", "oat", "flags+=on-pantry"]]);
        // Not named: refused here, naming the machine that offers it.
        const lacks = await start(["oat"], flags);
        expect([lacks.code, lacks.made]).toEqual([1, []]);
        expect(lacks.err).toContain("pantry");
        expect(await claims()).toEqual(["rye:galley:lane"]);

        // Last: a hub that is down is left alone for a while.
        const down = await start(["corn"], { RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet" });
        expect([down.code, down.made]).toEqual([1, []]);
      } finally {
        await drop();
        rmSync(f.root, { recursive: true, force: true });
      }
    },
    scaledWait(120_000),
  );
});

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
