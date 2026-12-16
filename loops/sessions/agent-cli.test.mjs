import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadMachineConfig, machineProblems } from "../config/machine.ts";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { agentFor, codexPreface, oneShot } from "./agent-cli.ts";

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

  it("builds a Codex line, adding network and the outbox under Risa's home only for workspace-write", () => {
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
    expect(added).toEqual([join("/home/test", ".risa", "outbox"), "/main/.loops/.lander"]);
    // Never the home itself nor anything holding the installed releases.
    const releases = join("/home/test", ".risa", "releases");
    for (const dir of added) {
      expect(dir === releases || releases.startsWith(`${dir}/`)).toBe(false);
      expect(join("/home/test", ".risa").startsWith(dir)).toBe(false);
    }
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
