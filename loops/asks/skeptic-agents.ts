// skeptic-agents.ts: Risa's own skeptic agents (RISA-2324), the object Claude Code's
// --agents flag takes. A definition holds a skeptic's standing role and tools; the closed
// list it judges by stays in the brief each kind prints. No model: the spawn line passes
// it. omitClaudeMd keeps the project's instructions out, and needs Claude Code MIN_CLAUDE.
//   node loops/skeptic-agents.ts json              print the definitions as JSON
//   node loops/skeptic-agents.ts version "<line>"  exit 0 when a `claude --version` line
//     is MIN_CLAUDE or later, else 1; exit 2 on any other usage
import { isMain } from "../shared/is-main.mjs";

export type SkepticAgent = {
  description: string;
  prompt: string;
  tools: string[];
  omitClaudeMd: true;
};

export const MIN_CLAUDE = "2.1.271";

const STANDING = [
  "You are a fresh skeptic with no stake in the work you are given.",
  "Change nothing: no edits, commits, landings or asks. Use Bash only for read-only commands (reading items, lists and git objects).",
  "Judge only by the closed list the brief prints.",
  "Answer in the brief's format.",
];

const agent = (description: string, extra: string[] = []): SkepticAgent => ({
  description,
  prompt: [...STANDING, ...extra].join("\n"),
  tools: ["Read", "Grep", "Glob", "Bash"],
  omitClaudeMd: true,
});

/** The three definitions by agent name, new on each call. */
export const skepticAgents = () => ({
  "risa-plan-skeptic": agent("Fresh skeptic that reviews a plan against the brief's closed list."),
  "risa-skeptic": agent("Fresh skeptic that checks a question, a landing or a stall against the brief."),
  "risa-code-skeptic": agent("Fresh skeptic that reviews code against the brief's closed list.", [
    "Run only a test file a finding names, never the whole suite.",
  ]),
});

export type SkepticAgentName = keyof ReturnType<typeof skepticAgents>;

/** The first x.y.z in LINE as numbers, else null. */
const versionIn = (line: string): number[] | null => {
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(line);
  return found ? found.slice(1).map(Number) : null;
};

/** Whether a `claude --version` LINE is MIN_CLAUDE or later; false with no version. */
export const claudeVersionOk = (line: string): boolean => {
  const found = versionIn(line);
  if (!found) return false;
  const min = versionIn(MIN_CLAUDE)!;
  const differs = min.findIndex((part, i) => found[i] !== part);
  return differs === -1 || found[differs]! > min[differs]!;
};

const run = ([command, line]: string[]): number => {
  if (command === "json") {
    console.log(JSON.stringify(skepticAgents()));
    return 0;
  }
  if (command === "version" && line !== undefined) {
    if (claudeVersionOk(line)) return 0;
    const found = versionIn(line)?.join(".") ?? `no version in "${line}"`;
    console.error(`Claude Code is too old: found ${found}, Risa needs ${MIN_CLAUDE} or later`);
    return 1;
  }
  console.error('usage: node loops/skeptic-agents.ts json | version "<claude --version line>"');
  return 2;
};

if (isMain(import.meta.url)) process.exitCode = run(process.argv.slice(2));
