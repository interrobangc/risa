// The session opener (`pnpm prd open`: open-session.sh, open-session.mjs)
// against a throwaway repo with these scripts copied in, real git worktrees, a
// temporary Claude projects folder (RISA_CLAUDE_PROJECTS), session records
// in the repo's .loops/.sessions and a fake osascript that records its script
// and arguments. Nothing here opens a real iTerm2 tab or starts claude.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  carryOnPrompt,
  chooseCommand,
  chooseMainCommand,
  BACKLOG_ALLOWED,
  inboxDirOf,
  inboxUntrusted,
  projectFolder,
  runThrough,
  trustWorktree,
} from "./open-session.mjs";
import { namesOf } from "./flavor.mjs";
import { requestLine } from "./session-requests.mjs";
import "./config-fixture.mjs";
import { copyBacklog } from "./test-backlog-files.mjs";
import { SESSION_SH as SESSION_FILES, copyLoops } from "./test-loops-files.mjs";
import { alive, removeTemp, runGroup, spawnGroup, tempDir, testTempDir } from "./test-temp.mjs";

/** The main backlog session's pool: the starfleet admirals (flavor.mjs). */
const ADMIRALS = namesOf("backlog");

const SESSION_SH = "/o/loops/session.sh";
/** A backlog launch's session-scoped allow flag (RISA-2678), as the command carries it. */
const ALLOW = `--allowedTools ${BACKLOG_ALLOWED.map((t) => `'${t}'`).join(" ")}`;
const W = `cd /w/.loops/t && ${SESSION_SH} prd-t`;
/** A continued session's first message after a reopen (RISA-1303), as the command quotes it. */
const reopenLine = (kind, topic) =>
  `'${carryOnPrompt(kind, topic, { usageLimit: false }).replace(/'/g, "'\\''")}'`;

const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

const plan = (status) => `# Plan: X

## Status

| Slice | State |
| ----- | ----- |
| 1     | merged |

${status}

## Architectural decisions

- Landing mode: run everything through (a decision elsewhere doesn't count).
`;

// Records each call: its arguments in $FAKE_STATE/osascript-args (one per
// line), the AppleScript from stdin in $FAKE_STATE/osascript-script.
// With $FAKE_STARTS set, its tab starts that session as session.sh would: a live
// process (its pid also in $FAKE_STATE/started-pids) recorded with its start.
// With $FAKE_CLAIMS set, its tab's session.sh stalls before claude: $FAKE_CLAIM_PID (a
// live process the test started) holds that name's start claim, with no record (RISA-1961).
// With $FAKE_RUN set, it runs the tab's own line in the background instead, as the
// tab's shell would (session.sh on RISA_CLAUDE_BIN), its output in $FAKE_STATE/tab.log:
// in a process group of its own, as a tab's shell is (its pid in $FAKE_STATE/tab-pids),
// with a watchdog of its own, from the $FAKE_RUN_FROMth tab on, the first one $FAKE_RUN_DELAY_1 seconds late.
// With $FAKE_FAIL set, it fails with that code.
const FAKE_OSASCRIPT = `#!/usr/bin/env bash
echo "osascript $*" >> "$FAKE_LOG"
printf '%s\\n' "$@" > "$FAKE_STATE/osascript-args"
cat > "$FAKE_STATE/osascript-script"
n=$(( $(cat "$FAKE_STATE/tab-count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_STATE/tab-count"
[[ -z \${FAKE_FAIL:-} ]] || exit "$FAKE_FAIL"
if [[ -n \${FAKE_RUN:-} ]] && ((n >= \${FAKE_RUN_FROM:-1})); then
  delay=0
  ((n != 1)) || delay=\${FAKE_RUN_DELAY_1:-0}
  set -m
  # Its own watchdog, as test-temp.mjs's groups have: the group is killed once the test's
  # process ($FAKE_TEST_PID) is gone, and after 90s at most, so nothing outlives a killed test.
  bash -c '( for ((i = 0; i < 90; i++)); do kill -0 "$FAKE_TEST_PID" 2>/dev/null || break; sleep 1; done
    kill -KILL -- -$$ ) </dev/null >/dev/null 2>&1 &
    sleep "$1"; exec bash -c "$2"' tab "$delay" "$2" </dev/null >>"$FAKE_STATE/tab.log" 2>&1 &
  echo $! >> "$FAKE_STATE/tab-pids"
  set +m
fi
if [[ -n \${FAKE_STARTS:-} ]]; then
  sleep 30 </dev/null >/dev/null 2>&1 &
  echo $! >> "$FAKE_STATE/started-pids"
  mkdir -p "$FAKE_SESSIONS"
  printf '{"pid":%s,"kind":"hotfix","started":"%s"}' $! "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$FAKE_SESSIONS/$FAKE_STARTS.json"
fi
if [[ -n \${FAKE_CLAIMS:-} ]]; then
  mkdir -p "$FAKE_SESSIONS"
  printf '{"pid":%s,"started":"%s"}' "$FAKE_CLAIM_PID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$FAKE_SESSIONS/$FAKE_CLAIMS.pending"
fi
`;

let root, main, loops, log, state, projects, iterm, env;
const open = (args, extra = {}) =>
  spawnSync("bash", [join(main, "loops/prd.sh"), "open", ...args], {
    cwd: main,
    encoding: "utf8",
    env: { ...env, ...extra },
  });
