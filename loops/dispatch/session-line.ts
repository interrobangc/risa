// The command line of a session the dispatcher opens (cut from base.ts).
import { join } from "node:path";
import type { AgentCli } from "../config/machine.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { adapterFor } from "../providers/door.ts";
import { describe } from "../roles/door.ts";
import { AGENT_CLI_VAR, modelByWords, scriptLoops } from "../sessions/door.ts";
import { sh } from "../shared/shell-word.ts";

/**
 * The command a new managed, run-through session's tab runs; HEADLESS: the tick runs it (--headless).
 * AGENT: the start's program, its model (else its kind's own, roles/table.ts) and who chose it (sessions/start-choice.ts). On another program than the
 * default one the line is always headless, `--cli <program>` with the role's model, the prompt rendered with
 * RISA_AGENT_CLI (its section), and `--remote-control` only where the program has it.
 */
export function sessionLine(s: {
  kind: "prd" | "plan";
  topic: string;
  dir: string;
  wrapper: string;
  headless?: boolean;
  agent?: { cli: AgentCli; model?: string; by?: string };
}) {
  const name = `${s.kind}-${s.topic}`;
  const program = adapterFor(s.agent);
  const other = program.id === DEFAULT_PROGRAM ? null : program.id;
  const flags = other ? ` --headless --cli ${other}` : s.headless ? " --headless" : "";
  const head = `cd ${sh(s.dir)} && ${sh(s.wrapper)} ${name} --auto --managed${modelByWords(s.wrapper, s.agent?.by)}${flags} -- `;
  // The prompt script in the wrapper's loops folder: the tool's own, which the project doesn't have.
  const prompt = `${other ? `${AGENT_CLI_VAR}=${other} ` : ""}${sh(join(scriptLoops(s.wrapper), "prompt.sh"))}`;
  const role = s.kind === "plan" ? `plan ${sh(s.topic)}` : `orchestrator ${sh(s.topic)}`;
  const model = s.agent?.model ?? (other ? undefined : describe(s.kind, { when: "open" }).model.claude);
  const remote = program.can.remoteControl ? `--remote-control ${name} ` : "";
  return `${head}${model ? `--model ${sh(model)} ` : ""}${remote}"$(${prompt} ${role} --auto)"`;
}
