// hotfix --open's start (hotfix-arm.ts through session.sh --headless, RISA-4083): against a
// throwaway repo with the scripts copied in and a stand-in claude answering `--bg`, `agents --json`
// and `stop`. Every hotfix, the user's and an agent's, starts as a background session: no tab is
// opened (no osascript is there to call).
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decide, foreignSessions } from "./launch.ts";
import { nameRefusal } from "./hotfix-options.ts";
import "../test-support/config-fixture.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { standIn } from "../test-support/stand-in.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { SESSION_SH as SESSION_FILES, copyLoops } from "../test-support/test-loops-files.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

// The stand-in claude: logs each call to $FAKE_LOG; `--bg` lists a row for $STUB_PID, as the spike saw.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, "claude " + a.join(" ") + "\\n");
const rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = v("--session-id") ?? v("--resume"), id = sid.slice(0, 8), name = v("--name") ?? "woken";
  console.log("Starting background service…");
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
} else if (a[0] === "stop") {
  fs.rmSync(rowFile, { force: true });
}
`;

// The stand-in backlog: an agent's start files its urgent item (commands/arms-hotfix.test.mjs holds
// that to the real one); here only the id it prints is needed. `show` answers B-7, open the first time
// and from then on claimed by hotfix-user, another start's. Any other call fails.
const BACKLOG_STUB = `const fs = await import("node:fs");
const shown = process.env.STUB_STATE + "/shown";
if (process.argv[2] === "show") {
  const claimed = fs.existsSync(shown);
  fs.writeFileSync(shown, "");
  console.log("B-7 · bug · Widget export drops the last row\\n  status: " + (claimed ? "in-progress" : "triaged") + "\\n");
  if (claimed) console.log("- Hotfix hotfix-user opened by agent");
  process.exit(0);
}
if (process.argv[2] !== "add") throw new Error("unexpected backlog call: " + process.argv.slice(2).join(" "));
console.log("added B-1");
`;

// A start is a dozen node starts over the same modules, one cache for them all (RISA-4602).
const compileCache = useCompileCache();

let root, main, loops, log, state, env, sleeper;
const git = (cwd, ...a) => {
  const r = runGroup("git", ["-C", cwd, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")} failed: ${r.stderr}`);
};
const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
/** `hotfix NAME --by BY --open "the fix"` on worktree hotfix-NAME, its claude the stand-in. */
const hotfixOpen = (name, by, extra = {}, flags = []) =>
  runGroup(
    process.execPath,
    [join(main, "loops/commands/cli.ts"), "hotfix", name, "--by", by, ...flags, "--open", "the fix"],
    { cwd: main, encoding: "utf8", env: { ...env, ...extra } },
  );
const sessionRecord = (name) =>
  JSON.parse(readFileSync(join(loops, ".sessions", `hotfix-${name}.json`), "utf8"));

beforeAll(() => {
  root = realpathSync(tempDir("hotfix-arm-test-"));
  main = join(root, "repo");
  loops = join(main, ".loops");
  log = join(root, "calls.log");
  state = join(root, "state");
  mkdirSync(state);
  mkdirSync(join(root, "claude-projects"));
  const stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
  sleeper = standIn();
  env = {
    ...process.env,
    ...compileCache(root),
    FAKE_LOG: log,
    STUB_STATE: state,
    STUB_PID: String(sleeper.pid),
    RISA_CLAUDE_BIN: stub,
    RISA_HEADLESS_WAIT: "5",
    TRUNK: "dev",
    RISA_CLAUDE_PROJECTS: join(root, "claude-projects"),
    RISA_SESSIONS_DIR: "",
    RISA_MAIN: "",
    RISA_MACHINE_CONFIG: machine,
  };
  mkdirSync(main);
  git(main, "init", "-q", "-b", "dev");
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(main, "config", k, v);
  mkdirSync(join(main, "loops"), { recursive: true });
  copyLoops(main, {
    roots: [
      "loops/commands/cli.ts",
      "loops/sessions/headless.ts",
      "loops/planning/planner-model.ts",
      "loops/commands/message-pickup.ts",
      "loops/commands/prompt-front.ts",
      ...SESSION_FILES.roots,
    ],
    extra: SESSION_FILES.extra,
  });
  // A prompt for each tab's session, or none with $FAKE_NO_PROMPT (session.sh refuses an empty one).
  writeFileSync(
    join(main, "loops/prompt.sh"),
    `#!/usr/bin/env bash\n[[ -n \${FAKE_NO_PROMPT:-} ]] || echo "the $1 prompt"\n`,
  );
  chmodSync(join(main, "loops/prompt.sh"), 0o755);
  mkdirSync(join(main, "backlog"), { recursive: true });
  copyBacklog(main);
  writeFileSync(join(main, "loops/commands/backlog-front.ts"), BACKLOG_STUB);
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans/backlog.md"), "# Backlog\n\n## Items\n");
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: init");
  for (const name of ["warm", "refused", "user", "agent"])
    git(main, "worktree", "add", "-q", "-b", `hotfix/${name}`, join(loops, `hotfix-${name}`), "dev");
  // One whole start fills the cache under the hook's longer limit, so every case's is a warm one.
  const warm = hotfixOpen("warm", "agent");
  if (warm.status !== 0) throw new Error(`the warming start failed: ${warm.stderr}`);
});
afterAll(() => {
  removeTemp(root);
});
beforeEach(() => {
  rmSync(log, { force: true });
  rmSync(join(state, "row.json"), { force: true });
  rmSync(join(loops, ".sessions"), { recursive: true, force: true });
});

