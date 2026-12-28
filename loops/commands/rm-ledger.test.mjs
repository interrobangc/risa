// rm.sh keeps a topic's cost ledger on the hub (commands/cost-front.ts, RISA-560; cost-measure slice 3,
// RISA-1542): against a throwaway repo with the loops scripts and the migrations copied in
// (commands/stack.test.mjs's rm fixtures, with no stack or testDb hooks), a made-up transcript under
// RISA_CLAUDE_PROJECTS and a hub for this file (freshHub: the test Postgres, else a `pglite:` folder), rm of a prd/<t> worktree
// puts one cost row per assistant message on the hub, dated, and writes no .loops/.cost
// file; a dead hub (nothing on port 1) refuses a prd/ worktree's rm, removing nothing, and
// leaves a slice's alone; the hub named by the machine config alone is found the same; no hub configured at all removes it, the ledger not recorded.
// Projects, topics and transcripts are fictional.
// Tests ./rm.sh (the rm command).
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { FIXTURE_CONFIG, fixtureTierData, stubHookConfig } from "../test-support/config-fixture.mjs";
import { projectFolder } from "../test-support/transcripts.ts";
import { costRows } from "../usage/door.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "../test-support/test-loops-files.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

const HERE = new URL("..", import.meta.url).pathname;
const NODE_MODULES = fileURLToPath(new URL("../../node_modules", import.meta.url));
const PROJECT = loadConfig({ path: FIXTURE_CONFIG }).config.name;
const PREFIX = `${PROJECT.toUpperCase().replace(/-/g, "_")}_`;
const INHERITED = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith(PREFIX) && k !== "RISA_HUB_URL"),
);
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const OPUS = "claude-opus-5-5";
const HAIKU = "claude-haiku-5-5";
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";

/** An assistant line of message ID on BRANCH at time AT. */
const reply = (id, model, output, branch, at) =>
  JSON.stringify({
    type: "assistant",
    gitBranch: branch,
    timestamp: at,
    message: {
      id,
      model,
      role: "assistant",
      usage: {
        input_tokens: 10,
        output_tokens: output,
        cache_read_input_tokens: 100,
        cache_creation_input_tokens: 5,
      },
    },
  });

let root, main, loops, projects, hubUrl, env;
let dropHub = async () => {};
beforeAll(async () => {
  root = realpathSync(tempDir("rm-ledger-test-"));
  main = join(root, "repo");
  loops = join(main, ".loops");
  projects = join(root, "projects");
  const bin = join(root, "bin");
  mkdirSync(bin);
  mkdirSync(projects);
  // The hub client package, where the copied loops/ resolve it (above the repo).
  symlinkSync(NODE_MODULES, join(root, "node_modules"));
  writeFileSync(join(bin, "pnpm"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(main, "config", k, v);
  mkdirSync(join(main, "loops"), { recursive: true });
  for (const f of readdirSync(HERE).filter(loopsCopyFilter))
    copyFileSync(join(HERE, f), join(main, "loops", f));
  copyLoopsFolders(join(main, "loops"));
  copyBacklog(main);
  cpSync(join(HERE, "../db/migrations"), join(main, "db/migrations"), { recursive: true });
  // The sample config with no stack or testDb hooks: rm skips those steps.
  const config = stubHookConfig(main, { copy: true });
  const raw = JSON.parse(readFileSync(config, "utf8"));
  for (const h of Object.keys(raw.hooks)) if (/^stack|^testDb$/.test(h)) delete raw.hooks[h];
  writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
  const ciDir = join(HERE, "../ci");
  mkdirSync(join(main, "ci"), { recursive: true });
  for (const f of ["outstanding.mjs", "tier-data.mjs"]) copyFileSync(join(ciDir, f), join(main, "ci", f));
  fixtureTierData(main);
  writeFileSync(join(main, ".gitignore"), ".loops/\n.sample-*\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: init");
  mkdirSync(loops);
  ({ url: hubUrl, drop: dropHub } = await freshHub(join(root, "hub")));
  env = {
    ...INHERITED,
    ...compileCache(root),
    HOME: root,
    PATH: `${bin}:${process.env.PATH}`,
    TRUNK: "dev",
    RISA_CONFIG: config,
    RISA_MACHINE_CONFIG: join(root, "no-machine.json"),
    RISA_CLAUDE_PROJECTS: projects,
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
    RISA_SESSIONS_DIR: join(root, "sessions"),
    RISA_HUB_URL: hubUrl,
    BACKLOG_BY: "",
  };
  delete env.RISA_MAIN;
  delete env.RISA_CONFIG_FOUND;
});
afterAll(() => removeTemp(root));
afterAll(() => dropHub());

const run = (script, args, e = env) => {
  const r = runGroup(
    script.endsWith(".sh") ? "bash" : process.execPath,
    [join(main, "loops", script), ...args],
    { cwd: main, encoding: "utf8", env: e },
  );
  return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
};

/** A worktree on BRANCH with one session transcript of two messages (m1 streamed twice). */
const worktreeWithTranscript = (name, branch = `prd/${name}`) => {
  git(main, "branch", branch);
  git(main, "worktree", "add", "-q", join(loops, name), branch);
  const folder = join(projects, projectFolder(join(loops, name)));
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "s1.jsonl"),
    [
      reply(`${name}-m1`, OPUS, 1, branch, "2026-11-28T09:00:00.000Z"),
      reply(`${name}-m1`, OPUS, 7, branch, "2026-11-28T09:00:05.000Z"),
      reply(`${name}-m2`, HAIKU, 3, branch, "2026-11-29T23:30:00.000Z"),
    ].join("\n") + "\n",
  );
  return folder;
};