const ok = (args, extra) => {
  const r = open(args, extra);
  if (r.status !== 0) throw new Error(`open ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
};
const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
// osascript - LINE SESSION BACKGROUND: the script comes from stdin. The tab's
// line is the command with exec after its cd, so the tab closes with it.
const tabArgs = () => readFileSync(join(state, "osascript-args"), "utf8").split("\n");
const tabCommand = () => tabArgs()[1];
const tabScript = () => readFileSync(join(state, "osascript-script"), "utf8");
/** The line a tab runs for worktree NAME: cd, then exec session.sh SESSION, then claude's args. */
const tabLine = (name, session, rest) =>
  `cd ${join(loops, name)} && exec ${join(main, "loops/session.sh")} ${session} -- ${rest}`;
const writeRecord = (session, record) => {
  mkdirSync(join(loops, ".sessions"), { recursive: true });
  writeFileSync(join(loops, ".sessions", `${session}.json`), JSON.stringify(record));
};
/** Saves a Claude conversation for worktree NAME, as Claude Code does. */
const saveConversation = (name) => {
  const folder = join(projects, projectFolder(join(loops, name)));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "0b5e-session.jsonl"), '{"type":"user"}\n');
};

beforeAll(() => {
  root = realpathSync(tempDir("open-session-test-"));
  main = join(root, "repo");
  loops = join(main, ".loops");
  log = join(root, "calls.log");
  state = join(root, "state");
  projects = join(root, "claude-projects");
  iterm = join(root, "Applications/iTerm.app");
  mkdirSync(state);
  mkdirSync(projects);
  mkdirSync(iterm, { recursive: true });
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
    RISA_CLAUDE_PROJECTS: projects,
    RISA_ITERM_APP: iterm,
    // A recorded session's own sessions dir would leak in and win over the test repo's.
    RISA_SESSIONS_DIR: "",
    // No machine config: this machine's own would set the sessions' permission mode.
    RISA_MACHINE_CONFIG: "",
    // The fake tabs start nothing: no wait for a session (RISA-1470's own tests set it).
    RISA_OPEN_START_WAIT: "0",
  };

  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(main, "config", k, v);
  mkdirSync(join(main, "loops"), { recursive: true });
  copyLoops(main, {
    roots: ["loops/open-session.mjs", ...SESSION_FILES.roots],
    extra: ["prd.sh", "open-session.sh", ...SESSION_FILES.extra],
  });
  mkdirSync(join(main, "backlog"));
  copyBacklog(main, { cli: false });
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: init");

  // auto: queued (run-through); asks: asks before each landing; plan-v: a
  // planner; auto-1: a slice, which has no session of its own.
  for (const [topic, status] of [
    ["auto", "**Landing mode: run everything through** (queued with `pnpm prd queue auto`)."],
    ["asks", "**Landing mode: ask before each landing.**"],
  ]) {
    git(main, "branch", `prd/${topic}`);
    git(main, "worktree", "add", "-q", join(loops, topic), `prd/${topic}`);
    mkdirSync(join(loops, topic, "plans"));
    writeFileSync(join(loops, topic, "plans", `${topic}-plan.md`), plan(status));
  }
  git(main, "worktree", "add", "-q", "-b", "plan/v", join(loops, "plan-v"), "dev");
  // plan-w: a store topic's planner, a detached checkout of the trunk with no branch.
  git(main, "worktree", "add", "-q", "--detach", join(loops, "plan-w"), "dev");
  git(main, "worktree", "add", "-q", "-b", "slice/auto/1", join(loops, "auto-1"), "prd/auto");
  git(main, "worktree", "add", "-q", "-b", "hotfix/trim", join(loops, "hotfix-trim"), "dev");
}, 60_000);
afterAll(() => {
  killTabs();
  removeTemp(root);
});
/** Stops every fake tab's process group (a tab's shell is its own group). */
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
beforeEach(() => {
  killTabs();
  rmSync(log, { force: true });
  rmSync(join(state, "osascript-args"), { force: true });
  rmSync(join(state, "tab-count"), { force: true });
  rmSync(join(loops, ".sessions"), { recursive: true, force: true });
});

describe("backlog, recovery and hotfix sessions", () => {
  const wrapper = join("/o", "session.sh");

  it("a backlog session opens fresh in the main checkout on its recorded model and stays managed", () => {
    expect(
      chooseMainCommand({
        name: "backlog",
        main: "/m",
        wrapper,
        record: { kind: "backlog", model: "sonnet", managed: true },
        captain: "Pike",
      }),
    ).toMatchObject({
      session: "backlog",
      title: "Pike",
      mode: "fresh",
      managed: true,
      command: `cd /m && ${wrapper} backlog --kind backlog --managed -- ${ALLOW} --model sonnet --permission-mode auto --remote-control Pike "$(RISA_CAPTAIN=Pike /o/prompt.sh backlog)"`,
    });
  });

  it("the main backlog session reopens as a new captain, never its last one", () => {
    const seen = new Set();
    for (let i = 0; i < 40; i++) {
      const c = chooseMainCommand({
        name: "backlog",
        main: "/m",
        wrapper,
        record: { kind: "backlog", remote: "Riker" },
      });
      expect(ADMIRALS).toContain(c.title);
      expect(c.title).not.toBe("Riker");
      expect(c.session).toBe("backlog");
      expect(c.command).toContain(
        `${wrapper} backlog --kind backlog -- ${ALLOW} --model opus --permission-mode auto --remote-control ${c.title} `,
      );
      seen.add(c.title);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it("a named backlog session reopens under its recorded Remote Control name, with no captain", () => {
    expect(
      chooseMainCommand({
        name: "backlog-x",
        main: "/m",
        wrapper,
        record: { kind: "backlog", model: "sonnet", managed: true, remote: "backlog - x" },
      }),
    ).toEqual(expect.not.objectContaining({ title: expect.anything() }));
    expect(
      chooseMainCommand({
        name: "backlog-x",
        main: "/m",
        wrapper,
        record: { kind: "backlog", model: "sonnet", managed: true, remote: "backlog - x" },
      }).command,
    ).toBe(
      `cd /m && ${wrapper} backlog-x --kind backlog --managed -- ${ALLOW} --model sonnet --permission-mode auto --remote-control 'backlog - x' "$(/o/prompt.sh backlog)"`,
    );
  });

  it("a recovery session opens fresh with its prompt and no model unless one was recorded", () => {
    expect(
      chooseMainCommand({ name: "recover", main: "/m", wrapper, record: { kind: "recovery" } }).command,
    ).toBe(
      `cd /m && ${wrapper} recover --kind recovery -- --permission-mode auto --remote-control recover "$(/o/prompt.sh recover)"`,
    );
  });

  it("only a backlog launch carries the session's allow flag; it reaches claude as a flag, not swallowing the prompt (RISA-2678)", () => {
    const backlog = chooseMainCommand({
      name: "b",
      main: "/m",
      wrapper,
      record: { kind: "backlog" },
    }).command;
    expect(backlog).toMatch(/-- --allowedTools '[^']+'( '[^']+')* --model /);
    expect(BACKLOG_ALLOWED).toContain("Bash(risa:*)");
    for (const kind of ["recovery", "tender", "coordinator"])
      expect(chooseMainCommand({ name: kind, main: "/m", wrapper, record: { kind } }).command).not.toContain(
        "--allowedTools",
      );
    for (const conversation of [false, true])
      expect(
        chooseCommand({ dir: "/w/.loops/t", branch: "prd/t", runThrough: false, wrapper, conversation })
          .command,
      ).not.toContain("--allowedTools");
  });

  it("records a fresh worktree trusted in the account's .claude.json, keeping its other keys (RISA-2675)", () => {
    const tmp = realpathSync(testTempDir("trust-"));
    const main = join(tmp, "repo");
    const wt = join(main, ".loops", "fresh");
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(main, "risa.json"), "{}");
    const state = join(tmp, ".claude.json");
    const before = {
      oauthAccount: { id: "x" },
      projects: { [main]: { allowedTools: ["a"], hasTrustDialogAccepted: true }, [wt]: { lastCost: 3 } },
    };
    // A worktree isn't covered by its main checkout's answer in Claude Code: written all the same.
    before.projects[main].hasTrustDialogAccepted = false;
    writeFileSync(state, JSON.stringify(before));
    expect(trustWorktree(wt, { main, state })).toBe(true);
    const after = JSON.parse(readFileSync(state, "utf8"));
    expect(after.oauthAccount).toEqual({ id: "x" });
    expect(after.projects[main]).toEqual(before.projects[main]);
    expect(after.projects[wt]).toEqual({ lastCost: 3, hasTrustDialogAccepted: true });
    expect(readdirSync(tmp).sort()).toEqual([".claude.json", "repo"]);
    // Not a Risa worktree of a configured project: left alone.
    const elsewhere = join(tmp, "elsewhere");
    mkdirSync(elsewhere);
    expect(trustWorktree(elsewhere, { main, state })).toBe(false);
    rmSync(join(main, "risa.json"));
    mkdirSync(join(main, ".loops", "other"));
    expect(trustWorktree(join(main, ".loops", "other"), { main, state })).toBe(false);
    expect(JSON.parse(readFileSync(state, "utf8")).projects).toEqual(after.projects);
    // No account file: none is created.
    writeFileSync(join(main, "risa.json"), "{}");
    expect(trustWorktree(wt, { main, state: join(tmp, "none.json") })).toBe(false);
    expect(existsSync(join(tmp, "none.json"))).toBe(false);
  });

  it("refuses any other kind of record", () => {
    expect(() => chooseMainCommand({ name: "x", main: "/m", wrapper, record: { kind: "prd" } })).toThrow(
      /not a backlog, recovery or inbox/,
    );
  });

  it("the inbox session reopens through prd.sh inbox in its recorded directory, on prd.sh's model", () => {
    const prd = wrapper.replace(/session\.sh$/, "prd.sh");
    // A record from the old default (Opus) passes no --model: prd.sh's Sonnet at low effort takes over.
    const record = { kind: "inbox", model: "opus", managed: true, dir: "/h/.risa/inbox" };
    expect(chooseMainCommand({ name: "inbox", main: "/m", wrapper, record })).toMatchObject({
      session: "inbox",
      kind: "inbox",
      mode: "fresh",
      managed: true,
      command: `cd /m && ${prd} inbox --dir /h/.risa/inbox --managed`,
    });
    // No directory or model recorded: the default directory; by hand stays by hand.
    expect(
      chooseMainCommand({ name: "inbox", main: "/m", wrapper, record: { kind: "inbox" }, inboxDir: "/d" })
        .command,
    ).toBe(`cd /m && ${prd} inbox --dir /d`);
  });

  it("the inbox directory is the record's, else RISA_INBOX_DIR, else ~/.risa/inbox", () => {
    expect(inboxDirOf({ dir: "/r" }, { RISA_INBOX_DIR: "/e" })).toBe("/r");
    expect(inboxDirOf(null, { RISA_INBOX_DIR: "/e" })).toBe("/e");
    expect(inboxDirOf({}, {})).toMatch(/\/\.risa\/inbox$/);
  });

  it("the inbox directory is trusted after a saved conversation there, or Claude Code's accepted folder", () => {
    const tmp = realpathSync(testTempDir("inbox-trust-"));
    const dir = join(tmp, "home/.risa/inbox");
    const projects = join(tmp, "projects");
    const config = join(tmp, "claude.json");
    const opts = { projects, config };
    expect(inboxUntrusted(dir, opts)).toMatch(/doesn't exist yet: run `pnpm prd inbox` once by hand/);
    mkdirSync(dir, { recursive: true });
    expect(inboxUntrusted(dir, opts)).toBe(
      `its directory ${dir} isn't trusted yet: run \`pnpm prd inbox\` once by hand and accept the folder`,
    );
    // Another folder's trust, or one not accepted, doesn't count; a folder above it does.
    const trust = (projectsMap) => writeFileSync(config, JSON.stringify({ projects: projectsMap }));
    trust({
      [join(tmp, "other")]: { hasTrustDialogAccepted: true },
      [dir]: { hasTrustDialogAccepted: false },
    });
    expect(inboxUntrusted(dir, opts)).toMatch(/isn't trusted yet/);
    trust({ [join(tmp, "home")]: { hasTrustDialogAccepted: true } });
    expect(inboxUntrusted(dir, opts)).toBeNull();
    writeFileSync(config, "not json");
    expect(inboxUntrusted(dir, opts)).toMatch(/isn't trusted yet/);
    mkdirSync(join(projects, projectFolder(dir)), { recursive: true });
    writeFileSync(join(projects, projectFolder(dir), "s.jsonl"), "{}\n");
    expect(inboxUntrusted(dir, opts)).toBeNull();
  });

  it("a hotfix continues in its worktree on its recorded model, and is fresh after a rotation", () => {
    const base = { dir: "/w/hotfix-t", branch: "hotfix/t", conversation: true, runThrough: false, wrapper };
    expect(chooseCommand({ ...base, record: { model: "sonnet" } }).command).toBe(
      `cd /w/hotfix-t && ${wrapper} hotfix-t -- --model sonnet --permission-mode auto --continue --remote-control hotfix-t`,
    );
    const fresh = chooseCommand({ ...base, record: { model: "sonnet", rotating: true } });
    expect(fresh.mode).toBe("fresh");
    expect(fresh.command).toBe(
      `cd /w/hotfix-t && ${wrapper} hotfix-t -- --model sonnet --permission-mode auto --remote-control hotfix-t "$(/o/prompt.sh hotfix t)"`,
    );
  });

  it("a hotfix whose record carries its conversation's id resumes that one by id (RISA-1186)", () => {
    const base = { dir: "/w/hotfix-t", branch: "hotfix/t", conversation: true, runThrough: false, wrapper };
    const record = { model: "sonnet", session: "0b5c2e1a-6f3d-4a7e-9c21-5d8e7f6a1b20" };
    const resumed = chooseCommand({ ...base, record });
    expect(resumed.mode).toBe("continue");
    expect(resumed.command).toBe(
      `cd /w/hotfix-t && ${wrapper} hotfix-t -- --model sonnet --permission-mode auto --resume ${record.session} --remote-control hotfix-t`,
    );
    // No saved conversation, or a rotation cut short: fresh, as before.
    const prompt = `--remote-control hotfix-t "$(/o/prompt.sh hotfix t)"`;
    expect(chooseCommand({ ...base, conversation: false, record }).command).toContain(
      `--model sonnet --permission-mode auto ${prompt}`,
    );
    expect(chooseCommand({ ...base, record: { ...record, rotating: true } }).mode).toBe("fresh");
    // A prd or plan session keeps --continue, recorded id or not.
    const prd = { dir: "/w/.loops/t", branch: "prd/t", conversation: true, runThrough: false, wrapper };
    expect(chooseCommand({ ...prd, record }).command).toContain("--continue --remote-control prd-t");
  });

  it("pnpm prd open reopens a recorded backlog session fresh, even with conversations in the main checkout", () => {
    const folder = join(projects, projectFolder(main));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "someone-else.jsonl"), '{"type":"user"}\n');
    writeRecord("backlog", { kind: "backlog", model: "sonnet", ended: "2026-01-01T00:00:00Z" });
    const out = ok(["backlog", "--print"]);
    expect(out).toContain(`cd ${main} && `);
    const captain = /^backlog as ([A-Za-z]+) /m.exec(out)?.[1];
    expect(ADMIRALS).toContain(captain);
    expect(out).toContain(
      `--model sonnet --permission-mode auto --remote-control ${captain} "$(RISA_CAPTAIN=${captain} ${join(main, "loops/prompt.sh")} backlog)"`,
    );
    expect(out).not.toContain("--continue");
    rmSync(folder, { recursive: true });
  });

  it("pnpm prd open continues a hotfix in its worktree", () => {
    saveConversation("hotfix-trim");
    writeRecord("hotfix-trim", { kind: "hotfix", model: "sonnet", ended: "2026-01-01T00:00:00Z" });
    const out = ok(["hotfix-trim", "--print"]);
    expect(out).toContain(`cd ${join(loops, "hotfix-trim")} && `);
    expect(out).toContain("--model sonnet --permission-mode auto --continue --remote-control hotfix-trim");
    writeRecord("hotfix-trim", {
      kind: "hotfix",
      model: "sonnet",
      session: "7d1e4b2c-3a5f-4c8d-b6e9-2f0a1c3d5e7b",
      ended: "2026-01-01T00:00:00Z",
    });
    expect(ok(["hotfix-trim", "--print"])).toContain(
      "--model sonnet --permission-mode auto --resume 7d1e4b2c-3a5f-4c8d-b6e9-2f0a1c3d5e7b --remote-control hotfix-trim",
    );
    rmSync(join(projects, projectFolder(join(loops, "hotfix-trim"))), { recursive: true });
  });

  it("refuses a live backlog or hotfix session, and a name with no worktree or record", () => {
    const live = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      const rec = { pid: live.pid, started: new Date().toISOString() };
      writeRecord("backlog", { ...rec, kind: "backlog" });
      writeRecord("hotfix-trim", { ...rec, kind: "hotfix" });
      expect(open(["backlog", "--print"]).stderr).toMatch(/backlog is already live/);
      expect(open(["hotfix-trim", "--print"]).stderr).toMatch(/hotfix-trim is already live/);
    } finally {
      live.kill("SIGKILL");
    }
    const none = open(["nope", "--print"]);
    expect(none.status).not.toBe(0);
    expect(none.stderr).toMatch(/no worktree nope/);
  });

  it("starts one orchestrator per worktree: a resume or a fresh start while one is live is refused, naming it; once it ends a resume starts (RISA-2022)", () => {
    const openGroup = (args) =>
      runGroup("bash", [join(main, "loops/prd.sh"), "open", ...args], { cwd: main, encoding: "utf8", env });
    saveConversation("auto");
    // The resumed orchestrator, live: its record as session.sh writes it.
    const live = spawnGroup("sleep", ["30"], { stdio: "ignore", limit: 60 });
    const record = {
      pid: live.pid,
      kind: "prd",
      topic: "auto",
      started: new Date().toISOString(),
      command: "claude --continue --remote-control prd-auto",
      managed: true,
    };
    try {
      writeRecord("prd-auto", record);
      const resume = openGroup(["auto", "--background"]);
      expect(resume.status).toBe(1);
      expect(resume.stderr).toMatch(new RegExp(`open: prd-auto is already live \\(pid ${live.pid}\\)`));
      // No saved conversation: the opener would start fresh, and is refused the same.
      rmSync(join(projects, projectFolder(join(loops, "auto"))), { recursive: true });
      const fresh = openGroup(["auto", "--background"]);
      expect(fresh.status).toBe(1);
      expect(fresh.stderr).toMatch(new RegExp(`open: prd-auto is already live \\(pid ${live.pid}\\)`));
      expect(calls()).not.toMatch(/osascript/);
    } finally {
      live.stopGroup();
    }
    // Ended for real (its session.sh records the end): the next resume opens.
    writeRecord("prd-auto", { ...record, ended: new Date().toISOString(), exit: 0 });
    saveConversation("auto");
    const after = openGroup(["auto", "--background"]);
    expect(after.status, after.stderr).toBe(0);
    expect(after.stdout).toMatch(/Opened prd-auto in a new background iTerm2 tab/);
    expect(tabCommand()).toContain("--continue --remote-control prd-auto");
    rmSync(join(projects, projectFolder(join(loops, "auto"))), { recursive: true });
  });
});

