// hotfix --open's start (hotfix-arm.ts through open-session.sh's launcher, RISA-3909): against a
// throwaway repo with the scripts copied in, a fake osascript that runs the tab's line in the
// background as a tab's fresh shell would, and a stand-in claude. Nothing opens a real tab.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decide, foreignSessions } from "../commands/launch.ts";
import { nameRefusal } from "./hotfix-arm.ts";
import "../test-support/config-fixture.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { SESSION_SH as SESSION_FILES, copyLoops } from "../test-support/test-loops-files.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

// Counts its tabs and runs each one's line in the background, in a group of its own (its pid
// in $FAKE_STATE/tab-pids), its output in $FAKE_STATE/tab.log. With $FAKE_FRESH the line runs
// without RISA_SESSIONS_DIR, as an iTerm2 tab's new shell does: it inherits none of the opener's.
const FAKE_OSASCRIPT = `#!/usr/bin/env bash
echo "osascript $*" >> "$FAKE_LOG"
cat > /dev/null
n=$(( $(cat "$FAKE_STATE/tab-count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_STATE/tab-count"
fresh=()
[[ -z \${FAKE_FRESH:-} ]] || fresh=(-u RISA_SESSIONS_DIR)
set -m
env \${fresh[@]+"\${fresh[@]}"} bash -c '( for ((i = 0; i < 90; i++)); do kill -0 "$FAKE_TEST_PID" 2>/dev/null || break; sleep 1; done
  kill -KILL -- -$$ ) </dev/null >/dev/null 2>&1 &
  exec bash -c "$1"' tab "$2" </dev/null >>"$FAKE_STATE/tab.log" 2>&1 &
echo $! >> "$FAKE_STATE/tab-pids"
set +m
`;

let root, main, loops, log, state, env;
const git = (cwd, ...a) => {
  const r = runGroup("git", ["-C", cwd, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")} failed: ${r.stderr}`);
};
const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
const killTabs = () => {
  const f = join(state, "tab-pids");
  if (!existsSync(f)) return;
  for (const pid of readFileSync(f, "utf8").split("\n").filter(Boolean)) {
    try {
      process.kill(-Number(pid), "SIGKILL");
    } catch {
      // already gone
    }
  }
  rmSync(f, { force: true });
};

/** `hotfix NAME --by user --open` on worktree hotfix-NAME, its claude a stand-in running CLAUDE. */
const hotfixOpen = (name, claude, extra = {}, hold = false) => {
  const bin = join(root, `fake-claude-${name}`);
  writeFileSync(bin, `#!/usr/bin/env bash\necho "claude $*" >> "$FAKE_LOG"\n${claude}\n`);
  chmodSync(bin, 0o755);
  return runGroup(
    process.execPath,
    [join(main, "loops/commands/cli.ts"), "hotfix", name, "--by", "user", "--open", "the fix"],
    { cwd: main, encoding: "utf8", env: { ...env, RISA_CLAUDE_BIN: bin, ...extra }, hold },
  );
};

beforeAll(() => {
  root = realpathSync(tempDir("hotfix-arm-test-"));
  main = join(root, "repo");
  loops = join(main, ".loops");
  log = join(root, "calls.log");
  state = join(root, "state");
  const iterm = join(root, "Applications/iTerm.app");
  mkdirSync(state);
  mkdirSync(iterm, { recursive: true });
  mkdirSync(join(root, "claude-projects"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "osascript"), FAKE_OSASCRIPT);
  chmodSync(join(bin, "osascript"), 0o755);
  env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_LOG: log,
    FAKE_STATE: state,
    FAKE_TEST_PID: String(process.pid),
    TRUNK: "dev",
    RISA_CLAUDE_PROJECTS: join(root, "claude-projects"),
    RISA_ITERM_APP: iterm,
    RISA_SESSIONS_DIR: "",
    RISA_MAIN: "",
    RISA_MACHINE_CONFIG: "",
    RISA_OPEN_START_WAIT: "8",
    RISA_OPEN_SETTLE: "1",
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
    roots: ["loops/commands/cli.ts", "loops/sessions/open-session.ts", ...SESSION_FILES.roots],
    extra: ["sessions/open-session.sh", ...SESSION_FILES.extra],
  });
  // A prompt for each tab's session, or none with $FAKE_NO_PROMPT (session.sh refuses an empty one).
  writeFileSync(
    join(main, "loops/prompt.sh"),
    `#!/usr/bin/env bash\n[[ -n \${FAKE_NO_PROMPT:-} ]] || echo "the $1 prompt"\n`,
  );
  chmodSync(join(main, "loops/prompt.sh"), 0o755);
  mkdirSync(join(main, "backlog"), { recursive: true });
  copyBacklog(main, { cli: false });
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: init");
  for (const name of ["refused", "elsewhere"])
    git(main, "worktree", "add", "-q", "-b", `hotfix/${name}`, join(loops, `hotfix-${name}`), "dev");
});
afterAll(() => {
  killTabs();
  removeTemp(root);
});
beforeEach(() => {
  killTabs();
  rmSync(log, { force: true });
  rmSync(join(state, "tab-count"), { force: true });
  rmSync(join(loops, ".sessions"), { recursive: true, force: true });
});

describe("hotfix --open's start (RISA-3909)", () => {
  it("a hotfix whose session stops at once fails at once, naming the session's own error line", () => {
    expect(nameRefusal("hotfix", "refused")).toBe("");
    const r = hotfixOpen("refused", "exec sleep 60", { FAKE_NO_PROMPT: "1", RISA_OPEN_START_WAIT: "60" });
    expect(r.status, r.stdout).toBe(1);
    // session.sh's own refusal, from its start trace, not only the pid it ran as.
    expect(r.stderr).toMatch(/hotfix-refused was given an empty argument \(its prompt\?\)/);
    expect(r.stderr).toMatch(/hotfix-refused's session didn't open/);
    expect(calls()).not.toMatch(/^claude /m);
    expect(calls().match(/^osascript /gm)).toHaveLength(1);
  });

  it("a hotfix opened from a shell carrying another folder's RISA_SESSIONS_DIR starts: its tab records where the open waits", () => {
    // risa-console's case: the coordinator's shell carried its own records folder, the open
    // waited there, and the tab's fresh shell recorded in the project's; the open stopped a
    // session that had started.
    const other = join(root, "other", ".loops", ".sessions");
    mkdirSync(other, { recursive: true });
    const r = hotfixOpen("elsewhere", "exec sleep 60", { FAKE_FRESH: "1", RISA_SESSIONS_DIR: other }, true);
    try {
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/Opened hotfix-elsewhere/);
      const record = JSON.parse(readFileSync(join(other, "hotfix-elsewhere.json"), "utf8"));
      expect(alive(record.pid)).toBe(true);
      expect(existsSync(join(loops, ".sessions", "hotfix-elsewhere.json"))).toBe(false);
    } finally {
      r.stopGroup();
      killTabs();
    }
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
