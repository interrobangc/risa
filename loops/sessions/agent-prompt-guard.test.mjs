// The Agent prompt guard (agent-prompt-guard.ts, RISA-1619): which Agent prompts can't reach the agent as meant.
import { describe, expect, it } from "vitest";
import { promptRefusal } from "./agent-prompt-guard.ts";

describe("promptRefusal", () => {
  it("refuses a substitution, variable, placeholder or empty prompt, and one reading a file by substitution", () => {
    const refused = [
      "$(cat /tmp/fs33-p1.txt)",
      '"$(risa prompt slice t 3)"',
      "PROMPT_FILE_187",
      "<prompt>",
      "{{prompt}}",
      "${PROMPT}",
      "$PROMPT",
      "`cat /tmp/p.md`",
      "",
      "  \n",
      "Do slice 3: $(cat ~/.risa/tmp/x.md)",
      "Do slice 3: $(< ~/.risa/tmp/x.md)",
    ];
    expect(refused.filter((p) => promptRefusal(p) === null)).toEqual([]);
  });

  it("passes a file pointer and a long prompt holding a git diff substitution", () => {
    const long = `You are the agent for slice 3.\n\n${"- a rule of the slice.\n".repeat(40)}- Format first: \`pnpm format $(git diff --name-only main)\`, then commit.\n`;
    expect([
      promptRefusal("Read /Users/x/.risa/tmp/s3.md whole first and follow it"),
      promptRefusal(long),
    ]).toEqual([null, null]);
  });
});