describe("choosing the command", () => {
  it("names the permission mode, auto by default, else the one given, opened, continued or headless (RISA-1391)", () => {
    const prd = { dir: "/w/.loops/t", branch: "prd/t", runThrough: false, wrapper: SESSION_SH };
    expect(chooseCommand({ ...prd, conversation: false }).command).toContain(
      "-- --model opus --permission-mode auto --remote-control prd-t",
    );
    expect(chooseCommand({ ...prd, conversation: true }).command).toContain(
      "-- --model opus --permission-mode auto --continue --remote-control prd-t",
    );
    for (const conversation of [false, true])
      expect(chooseCommand({ ...prd, conversation, permissionMode: "manual" }).command).toContain(
        "--permission-mode manual --",
      );
    const headless = chooseCommand({
      ...prd,
      conversation: false,
      permissionMode: "acceptEdits",
      record: { headless: "true" },
      headless: { live: false, configDir: null, transcript: false },
    });
    expect(headless.command).toContain(
      "--headless -- --model opus --permission-mode acceptEdits --remote-control",
    );
    expect(headless.fallback).toContain("--permission-mode acceptEdits --remote-control");
    const main = { name: "backlog-x", main: "/m", wrapper: SESSION_SH, record: { kind: "backlog" } };
    expect(chooseMainCommand(main).command).toContain("--model opus --permission-mode auto --remote-control");
    expect(chooseMainCommand({ ...main, permissionMode: "plan" }).command).toContain(
      "--model opus --permission-mode plan --remote-control",
    );
  });

  it("continues a saved conversation, keeping the Remote Control name", () => {
    expect(
      chooseCommand({
        dir: "/w/.loops/t",
        branch: "prd/t",
        conversation: true,
        runThrough: true,
        wrapper: SESSION_SH,
      }),
    ).toEqual({
      session: "prd-t",
      kind: "prd",
      topic: "t",
      mode: "continue",
      auto: true,
      managed: false,
      command: `${W} --auto -- --model opus --permission-mode auto --continue --remote-control prd-t ${reopenLine("prd", "t")}`,
    });
  });

  it("starts, continues and rotates an orchestrator on its recorded model, else opus (RISA-1109)", () => {
    const choose = (conversation, record) =>
      chooseCommand({
        dir: "/w/.loops/t",
        branch: "prd/t",
        conversation,
        runThrough: false,
        record,
        wrapper: SESSION_SH,
      }).command;
    expect(choose(false, null)).toBe(
      `${W} -- --model opus --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume)"`,
    );
    expect(choose(true, {})).toBe(
      `${W} -- --model opus --permission-mode auto --continue --remote-control prd-t ${reopenLine("prd", "t")}`,
    );
    expect(choose(true, { rotating: true })).toBe(
      `${W} -- --model opus --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume)"`,
    );
    expect(choose(false, { model: "fable" })).toBe(
      `${W} -- --model fable --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume)"`,
    );
    expect(choose(true, { model: "fable" })).toBe(
      `${W} -- --model fable --permission-mode auto --continue --remote-control prd-t ${reopenLine("prd", "t")}`,
    );
    expect(choose(true, { model: "fable", rotating: true })).toBe(
      `${W} -- --model fable --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume)"`,
    );
  });

  it("starts a fresh orchestrator with the resume prompt, --auto only for run-through", () => {
    const fresh = (auto) =>
      chooseCommand({
        dir: "/w/.loops/t",
        branch: "prd/t",
        conversation: false,
        runThrough: auto,
        wrapper: SESSION_SH,
      }).command;
    expect(fresh(false)).toBe(
      `${W} -- --model opus --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume)"`,
    );
    expect(fresh(true)).toBe(
      `${W} --auto -- --model opus --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume --auto)"`,
    );
  });

  it("carries a record's run-through over to the new session", () => {
    const choose = (record) =>
      chooseCommand({
        dir: "/w/.loops/t",
        branch: "prd/t",
        conversation: false,
        runThrough: false,
        record,
        wrapper: SESSION_SH,
      });
    expect(choose({ auto: true })).toMatchObject({
      auto: true,
      command: `${W} --auto -- --model opus --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume --auto)"`,
    });
    expect(choose({ auto: false }).auto).toBe(false);
    expect(choose(null).auto).toBe(false);
  });

  it("starts fresh, never --continue, when the record says a rotation was under way", () => {
    expect(
      chooseCommand({
        dir: "/w/.loops/t",
        branch: "prd/t",
        conversation: true,
        runThrough: false,
        record: { rotating: true, auto: true },
        wrapper: SESSION_SH,
      }),
    ).toMatchObject({
      mode: "fresh",
      command: `${W} --auto -- --model opus --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume --auto)"`,
    });
  });

  it("gives a planner the plan prompt", () => {
    expect(
      chooseCommand({
        dir: "/w/.loops/plan-u",
        branch: "plan/u",
        conversation: false,
        runThrough: false,
        wrapper: SESSION_SH,
      }),
    ).toMatchObject({
      session: "plan-u",
      mode: "fresh",
      command: `cd /w/.loops/plan-u && ${SESSION_SH} plan-u -- --model opus --permission-mode auto --remote-control plan-u "$(/o/loops/prompt.sh plan u)"`,
    });
  });

  it("carries a record's managed over, continued or fresh, and reopens a run-through planner with --auto", () => {
    const choose = (branch, conversation, record) =>
      chooseCommand({
        dir: `/w/.loops/${branch.replace("/", "-").replace(/^prd-/, "")}`,
        branch,
        conversation,
        runThrough: false,
        record,
        wrapper: SESSION_SH,
      });
    expect(choose("prd/t", true, { managed: true })).toMatchObject({
      managed: true,
      command: `${W} --managed -- --model opus --permission-mode auto --continue --remote-control prd-t ${reopenLine("prd", "t")}`,
    });
    expect(choose("prd/t", false, { managed: true, auto: true }).command).toBe(
      `${W} --auto --managed -- --model opus --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume --auto)"`,
    );
    expect(choose("prd/t", false, { auto: true }).managed).toBe(false);
    expect(choose("plan/u", false, { managed: true, auto: true })).toMatchObject({
      managed: true,
      command: `cd /w/.loops/plan-u && ${SESSION_SH} plan-u --auto --managed -- --model opus --permission-mode auto --remote-control plan-u "$(/o/loops/prompt.sh plan u --auto)"`,
    });
  });

  it("--carry-on: a continued prd or plan session gets the carry-on prompt; a fresh one keeps its resume prompt", () => {
    const choose = (branch, conversation, record = { managed: true }) =>
      chooseCommand({
        dir: `/w/.loops/${branch.replace("/", "-").replace(/^prd-/, "")}`,
        branch,
        conversation,
        runThrough: false,
        record,
        wrapper: SESSION_SH,
        carryOn: true,
      });
    expect(choose("prd/t", true).command).toBe(
      `${W} --managed -- --model opus --permission-mode auto --continue --remote-control prd-t '${carryOnPrompt("prd", "t").replace(/'/g, "'\\''")}'`,
    );
    expect(carryOnPrompt("prd", "t")).toMatch(
      /usage limit, and the limit has now reset\. .*pnpm prd land --resume/,
    );
    expect(choose("plan/u", true).command).toContain(
      `--continue --remote-control plan-u '${carryOnPrompt("plan", "u")}'`,
    );
    expect(choose("prd/t", false).command).toBe(
      `${W} --managed -- --model opus --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume)"`,
    );
    expect(choose("prd/t", true, { managed: true, rotating: true }).mode).toBe("fresh");
  });

  it("names an absolute session.sh outside the worktree, the opener's own by default", () => {
    const dir = "/w/.loops/old";
    const { command } = chooseCommand({ dir, branch: "prd/old", conversation: true, runThrough: false });
    const wrapper = /&& (\S+\/session\.sh) prd-old/.exec(command)?.[1];
    expect(wrapper).toBe(fileURLToPath(new URL("./session.sh", import.meta.url)));
    expect(wrapper.startsWith("/")).toBe(true);
    expect(wrapper.startsWith(dir)).toBe(false);
    const quoted = chooseCommand({
      dir,
      branch: "prd/old",
      conversation: true,
      runThrough: false,
      wrapper: "/my repo/loops/session.sh",
    });
    expect(quoted.command).toContain("&& '/my repo/loops/session.sh' prd-old");
  });

  it("refuses a worktree that isn't a PRD or a planner", () => {
    expect(() =>
      chooseCommand({
        dir: "/w/.loops/t-1",
        branch: "slice/t/1",
        conversation: false,
        runThrough: false,
        wrapper: SESSION_SH,
      }),
    ).toThrow(/only prd\/, plan\/ and hotfix\/ worktrees/);
  });

  it("reads run-through from _Status_ only", () => {
    expect(runThrough(plan("**Landing mode: run everything through** (queued)."))).toBe(true);
    expect(runThrough(plan("Landing mode: **run it through** (the user)."))).toBe(true);
    expect(runThrough(plan("**Landing mode: ask before each landing.**"))).toBe(false);
    expect(runThrough(plan("**Landing mode: land some automatically** (wave 1)."))).toBe(false);
    expect(runThrough("# Plan\n\nLanding mode: run everything through\n")).toBe(false);
  });

  it("names the projects folder as Claude Code does", () => {
    expect(projectFolder("/Users/x/git/example.com/.loops/loop-recovery")).toBe(
      "-Users-x-git-example-com--loops-loop-recovery",
    );
  });
});

