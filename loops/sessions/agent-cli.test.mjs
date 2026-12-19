import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CODEX_EFFORTS, loadMachineConfig, machineProblems } from "../config/machine.ts";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { agentFor, codexPreface, oneShot, worktreeGitdir } from "./agent-cli.ts";

const SCRIPT = fileURLToPath(new URL("./agent-cli.ts", import.meta.url));
const CODEX = { cli: "codex", model: "gpt-test" };

const machineFile = (extra) => {
  const file = join(testTempDir("agent-cli-"), "machine.json");
  writeFileSync(file, JSON.stringify({ repos: [], ...extra }));
  return file;
};

describe("agentFor", () => {
  it("gives Claude with no model unless the machine names the role", () => {
    expect(agentFor("skeptic", null)).toEqual({ cli: "claude" });
    expect(agentFor("skeptic", { repos: [] })).toEqual({ cli: "claude" });
    const machine = loadMachineConfig({ path: machineFile({ agents: { skeptic: CODEX } }) });
    expect(agentFor("review", machine)).toEqual({ cli: "claude" });
    expect(agentFor("skeptic", machine)).toEqual(CODEX);
  });
});

describe("the machine check's `agents`", () => {
  const problems = (agents) => machineProblems({ repos: [], agents });

  it("names an unknown role, an unknown CLI and a Codex role with no model", () => {
    expect(problems({ builder: CODEX })).toEqual([expect.stringMatching(/^agents\.builder:/)]);
    expect(problems({ review: { cli: "gemini", model: "m" } })).toEqual([
      expect.stringMatching(/^agents\.review\.cli:/),
    ]);
    expect(problems({ planner: { cli: "codex" } })).toEqual([
      expect.stringMatching(/^agents\.planner\.model:/),
    ]);
  });

  it("refuses an unknown effort, naming the allowed ones, and an effort on Claude", () => {
    const [unknown, ...more] = problems({ review: { ...CODEX, effort: "none" } });
    expect(more).toEqual([]);
    expect(unknown).toMatch(/^agents\.review\.effort:/);
    for (const effort of CODEX_EFFORTS) expect(unknown).toContain(effort);
    expect(problems({ review: { cli: "claude", effort: "high" } })).toEqual([
      expect.stringMatching(/^agents\.review\.effort:/),
    ]);
    expect(problems({ review: { ...CODEX, effort: "high" } })).toEqual([]);
  });

  it("passes a good entry", () => {
    expect(problems({ skeptic: CODEX, review: { cli: "claude" } })).toEqual([]);
  });
});

