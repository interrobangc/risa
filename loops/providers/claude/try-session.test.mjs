// The one small real session `risa machine check --try` opens (try-session.ts), on the stub claude: answered or not,
// it is always stopped and taken off the list.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { bgCalls, bgClaudeStub } from "../../test-support/bg-claude-stub.ts";
import { inProcess } from "../../test-support/in-process.ts";
import { childEnv } from "../../test-support/test-env.mjs";
import { spawnGroup, testTempDir } from "../../test-support/test-temp.mjs";
import { trySession } from "./try-session.ts";

const MODULE = new URL("./try-session.ts", import.meta.url).href;
/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {Record<string, string | undefined>} */ let env;

beforeEach(() => {
  root = realpathSync(testTempDir("try-session-"));
  main = join(root, "harbor");
  mkdirSync(main);
  env = childEnv({
    HOME: root,
    PATH: process.env.PATH,
    TMPDIR: root,
    RISA_CLAUDE_BIN: bgClaudeStub(root),
    RISA_MACHINE_CONFIG: "",
    RISA_HEADLESS_WAIT: "5",
  });
});

/** The session tried under MORE's variables: how it went, and what the stub was asked. */
const tried = async (/** @type {Record<string, string>} */ more = {}) => {
  /** @type {any} */ let went;
  const on = { ...env, ...more };
  await inProcess(
    async () => void (went = await trySession({ main, env: /** @type {any} */ (on), answerMs: 300 })),
    {
      env: on,
    },
  );
  return {
    went,
    words: bgCalls(root)
      .map((c) => c.args[0])
      .filter((w) => w !== "agents"),
  };
};
const ENDED = ["--bg", "stop", "rm"];

describe("one small session", () => {
  it("is ok once it answers, and is stopped and removed", async () => {
    const { went, words } = await tried({ STUB_BG_ANSWER: "Pineapple" });
    expect(went).toEqual({ ok: true });
    expect(words).toEqual(ENDED);
  });

  it("fails at the limit with no answer, and with what it said instead, ended too", async () => {
    const silent = await tried();
    expect(silent.went.ok).toBe(false);
    expect(silent.went.said).toMatch(/no answer/);
    expect(silent.words).toEqual(ENDED);
    expect((await tried({ STUB_BG_ANSWER: "Please run /login" })).went.said).toContain("Please run /login");
  });

  it("gives a failed start's own words, with nothing to end", async () => {
    const { went, words } = await tried({ STUB_BG_FAIL: "machine-check" });
    expect(went).toMatchObject({ ok: false, said: expect.stringContaining("refused for machine-check") });
    expect(words).toEqual(["--bg"]);
  });

  it("names what it couldn't take off the list", async () => {
    const { went } = await tried({ STUB_BG_ANSWER: "pineapple", STUB_RM_FAIL: "1" });
    expect(went).toMatchObject({ ok: true, left: { fix: expect.stringMatching(/^claude rm \w+/) } });
  });

  const scriptOf = () => {
    const script = join(root, "try.mjs");
    writeFileSync(
      script,
      `const { trySession } = await import(${JSON.stringify(MODULE)});
console.log(process.pid);
await trySession({ main: ${JSON.stringify(main)}, answerMs: 60000 });
console.log("went on");\n`,
    );
    return script;
  };

  it("doesn't go on when the check is killed while the session starts", async () => {
    const claude = join(root, "killing-claude");
    writeFileSync(claude, "#!/bin/sh\nkill -TERM $PPID\nexit 1\n", { mode: 0o755 });
    const child = spawnGroup(process.execPath, [scriptOf()], {
      env: { ...env, RISA_CLAUDE_BIN: claude },
      limit: 60,
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (d) => (out += d));
    child.stderr?.on("data", (d) => (err += d));
    await new Promise((done) => child.once("close", done));
    expect(out).not.toContain("went on");
    expect(err).toContain("may have been left");
  });

  it("is ended when the check is killed while it waits", async () => {
    const child = spawnGroup(process.execPath, [scriptOf()], { env, limit: 60 });
    let out = "";
    child.stdout?.on("data", (d) => (out += d));
    const over = new Promise((done) => child.once("close", done));
    await expect
      .poll(() => bgCalls(root).some((c) => c.args[0] === "agents"), { timeout: 30_000 })
      .toBe(true);
    process.kill(Number.parseInt(out), "SIGTERM");
    await over;
    expect(out).not.toContain("went on");
    expect(
      bgCalls(root)
        .map((c) => c.args[0])
        .filter((w) => w !== "agents"),
    ).toEqual(ENDED);
  });
});