describe("pnpm prd open", () => {
  it("opens a fresh resume session in a new iTerm2 tab when there's no saved conversation", () => {
    const out = ok(["auto"]);
    expect(out).toMatch(/Opened prd-auto in a new iTerm2 tab \(a fresh session with the resume prompt\)/);
    expect(tabCommand()).toBe(
      tabLine(
        "auto",
        "prd-auto --auto",
        `--model opus --permission-mode auto --remote-control prd-auto "$(${join(main, "loops/prompt.sh")} orchestrator auto --resume --auto)"`,
      ),
    );
    const script = tabScript();
    expect(script).toMatch(/tell application "iTerm2"/);
    expect(script).toMatch(/if not quiet then activate/);
    expect(script).toMatch(/set newTab to \(create tab with default profile\)/);
    expect(script).toMatch(/tell newSession[\s\S]*write text cmd/);
    expect(script).not.toMatch(/current session of current window/);
    expect(tabArgs().slice(0, 4)).toEqual(["-", tabCommand(), "prd-auto", "0"]);
  });

  it("opens in the background: no activate, the earlier tab reselected, the command written to the new tab", () => {
    const out = ok(["auto", "--background"]);
    expect(out).toMatch(/Opened prd-auto in a new background iTerm2 tab/);
    expect(tabArgs()[3]).toBe("1");
    const script = tabScript();
    // The only activate is behind the quiet flag the background sets.
    expect(script.match(/activate/g)).toEqual(["activate"]);
    expect(script).toMatch(/if not quiet then activate/);
    expect(script).toMatch(/set previousTab to current tab of theWindow/);
    expect(script).toMatch(/tell previousTab to select/);
    expect(script).toMatch(/set newSession to current session of newTab/);
    expect(script).toMatch(/tell newSession\s+set name to tabTitle\s+write text cmd/);
    // "title" is a session property in iTerm2: a variable of that name breaks "set name"
    expect(script).not.toMatch(/set title to/);
  });

  it("falls back when iTerm2 has no current window: the first window, else a new one (B-468)", () => {
    ok(["auto", "--background"]);
    const script = tabScript();
    // current window is missing value when iTerm2 is hidden, minimised or has no key window.
    expect(script).toMatch(
      /try\s+set theWindow to current window\s+on error m number n\s+if n is -1712 then error m number n\s+end try/,
    );
    expect(script).toMatch(
      /if theWindow is missing value then\s+try\s+set theWindow to first window\s+on error m number n\s+if n is -1712 then error m number n\s+end try\s+end if/,
    );
    // Each try passes a timed-out event on (RISA-2298): a hung iTerm2 is never taken as no window.
    // Its tab is addressed only once a window is in hand, and never fails the open.
    const inWindow = script.slice(script.indexOf("if theWindow is not missing value then"));
    expect(script.indexOf("if theWindow is not missing value then")).toBeLessThan(
      script.indexOf("current tab of theWindow"),
    );
    expect(inWindow).toMatch(
      /try\s+set previousTab to current tab of theWindow\s+on error m number n\s+if n is -1712 then error m number n\s+end try/,
    );
    expect(script).toMatch(
      /if quiet and previousTab is not missing value then\s+try\s+tell previousTab to select/,
    );
    // No usable window, or no tab made in it: a new window, and the command goes to its session.
    expect(script).toMatch(
      /if newSession is missing value then\s+set newWindow to \(create window with default profile\)\s+set newSession to current session of newWindow\s+end if\s+tell newSession/,
    );
    expect(script).not.toMatch(/current (tab|session) of current window/);
    expect(script).not.toMatch(/count of windows/);
  });

  it("opens any command line in a tab with --command, exec'd so the tab closes with it", () => {
    ok(["--command", "cd /x && loops/rotate-into.sh prd-t 42", "--title", "prd-t", "--background"]);
    expect(tabArgs().slice(1, 4)).toEqual(["cd /x && exec loops/rotate-into.sh prd-t 42", "prd-t", "1"]);
    ok(["--command", "echo hi", "--title", "x"]);
    expect(tabCommand()).toBe("exec echo hi");
    // A line leading with an assignment execs its own command: `exec prompt=…` is no command.
    const assigned = `cd /x && prompt="$(echo hi)" && exec loops/session.sh backlog-t "$prompt"`;
    ok(["--command", assigned, "--title", "t"]);
    expect(tabCommand()).toBe(assigned);
    expect(open(["auto", "--command", "echo hi"]).stderr).toMatch(/a worktree or --command, not both/);
    const printed = ok(["--command", "echo hi", "--print"]);
    expect(printed).toContain("  echo hi");
  });

  it("reads the session's record: run-through carried over, a rotation reopened fresh", () => {
    writeRecord("prd-asks", { pid: 1, auto: true, ended: "2026-11-21T00:00:00Z" });
    ok(["asks"]);
    expect(tabCommand()).toBe(
      tabLine(
        "asks",
        "prd-asks --auto",
        `--model opus --permission-mode auto --remote-control prd-asks "$(${join(main, "loops/prompt.sh")} orchestrator asks --resume --auto)"`,
      ),
    );
    saveConversation("plan-v");
    writeRecord("plan-v", { pid: 1, rotating: true });
    expect(ok(["plan-v"])).toMatch(/a fresh session with the resume prompt/);
    expect(tabCommand()).toBe(
      tabLine(
        "plan-v",
        "plan-v",
        `--model opus --permission-mode auto --remote-control plan-v "$(${join(main, "loops/prompt.sh")} plan v)"`,
      ),
    );
    rmSync(join(projects, projectFolder(join(loops, "plan-v"))), { recursive: true, force: true });
  });

  it("reopens a managed, run-through planner as one: --managed and the --auto plan prompt", () => {
    writeRecord("plan-v", { pid: 1, auto: true, managed: true, ended: "2026-11-21T00:00:00Z" });
    ok(["plan-v"]);
    expect(tabCommand()).toBe(
      tabLine(
        "plan-v",
        "plan-v --auto --managed",
        `--model opus --permission-mode auto --remote-control plan-v "$(${join(main, "loops/prompt.sh")} plan v --auto)"`,
      ),
    );
  });

  it("reopens a managed planner in a detached plan-<topic> checkout, its topic read from the folder", () => {
    writeRecord("plan-w", { pid: 1, auto: true, managed: true, ended: "2026-11-21T00:00:00Z" });
    ok(["plan-w"]);
    expect(tabCommand()).toBe(
      tabLine(
        "plan-w",
        "plan-w --auto --managed",
        `--model opus --permission-mode auto --remote-control plan-w "$(${join(main, "loops/prompt.sh")} plan w --auto)"`,
      ),
    );
  });

  it("--carry-on reaches the opener's choice: the saved conversation continues with the carry-on prompt", () => {
    writeRecord("plan-v", { pid: 1, auto: true, managed: true, ended: "2026-11-21T00:00:00Z" });
    saveConversation("plan-v");
    try {
      ok(["plan-v", "--carry-on"]);
      expect(tabCommand()).toContain(
        "--continue --remote-control plan-v 'This session stopped on a usage limit",
      );
      ok(["plan-v"]);
      expect(tabCommand()).toMatch(
        /--continue --remote-control plan-v 'This session was reopened after it stopped/,
      );
    } finally {
      rmSync(join(projects, projectFolder(join(loops, "plan-v"))), { recursive: true, force: true });
    }
  });

  it("reopens a design-fable row's planner on Fable, fresh or continued, and any other on opus", () => {
    mkdirSync(join(main, "plans"), { recursive: true });
    const table = (flags) =>
      `# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| \`v\` | ${flags} | — | — | — |\n`;
    writeFileSync(join(main, "plans/backlog.md"), table("design-fable, design"));
    try {
      ok(["plan-v"]);
      expect(tabCommand()).toContain('--model fable --permission-mode auto --remote-control plan-v "$(');
      saveConversation("plan-v");
      ok(["plan-v"]);
      expect(tabCommand()).toContain(
        "--model fable --permission-mode auto --continue --remote-control plan-v",
      );
      writeFileSync(join(main, "plans/backlog.md"), table("—"));
      ok(["plan-v"]);
      expect(tabCommand()).toContain(
        "--model opus --permission-mode auto --continue --remote-control plan-v",
      );
    } finally {
      rmSync(join(main, "plans/backlog.md"), { force: true });
      rmSync(join(projects, projectFolder(join(loops, "plan-v"))), { recursive: true, force: true });
    }
  });

  it("leaves --auto off when _Status_ doesn't record run-through", () => {
    ok(["asks"]);
    expect(tabCommand()).toMatch(/session\.sh prd-asks -- .*prompt\.sh orchestrator asks --resume\)"$/);
  });

  it("continues the saved conversation when there is one, under the same name", () => {
    saveConversation("asks");
    const out = ok(["asks"]);
    expect(out).toMatch(/continuing its saved conversation/);
    expect(tabCommand()).toBe(
      tabLine(
        "asks",
        "prd-asks",
        `--model opus --permission-mode auto --continue --remote-control prd-asks ${reopenLine("prd", "asks")}`,
      ),
    );
  });

  it("ignores a projects folder with no transcript in it", () => {
    mkdirSync(join(projects, projectFolder(join(loops, "plan-v"))), { recursive: true });
    ok(["plan-v"]);
    expect(tabCommand()).toBe(
      tabLine(
        "plan-v",
        "plan-v",
        `--model opus --permission-mode auto --remote-control plan-v "$(${join(main, "loops/prompt.sh")} plan v)"`,
      ),
    );
  });

  it("prints the command without iTerm2, and with --print", () => {
    const out = ok(["auto"], { RISA_ITERM_APP: join(root, "no-such-app") });
    expect(out).toMatch(/^No terminal tab here.*iTerm2.*tmux/m);
    expect(out).toContain(
      `  cd ${join(loops, "auto")} && ${join(main, "loops/session.sh")} prd-auto --auto -- --model opus --permission-mode auto --remote-control prd-auto "$(${join(main, "loops/prompt.sh")} orchestrator auto --resume --auto)"`,
    );
    saveConversation("auto");
    expect(ok(["auto", "--print"])).toContain(
      `  cd ${join(loops, "auto")} && ${join(main, "loops/session.sh")} prd-auto --auto -- --model opus --permission-mode auto --continue --remote-control prd-auto`,
    );
    expect(calls()).not.toMatch(/osascript/);
  });

  it("gives an opened and a continued session the machine config's permission mode (RISA-1391)", () => {
    const machine = join(root, "machine-permission.json");
    writeFileSync(machine, JSON.stringify({ repos: [], sessions: { permissionMode: "acceptEdits" } }));
    // Fresh first: an earlier test may have left asks a saved conversation.
    rmSync(join(projects, projectFolder(join(loops, "asks"))), { recursive: true, force: true });
    try {
      ok(["asks"], { RISA_MACHINE_CONFIG: machine });
      expect(tabCommand()).toContain("--model opus --permission-mode acceptEdits --remote-control prd-asks");
      saveConversation("asks");
      ok(["asks"], { RISA_MACHINE_CONFIG: machine });
      expect(tabCommand()).toContain(
        "--model opus --permission-mode acceptEdits --continue --remote-control prd-asks",
      );
    } finally {
      rmSync(join(projects, projectFolder(join(loops, "asks"))), { recursive: true, force: true });
    }
  });

  it("hotfix <name> --open with no terminal opens a background tab and runs no claude inline (RISA-1418)", () => {
    const bin = join(root, "bin");
    writeFileSync(join(bin, "claude"), `#!/usr/bin/env bash\necho "claude $*" >> "$FAKE_LOG"\n`);
    chmodSync(join(bin, "claude"), 0o755);
    try {
      // spawnSync's stdin and stdout are pipes, as in a tool call.
      const r = spawnSync(
        "bash",
        [join(main, "loops/prd.sh"), "hotfix", "trim", "--by", "user", "--open", "trim the 'x' rows"],
        {
          cwd: main,
          encoding: "utf8",
          env,
        },
      );
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/Opened hotfix-trim in a new background iTerm2 tab/);
      expect(calls()).not.toMatch(/^claude/m);
      expect(tabArgs().slice(2, 4)).toEqual(["hotfix-trim", "1"]);
      expect(tabCommand()).toBe(
        `cd ${join(loops, "hotfix-trim")} && exec ${join(main, "loops/session.sh")} hotfix-trim --kind hotfix --topic trim -- --model opus --permission-mode auto --remote-control hotfix-trim "$(${join(main, "loops/prompt.sh")} hotfix trim trim\\ the\\ \\'x\\'\\ rows)"`,
      );
      // Neither iTerm2 nor tmux (CI's Linux): it prints the command and exits 0, still no claude.
      rmSync(log, { force: true });
      const none = spawnSync(
        "bash",
        [join(main, "loops/prd.sh"), "hotfix", "trim", "--by", "user", "--open"],
        {
          cwd: main,
          encoding: "utf8",
          env: { ...env, RISA_ITERM_APP: join(root, "no-such-app") },
        },
      );
      expect(none.status, none.stderr).toBe(0);
      expect(none.stdout).toMatch(/^No terminal tab here/m);
      expect(none.stdout).toContain(
        `  cd ${join(loops, "hotfix-trim")} && ${join(main, "loops/session.sh")} hotfix-trim`,
      );
      expect(calls()).toBe("");
    } finally {
      rmSync(join(bin, "claude"), { force: true });
    }
  });

  it("refuses a slice, a missing worktree and unknown options", () => {
    expect(open(["auto-1"]).stderr).toMatch(/only prd\/, plan\/ and hotfix\/ worktrees have sessions/);
    expect(open(["nope"]).stderr).toMatch(/no worktree nope/);
    expect(open(["auto", "--bogus"]).stderr).toMatch(/unknown option --bogus/);
    expect(open([]).stderr).toMatch(/usage: pnpm prd open/);
    expect(calls()).not.toMatch(/osascript/);
  });
});

