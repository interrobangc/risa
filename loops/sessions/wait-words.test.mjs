// Which wait a command's output names to whom (wait-words.ts, RISA-4702).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../test-support/config-fixture.mjs";
import { removeTemp, runShort, tempDir } from "../test-support/test-temp.mjs";
import { waitAsk, createAsk, setVerdict } from "../attention/door.ts";
import { askWaitCommand } from "../commands/card-facts.ts";
import { waitCommand } from "./wait-words.ts";

/** @type {string} */ let main;
beforeAll(() => {
  main = tempDir("wait-words-");
  mkdirSync(join(main, ".loops/.sessions"), { recursive: true });
  const git = (/** @type {string[]} */ ...args) => {
    const r = runShort("git", [
      "-C",
      main,
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.invalid",
      ...args,
    ]);
    expect(r.status, String(r.stderr)).toBe(0);
  };
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "chore: init");
  for (const name of ["rows", "rows-2"]) git("worktree", "add", "-q", "--detach", join(main, ".loops", name));
  const started = new Date().toISOString();
  const task = { pid: process.pid, kind: "backlog", role: "task", started };
  writeFileSync(join(main, ".loops/.sessions/backlog-tidy.json"), JSON.stringify(task));
});

afterAll(() => removeTemp(main));

const named = (/** @type {string} */ session, folder = "") =>
  waitCommand(
    "ask --wait a1",
    /** @type {NodeJS.ProcessEnv} */ ({ RISA_SESSION_NAME: session }),
    join(main, folder),
  );

describe("waitCommand", () => {
  it.each([
    ["backlog", ""],
    ["backlog-trim", ""],
    ["coordinator", ""],
    ["hotfix-trim", ""],
    ["plan-rows", ""],
    ["prd-rows", ".loops/rows"],
  ])("names %s its one wait", (session, folder) => {
    expect(named(session, folder)).toMatch(/wait any$/);
  });

  it.each([
    ["a headless slice", "slice-rows-2", ".loops/rows-2"],
    ["a slice's agent, under its orchestrator's name", "prd-rows", ".loops/rows-2"],
    ["a task", "backlog-tidy", ""],
    ["the tender", "tender", ""],
    ["a shell of no session", "", ""],
  ])("names %s the wait on the one thing", (_who, session, folder) => {
    expect(named(session, folder)).toMatch(/ask --wait a1$/);
  });
});

describe("askWaitCommand", () => {
  const card = { id: "a1", kind: "question", asker: "plan-rows" };
  it.each([
    ["the caller's own question its one wait", card, /wait any$/],
    ["another session's its own wait", { ...card, asker: "plan-other" }, /ask --wait a1$/],
    [
      "one the same name filed on another machine its own wait",
      { ...card, machine: "elsewhere" },
      /ask --wait a1$/,
    ],
  ])("names for %s", (_what, ask, words) => {
    const env = /** @type {NodeJS.ProcessEnv} */ ({ RISA_SESSION_NAME: "plan-rows" });
    expect(askWaitCommand(ask, env, main)).toMatch(words);
  });

  it.each([
    ["its one wait, on its own question", "plan-rows", /wait any$/],
    ["the same wait, on another session's", "plan-other", /ask --wait a1$/],
  ])("sends a session that pushed back to %s", async (_what, asker, words) => {
    const dir = join(main, `asks-${asker}`);
    createAsk(dir, { kind: "question", topic: "rows", text: "Keep it?", asker, push: "go-between" });
    setVerdict(dir, "a1", "now");
    const printed = /** @type {string[]} */ ([]);
    const env = { ...process.env, RISA_SESSION_NAME: "plan-rows" };
    const code = await waitAsk(dir, "a1", {
      fail: (msg) => {
        throw new Error(msg);
      },
      print: (line) => printed.push(line),
      headless: () => false,
      label: () => "rows",
      waitLine: (a) => askWaitCommand(a, env),
      windows: { relayMin: 0 },
      env,
    });
    expect(code).toBe(76);
    expect(printed.at(-1)).toMatch(words);
  });
});