describe("oneShot", () => {
  const env = { HOME: "/home/test" };
  // A Codex run writes its hooks file beside the last message (codex-hooks.ts).
  let last;
  const run = (extra) => {
    last = join(testTempDir("agent-cli-out-"), "last");
    return oneShot({ ...CODEX, prompt: "Do it.", cwd: "/work", lastMessage: last, env, ...extra });
  };

  it("builds a Codex line, adding network and Risa's home folders only for workspace-write", () => {
    const readOnly = run({ sandbox: "read-only", writable: ["/main/.loops"] });
    expect(readOnly.slice(0, 2)).toEqual(["codex", "exec"]);
    expect(readOnly[readOnly.indexOf("-m") + 1]).toBe("gpt-test");
    expect(readOnly[readOnly.indexOf("--sandbox") + 1]).toBe("read-only");
    expect(readOnly[readOnly.indexOf("--output-last-message") + 1]).toBe(last);
    expect(readOnly).not.toContain("--add-dir");
    expect(readOnly).not.toContain("sandbox_workspace_write.network_access=true");
    expect(readOnly.at(-1).startsWith(codexPreface("one-shot"))).toBe(true);
    expect(readOnly.at(-1).endsWith("Do it.")).toBe(true);

    const write = run({ sandbox: "workspace-write", writable: ["/main/.loops/.lander"] });
    expect(write[write.indexOf("-c") + 1]).toBe("sandbox_workspace_write.network_access=true");
    const added = write.filter((_, i) => write[i - 1] === "--add-dir");
    expect(added).toEqual([
      join("/home/test", ".risa", "outbox"),
      join("/home/test", ".risa", "inbox-store"),
      join("/home/test", ".risa", "workers"),
      "/main/.loops/.lander",
    ]);
    // Never the home itself nor anything holding the installed releases.
    const releases = join("/home/test", ".risa", "releases");
    for (const dir of added) {
      expect(dir === releases || releases.startsWith(`${dir}/`)).toBe(false);
      expect(join("/home/test", ".risa").startsWith(dir)).toBe(false);
    }
  });

  it("gives a Codex run medium effort, or the one its role names", () => {
    const efforts = (agent) => {
      const machine = loadMachineConfig({ path: machineFile({ agents: { review: agent } }) });
      const argv = run({ ...agentFor("review", machine), sandbox: "read-only" });
      return argv.filter((a, i) => argv[i - 1] === "-c" && a.startsWith("model_reasoning_effort="));
    };
    expect(efforts(CODEX)).toEqual(["model_reasoning_effort=medium"]);
    expect(efforts({ ...CODEX, effort: "high" })).toEqual(["model_reasoning_effort=high"]);
  });

  it("builds a Claude line with -p, the model and the machine's permission mode", () => {
    const argv = run({
      cli: "claude",
      model: "opus",
      sandbox: "read-only",
      machine: { repos: [], sessions: { permissionMode: "acceptEdits" } },
    });
    expect(argv.slice(0, 2)).toEqual(["claude", "-p"]);
    expect(argv[argv.indexOf("--model") + 1]).toBe("opus");
    expect(argv[argv.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    expect(argv.at(-1)).toBe("Do it.");
  });

  it("starts the claude RISA_CLAUDE_BIN names, as every other launch does", () => {
    const argv = run({ cli: "claude", machine: null, env: { ...env, RISA_CLAUDE_BIN: "/stub/claude" } });
    expect(argv[0]).toBe("/stub/claude");
  });
});

describe("worktreeGitdir", () => {
  it("finds a worktree's own git folder from anywhere in it, and none in a main checkout", () => {
    const root = testTempDir("agent-cli-gitdir-");
    const main = join(root, "main");
    const tree = join(main, ".loops", "crust-1");
    const git = (/** @type {string[]} */ ...args) =>
      expect(runShort("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).status).toBe(
        0,
      );
    git("init", "-q", "-b", "main", main);
    git("-C", main, "commit", "-q", "--allow-empty", "-m", "start");
    git("-C", main, "worktree", "add", "-q", "--detach", tree);
    mkdirSync(join(tree, "sub", "dir"), { recursive: true });
    const gitdir = realpathSync(join(main, ".git", "worktrees", "crust-1"));
    expect(realpathSync(worktreeGitdir(tree))).toBe(gitdir);
    expect(realpathSync(worktreeGitdir(join(tree, "sub", "dir")))).toBe(gitdir);
    // Git itself reads that folder as the worktree's.
    const r = runShort("git", ["-C", tree, "rev-parse", "--absolute-git-dir"], { encoding: "utf8" });
    expect(realpathSync(r.stdout.trim())).toBe(gitdir);
    expect(worktreeGitdir(main)).toBeNull();
    expect(worktreeGitdir(root)).toBeNull();
    // A workspace-write run in the worktree may write its gitdir only when given the main `.git` (a planner's job:
    // plans save's base and rm, RISA-4373, RISA-4378); a run given only other folders (a review's) never.
    const addedFor = (writable) => {
      const argv = oneShot({
        ...CODEX,
        prompt: "Do it.",
        cwd: tree,
        sandbox: "workspace-write",
        lastMessage: join(root, "last"),
        writable,
        env: { HOME: "/home/test" },
      });
      return argv.filter((_, i) => argv[i - 1] === "--add-dir");
    };
    const planner = addedFor([join(main, ".loops"), join(main, ".git")]);
    expect(planner.length).toBe(6);
    expect(realpathSync(planner.at(-1))).toBe(gitdir);
    expect(addedFor([join(main, ".loops", ".lander")]).length).toBe(4);
  });
});

describe("agent-cli.ts cli <role>", () => {
  const cli = (extra) =>
    runShort(process.execPath, [SCRIPT, "cli", "skeptic"], {
      env: { ...process.env, RISA_MACHINE_CONFIG: machineFile(extra) },
      encoding: "utf8",
    }).stdout.trim();

  it("prints the CLI the machine names for the role, else claude", () => {
    expect(cli({ agents: { skeptic: CODEX } })).toBe("codex");
    expect(cli({})).toBe("claude");
  });
});