describe("the opened session's start (RISA-1470)", () => {
  const sessions = () => join(loops, ".sessions");
  const killStarted = () => {
    const f = join(state, "started-pids");
    if (!existsSync(f)) return;
    for (const pid of readFileSync(f, "utf8").split("\n").filter(Boolean)) {
      try {
        process.kill(Number(pid));
      } catch {
        // already gone
      }
    }
    rmSync(f, { force: true });
  };

  it("a tab that starts nothing is opened once more, then the opener fails naming the tab", () => {
    const r = open(["auto", "--background"], { RISA_OPEN_START_WAIT: "1" });
    expect(r.status).toBe(65);
    expect(calls().match(/^osascript /gm)).toHaveLength(2);
    expect(r.stderr).toMatch(
      /the tab titled prd-auto opened, but prd-auto didn't start within 1s; opening it once more/,
    );
    expect(r.stderr).toMatch(/the tab titled prd-auto opened \(twice\), but no session started/);
    expect(r.stdout).not.toMatch(/Opened/);
  });

  it("a tab that starts the session is reported opened at once, one tab", () => {
    try {
      const t0 = Date.now();
      const r = open(["auto", "--background"], { FAKE_STARTS: "prd-auto", FAKE_SESSIONS: sessions() });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/Opened prd-auto in a new background iTerm2 tab/);
      expect(calls().match(/^osascript /gm)).toHaveLength(1);
      expect(Date.now() - t0).toBeLessThan(10_000);
    } finally {
      killStarted();
    }
  });

  it("a tab whose session.sh is still starting (its start claim) gets no second tab, and a reopen meanwhile is refused (RISA-1961)", () => {
    const wrapper = spawnGroup("sleep", ["30"], { stdio: "ignore", limit: 60 });
    try {
      const t0 = Date.now();
      const r = open(["auto", "--background"], {
        RISA_OPEN_START_WAIT: "20",
        FAKE_CLAIMS: "prd-auto",
        FAKE_CLAIM_PID: String(wrapper.pid),
        FAKE_SESSIONS: sessions(),
      });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/Opened prd-auto in a new background iTerm2 tab/);
      expect(calls().match(/^osascript /gm)).toHaveLength(1);
      expect(Date.now() - t0).toBeLessThan(10_000);
      const again = open(["auto", "--background"], { RISA_OPEN_START_WAIT: "20" });
      expect(again.status).toBe(1);
      expect(again.stderr).toMatch(
        /open: prd-auto is already starting \(its session\.sh, pid \d+, hasn't started claude yet\)/,
      );
      expect(calls().match(/^osascript /gm)).toHaveLength(1);
    } finally {
      wrapper.stopGroup();
      rmSync(join(sessions(), "prd-auto.pending"), { force: true });
    }
  });

  it("hotfix --open waits for its session through --session; RISA_OPEN_START_WAIT=0 doesn't wait", () => {
    const hotfix = (extra) =>
      spawnSync("bash", [join(main, "loops/prd.sh"), "hotfix", "trim", "--by", "user", "--open"], {
        cwd: main,
        encoding: "utf8",
        env: { ...env, ...extra },
      });
    try {
      const started = hotfix({
        RISA_OPEN_START_WAIT: "20",
        FAKE_STARTS: "hotfix-trim",
        FAKE_SESSIONS: sessions(),
      });
      expect(started.status, started.stderr).toBe(0);
      expect(started.stdout).toMatch(/Opened hotfix-trim in a new background iTerm2 tab/);
    } finally {
      killStarted();
    }
    rmSync(log, { force: true });
    const none = hotfix({ RISA_OPEN_START_WAIT: "1" });
    expect(none.status).toBe(1);
    expect(none.stderr).toMatch(/the tab titled hotfix-trim opened \(twice\), but no session started/);
    expect(calls().match(/^osascript /gm)).toHaveLength(2);
    rmSync(log, { force: true });
    const old = hotfix({ RISA_OPEN_START_WAIT: "0" });
    expect(old.status, old.stderr).toBe(0);
    expect(old.stdout).toMatch(/Opened hotfix-trim/);
    expect(calls().match(/^osascript /gm)).toHaveLength(1);
  });

  // The tab's own line runs (session.sh, on a fake claude), as the tab's shell would (RISA-1633).
  const hotfixRun = (claude, extra, hold = false) => {
    const bin = join(root, "fake-claude");
    writeFileSync(bin, `#!/usr/bin/env bash\necho "claude $*" >> "$FAKE_LOG"\n${claude}\n`);
    chmodSync(bin, 0o755);
    return runGroup("bash", [join(main, "loops/prd.sh"), "hotfix", "trim", "--by", "user", "--open"], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, FAKE_RUN: "1", RISA_CLAUDE_BIN: bin, RISA_OPEN_START_WAIT: "20", ...extra },
      hold,
    });
  };

  it("hotfix --open whose tab's session ends at once fails naming the tab, opening no second tab (RISA-1633)", () => {
    const r = hotfixRun("exit 7", { RISA_OPEN_SETTLE: "10" });
    expect(r.status, r.stdout).toBe(1);
    expect(calls()).toMatch(/^claude /m);
    expect(r.stderr).toMatch(
      /the tab titled hotfix-trim started hotfix-trim, but it ended at once \(exit 7\)/,
    );
    expect(r.stderr).toMatch(/hotfix-trim's session didn't open/);
    expect(calls().match(/^osascript /gm)).toHaveLength(1);
    expect(r.stdout).not.toMatch(/Opened/);
    // A rerun on the existing worktree with no fix text says its session has none.
    expect(r.stderr).toMatch(/no fix given, so hotfix-trim's new session starts with none/);
  });

  it("hotfix --open whose tab's session stays live reports it opened (RISA-1633)", () => {
    // Held: the tab's shell outlives the run, so a slow start (a user's hotfix draws a
    // persona first, RISA-1688) still reaches claude; the wait ends at its first call.
    const r = hotfixRun("exec tail -f /dev/null", { RISA_OPEN_SETTLE: "1" }, true);
    try {
      expect(r.status, r.stderr).toBe(0);
      const tick = new Int32Array(new SharedArrayBuffer(4));
      for (let i = 0; i < 300 && !/^claude /m.test(calls()); i++) Atomics.wait(tick, 0, 0, 100);
      expect(calls()).toMatch(/^claude /m);
    } finally {
      r.stopGroup();
    }
    expect(r.stdout).toMatch(/Opened hotfix-trim in a new background iTerm2 tab/);
    expect(calls().match(/^osascript /gm)).toHaveLength(1);
  });

  it("a --command line with no --session, and --print, never wait", () => {
    const cmd = open(["--command", "echo hi", "--title", "x"], { RISA_OPEN_START_WAIT: "20" });
    expect(cmd.status, cmd.stderr).toBe(0);
    expect(cmd.stdout).toMatch(/Opened x in a new iTerm2 tab/);
    const printed = open(["auto", "--print"], { RISA_OPEN_START_WAIT: "20" });
    expect(printed.status, printed.stderr).toBe(0);
    expect(calls().match(/^osascript /gm)).toHaveLength(1);
    expect(open(["auto", "--session", "x"]).stderr).toMatch(/--session goes with --command/);
  });
});

