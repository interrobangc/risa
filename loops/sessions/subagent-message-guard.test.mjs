// RISA-2669: a subagent's `risa message` goes out as its orchestrator, so its send is
// refused; reads and text that only mentions the command pass.
import { describe, expect, it } from "vitest";
import { messageRefusal } from "./subagent-message-guard.ts";

describe("messageRefusal", () => {
  it.each([
    'risa message caretook --to orchestrator:t1 "q"',
    'risa message --reply m1 "a"',
    'cd x && risa message caretook --to orchestrator:t1 "q"',
    "echo q | risa message caretook --to orchestrator:t1 -",
    `bash -c 'risa message caretook --to orchestrator:t1 "q"'`,
    '/Users/x/.local/bin/risa message --reply m1 --thread m1 "a"',
    'pnpm prd message caretook "q"',
  ])("refuses %s, naming the Question: way", (command) => {
    expect(messageRefusal(command, "pnpm prd")).toContain("Question:");
  });

  it.each([
    "risa messages --wait",
    "risa message --sent",
    "risa message --thread m1",
    'echo "risa message"',
    "cat > note.md <<'EOF'\nrisa message caretook --to orchestrator:t1 \"q\"\nEOF",
    'git commit -m "risa message"',
    "pnpm prd messages --wait",
  ])("passes %s", (command) => {
    expect(messageRefusal(command)).toBe("");
  });
});
