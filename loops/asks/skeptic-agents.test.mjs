// Risa's skeptic agent definitions and the Claude Code version gate (RISA-2324).
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MIN_CLAUDE, claudeVersionOk, skepticAgents } from "./skeptic-agents.ts";
import { runGroup } from "../test-support/test-temp.mjs";

const script = fileURLToPath(new URL("./skeptic-agents.ts", import.meta.url));
const cli = (...args) => runGroup(process.execPath, [script, ...args], { encoding: "utf8" });

const [major, minor, patch] = MIN_CLAUDE.split(".").map(Number);
const line = (...parts) => `${parts.join(".")} (Claude Code)`;
const below = line(major, minor, patch - 1);

describe("skeptic agents", () => {
  it("leaves project instructions out, sets no model and gives no editing tool", () => {
    const agents = Object.values(skepticAgents());
    expect(agents.length).toBeGreaterThan(0);
    for (const agent of agents) {
      expect(agent.omitClaudeMd).toBe(true);
      expect(agent).not.toHaveProperty("model");
      expect(agent.prompt.trim()).not.toBe("");
      for (const tool of ["Edit", "Write", "NotebookEdit"]) expect(agent.tools).not.toContain(tool);
    }
  });

  it("passes the minimum Claude Code version and later ones only", () => {
    for (const ok of [
      line(major, minor, patch),
      line(major, minor, patch + 1),
      line(major, minor + 1, 0),
      line(major + 1, 0, 0),
    ])
      expect(claudeVersionOk(ok), ok).toBe(true);
    for (const old of [below, line(major, minor - 1, patch + 1), "claude: command not found"])
      expect(claudeVersionOk(old), old).toBe(false);
  });

  it("prints the definitions and exits by the version from its CLI", () => {
    const json = cli("json");
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual(skepticAgents());
    expect(cli("version", below).status).toBe(1);
    expect(cli("version", line(major, minor, patch)).status).toBe(0);
  });
});
