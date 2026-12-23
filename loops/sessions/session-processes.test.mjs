// What the process table says of sessions (session-processes.ts), on made-up tables and lines.
import { describe, expect, it } from "vitest";
import { envFromPs, waitsUnder } from "./session-processes.ts";

describe("waitsUnder", () => {
  const table = new Map([
    [100, { ppid: 1, args: "claude" }],
    [200, { ppid: 100, args: "/bin/zsh -c risa ask --wait a1" }],
    [201, { ppid: 200, args: "node /x/loops/commands/ask-front.ts ask --wait a1" }],
    [300, { ppid: 1, args: "node /x/loops/asks/ask.ts ask --wait a2" }],
  ]);

  it("finds a wait below the process at any depth, never the process's own or another's", () => {
    expect(waitsUnder(100, table, "a1")).toBe(true);
    expect(waitsUnder(200, table, "a1")).toBe(true);
    expect(waitsUnder(201, table, "a1")).toBe(false);
    expect(waitsUnder(100, table, "a2")).toBe(false);
  });
});

describe("envFromPs", () => {
  it("reads the three names from a line whose command has arguments with spaces", () => {
    const line =
      "/usr/local/bin/claude --append-system-prompt You are a helper, X=1 is not env --model opus " +
      "TERM=xterm-256color CLAUDE_CONFIG_DIR=/Users/sam/Claude Configs/spare PATH=/usr/bin:/bin " +
      "RISA_SESSION_NAME=alpha-orch RISA_SESSION_PID=5101 HOME=/Users/sam\n";
    const env = envFromPs(line);
    expect(env.CLAUDE_CONFIG_DIR).toBe("/Users/sam/Claude Configs/spare");
    expect(env.RISA_SESSION_NAME).toBe("alpha-orch");
    expect(env.RISA_SESSION_PID).toBe("5101");
    expect(env.HOME).toBe("/Users/sam");
  });

  it("gives a later word over an argument of the same name, and {} for no words", () => {
    expect(envFromPs("claude -p CLAUDE_CONFIG_DIR=/x CLAUDE_CONFIG_DIR=/y").CLAUDE_CONFIG_DIR).toBe("/y");
    expect(envFromPs("")).toEqual({});
  });
});
