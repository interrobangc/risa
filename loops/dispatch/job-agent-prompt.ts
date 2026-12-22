// The prompt a side job's agent gets (RISA-1202), and the verb the runner
// reads it with (job-agent.ts sessionStart reads it so), never carrying the prompt itself in a command line:
//
//   node job-agent-prompt.ts prompt <jobs dir> <id>
//       prints job ID's prompt with its addendum (agentPrompt).
//
// Apart from job-agent.ts, which a project may run from its node_modules copy: it can
// load no .ts module, so none of the Markdown loader.
import { codeRead, fragmentText } from "../prompts/prompt-text.ts";
import { isMain } from "../shared/is-main.mjs";
import { resultLine } from "./job-agent.ts";
import { readRecord } from "../jobs/door.ts";

/** The prompt the side session gets: PROMPT, then the addendum on how its result is read. */
export const agentPrompt = (prompt: string, id: string): string => {
  const values = new Map([
    ["id", id],
    ["result_line", resultLine(id)],
  ]);
  const addendum = fragmentText("job-agent", codeRead("dispatch"), { values, on: new Set() });
  return `${prompt.trimEnd()}\n${addendum}`;
};

if (isMain(import.meta.url)) {
  const [cmd, dir, id] = process.argv.slice(2);
  if (cmd !== "prompt") {
    console.error("usage: job-agent-prompt.ts prompt <jobs dir> <id>");
    process.exit(1);
  }
  const job = dir && id ? readRecord(dir, id) : null;
  if (!id || job?.kind !== "agent") {
    console.error(`job-agent: no agent job ${id ?? ""} in ${dir ?? ""}`);
    process.exit(1);
  }
  process.stdout.write(agentPrompt(String(job.prompt ?? ""), id));
}
