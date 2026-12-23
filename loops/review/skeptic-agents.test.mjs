// Risa's skeptic agent definitions (RISA-2324).
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { skepticAgents } from "./skeptic-agents.ts";
import { runGroup } from "../test-support/test-temp.mjs";

const script = fileURLToPath(new URL("./skeptic-agents.ts", import.meta.url));
const cli = (...args) => runGroup(process.execPath, [script, ...args], { encoding: "utf8" });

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

  it("prints the definitions from its CLI", () => {
    const json = cli("json");
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual(skepticAgents());
  });
});
