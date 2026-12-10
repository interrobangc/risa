// context-link.sh's hook mode keeps a failure line on the hook's stderr beside its
// stdout (RISA-2956): Claude Code reads the hook's stdout as one JSON object, so the
// line joins that object's systemMessage, and a capture file mktemp couldn't make is
// named the same way. The hook never blocks: exit 0 in each case.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const LINK = join(dirname(fileURLToPath(import.meta.url)), "context-link.sh");
const DECISION = { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "size note" } };
const FAILURE = "context: the kill guard failed, the call is allowed: Error: fake-414";

/** A fake hook in DIR that prints DECISION and, with `fail`, FAILURE on stderr. */
function fakeHook(/** @type {string} */ dir, /** @type {boolean} */ fail) {
  const f = join(dir, "context.mjs");
  writeFileSync(
    f,
    `process.stdout.write(${JSON.stringify(JSON.stringify(DECISION))});\n` +
      (fail ? `process.stderr.write("warning: noise\\n" + ${JSON.stringify(FAILURE)} + "\\n");\n` : ""),
  );
  return f;
}

/** Run the wrapper's hook mode on HOOK with TMPDIR; returns its status and parsed stdout. */
function run(/** @type {string} */ hook, /** @type {string} */ tmp) {
  const env = { ...process.env, TMPDIR: tmp };
  delete env.RISA_CONTEXT_LINK;
  const r = runGroup("sh", [LINK, hook, "hook"], { env, input: "{}", encoding: "utf8", limit: 30 });
  return { status: r.status, out: JSON.parse(String(r.stdout)) };
}

describe("context-link.sh hook mode", () => {
  it("passes the hook's output through untouched when stderr is quiet", () => {
    const dir = testTempDir("ctx-link");
    const r = run(fakeHook(dir, false), dir);
    expect(r).toEqual({ status: 0, out: DECISION });
  });

  it("keeps the failure line beside the hook's output", () => {
    const dir = testTempDir("ctx-link");
    const r = run(fakeHook(dir, true), dir);
    expect(r.status).toBe(0);
    expect(r.out.hookSpecificOutput).toEqual(DECISION.hookSpecificOutput);
    expect(r.out.systemMessage).toContain(FAILURE);
  });

  it.each(["not json {", "[1]", "3", "null"])(
    "keeps the failure line and names the hook on stderr when its output is %s, not a JSON object",
    (printed) => {
      const dir = testTempDir("ctx-link");
      const hook = join(dir, "context.mjs");
      writeFileSync(
        hook,
        `process.stdout.write(${JSON.stringify(printed)});\nprocess.stderr.write(${JSON.stringify(FAILURE)} + "\\n");\n`,
      );
      const env = { ...process.env, TMPDIR: dir };
      delete env.RISA_CONTEXT_LINK;
      const r = runGroup("sh", [LINK, hook, "hook"], { env, input: "{}", encoding: "utf8", limit: 30 });
      expect(r.status).toBe(0);
      expect(JSON.parse(String(r.stdout)).systemMessage).toContain(FAILURE);
      expect(String(r.stderr)).toContain(hook);
    },
  );

  it("names the lost capture when TMPDIR is unwritable", () => {
    const dir = testTempDir("ctx-link");
    mkdirSync(join(dir, "hooks"));
    const r = run(fakeHook(join(dir, "hooks"), true), join(dir, "missing"));
    expect(r.status).toBe(0);
    expect(r.out.hookSpecificOutput).toEqual(DECISION.hookSpecificOutput);
    expect(typeof r.out.systemMessage).toBe("string");
    expect(r.out.systemMessage.length).toBeGreaterThan(0);
    expect(r.out.systemMessage).not.toContain(FAILURE);
  });
});
