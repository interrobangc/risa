// The prompt a side job's agent gets (RISA-1202): the job's own, then how its result is read.
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { userRules } from "../roles/door.ts";
import { resultLine } from "./agent-job-result.ts";

/** The prompt the side session gets: PROMPT, then the addendum on how its result is read. */
export const agentPrompt = (prompt: string, id: string): string => {
  const values = new Map([
    ["id", id],
    ["result_line", resultLine(id)],
    ["user_rules", userRules()],
  ]);
  const addendum = fragmentText("job-agent", wordsAt(new URL("./words.md", import.meta.url)), {
    values,
    on: new Set(),
  });
  return `${prompt.trimEnd()}\n${addendum}`;
};
