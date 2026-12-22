import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CODEX_EFFORTS, loadMachineConfig, machineProblems } from "../config/machine.ts";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { agentFor } from "./agent-cli.ts";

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
