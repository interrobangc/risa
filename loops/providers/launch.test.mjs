// What a launch hands Claude Code (claude/settings.ts, the adapter's `terminal`): its settings, what it
// drops of the account's own load, auto memory's reader, and how a session takes posts. Every folder is a
// temp one; no claude runs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import {
  MEMORY_OFF_MS,
  accountLoad,
  dropSettings,
  launchSettings,
  markForPosts,
  memoryOff,
  memoryOffMs,
  takingPosts,
} from "./claude/settings.ts";
import { adapterFor } from "./door.ts";

/** @type {string} */ let root;
/** The account's folder: a plugin it turns on, one it doesn't, its own skill and a synced one. */
/** @type {string} */ let home;
/** @type {string} */ let hooksFile;
const HOOKS = {
  UserPromptSubmit: [{ hooks: [{ type: "command", command: "own" }] }],
  Stop: [{ hooks: [{ type: "command", command: "own" }] }],
};
const POSTS = {
  vars: { TAKES_POSTS: "1" },
  hook: { file: "", env: { HOOK: "/fictional/recorder.ts" } },
  hand: (/** @type {string} */ event) => `sh /fictional/chat-hand.sh ${event}`,
  guard: (/** @type {string} */ word) => `sh /fictional/loops/sessions/launch-guard.sh ${word}`,
};
beforeAll(() => {
  root = tempDir("launch-test-");
  home = join(root, "acct");
  mkdirSync(join(home, "skills", "own-skill"), { recursive: true });
  writeFileSync(join(home, "skills", "own-skill", "SKILL.md"), "---\nname: own-skill\n---\n");
  mkdirSync(join(home, "skills", "synced", "bucket"), { recursive: true });
  writeFileSync(
    join(home, "skills", "synced", "bucket", "manifest.json"),
    JSON.stringify({ skills: [{ name: "docx" }, { name: "pdf" }] }),
  );
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ enabledPlugins: { "lint@tools": true, "off@tools": false } }),
  );
  hooksFile = join(root, "hooks.json");
  POSTS.hook.file = hooksFile;
  writeFileSync(
    hooksFile,
    JSON.stringify({
      hooks: HOOKS,
      statusLine: { type: "command", command: "line" },
      permissions: { allow: ["Bash(ls)"] },
      crossSessionInbound: "hold",
      env: { FILE: "1" },
    }),
  );
});
afterAll(() => removeTemp(root));

/** A launch with OVER's fields. */
const launch = (over = {}) => ({
  name: "quay",
  display: "quay",
  launchId: "l1",
  cwd: root,
  env: {},
  kept: { KEPT: "1" },
  files: root,
  ...over,
});
const hooks = (over = {}) => ({ file: hooksFile, script: "/s", link: "/l", stop: [], ...over });
const settingsOf = (/** @type {any} */ over, background = false) =>
  launchSettings(/** @type {any} */ (launch(over)), { CLAUDE_CONFIG_DIR: home }, { background });

