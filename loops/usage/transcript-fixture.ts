// Transcripts made up for the tests of token rows: their lines, their rows, and the facts no log says.
import { accountsProgram } from "../providers/door.ts";
import type { SessionFacts } from "./collect.ts";
import { rowsOf } from "./rows.ts";

/** TEXT's rows, with what its log says beside them. */
export const parseTranscript = (text: string, opts?: Parameters<typeof rowsOf>[1]) => {
  const used = accountsProgram().wrote.usage(opts?.file ?? "", text);
  return { ...used, rows: rowsOf(used, opts) };
};

/** The facts of a project where no plan-<topic> is a topic, its builder and orchestrator told by their opening. */
export const FACTS: SessionFacts = {
  isTopic: () => false,
  roleOf: (prompt) => /^You are the (builder|PRD orchestrator) for /m.exec(prompt)?.[1] ?? null,
};

type ReplyOptions = {
  model?: string;
  input?: number;
  output?: number;
  read?: number;
  write?: number;
  branch?: string;
  bash?: string[];
  at?: string;
};

/** An assistant line of message ID (at time AT when given). */
export const reply = (
  id: string,
  {
    model = "claude-opus-5-5",
    input = 1,
    output = 2,
    read = 3,
    write = 4,
    branch = "",
    bash = [],
    at = "",
  }: ReplyOptions = {},
) =>
  JSON.stringify({
    type: "assistant",
    ...(at ? { timestamp: at } : {}),
    ...(branch ? { gitBranch: branch } : {}),
    message: {
      id,
      model,
      role: "assistant",
      ...(bash.length
        ? {
            content: bash.map((command, i) => ({
              type: "tool_use",
              id: `${id}-t${i}`,
              name: "Bash",
              input: { command },
            })),
          }
        : {}),
      usage: {
        input_tokens: input,
        output_tokens: output,
        cache_read_input_tokens: read,
        cache_creation_input_tokens: write,
      },
    },
  });
/** A user line saying TEXT, on BRANCH when given. */
export const user = (text: string, branch = "") =>
  JSON.stringify({
    type: "user",
    ...(branch ? { gitBranch: branch } : {}),
    message: { role: "user", content: text },
  });
/** LINES as a log's text. */
export const jsonl = (...lines: string[]) => `${lines.join("\n")}\n`;
