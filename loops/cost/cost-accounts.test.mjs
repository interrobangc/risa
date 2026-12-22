// cost.ts across every Claude account on the machine (RISA-1891): logRoots reads
// a fixture machine.json (RISA_MACHINE_CONFIG) naming two accounts and a repo's
// claudeConfigDir, the current account a temp CLAUDE_CONFIG_DIR; the hub is an injected
// call, or a dead port where the CLI must fail before reaching it. Every transcript here
// is made up.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collect, logRoots, writeLedger } from "./cost.ts";
import { projectFolder } from "../test-support/transcripts.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const OPUS = "claude-opus-5-5";
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";

const reply = (/** @type {string} */ id, branch = "") =>
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-01T10:00:00Z",
    ...(branch ? { gitBranch: branch } : {}),
    message: {
      id,
      model: OPUS,
      role: "assistant",
      usage: {
        input_tokens: 1,
        output_tokens: 2,
        cache_read_input_tokens: 3,
        cache_creation_input_tokens: 4,
      },
    },
  });
const user = (/** @type {string} */ branch) =>
  JSON.stringify({ type: "user", gitBranch: branch, message: { role: "user", content: "go" } });
const put = (/** @type {string} */ path, /** @type {string} */ text) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

/** A hub that holds no rows and takes every put, recording the puts. */
const emptyHub = () => {
  /** @type {any[]} */
  const puts = [];
  const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
    if (op === "cost.put") {
      puts.push(args);
      return { put: args.rows.length };
    }
    return [];
  };
  return { hub, puts };
};

describe("every account's transcripts", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  /** @type {Record<string, string>} */ let dirs;
  /** @type {NodeJS.ProcessEnv} */ let env;
  const folder = (/** @type {string} */ projects, /** @type {string} */ worktree) =>
    join(projects, projectFolder(join(main, ".loops", worktree)));

  beforeAll(() => {
    root = tempDir("cost-accounts-");
    main = join(root, "main.repo");
    const home = join(root, "home");
    mkdirSync(main, { recursive: true });
    dirs = {
      main: join(home, ".claude", "projects"),
      work: join(root, "work", "projects"),
      repo: join(root, "repo-claude", "projects"),
    };
    for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
    const machine = join(root, "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({
        accounts: [
          { name: "main", dir: "~/.claude" },
          { name: "work", dir: join(root, "work") },
          { name: "spare", dir: join(root, "spare") },
        ],
        repos: [{ path: main, claudeConfigDir: { orchestrator: join(root, "repo-claude") } }],
      }),
    );
    env = {
      ...process.env,
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      RISA_MACHINE_CONFIG: machine,
    };
    delete env.RISA_CLAUDE_PROJECTS;
    delete env.RISA_HUB_URL;
    // The orchestrator ran on both accounts; o1 is in both (a --continue copy across them).
    put(join(folder(dirs.main, "demo"), "s1.jsonl"), [user("prd/demo"), reply("o1"), reply("o2")].join("\n"));
    put(join(folder(dirs.work, "demo"), "s2.jsonl"), [user("prd/demo"), reply("o1"), reply("o3")].join("\n"));
    put(join(folder(dirs.work, "demo-1"), "r.jsonl"), [user("slice/demo/1"), reply("r1")].join("\n"));
    put(join(folder(dirs.repo, "plan-demo"), "p.jsonl"), [user("plan/demo"), reply("p1")].join("\n"));
    // A topic whose transcripts are on the second account alone.
    put(join(folder(dirs.work, "other"), "x.jsonl"), [user("prd/other"), reply("x1")].join("\n"));
  });

  afterAll(() => removeTemp(root));

  /** The projects folders read, those of the one program that keeps some. @param {NodeJS.ProcessEnv} e */
  const foldersOf = (e) =>
    logRoots(e)
      .filter((r) => r.cli === "claude")
      .map((r) => r.dir);

  it("reads each account's and the repo's projects folder once, a missing one left out", () => {
    // The current account is the main one: read once; the spare account has no folder.
    expect(foldersOf(env)).toEqual([dirs.main, dirs.work, dirs.repo]);
  });

  it("RISA_CLAUDE_PROJECTS reads that folder alone", () => {
    expect(foldersOf({ ...env, RISA_CLAUDE_PROJECTS: dirs.work })).toEqual([dirs.work]);
  });

  it("no machine config reads the current account's folder alone", () => {
    expect(foldersOf({ ...env, RISA_MACHINE_CONFIG: "" })).toEqual([dirs.main]);
  });

  it("the report totals a topic split across accounts, a message on both counting once", () => {
    const { hub } = emptyHub();
    const { rows } = collect(main, "fixture", { topic: "demo", env, hub });
    expect(rows.map((r) => [r.id, r.line]).sort()).toEqual([
      ["o1", "orchestration"],
      ["o2", "orchestration"],
      ["o3", "orchestration"],
      ["p1", "planning"],
      ["r1", "slice 1"],
    ]);
    const all = collect(main, "fixture", { env, hub });
    expect([...new Set(all.rows.map((r) => r.topic))].sort()).toEqual(["demo", "other"]);
  });

  it("writeLedger puts a topic's rows from both accounts", () => {
    const { hub, puts } = emptyHub();
    expect(writeLedger(main, "fixture", "demo", { env, hub })).toBe(5);
    expect(puts.flatMap((p) => p.rows.map((/** @type {any} */ r) => r.id)).sort()).toEqual([
      "o1",
      "o2",
      "o3",
      "p1",
      "r1",
    ]);
  });

  it("a broken machine config fails the report and the ledger, naming it", () => {
    const broken = join(root, "broken.json");
    writeFileSync(broken, "{ not json");
    expect(() => logRoots({ ...env, RISA_MACHINE_CONFIG: broken })).toThrow(
      // Its name, not its class: vitest loads the module once more for the adapters, which node requires.
      expect.objectContaining({ name: "MachineConfigError" }),
    );
    const e = { ...env, RISA_MACHINE_CONFIG: broken, RISA_MAIN: main, RISA_HUB_URL: DEAD };
    for (const args of [["report", "demo"], ["report"], ["ledger", "demo"]]) {
      const r = spawnSync(process.execPath, [join(HERE, "cost.ts"), ...args], {
        encoding: "utf8",
        env: e,
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(broken);
    }
  });
});