// A fake session.sh for the launcher's tests: NAME PRE CLAIM AFTER [ARGS…]. It keeps its pid
// and last argument in $FAKE_STATE/wrapper-NAME (a line each run), sleeps PRE seconds, holds
// NAME's start claim CLAIM seconds (- for none), then AFTER: live (a live record), die:N (a
// record that ended with N) or hold (keeps the claim, never records).
const FAKE_WRAPPER = `#!/usr/bin/env bash
name=$1 pre=$2 claim=$3 after=$4
dir=$RISA_SESSIONS_DIR
began=$(date -u +%Y-%m-%dT%H:%M:%SZ)
echo "$$" >> "$FAKE_STATE/wrapper-$name"
printf '%s' "\${@: -1}" > "$FAKE_STATE/wrapper-$name.last"
sleep "$pre"
if [[ $claim != - ]]; then
  printf '{"pid":%s,"started":"%s"}' $$ "$began" > "$dir/$name.pending"
  sleep "$claim"
fi
case $after in
  live) printf '{"pid":%s,"started":"%s"}' $$ "$began" > "$dir/$name.json"; rm -f "$dir/$name.pending"; exec sleep 60 ;;
  die:*) printf '{"pid":%s,"started":"%s","ended":"%s","exit":%s}' $$ "$began" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "\${after#die:}" > "$dir/$name.json"
    rm -f "$dir/$name.pending"; exit "\${after#die:}" ;;
  hold) exec sleep 60 ;;
esac
`;

