// A running session's context hook follows the relinked `risa` (RISA-1315): the
// settings files' hook command runs context-link.sh, which runs the hook of the
// release RISA_CONTEXT_LINK resolves to now, else RISA_CONTEXT_HOOK's own.
import { copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { contextLink } from "./sessions/headless.mjs";
import { childEnv } from "./test-support/test-env.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const settings = (/** @type {string} */ f) => JSON.parse(readFileSync(join(HERE, f), "utf8"));

/** A fake release under ROOT: bin/risa, loops/sessions/context-link.sh, and hooks that log their release. */
function release(/** @type {string} */ root, /** @type {string} */ tag, /** @type {string} */ log) {
  const dir = join(root, "releases", tag);
  mkdirSync(join(dir, "bin"), { recursive: true });
  mkdirSync(join(dir, "loops"), { recursive: true });
  writeFileSync(join(dir, "bin", "risa"), "#!/bin/sh\n", { mode: 0o755 });
  mkdirSync(join(dir, "loops", "sessions"), { recursive: true });
  mkdirSync(join(dir, "loops", "cost"), { recursive: true });
  copyFileSync(join(HERE, "sessions", "context-link.sh"), join(dir, "loops", "sessions", "context-link.sh"));
  for (const f of ["sessions/context.mjs", "sessions/slice-context.ts", "cost/usage.mjs"])
    writeFileSync(
      join(dir, "loops", f),
      `import { appendFileSync, readFileSync } from "node:fs";\n` +
        `const input = readFileSync(0, "utf8");\n` +
        `appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(`${tag} ${f}`)} + " " + process.argv.slice(2).join(" ") + " " + input + "\\n");\n`,
    );
  return dir;
}

/** Point the `risa` link in ROOT/bin at RELEASE's bin/risa; returns the link. */
function link(/** @type {string} */ root, /** @type {string} */ rel) {
  const l = join(root, "bin", "risa");
  mkdirSync(dirname(l), { recursive: true });
  rmSync(l, { force: true });
  symlinkSync(join(rel, "bin", "risa"), l);
  return l;
}

/** Run a settings command the way Claude Code does (sh -c), with ENV and stdin INPUT. */
function run(/** @type {string} */ command, /** @type {Record<string, string>} */ env, input = "{}") {
  return runGroup("sh", ["-c", command], {
    env: childEnv({ PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/home/fictional", ...env }),
    input,
    encoding: "utf8",
    limit: 30,
  });
}

const hookCommand = settings("context-settings.json").hooks.PreToolUse[0].hooks[0].command;
const statusCommand = settings("context-settings.json").statusLine.command;
const logOf = (/** @type {string} */ log) => {
  try {
    return readFileSync(log, "utf8").trim().split("\n");
  } catch {
    return [];
  }
};

describe("the context hook follows the risa link (RISA-1315)", () => {
  it("runs the release the link names when the hook runs, not the one it named at session start", () => {
    const root = testTempDir("hook-link-");
    const log = join(root, "log");
    const a = release(root, "v0.5.4", log);
    const b = release(root, "v0.5.6", log);
    const l = link(root, a);
    // At session start the link names A, the release the session runs from.
    const start = contextLink(join(a, "loops"), `${join(root, "bin")}:/usr/bin:/bin`);
    expect(start).toBe(l);
    const env = { RISA_CONTEXT_HOOK: join(a, "loops", "sessions", "context.mjs"), RISA_CONTEXT_LINK: start };
    expect(run(hookCommand, env, '{"n":1}').status).toBe(0);
    link(root, b);
    expect(run(hookCommand, env, '{"n":2}').status).toBe(0);
    expect(run(statusCommand, env).status).toBe(0);
    // A slice's hook keeps its own file name in the new release.
    const slice = { ...env, RISA_CONTEXT_HOOK: join(a, "loops", "sessions", "slice-context.ts") };
    expect(run(hookCommand, slice, '{"n":3}').status).toBe(0);
    expect(logOf(log)).toEqual([
      'v0.5.4 sessions/context.mjs hook {"n":1}',
      'v0.5.6 sessions/context.mjs hook {"n":2}',
      "v0.5.6 cost/usage.mjs statusline {}",
      'v0.5.6 sessions/slice-context.ts hook {"n":3}',
    ]);
  });

  it("the inbox's settings run the same hook command", () => {
    const inbox = settings("inbox-settings.json");
    expect(inbox.hooks.PreToolUse[0].hooks[0].command).toBe(hookCommand);
    expect(inbox.statusLine.command).toBe(statusCommand);
  });

  it("with no resolvable link runs RISA_CONTEXT_HOOK's own", () => {
    const root = testTempDir("hook-link-");
    const log = join(root, "log");
    const a = release(root, "v0.5.4", log);
    const b = release(root, "v0.5.6", log);
    const hook = join(a, "loops", "sessions", "context.mjs");
    expect(run(hookCommand, { RISA_CONTEXT_HOOK: hook }).status).toBe(0);
    expect(run(hookCommand, { RISA_CONTEXT_HOOK: hook, RISA_CONTEXT_LINK: "" }).status).toBe(0);
    expect(run(hookCommand, { RISA_CONTEXT_HOOK: hook, RISA_CONTEXT_LINK: join(root, "gone") }).status).toBe(
      0,
    );
    // A link that resolves to something not a release's bin/risa.
    writeFileSync(join(root, "plain"), "x");
    expect(run(hookCommand, { RISA_CONTEXT_HOOK: hook, RISA_CONTEXT_LINK: join(root, "plain") }).status).toBe(
      0,
    );
    // A release without the hook's file.
    rmSync(join(b, "loops", "sessions", "context.mjs"));
    const l = link(root, b);
    expect(run(hookCommand, { RISA_CONTEXT_HOOK: hook, RISA_CONTEXT_LINK: l }).status).toBe(0);
    expect(logOf(log)).toEqual(Array(5).fill("v0.5.4 sessions/context.mjs hook {}"));
  });

  it("a broken target exits 0", () => {
    const root = testTempDir("hook-link-");
    const log = join(root, "log");
    const a = release(root, "v0.5.4", log);
    const b = release(root, "v0.5.6", log);
    writeFileSync(join(b, "loops", "sessions", "context.mjs"), "throw new Error('broken');\n");
    const l = link(root, b);
    const env = { RISA_CONTEXT_HOOK: join(a, "loops", "sessions", "context.mjs"), RISA_CONTEXT_LINK: l };
    const r = run(hookCommand, env);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    // A link to a release folder that's gone.
    rmSync(b, { recursive: true, force: true });
    expect(run(hookCommand, env).status).toBe(0);
    expect(logOf(log)).toEqual(["v0.5.4 sessions/context.mjs hook {}"]);
  });
});

describe("a hook under loops/sessions/ (RISA-2084)", () => {
  /** A release whose loops/sessions/x.ts logs its release; SESSIONS false leaves it out. */
  const withHook = (/** @type {string} */ root, /** @type {string} */ tag, sessions = true) => {
    const dir = release(root, tag, join(root, "log"));
    if (sessions) {
      mkdirSync(join(dir, "loops", "sessions"), { recursive: true });
      copyFileSync(join(dir, "loops", "sessions", "context.mjs"), join(dir, "loops", "sessions", "x.ts"));
      writeFileSync(
        join(dir, "loops", "sessions", "x.ts"),
        readFileSync(join(dir, "loops", "sessions", "context.mjs"), "utf8").replace(
          "sessions/context.mjs",
          "sessions/x.ts",
        ),
      );
    }
    return dir;
  };

  it("follows a relink to the new release's file at the same path under loops/", () => {
    const root = testTempDir("hook-link-");
    const a = withHook(root, "v0.5.4");
    const b = withHook(root, "v0.5.6");
    const l = link(root, b);
    const env = { RISA_CONTEXT_HOOK: join(a, "loops", "sessions", "x.ts"), RISA_CONTEXT_LINK: l };
    expect(run(hookCommand, env, '{"n":1}').status).toBe(0);
    expect(logOf(join(root, "log"))).toEqual(['v0.5.6 sessions/x.ts hook {"n":1}']);
  });

  it("runs itself when the new release has no such file", () => {
    const root = testTempDir("hook-link-");
    const a = withHook(root, "v0.5.4");
    const b = withHook(root, "v0.5.6", false);
    const l = link(root, b);
    const env = { RISA_CONTEXT_HOOK: join(a, "loops", "sessions", "x.ts"), RISA_CONTEXT_LINK: l };
    expect(run(hookCommand, env).status).toBe(0);
    expect(logOf(join(root, "log"))).toEqual(["v0.5.4 sessions/x.ts hook {}"]);
  });

  it("the settings commands reach context-link.sh and cost/usage.mjs in the hook's loops/ folder", () => {
    const root = testTempDir("hook-link-");
    const a = withHook(root, "v0.5.4");
    // Stand-ins that print what they were called with.
    writeFileSync(join(a, "loops", "sessions", "context-link.sh"), 'echo "link $*"\n');
    const env = { RISA_CONTEXT_HOOK: join(a, "loops", "sessions", "x.ts") };
    for (const f of ["context-settings.json", "inbox-settings.json"]) {
      const s = settings(f);
      const hook = run(s.hooks.PreToolUse[0].hooks[0].command, env);
      expect(hook.stdout).toBe(`link ${join(a, "loops", "sessions", "x.ts")} hook\n`);
      const status = run(s.statusLine.command, env);
      expect(status.stdout).toBe(`link ${join(a, "loops", "cost", "usage.mjs")} statusline\n`);
      const stop = run(s.hooks.StopFailure[0].hooks[0].command, env);
      expect(stop.stdout).toBe(`link ${join(a, "loops", "cost", "usage.mjs")} stop-failure\n`);
    }
  });
});

// RISA-2928: a kill guard that can't load (node strips no types under node_modules)
// still lets the call through, and the hook's output says why instead of nothing.
describe("the kill guard's failure reaches the session", () => {
  /** A copy of the context hook and its kill guard in REPO/loops; returns the hook. */
  const hookIn = (/** @type {string} */ repo) => {
    copyLoops(repo, {
      roots: [
        "loops/sessions/context.mjs",
        "loops/sessions/kill-guard.ts",
        "loops/sessions/agent-prompt-guard.ts",
        "loops/sessions/stdin-guard.ts",
        "loops/sessions/machine-file-guard.ts",
      ],
      extra: ["sessions/context-link.sh"],
    });
    return join(repo, "loops", "sessions", "context.mjs");
  };
  const pre = JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: "ls" },
  });

  it("a working guard adds nothing; an unloadable one allows the call with a notice", () => {
    const root = testTempDir("hook-guard-");
    const ok = run(hookCommand, { RISA_CONTEXT_HOOK: hookIn(join(root, "ok")) }, pre);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toBe("");
    // RISA-1619: the Agent prompt guard runs from the same copy.
    const agent = JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Agent",
      tool_input: { prompt: "$(cat /tmp/p.txt)" },
    });
    const denied = run(hookCommand, { RISA_CONTEXT_HOOK: hookIn(join(root, "ok")) }, agent);
    expect(JSON.parse(denied.stdout).hookSpecificOutput?.permissionDecision).toBe("deny");
    const broken = run(hookCommand, { RISA_CONTEXT_HOOK: hookIn(join(root, "node_modules", "risa")) }, pre);
    expect(broken.status).toBe(0);
    const out = JSON.parse(broken.stdout);
    expect(out.hookSpecificOutput).toBeUndefined();
    expect(typeof out.systemMessage).toBe("string");
    expect(out.systemMessage.length).toBeGreaterThan(0);
  });
});

describe("contextLink", () => {
  it("names the first risa on PATH only when it resolves to this release", () => {
    const root = testTempDir("hook-link-");
    const a = release(root, "v0.5.4", join(root, "log"));
    const b = release(root, "v0.5.6", join(root, "log"));
    const path = `${join(root, "none")}:${join(root, "bin")}:/usr/bin`;
    expect(contextLink(join(a, "loops"), path)).toBe("");
    const l = link(root, a);
    expect(contextLink(join(a, "loops"), path)).toBe(l);
    // A pinned session: the link names another release.
    expect(contextLink(join(b, "loops"), path)).toBe("");
    // A dev checkout without bin/risa, and no PATH.
    expect(contextLink(join(root, "dev", "loops"), path)).toBe("");
    expect(contextLink(join(a, "loops"), undefined)).toBe("");
  });
});