describe("hotfix --open's start (RISA-3909, RISA-4083)", () => {
  it("a hotfix whose session stops at once fails at once, naming the session's own error line", () => {
    expect(nameRefusal("hotfix", "refused")).toBe("");
    const r = hotfixOpen("refused", "user", { FAKE_NO_PROMPT: "1" });
    expect(r.status, r.stdout).toBe(1);
    // session.sh's own refusal, from its start trace.
    expect(r.stderr).toMatch(/hotfix-refused was given an empty argument \(its prompt\?\)/);
    expect(r.stderr).toMatch(/hotfix-refused's session didn't start/);
    expect(calls()).not.toMatch(/^claude /m);
  });

  it.each([
    ["user", "user", [], "opus"],
    ["an agent's", "agent", ["--model", "sonnet"], "sonnet"],
  ])("%s hotfix starts headless on `claude --bg`, no tab attempted", (_who, by, flags, model) => {
    const r = hotfixOpen(by, by, {}, flags);
    expect(r.status, r.stderr).toBe(0);
    const starts = calls().match(/^claude --bg .*$/gm);
    expect(starts).toHaveLength(1);
    // The start carries the hotfix's model (the default, or --model's), and its record the
    // hotfix's own kind, topic and model (RISA-4107).
    expect(starts?.[0]).toContain(` --model ${model} `);
    expect(calls()).not.toMatch(/osascript|-1712/);
    const record = sessionRecord(by);
    expect(record.headless).toBe("true");
    expect(record).toMatchObject({ kind: "hotfix", topic: by, model });
    expect(r.stderr).not.toMatch(/-1712|iTerm/);
  });

  it("starts again on the model it was asked for, until another is named", () => {
    mkdirSync(join(loops, ".sessions"), { recursive: true });
    const rec = { kind: "hotfix", topic: "agent", by: "agent", model: "haiku", modelBy: "asked" };
    writeFileSync(join(loops, ".sessions/hotfix-agent.json"), JSON.stringify(rec));
    const r = hotfixOpen("agent", "agent");
    expect(r.status, r.stderr).toBe(0);
    expect(sessionRecord("agent")).toMatchObject({ model: "haiku", modelBy: "asked" });
  });

  it("an item another start claims between the first read and the reservation refuses (RISA-4668)", () => {
    const r = hotfixOpen("agent", "agent", {}, ["--item", "7"]);
    expect(r.status, r.stdout).toBe(1);
    expect(r.stderr).toContain("B-7 is claimed by hotfix-user");
    expect(calls()).not.toMatch(/^claude /m);
    expect(existsSync(join(loops, ".hotfix-items/B-7"))).toBe(false);
  });

  it("a pinned release's command runs without another project's inherited records folder", () => {
    // A release before v0.22.0 kept the coordinator's folder in risa-console (no RISA-1910
    // rule): the front door drops it before following the pin.
    const projects = join(root, "projects");
    const risa = join(projects, "risa");
    const console_ = join(projects, "console");
    mkdirSync(join(console_, ".loops", "hotfix-x"), { recursive: true });
    mkdirSync(risa, { recursive: true });
    writeFileSync(join(risa, "risa.json"), "{}");
    const risaSessions = join(risa, ".loops", ".sessions");
    expect(foreignSessions(risaSessions, join(console_, ".loops", "hotfix-x"))).toBe(true);
    expect(foreignSessions(risaSessions, join(risa, ".loops", "slice-1"))).toBe(false);
    // A test's or job's folder (no project config above it) is a pin, kept.
    expect(foreignSessions(join(root, "other", ".loops", ".sessions"), console_)).toBe(false);
    const pin = { kind: "run", root: "/r/v0.20.10", executable: true };
    const base = { args: ["hotfix", "x", "--open"], root: "/tool", pin, route: undefined, nodeMajor: 24 };
    expect(decide({ ...base, unset: ["RISA_SESSIONS_DIR"] })).toEqual([
      "env",
      "-u",
      "RISA_SESSIONS_DIR",
      "/r/v0.20.10/bin/risa",
      "hotfix",
      "x",
      "--open",
    ]);
    expect(decide(base)).toEqual(["/r/v0.20.10/bin/risa", "hotfix", "x", "--open"]);
  });
});