describe("what a session drops (RISA-1323)", () => {
  it("reads what the account's folder brings every session", () => {
    expect(accountLoad(home)).toEqual({ plugins: ["lint@tools"], skills: ["docx", "own-skill", "pdf"] });
    expect(accountLoad(join(root, "no-such-folder"))).toEqual({ plugins: [], skills: [] });
  });

  it("drops the connectors, the plugins and the skills by name, the env blocks merged and the hooks kept", () => {
    const s = settingsOf({ drops: ["connectors", "plugins", "skills"], hooks: hooks() });
    expect(s).toMatchObject({
      disableClaudeAiConnectors: true,
      enableArtifact: false,
      disableBundledSkills: true,
      skillOverrides: { docx: "off", "own-skill": "off", pdf: "off" },
      hooks: HOOKS,
      env: { FILE: "1", ENABLE_CLAUDEAI_MCP_SERVERS: "false", CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1" },
    });
    expect(s.enabledPlugins["lint@tools"]).toBe(false);
    expect(s.enabledPlugins).not.toHaveProperty("off@tools");
    expect(Object.keys(dropSettings(["plugins"], home) ?? {}).sort()).toEqual(["enabledPlugins", "env"]);
    expect(dropSettings([], home)).toBeNull();
  });
});

describe("a launch's settings", () => {
  it("in the background: what it keeps and its temp folder in the env block, no worktree of Claude's, posts taken over a file's hold", () => {
    const s = settingsOf({ hooks: hooks({ stop: ["write"] }), tmp: "/t/quay" }, true);
    expect(s.env).toEqual({ FILE: "1", KEPT: "1", TMPDIR: "/t/quay", CLAUDE_CODE_TMPDIR: "/t/quay" });
    expect(s.worktree).toEqual({ bgIsolation: "none" });
    expect(s.crossSessionInbound).toBe("accept");
    // Its own Stop command beside the file's.
    expect(s.hooks.Stop.flatMap((/** @type {any} */ e) => e.hooks.map((h) => h.command))).toEqual([
      "own",
      "write",
    ]);
  });

  it("in a terminal: neither, and with the hooks alone none of the file's permissions", () => {
    expect(settingsOf({ hooks: hooks() })).not.toHaveProperty("worktree");
    expect(settingsOf({ hooks: hooks() }).env).toEqual({ FILE: "1" });
    expect(settingsOf({ hooks: hooks({ hooksOnly: true }) })).toEqual({
      hooks: HOOKS,
      statusLine: { type: "command", command: "line" },
    });
  });
});

describe("a session that takes posts", () => {
  it("with no hooks of its own gets the recorder alone; with some, they are left be", () => {
    const bare = takingPosts({ model: "opus", env: { HOOK: "/own" } }, POSTS);
    expect(Object.keys(bare.hooks)).toEqual(["UserPromptSubmit", "PostToolUse", "Stop"]);
    expect(bare).toMatchObject({
      model: "opus",
      crossSessionInbound: "accept",
      env: { HOOK: "/fictional/recorder.ts", TAKES_POSTS: "1" },
    });
    expect(takingPosts({ hooks: {} }, POSTS).env.HOOK).toBe("/fictional/recorder.ts");
    const own = takingPosts({ hooks: HOOKS, env: { HOOK: "/own" } }, POSTS);
    expect([own.hooks, own.env.HOOK]).toEqual([HOOKS, "/own"]);
  });

  it("a settings file from before is marked once; one it can't parse is one warning, never a throw", () => {
    const file = join(root, "old.settings.json");
    writeFileSync(file, JSON.stringify({ hooks: HOOKS, keep: 1 }));
    /** @type {string[]} */ const warned = [];
    const mark = () => markForPosts(file, POSTS, (l) => warned.push(l));
    mark();
    const marked = readFileSync(file, "utf8");
    expect(JSON.parse(marked)).toMatchObject({ keep: 1, crossSessionInbound: "accept", env: POSTS.vars });
    mark();
    expect(readFileSync(file, "utf8")).toBe(marked);
    writeFileSync(file, "{ not json");
    mark();
    expect(warned).toHaveLength(1);
    expect(readFileSync(file, "utf8")).toBe("{ not json");
  });
});

describe("a terminal's command line", () => {
  it("never lets a list take the prompt, puts the agents after it, and runs on the account", () => {
    const { args, env } = adapterFor(null).terminal(
      /** @type {any} */ (
        launch({
          env: { CLAUDE_CONFIG_DIR: "/inherited" },
          account: { dir: home },
          tools: { allowed: ["Bash(a b)", "Read"] },
          agents: { mine: {} },
          prompt: "the work",
        })
      ),
    );
    expect(args).toContain("--allowedTools=Bash(a b),Read");
    expect(args.slice(-3)).toEqual(["the work", "--agents", '{"mine":{}}']);
    expect(env.CLAUDE_CONFIG_DIR).toBe(home);
  });

  it("a program that opens none says so", () => {
    expect(() => adapterFor("codex").terminal(/** @type {any} */ (launch()))).toThrow(/quay/);
  });
});

describe("the memory reader's answer (RISA-3626)", () => {
  it("an exit 2 after a warning is a quiet 'not retired'; an exit 3 or an uncaught throw is a failure, said in one line each", () => {
    const reader = (/** @type {string} */ name, /** @type {string} */ body) => {
      writeFileSync(join(root, name), body);
      return join(root, name);
    };
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const yes = reader("yes.mjs", "process.exit(0);\n");
      expect(memoryOff(root, process.env, { script: yes })).toBe(true);
      expect(memoryOff(null, process.env, { script: yes })).toBe(false);
      expect(memoryOff(root, process.env, { script: join(root, "gone.mjs") })).toBe(false);
      const warned = reader("warned.mjs", "console.error('config: could not tell');\nprocess.exit(2);\n");
      expect(memoryOff(root, process.env, { script: warned })).toBe(false);
      expect(said).not.toHaveBeenCalled();
      const crashed = reader("crashed.mjs", "console.error('memory-retired: boom');\nprocess.exit(3);\n");
      expect(memoryOff(root, process.env, { script: crashed })).toBe(false);
      const threw = reader("threw.mjs", "throw new Error('a transitive import failed');\n");
      expect(memoryOff(root, process.env, { script: threw })).toBe(false);
      const killed = reader("killed.mjs", "process.kill(process.pid, 'SIGKILL');\n");
      expect(memoryOff(root, process.env, { script: killed })).toBe(false);
      const names = ["crashed.mjs", "threw.mjs", "killed.mjs"];
      expect(said.mock.calls.map((c) => names.find((n) => String(c[0]).includes(n)))).toEqual(names);
    } finally {
      said.mockRestore();
    }
  });

  it("RISA_MEMORY_OFF_MS sets a hanging reader's wait, an explicit timeoutMs wins, and a bad value leaves the default (RISA-4639)", () => {
    const hang = join(root, "hang.mjs");
    writeFileSync(hang, "setTimeout(() => {}, 60_000);\n");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const knob = (/** @type {string} */ ms) => ({ ...process.env, RISA_MEMORY_OFF_MS: ms });
      expect(memoryOff(root, knob("200"), { script: hang })).toBe(false);
      expect(memoryOff(root, knob("45000"), { script: hang, timeoutMs: 300 })).toBe(false);
      expect(said.mock.calls.map((c) => /no answer in (\d+) ms/.exec(String(c[0]))?.[1])).toEqual([
        "200",
        "300",
      ]);
    } finally {
      said.mockRestore();
    }
    for (const bad of [undefined, "", "0", "-5", "1.5", "soon", "Infinity"])
      expect(memoryOffMs({ RISA_MEMORY_OFF_MS: bad }), String(bad)).toBe(MEMORY_OFF_MS);
  });
});
