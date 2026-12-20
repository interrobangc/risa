import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { oneShot } from "../sessions/agent-cli.ts";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";

const SKEPTIC = fileURLToPath(new URL("./skeptic.ts", import.meta.url));
const ASK = fileURLToPath(new URL("./ask.ts", import.meta.url));

// A fake CLI: records its argv and answers $FAKE_ANSWER, to the last-message file when
// given one (codex), else on stdout (claude).
const FAKE = `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
fs.writeFileSync(process.env.FAKE_ARGV, JSON.stringify(argv));
fs.writeFileSync(process.env.FAKE_ARGV + ".env", JSON.stringify(process.env));
if (process.env.FAKE_EXIT) {
  console.error("model overloaded");
  process.exit(Number(process.env.FAKE_EXIT));
}
const at = argv.indexOf("--output-last-message");
if (at < 0) process.stdout.write(process.env.FAKE_ANSWER);
else fs.writeFileSync(argv[at + 1], process.env.FAKE_ANSWER);
`;

function setup(agents) {
  const dir = testTempDir("skeptic-run-");
  for (const name of ["codex", "claude"]) {
    writeFileSync(join(dir, name), FAKE);
    chmodSync(join(dir, name), 0o755);
  }
  const machine = join(dir, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [], ...(agents ? { agents } : {}) }));
  const brief = join(dir, "brief.md");
  writeFileSync(brief, "Judge this question.\n");
  const argvFile = join(dir, "argv.json");
  const run = (more = [], env = {}) =>
    runShort(process.execPath, [SKEPTIC, "run", "--brief", brief, ...more], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}${delimiter}${process.env.PATH}`,
        RISA_CLAUDE_BIN: "",
        RISA_MACHINE_CONFIG: machine,
        FAKE_ARGV: argvFile,
        FAKE_ANSWER: "decide: keep",
        ...env,
      },
    });
  const argv = () => JSON.parse(readFileSync(argvFile, "utf8"));
  const after = (flag) => argv()[argv().indexOf(flag) + 1];
  const childEnv = () => JSON.parse(readFileSync(`${argvFile}.env`, "utf8"));
  return { dir, run, argv, after, childEnv };
}

const CODEX = { skeptic: { cli: "codex", model: "gpt-test" } };

describe("risa skeptic run", () => {
  it("runs Codex read-only on the role's model, prints the last message and writes --out", () => {
    const { dir, run, argv, after } = setup(CODEX);
    const out = join(dir, "answer.md");
    const r = run(["--out", out]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("decide: keep");
    expect(readFileSync(out, "utf8")).toBe("decide: keep");
    expect(argv()[0]).toBe("exec");
    expect(after("--sandbox")).toBe("read-only");
    expect(after("-m")).toBe("gpt-test");
    const prompt = argv().at(-1);
    expect(prompt).toContain("Judge this question.");
    expect(prompt.trimEnd().split("\n").at(-1)).toMatch(/reads of the hub aren't available/);
  });

  it("fails on an empty answer or a failed run, naming why and writing no --out", () => {
    const { dir, run } = setup(CODEX);
    const out = join(dir, "answer.md");
    const empty = run(["--out", out], { FAKE_ANSWER: " \n" });
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain("empty answer");
    const failed = run(["--out", out], { FAKE_EXIT: "3" });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("exit 3");
    expect(failed.stderr).toContain("model overloaded");
    expect(existsSync(out)).toBe(false);
  });

  it("runs claude -p on opus when the machine has no agents key", () => {
    const { run, argv, after } = setup();
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("decide: keep");
    expect(argv()[0]).toBe("-p");
    expect(after("--model")).toBe("opus");
    expect(argv()).not.toContain("--agent");
  });

  it("gives the skeptic nothing that makes its risa calls act as the session running it", () => {
    const { run, childEnv } = setup();
    const parent = {
      RISA_SESSION: "prd-demo",
      RISA_SESSION_NAME: "prd-demo",
      RISA_SESSION_PID: "4242",
      RISA_SESSION_ID: "launch-1",
      RISA_JOB_ID: "demo-1",
      RISA_CONTEXT_HOOK: "/t/loops/sessions/context.ts",
    };
    const r = run([], parent);
    expect(r.status, r.stderr).toBe(0);
    const names = Object.keys(childEnv());
    expect(names).toContain("RISA_MACHINE_CONFIG");
    for (const name of Object.keys(parent)) expect(names).not.toContain(name);
  });

  it("gives a claude skeptic none of the parent's Claude Code session and marks it no session (RISA-3760)", () => {
    const { run, childEnv } = setup();
    const parent = {
      CLAUDECODE: "1",
      CLAUDE_CODE_SESSION_ID: "parent-session",
      CLAUDE_CODE_MESSAGING_SOCKET: "/t/parent.sock",
      CLAUDE_CODE_MESSAGING_TOKEN: "parent-token",
      CLAUDE_CONFIG_DIR: "/t/claude-personal",
    };
    const r = run([], parent);
    expect(r.status, r.stderr).toBe(0);
    const env = childEnv();
    for (const name of ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_MESSAGING_SOCKET"])
      expect(env).not.toHaveProperty(name);
    expect(env).not.toHaveProperty("CLAUDE_CODE_MESSAGING_TOKEN");
    expect(env.CLAUDE_CONFIG_DIR).toBe("/t/claude-personal");
    expect(env.RISA_NO_SESSION).toBe("1");
  });
});

describe("a one-shot run as a skeptic agent", () => {
  it("gives claude the agent and its definition, whose tools edit nothing", () => {
    const argv = oneShot({
      ...{ cli: "claude", prompt: "Judge.", cwd: "/t", sandbox: "read-only", lastMessage: "/t/last" },
      ...{ agent: "risa-code-skeptic", machine: null },
    });
    expect(argv[argv.indexOf("--agent") + 1]).toBe("risa-code-skeptic");
    const { tools } = JSON.parse(argv[argv.indexOf("--agents") + 1])["risa-code-skeptic"];
    expect(tools).toEqual(["Read", "Grep", "Glob", "Bash"]);
  });
});

describe("risa ask with no --skeptic", () => {
  it("still refuses, naming skeptic run", () => {
    const dir = testTempDir("skeptic-run-ask-");
    const r = runShort(
      process.execPath,
      [ASK, "ask", "--topic", "demo", "--question", "Keep it?", "--waits", "--session", "s1"],
      { cwd: dir, encoding: "utf8", env: { ...process.env, RISA_ASKS_DIR: dir } },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("skeptic run --brief <file>");
  });
});
