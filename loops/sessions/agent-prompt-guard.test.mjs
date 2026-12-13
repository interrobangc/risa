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

  it("passes Markdown that only quotes a read, and still refuses one in prose or alone on its line (RISA-3680)", () => {
    const fenced = "Do slice 3.\n\n```bash\nrisa check $(cat x)\n```\n\nThen hand off.";
    const span = "Do slice 3: never pass `cat x` as a prompt.";
    expect([promptRefusal(fenced), promptRefusal(span)]).toEqual([null, null]);
    const refused = ["Do slice 3: $(cat x.md)", "Do slice 3.\n  `cat /tmp/p.md`  \nThanks."];
    expect(refused.filter((p) => promptRefusal(p) === null)).toEqual([]);
  });
});