describe("the tab launcher (RISA-2177, RISA-2178)", () => {
  const sessions = () => join(loops, ".sessions");
  const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  let wrapper;
  beforeAll(() => {
    wrapper = join(root, "fake-wrapper.sh");
    writeFileSync(wrapper, FAKE_WRAPPER);
    chmodSync(wrapper, 0o755);
  });
  beforeEach(() => {
    rmSync(join(state, "wrapper-x"), { force: true });
  });
  /** Opens session x on the fake wrapper: PRE CLAIM AFTER, with the opener's ARGS and ENV. */
  const openX = (how, { args = [], env: extra = {}, tail = "" } = {}) =>
    runGroup(
      "bash",
      [
        join(main, "loops/prd.sh"),
        "open",
        "--command",
        `cd ${root} && ${wrapper} x ${how}${tail}`,
        "--title",
        "x",
        "--session",
        "x",
        "--background",
        ...args,
      ],
      {
        cwd: main,
        encoding: "utf8",
        env: { ...env, FAKE_RUN: "1", RISA_OPEN_SETTLE: "0", RISA_OPEN_START_WAIT: "2", ...extra },
      },
    );
  /** The wrapper's runs: its pid each. */
  const runs = () =>
    existsSync(join(state, "wrapper-x"))
      ? readFileSync(join(state, "wrapper-x"), "utf8").split("\n").filter(Boolean)
      : [];
  const tabs = () => calls().match(/^osascript /gm)?.length ?? 0;
  const files = (ext) => readdirSync(sessions()).filter((f) => f.startsWith("x.") && f.endsWith(ext));
  const ranPid = () => Number(readFileSync(join(sessions(), files(".ran")[0]), "utf8").trim());

  it("the tab's line is a short exec bash <launcher>, and the session starts from it with the wrapper's pid recorded", () => {
    const r = openX("0 - live");
    expect(r.status, r.stderr).toBe(0);
    expect(tabCommand()).toMatch(/^exec bash \S+\/\.sessions\/x\.\d+-1\.launch$/);
    expect(tabs()).toBe(1);
    expect(runs()).toHaveLength(1);
    expect(ranPid()).toBe(Number(runs()[0]));
  });

  it("a tab that runs nothing gets a second, which starts the session once; a long command reaches it whole", () => {
    const long = "y".repeat(5000);
    const r = openX("0 - live", { env: { FAKE_RUN_FROM: "2", RISA_OPEN_START_WAIT: "1" }, tail: ` ${long}` });
    expect(r.status, r.stderr).toBe(0);
    expect(tabs()).toBe(2);
    expect(runs()).toHaveLength(1);
    expect(readFileSync(join(state, "wrapper-x.last"), "utf8")).toBe(long);
    expect(files(".revoked")).toHaveLength(1);
  });

  it("a first tab that runs its line only after the reopened session is live runs nothing", () => {
    const r = openX("0 - live", { env: { FAKE_RUN_DELAY_1: "3", RISA_OPEN_START_WAIT: "1" } });
    expect(r.status, r.stderr).toBe(0);
    expect(tabs()).toBe(2);
    sleepMs(4000);
    expect(runs()).toHaveLength(1);
  });

  it("a launcher run late in the first window still gets a full wait and starts, with one tab", () => {
    const r = openX("2.5 - live", { env: { FAKE_RUN_DELAY_1: "3.5", RISA_OPEN_START_WAIT: "5" } });
    expect(r.status, r.stderr).toBe(0);
    expect(tabs()).toBe(1);
    expect(runs()).toHaveLength(1);
  });

  it("a tab that ran its line but whose session would start after the wait is refused, one tab, its process stopped", () => {
    const r = openX("4 - live", { env: { RISA_OPEN_START_WAIT: "1" } });
    expect(r.status).toBe(65);
    expect(r.stderr).toMatch(/the tab ran its line, but x didn't start/);
    expect(tabs()).toBe(1);
    const pid = Number(runs()[0]);
    sleepMs(5000);
    expect(alive(pid)).toBe(false);
    expect(existsSync(join(sessions(), "x.json"))).toBe(false);
  });

  it("a claim followed by a death fails the open as ended at once; without --claim-wait a claim opens at once", () => {
    const died = openX("0 1 die:3", { args: ["--claim-wait", "10"] });
    expect(died.status).toBe(66);
    expect(died.stderr).toMatch(/ended at once \(exit 3\)/);
    rmSync(sessions(), { recursive: true, force: true });
    killTabs();
    const t0 = Date.now();
    const claimed = openX("0 5 live", { env: { RISA_OPEN_START_WAIT: "20" } });
    expect(claimed.status, claimed.stderr).toBe(0);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("a launcher that ran beside a session already live under the name is refused at its wait's end, never spinning", () => {
    const live = spawnGroup("sleep", ["30"], { stdio: "ignore", limit: 60 });
    mkdirSync(sessions(), { recursive: true });
    writeFileSync(
      join(sessions(), "x.json"),
      JSON.stringify({ pid: live.pid, started: new Date().toISOString() }),
    );
    const r = runGroup(
      "bash",
      [
        join(main, "loops/prd.sh"),
        "open",
        "--command",
        "true",
        "--title",
        "x",
        "--session",
        "x",
        "--background",
      ],
      { cwd: main, encoding: "utf8", limit: 30, env: { ...env, FAKE_RUN: "1", RISA_OPEN_START_WAIT: "1" } },
    );
    expect(r.status, r.stderr).toBe(65);
    expect(r.stderr).toMatch(/the tab ran its line, but x didn't start/);
    expect(alive(live.pid)).toBe(true);
  });

  it("with --claim-wait, a claim held past the start wait waits for its record, stopping nothing", () => {
    const r = openX("0 4 live", { args: ["--claim-wait", "20"], env: { RISA_OPEN_START_WAIT: "1" } });
    expect(r.status, r.stderr).toBe(0);
    expect(tabs()).toBe(1);
    expect(alive(Number(runs()[0]))).toBe(true);
  });

  it("with --claim-wait, a claim still held past it exits 67, its wrapper left running", () => {
    const r = openX("0 30 hold", { args: ["--claim-wait", "2"], env: { RISA_OPEN_START_WAIT: "1" } });
    expect(r.status).toBe(67);
    const pid = Number(runs()[0]);
    expect(r.stderr).toContain(`x still starting 2s after its claim (pid ${pid})`);
    expect(alive(pid)).toBe(true);
  });

  it("a tab host failing on its own exits 1", () => {
    const r = openX("0 - live", { env: { FAKE_FAIL: "2" } });
    expect(r.status).toBe(1);
  });

  it("a TERM to the opener before the tab runs its line revokes the launcher: the tab runs nothing after", () => {
    const opener = spawnGroup(
      "bash",
      [
        join(main, "loops/open-session.sh"),
        "--command",
        `${wrapper} x 0 - live`,
        "--title",
        "x",
        "--session",
        "x",
        "--background",
      ],
      {
        cwd: main,
        stdio: "ignore",
        env: { ...env, FAKE_RUN: "1", FAKE_RUN_DELAY_1: "3", RISA_OPEN_START_WAIT: "20" },
      },
    );
    for (let i = 0; i < 40 && tabs() === 0; i++) sleepMs(100);
    sleepMs(500);
    process.kill(opener.pid, "SIGTERM");
    sleepMs(4000);
    expect(runs()).toHaveLength(0);
    expect(files(".revoked")).toHaveLength(1);
    expect(files(".launch")).toHaveLength(0);
  });

  it("a launcher run past its deadline (its opener killed outright) starts nothing and renames itself revoked", () => {
    const opener = spawnGroup(
      "bash",
      [
        join(main, "loops/open-session.sh"),
        "--command",
        `${wrapper} x 0 - live`,
        "--title",
        "x",
        "--session",
        "x",
      ],
      { cwd: main, stdio: "ignore", env: { ...env, RISA_OPEN_START_WAIT: "20" } },
    );
    for (let i = 0; i < 40 && tabs() === 0; i++) sleepMs(100);
    opener.stopGroup();
    const [launcher] = files(".launch");
    expect(launcher).toBeDefined();
    // The clock past the deadline (written plus the start wait plus 10s).
    const later = join(root, "later-bin");
    mkdirSync(later, { recursive: true });
    writeFileSync(join(later, "date"), `#!/bin/sh\necho $(( $(/bin/date +%s) + 60 ))\n`);
    chmodSync(join(later, "date"), 0o755);
    const r = spawnSync("bash", [join(sessions(), launcher)], {
      encoding: "utf8",
      env: { ...env, PATH: `${later}:${env.PATH}` },
    });
    expect(r.status).toBe(0);
    expect(runs()).toHaveLength(0);
    expect(files(".revoked")).toHaveLength(1);
  });

  it("a session request's real line, with a brief and without, runs the wrapper with its rendered prompt last", () => {
    const bin = join(root, "request-bin");
    mkdirSync(bin, { recursive: true });
    const reqWrapper = join(bin, "session.sh");
    writeFileSync(reqWrapper, `#!/usr/bin/env bash\nexec ${wrapper} x 0 - live "\${@: -1}"\n`);
    writeFileSync(join(bin, "prompt.sh"), `#!/usr/bin/env bash\necho "the steps: $*"\n`);
    chmodSync(reqWrapper, 0o755);
    chmodSync(join(bin, "prompt.sh"), 0o755);
    const sh = (s) => `'${s}'`;
    for (const [i, brief] of [
      [1, "/b.md"],
      [2, undefined],
    ]) {
      killTabs();
      rmSync(sessions(), { recursive: true, force: true });
      const request = {
        id: "r1",
        kind: "backlog",
        name: "tides",
        session: "backlog-tides",
        remote: "backlog - tides",
        model: "opus",
        ...(brief ? { brief } : {}),
      };
      const line = requestLine({ request, main: bin, wrapper: reqWrapper, sh });
      const r = runGroup(
        "bash",
        [
          join(main, "loops/prd.sh"),
          "open",
          "--command",
          line,
          "--title",
          "x",
          "--session",
          "x",
          "--background",
        ],
        {
          cwd: main,
          encoding: "utf8",
          env: { ...env, FAKE_RUN: "1", RISA_OPEN_SETTLE: "0", RISA_OPEN_START_WAIT: "5" },
        },
      );
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(join(state, "wrapper-x.last"), "utf8")).toBe(
        brief ? "the steps: backlog --brief /b.md" : "the steps: backlog",
      );
      expect(runs()).toHaveLength(i);
      expect(ranPid()).toBe(Number(runs()[i - 1]));
    }
  });
});