/** The hub rows of TOPIC, read straight off the hub. */
const stored = (topic) => costRows(PROJECT, { topic }, { env: { ...INHERITED, RISA_HUB_URL: hubUrl } });

describe("rm.sh keeps the cost ledger on the hub (RISA-560, RISA-1542)", () => {
  it(
    "puts one dated hub row per assistant message before removing a prd/ worktree, and no file",
    () => {
      worktreeWithTranscript("t");
      const r = run("commands/rm.sh", ["t"]);
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toMatch(/cost ledger:/);
      expect(existsSync(join(loops, "t"))).toBe(false);
      expect(existsSync(join(loops, ".cost"))).toBe(false);
      const rows = stored("t");
      // t-m1, rewritten in a later line, is one row: the last line's counts and time.
      expect(rows.map((x) => [x.id, x.model, x.output, x.line, x.at])).toEqual([
        ["t-m1", OPUS, 7, "orchestration", "2026-11-28T09:00:05.000Z"],
        ["t-m2", HAIKU, 3, "orchestration", "2026-11-29T23:30:00.000Z"],
      ]);
      expect(rows[0]).toMatchObject({ input: 10, cacheRead: 100, cacheWrite: 5, topic: "t" });
    },
    scaledWait(120_000),
  );

  it(
    "refuses a prd/ worktree's rm on a dead hub, removing nothing; a slice's goes on",
    () => {
      const dead = { ...env, RISA_HUB_URL: DEAD };
      worktreeWithTranscript("v-1", "slice/v/1");
      const slice = run("commands/rm.sh", ["v-1"], dead);
      expect(slice.code, slice.out).toBe(0);
      expect(slice.out).not.toMatch(/cost/);
      expect(existsSync(join(loops, "v-1"))).toBe(false);

      worktreeWithTranscript("v");
      const r = run("commands/rm.sh", ["v"], dead);
      expect(r.code, r.out).not.toBe(0);
      expect(r.out.trim()).toMatch(
        /^cost: the hub is down, and nothing was removed: the cost rows are kept on it \(.+\)$/,
      );
      expect(existsSync(join(loops, "v"))).toBe(true);
      expect(git(main, "branch", "--list", "prd/v")).not.toBe("");
      expect(stored("v")).toEqual([]);
    },
    scaledWait(120_000),
  );

  it(
    "finds the hub by the machine config's hub.url alone, RISA_HUB_URL unset (RISA-4662)",
    () => {
      const machineEnv = (name, url) => {
        const path = join(root, `${name}.json`);
        writeFileSync(path, JSON.stringify({ repos: [], hub: { url } }), { mode: 0o600 });
        const e = { ...env, RISA_MACHINE_CONFIG: path };
        delete e.RISA_HUB_URL;
        return e;
      };
      for (const [topic, branch] of [
        ["x", "prd/x"],
        ["plan-y", "plan/y"],
      ]) {
        worktreeWithTranscript(topic, branch);
        const down = run("commands/rm.sh", [topic], machineEnv("machine-dead", DEAD));
        expect(down.code, down.out).not.toBe(0);
        expect(down.out).toMatch(/^cost: the hub is down, and nothing was removed/m);
        expect(existsSync(join(loops, topic))).toBe(true);

        const up = run("commands/rm.sh", [topic], machineEnv("machine-up", hubUrl));
        expect(up.code, up.out).toBe(0);
        expect(up.out).not.toMatch(/cost ledger:/);
        expect(existsSync(join(loops, topic))).toBe(false);
      }
      expect(stored("x").map((r) => r.id)).toEqual(["x-m1", "x-m2"]);
    },
    scaledWait(120_000),
  );

  it(
    "removes a prd/ worktree with no hub configured, saying the ledger was not recorded",
    () => {
      const none = { ...env };
      delete none.RISA_HUB_URL;
      worktreeWithTranscript("w");
      const r = run("commands/rm.sh", ["w"], none);
      expect(r.code, r.out).toBe(0);
      expect(r.out.match(/^cost ledger: .*$/gm)).toEqual(["cost ledger: no hub configured, not recorded"]);
      expect(existsSync(join(loops, "w"))).toBe(false);
      expect(existsSync(join(loops, ".cost"))).toBe(false);
      expect(stored("w")).toEqual([]);
    },
    scaledWait(120_000),
  );

  it("routes risa cost to the report, with a usage line", () => {
    const help = run("commands/cli.ts", ["cost", "--help"]);
    expect(help.stdout).toMatch(/^ {4}cost \[<topic>\] \[--json\] /m);
  });
});
