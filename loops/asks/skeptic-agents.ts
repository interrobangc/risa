// skeptic-agents.ts: Risa's own skeptic agents (RISA-2324), the object Claude Code's
// --agents flag takes. What each one is told and may use is agent roles' (loops/roles/table.ts); the
// closed list it judges by stays in the brief each kind prints. No model: the spawn line passes
// it. omitClaudeMd keeps the project's instructions out, and needs a Claude Code that knows it
// (loops/providers/claude/version.ts).
//   node loops/skeptic-agents.ts json              print the definitions as JSON
import { isMain } from "../shared/is-main.mjs";
import { describe } from "../roles/door.ts";
import type { AgentName } from "../roles/door.ts";

export type SkepticAgentName = AgentName;

export type SkepticAgent = {
  description: string;
  prompt: string;
  tools: string[];
  omitClaudeMd?: true;
};

/**
 * ROLE's agent definitions by name, new on each call: agent roles' (describe), in Claude Code's
 * own shape. Every session gets the same ones; the skeptic's run is the usual asker.
 */
export const skepticAgents = (role = "skeptic"): Record<SkepticAgentName, SkepticAgent> =>
  Object.fromEntries(
    Object.entries(describe(role, { when: "open" }).agents).map(([name, { bare, tools, ...agent }]) => [
      name,
      { ...agent, tools: [...tools], ...(bare ? { omitClaudeMd: true as const } : {}) },
    ]),
  ) as Record<SkepticAgentName, SkepticAgent>;

const run = ([command]: string[]): number => {
  if (command === "json") {
    console.log(JSON.stringify(skepticAgents()));
    return 0;
  }
  console.error("usage: node loops/skeptic-agents.ts json");
  return 2;
};

if (isMain(import.meta.url)) process.exitCode = run(process.argv.slice(2));
