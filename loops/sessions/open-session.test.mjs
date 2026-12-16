// The session opener (`pnpm prd open`: open-session.sh, open-session.ts)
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
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chooseCommand,
  chooseFor,
  chooseMainCommand,
  chooseMainFor,
  inboxDirOf,
  inboxUntrusted,
  orchestratorModelFor,
  projectFolder,
  runThrough,
} from "./open-session.ts";
import { machineProblems } from "../config/machine.ts";
import { namesOf } from "../prompts/flavor.ts";
import { requestLine } from "./session-requests.ts";
import { shellWord } from "./start-arms.ts";
import "../test-support/config-fixture.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { SESSION_SH as SESSION_FILES, copyLoops } from "../test-support/test-loops-files.mjs";
import { alive, removeTemp, runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

/** The main backlog session's pool: the starfleet admirals (flavor.ts). */
const ADMIRALS = namesOf("backlog");

const SESSION_SH = "/o/loops/sessions/session.sh";
const W = `cd /w/.loops/t && ${SESSION_SH} prd-t`;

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
// With $FAKE_CLAIMS set, its tab's session.sh stalls before claude: $FAKE_CLAIM_PID (a
// live process the test started) holds that name's start claim, with no record (RISA-1961).
// With $FAKE_RUN set, it runs the tab's own line in the background instead, as the
// tab's shell would (session.sh on RISA_CLAUDE_BIN), its output in $FAKE_STATE/tab.log:
// in a process group of its own, as a tab's shell is (its pid in $FAKE_STATE/tab-pids),
// with a watchdog of its own, from the $FAKE_RUN_FROMth tab on, the first one $FAKE_RUN_DELAY_1 seconds late,
// or only once the file $FAKE_RUN_GATE_1 exists. Each adds its pid to $FAKE_STATE/tab-ran as it runs its line.
// With $FAKE_FAIL set, it fails with that code.
const FAKE_OSASCRIPT = `#!/usr/bin/env bash
echo "osascript $*" >> "$FAKE_LOG"
printf '%s\\n' "$@" > "$FAKE_STATE/osascript-args"
cat > "$FAKE_STATE/osascript-script"
n=$(( $(cat "$FAKE_STATE/tab-count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_STATE/tab-count"
[[ -z \${FAKE_FAIL:-} ]] || exit "$FAKE_FAIL"
if [[ -n \${FAKE_RUN:-} ]] && ((n >= \${FAKE_RUN_FROM:-1})); then
  delay=0 gate=
  ((n != 1)) || delay=\${FAKE_RUN_DELAY_1:-0} gate=\${FAKE_RUN_GATE_1:-}
  set -m
  # Its own watchdog, as test-temp.mjs's groups have: the group is killed once the test's
  # process ($FAKE_TEST_PID) is gone, and after 90s at most, so nothing outlives a killed test.
  bash -c '( for ((i = 0; i < 90; i++)); do kill -0 "$FAKE_TEST_PID" 2>/dev/null || break; sleep 1; done
    kill -KILL -- -$$ ) </dev/null >/dev/null 2>&1 &
    while [[ -n $3 && ! -e $3 ]]; do sleep 0.05; done
    sleep "$1"; echo $$ >> "$FAKE_STATE/tab-ran"; exec bash -c "$2"' tab "$delay" "$2" "$gate" </dev/null >>"$FAKE_STATE/tab.log" 2>&1 &
  echo $! >> "$FAKE_STATE/tab-pids"
  set +m
fi
if [[ -n \${FAKE_CLAIMS:-} ]]; then
  mkdir -p "$FAKE_SESSIONS"
  printf '{"pid":%s,"started":"%s"}' "$FAKE_CLAIM_PID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$FAKE_SESSIONS/$FAKE_CLAIMS.pending"
fi
`;

let root, main, loops, log, state, projects, iterm, env;
/** The opener itself: the front door starts this same script (cli.test.mjs and routes.test.mjs prove it). */
const open = (args, extra = {}) =>
  spawnSync("bash", [join(main, "loops/sessions/open-session.sh"), ...args], {
    cwd: main,
    encoding: "utf8",
    env: { ...env, ...extra },
  });
const ok = (args, extra) => {
  const r = open(args, extra);
  if (r.status !== 0) throw new Error(`open ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
};
/** The choice open-session.sh makes for worktree NAME, in this process: for a case that is about the choice alone. */
const choose = (name, { carryOn = false, machine = "" } = {}) => {
  vi.stubEnv("RISA_MACHINE_CONFIG", machine);
  try {
    return chooseFor(join(loops, name), projects, join(loops, ".sessions"), { carryOn });
  } finally {
    vi.unstubAllEnvs();
  }
};
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Polls until READY, at most LIMIT ms; whether it came. */
const waitFor = (ready, limit = 8_000) => {
  for (const end = Date.now() + limit; Date.now() < end; sleepMs(50)) if (ready()) return true;
  return ready();
};
const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
// osascript - LINE SESSION BACKGROUND: the script comes from stdin. The tab's
// line is the command with exec after its cd, so the tab closes with it.
const tabArgs = () => readFileSync(join(state, "osascript-args"), "utf8").split("\n");
const tabCommand = () => tabArgs()[1];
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
    roots: ["loops/commands/cli.ts", "loops/sessions/open-session.ts", ...SESSION_FILES.roots],
    extra: ["sessions/open-session.sh", ...SESSION_FILES.extra],
  });
  // The real prompt.sh fails here (no prompts or config to fill one), and its empty output is
  // a prompt session.sh refuses (RISA-3557): a stub gives each tab's session a prompt.
  writeFileSync(join(main, "loops/prompt.sh"), `#!/usr/bin/env bash\necho "the $1 prompt"\n`);
  chmodSync(join(main, "loops/prompt.sh"), 0o755);
  mkdirSync(join(main, "backlog"), { recursive: true });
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
  // RISA-1633's two runs each on a worktree of their own, sharing nothing with hotfix-trim's cases.
  for (const name of ["ends", "stays"])
    git(main, "worktree", "add", "-q", "-b", `hotfix/${name}`, join(loops, `hotfix-${name}`), "dev");
});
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
  rmSync(join(state, "tab-ran"), { force: true });
  rmSync(projects, { recursive: true, force: true });
  mkdirSync(projects);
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
      command: `cd /m && ${wrapper} backlog --kind backlog --managed --headless -- --model sonnet --permission-mode auto --remote-control Pike "$(RISA_CAPTAIN=Pike /o/prompt.sh backlog)"`,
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
        `${wrapper} backlog --kind backlog --headless -- --model opus --permission-mode auto --remote-control ${c.title} `,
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
      `cd /m && ${wrapper} backlog-x --kind backlog --managed --headless -- --model sonnet --permission-mode auto --remote-control 'backlog - x' "$(/o/prompt.sh backlog)"`,
    );
  });

  it("a recovery session opens fresh with its prompt and no model unless one was recorded", () => {
    expect(
      chooseMainCommand({ name: "recover", main: "/m", wrapper, record: { kind: "recovery" } }).command,
    ).toBe(
      `cd /m && ${wrapper} recover --kind recovery --headless -- --permission-mode auto --remote-control recover "$(/o/prompt.sh recover)"`,
    );
  });

  it("the tender and the coordinator start --alone start; a backlog and a recovery session don't (RISA-2123)", () => {
    /** session.sh's own words in KIND's chosen command: those between the wrapper and `--`. */
    const words = (kind) => {
      const { command } = chooseMainCommand({ name: kind, main: "/m", wrapper, record: { kind }, env: {} });
      const all = command.split(" ");
      return all.slice(all.indexOf(wrapper) + 1, all.indexOf("--"));
    };
    for (const kind of ["coordinator", "tender"]) {
      const w = words(kind);
      expect(w[w.indexOf("--alone") + 1], kind).toBe("start");
    }
    for (const kind of ["backlog", "recovery"]) expect(words(kind), kind).not.toContain("--alone");
  });

  it("only the tender carries --tools, and only with machine.json's sessions.tenderTools (lean-start)", () => {
    const command = (kind, tenderTools) =>
      chooseMainCommand({ name: kind, main: "/m", wrapper, record: { kind }, env: {}, tenderTools }).command;
    const off = command("tender");
    expect(off).not.toContain("--tools");
    expect(command("tender", null)).toBe(off);
    const on = command("tender", "Bash,Read,Grep");
    expect(on).toBe(
      off.replace("--permission-mode auto ", "--permission-mode auto --tools 'Bash,Read,Grep' "),
    );
    for (const kind of ["backlog", "coordinator", "recovery"])
      expect(command(kind, "Bash,Read,Grep"), kind).not.toContain("--tools");
  });

  it("machine.json's sessions.tenderTools must be comma-separated tool names", () => {
    expect(machineProblems({ repos: [], sessions: { tenderTools: "Bash,Read,Grep,ToolSearch" } })).toEqual(
      [],
    );
    for (const tenderTools of [["Bash"], 3, "Bash, Read", "Bash;rm", "", "Bash,"])
      expect(machineProblems({ repos: [], sessions: { tenderTools } }), String(tenderTools)).toEqual([
        expect.stringMatching(/^sessions\.tenderTools: /),
      ]);
  });

  it("refuses any other kind of record", () => {
    expect(() => chooseMainCommand({ name: "x", main: "/m", wrapper, record: { kind: "prd" } })).toThrow(
      /not a backlog, recovery or inbox/,
    );
  });

  it("the inbox session reopens through the launcher's inbox (bin/risa --no-pin) in its recorded directory, on the inbox's own model", () => {
    const prd = `${resolve(dirname(wrapper), "..", "bin", "risa")} --no-pin`;
    // A record from the old default (Opus) passes no --model: the inbox command's Sonnet at low effort takes over.
    const record = { kind: "inbox", model: "opus", managed: true, dir: "/h/.risa/inbox" };
    expect(chooseMainCommand({ name: "inbox", main: "/m", wrapper, record })).toMatchObject({
      session: "inbox",
      kind: "inbox",
      mode: "fresh",
      managed: true,
      command: `cd /m && ${prd} inbox --dir /h/.risa/inbox --managed --headless`,
    });
    // No directory or model recorded: the default directory; by hand stays by hand.
    expect(
      chooseMainCommand({ name: "inbox", main: "/m", wrapper, record: { kind: "inbox" }, inboxDir: "/d" })
        .command,
    ).toBe(`cd /m && ${prd} inbox --dir /d --headless`);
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
  });

  it("refuses a live backlog or hotfix session, and a name with no worktree or record", () => {
    const live = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      const rec = { pid: live.pid, started: new Date().toISOString() };
      writeRecord("backlog", { ...rec, kind: "backlog" });
      writeRecord("hotfix-trim", { ...rec, kind: "hotfix" });
      expect(() => chooseMainFor("backlog", main, join(loops, ".sessions"))).toThrow(
        /backlog is already live/,
      );
      expect(() => choose("hotfix-trim")).toThrow(/hotfix-trim is already live/);
    } finally {
      live.kill("SIGKILL");
    }
    const none = open(["nope", "--print"]);
    expect(none.status).not.toBe(0);
    expect(none.stderr).toMatch(/no worktree nope/);
  });

  it("starts one orchestrator per worktree: a resume or a fresh start while one is live is refused, naming it; once it ends a resume starts (RISA-2022)", () => {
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
      const resume = runGroup(
        process.execPath,
        [join(main, "loops/commands/cli.ts"), "open", "auto", "--background"],
        { cwd: main, encoding: "utf8", env },
      );
      expect(resume.status).toBe(1);
      expect(resume.stderr).toMatch(new RegExp(`open: prd-auto is already live \\(pid ${live.pid}\\)`));
      // No saved conversation: the opener would start fresh, and is refused the same.
      rmSync(join(projects, projectFolder(join(loops, "auto"))), { recursive: true });
      expect(() => choose("auto")).toThrow(`open: prd-auto is already live (pid ${live.pid})`);
      expect(calls()).not.toMatch(/osascript/);
    } finally {
      live.stopGroup();
    }
    // Ended for real (its session.sh records the end): the next resume opens.
    writeRecord("prd-auto", { ...record, ended: new Date().toISOString(), exit: 0 });
    saveConversation("auto");
    const after = choose("auto");
    expect(after.mode).toBe("fresh");
    expect(after.command).toContain("--headless -- --model");
    expect(after.command).toContain("--remote-control prd-auto");
  });
});

describe("choosing the command", () => {
  it("names the permission mode, auto by default, else the one given, fresh or headless (RISA-1391)", () => {
    const prd = { dir: "/w/.loops/t", branch: "prd/t", runThrough: false, wrapper: SESSION_SH };
    expect(chooseCommand(prd).command).toContain(
      "--headless -- --model opus --permission-mode auto --remote-control prd-t",
    );
    expect(chooseCommand({ ...prd, permissionMode: "manual" }).command).toContain(
      "--permission-mode manual --",
    );
    const main = { name: "backlog-x", main: "/m", wrapper: SESSION_SH, record: { kind: "backlog" } };
    expect(chooseMainCommand(main).command).toContain("--model opus --permission-mode auto --remote-control");
    expect(chooseMainCommand({ ...main, permissionMode: "plan" }).command).toContain(
      "--model opus --permission-mode plan --remote-control",
    );
  });

  it("every kind's command is the background launch, with no tab command or fallback (RISA-4083)", () => {
    const wrapper = SESSION_SH;
    for (const kind of ["backlog", "inbox", "coordinator", "tender", "recovery"]) {
      const choice = chooseMainCommand({ name: kind, main: "/m", wrapper, record: { kind }, env: {} });
      expect(choice.command, kind).toContain(" --headless");
      expect(choice, kind).not.toHaveProperty("fallback");
    }
    for (const branch of ["prd/t", "plan/t", "hotfix/t"]) {
      const choice = chooseCommand({ dir: "/w/.loops/t", branch, runThrough: false, wrapper });
      expect(choice.command, branch).toContain(" --headless -- ");
      expect(choice.headless, branch).toBe(true);
      expect(choice, branch).not.toHaveProperty("fallback");
    }
  });

  it("a live background session is attached to, a dead one with its transcript resumed, else started fresh", () => {
    const prd = { dir: "/w/.loops/t", branch: "prd/t", runThrough: false, wrapper: SESSION_SH };
    const record = { headless: "true", sessionId: "s-1", configDir: "/c" };
    expect(
      chooseCommand({
        ...prd,
        record,
        headless: { live: true, configDir: "/c", transcript: true, attachLine: "claude attach x" },
      }),
    ).toMatchObject({ mode: "attach", command: "claude attach x" });
    const resumed = chooseCommand({
      ...prd,
      record,
      carryOn: true,
      headless: { live: false, configDir: "/c", transcript: true },
    });
    expect(resumed.mode).toBe("resume");
    expect(resumed.command).toContain(`${W} --headless --resume -- `);
    expect(
      chooseCommand({
        ...prd,
        record: { ...record, rotating: true },
        headless: { live: false, configDir: "/c", transcript: true },
      }).mode,
    ).toBe("fresh");
    expect(
      chooseCommand({ ...prd, record, headless: { live: false, configDir: "/other", transcript: true } })
        .mode,
    ).toBe("fresh");
  });

  it("starts an orchestrator on its recorded model, else opus (RISA-1109)", () => {
    const choose = (record) =>
      chooseCommand({ dir: "/w/.loops/t", branch: "prd/t", runThrough: false, record, wrapper: SESSION_SH })
        .command;
    expect(choose(null)).toBe(
      `${W} --headless -- --model opus --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume)"`,
    );
    expect(choose({ rotating: true })).toBe(choose(null));
    expect(choose({ model: "fable" })).toBe(
      `${W} --headless -- --model fable --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume)"`,
    );
  });

  it("a project config that won't parse leaves an open-session: line on stderr and the open goes on", () => {
    const main = realpathSync(testTempDir("open-session-bad-config-"));
    writeFileSync(join(main, "risa.json"), "{ not json");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(orchestratorModelFor("t", main, { model: "fable" }, { machine: null })).toBe("fable");
      expect(err.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/^open-session: .*not JSON/m);
    } finally {
      err.mockRestore();
    }
  });

  it("carries a record's run-through over to the new session", () => {
    const choose = (record) =>
      chooseCommand({ dir: "/w/.loops/t", branch: "prd/t", runThrough: false, record, wrapper: SESSION_SH });
    expect(choose({ auto: true })).toMatchObject({
      auto: true,
      command: `${W} --auto --headless -- --model opus --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume --auto)"`,
    });
    expect(choose({ auto: false }).auto).toBe(false);
    expect(choose(null).auto).toBe(false);
  });

  it("carries a record's managed over, and reopens a run-through planner with --auto", () => {
    const choose = (branch, record) =>
      chooseCommand({
        dir: `/w/.loops/${branch.replace("/", "-").replace(/^prd-/, "")}`,
        branch,
        runThrough: false,
        record,
        wrapper: SESSION_SH,
      });
    expect(choose("prd/t", { managed: true, auto: true }).command).toBe(
      `${W} --auto --managed --headless -- --model opus --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume --auto)"`,
    );
    expect(choose("prd/t", { auto: true }).managed).toBe(false);
    expect(choose("plan/u", { managed: true, auto: true })).toMatchObject({
      managed: true,
      command: `cd /w/.loops/plan-u && ${SESSION_SH} plan-u --auto --managed --headless -- --model opus --permission-mode auto --remote-control plan-u "$(/o/loops/prompt.sh plan u --auto)"`,
    });
  });

  it("names an absolute session.sh outside the worktree, the opener's own by default", () => {
    const dir = "/w/.loops/old";
    const { command } = chooseCommand({ dir, branch: "prd/old", runThrough: false });
    const wrapper = /&& (\S+\/session\.sh) prd-old/.exec(command)?.[1];
    expect(wrapper).toBe(fileURLToPath(new URL("./session.sh", import.meta.url)));
    expect(wrapper.startsWith("/")).toBe(true);
    expect(wrapper.startsWith(dir)).toBe(false);
    const quoted = chooseCommand({
      dir,
      branch: "prd/old",
      runThrough: false,
      wrapper: "/my repo/loops/sessions/session.sh",
    });
    expect(quoted.command).toContain("&& '/my repo/loops/sessions/session.sh' prd-old");
  });

  it("refuses a worktree that isn't a PRD or a planner", () => {
    expect(() =>
      chooseCommand({
        dir: "/w/.loops/t-1",
        branch: "slice/t/1",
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
  it("opens any command line in a tab with --command, exec'd so the tab closes with it", () => {
    ok(["--command", "cd /x && loops/sessions/rotate-into.sh prd-t 42", "--title", "prd-t", "--background"]);
    expect(tabArgs().slice(1, 4)).toEqual([
      "cd /x && exec loops/sessions/rotate-into.sh prd-t 42",
      "prd-t",
      "1",
    ]);
    expect(open(["auto", "--command", "echo hi"]).stderr).toMatch(/a worktree or --command, not both/);
  });

  it("reads the session's record: run-through carried over, a rotation reopened fresh", () => {
    writeRecord("prd-asks", { pid: 1, auto: true, ended: "2026-11-21T00:00:00Z" });
    const asks = choose("asks");
    expect(asks).toMatchObject({ auto: true, mode: "fresh" });
    expect(asks.command).toContain(`cd ${join(loops, "asks")} && `);
    expect(asks.command).toContain(
      ` prd-asks --auto --headless -- --model opus --permission-mode auto --remote-control prd-asks "$(`,
    );
    expect(asks.command).toContain("prompt.sh orchestrator asks --resume --auto)");
    saveConversation("plan-v");
    writeRecord("plan-v", { pid: 1, rotating: true });
    expect(choose("plan-v").mode).toBe("fresh");
  });

  it("reopens a managed planner in a detached plan-<topic> checkout, its topic read from the folder", () => {
    writeRecord("plan-w", { pid: 1, auto: true, managed: true, ended: "2026-11-21T00:00:00Z" });
    const { command } = choose("plan-w");
    expect(command).toContain(`cd ${join(loops, "plan-w")} && `);
    expect(command).toContain(
      " plan-w --auto --managed --headless -- --model opus --permission-mode auto --remote-control plan-w",
    );
    expect(command).toContain("prompt.sh plan w --auto)");
  });

  it("reopens a design-fable row's planner on Fable, and any other on opus", () => {
    mkdirSync(join(main, "plans"), { recursive: true });
    const table = (flags) =>
      `# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| \`v\` | ${flags} | — | — | — |\n`;
    writeFileSync(join(main, "plans/backlog.md"), table("design-fable, design"));
    try {
      expect(choose("plan-v").command).toContain(
        '--model fable --permission-mode auto --remote-control plan-v "$(',
      );
      writeFileSync(join(main, "plans/backlog.md"), table("—"));
      expect(choose("plan-v").command).toContain(
        "--model opus --permission-mode auto --remote-control plan-v",
      );
    } finally {
      rmSync(join(main, "plans/backlog.md"), { force: true });
    }
  });

  it("ignores a projects folder with no transcript in it", () => {
    mkdirSync(join(projects, projectFolder(join(loops, "plan-v"))), { recursive: true });
    expect(choose("plan-v").mode).toBe("fresh");
  });

  it("gives a session the machine config's permission mode (RISA-1391)", () => {
    const machine = join(root, "machine-permission.json");
    writeFileSync(machine, JSON.stringify({ repos: [], sessions: { permissionMode: "acceptEdits" } }));
    expect(choose("asks", { machine }).command).toContain(
      "--model opus --permission-mode acceptEdits --remote-control prd-asks",
    );
  });

  it("hotfix <name> --open with no terminal opens a background tab and runs no claude inline (RISA-1418)", () => {
    const bin = join(root, "bin");
    writeFileSync(join(bin, "claude"), `#!/usr/bin/env bash\necho "claude $*" >> "$FAKE_LOG"\n`);
    chmodSync(join(bin, "claude"), 0o755);
    try {
      // spawnSync's stdin and stdout are pipes, as in a tool call.
      const r = spawnSync(
        process.execPath,
        [
          join(main, "loops/commands/cli.ts"),
          "hotfix",
          "trim",
          "--by",
          "user",
          "--open",
          "trim the 'x' rows",
        ],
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
        `cd ${join(loops, "hotfix-trim")} && exec ${join(main, "loops/sessions/session.sh")} hotfix-trim --kind hotfix --topic trim -- --model opus --permission-mode auto --remote-control hotfix-trim "$(${join(main, "loops/prompt.sh")} hotfix trim trim\\ the\\ \\'x\\'\\ rows)"`,
      );
      // Neither iTerm2 nor tmux (CI's Linux): it prints the command and exits 0, still no claude.
      rmSync(log, { force: true });
      const none = spawnSync(
        process.execPath,
        [join(main, "loops/commands/cli.ts"), "hotfix", "trim", "--by", "user", "--open"],
        {
          cwd: main,
          encoding: "utf8",
          env: { ...env, RISA_ITERM_APP: join(root, "no-such-app") },
        },
      );
      expect(none.status, none.stderr).toBe(0);
      expect(none.stdout).toMatch(/^No terminal tab here/m);
      expect(none.stdout).toContain(
        `  cd ${join(loops, "hotfix-trim")} && ${join(main, "loops/sessions/session.sh")} hotfix-trim`,
      );
      expect(calls()).toBe("");
    } finally {
      rmSync(join(bin, "claude"), { force: true });
    }
  });

  it("refuses a slice, a missing worktree and unknown options", () => {
    expect(() => choose("auto-1")).toThrow(/only prd\/, plan\/ and hotfix\/ worktrees have sessions/);
    expect(open(["nope"]).stderr).toMatch(/no worktree nope/);
    expect(open(["auto", "--bogus"]).stderr).toMatch(/unknown option --bogus/);
    expect(open([]).stderr).toMatch(/usage: pnpm prd open/);
    expect(calls()).not.toMatch(/osascript/);
  });
});

describe("a standing session started headless (RISA-4083)", () => {
  it("runs the standing cost sweep before its background launch", () => {
    const ledger = join(state, "ledger-args");
    const headless = join(main, "loops/sessions/headless.ts");
    const costDir = join(main, "loops/cost");
    const cost = join(costDir, "cost.ts");
    const kept = readFileSync(headless, "utf8");
    mkdirSync(costDir, { recursive: true });
    // A background launcher that prints a row and exits, and a cost.ts that notes its arguments.
    writeFileSync(headless, 'console.log("bgId=bg-1");\n');
    writeFileSync(
      cost,
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(ledger)}, process.argv.slice(2).join(" "));\n`,
    );
    rmSync(ledger, { force: true });
    try {
      const r = runGroup(
        "bash",
        [
          join(main, "loops/sessions/session.sh"),
          "backlog-sweep",
          "--kind",
          "backlog",
          "--headless",
          "--",
          "--remote-control",
          "backlog - sweep",
          "a prompt",
        ],
        { cwd: main, encoding: "utf8", env: { ...env, RISA_SESSIONS_DIR: join(loops, ".sessions") } },
      );
      expect(r.status, r.stderr).toBe(0);
      expect(waitFor(() => existsSync(ledger), 20_000)).toBe(true);
      expect(readFileSync(ledger, "utf8")).toBe("ledger --standing");
    } finally {
      writeFileSync(headless, kept);
      rmSync(costDir, { recursive: true, force: true });
    }
  });
});

describe("reading the chooser's answer (RISA-3499)", () => {
  // A node on PATH that logs each -e start and, with $FAKE_CHOICE set, answers for open-session.ts.
  const shimmed = (choice) => {
    const bin = join(root, "node-shim");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "node"),
      `#!/usr/bin/env bash
[[ $1 != -e ]] || echo "node -e" >> "$FAKE_LOG"
if [[ -n \${FAKE_CHOICE:-} && $1 == */open-session.ts ]]; then exec cat "$FAKE_CHOICE"; fi
exec '${process.execPath}' "$@"
`,
    );
    chmodSync(join(bin, "node"), 0o755);
    const file = join(root, "choice.json");
    if (choice) writeFileSync(file, JSON.stringify(choice));
    return { PATH: `${bin}:${env.PATH}`, FAKE_CHOICE: choice ? file : "" };
  };
  /** A command writing WORDS (newlines, quotes) to $FAKE_STATE/launched. */
  const words = `one "two"\n  it's three`;
  const command = `printf '%s' 'one "two"\n  it'\\''s three' > "$FAKE_STATE/launched"`;
  const choice = { session: "prd-auto", mode: "fresh", command };

  it("starts node once to read it", () => {
    ok(["auto"], shimmed(choice));
    expect(calls().match(/^node -e$/gm)).toHaveLength(1);
  });

  it("a command holding newlines and quotes reaches the tab and the headless launch whole", () => {
    ok(["auto"], shimmed(choice));
    expect(readFileSync(join(state, "osascript-args"), "utf8")).toContain(`exec ${command}\n`);
    ok(["auto"], shimmed({ ...choice, headless: true }));
    expect(readFileSync(join(state, "launched"), "utf8")).toBe(words);
  });

  it("a failed headless launch opens the fallback", () => {
    writeRecord("prd-auto", { headless: "true" });
    const out = ok(["auto"], shimmed({ ...choice, command: "exit 3", headless: true, fallback: command }));
    expect(out).toMatch(/headless reopen failed \(exit 3\); opened in a tab/);
    expect(readFileSync(join(state, "osascript-args"), "utf8")).toContain(`exec ${command}\n`);
    const record = JSON.parse(readFileSync(join(loops, ".sessions", "prd-auto.json"), "utf8"));
    expect(record.headless ?? "").toBe("");
  });

  it("a failed headless launch with no fallback (Codex's) fails naming its line, no tab, the record kept (RISA-4042)", () => {
    const record = { headless: "true", sessionId: "s-1", configDir: "/c" };
    writeRecord("prd-auto", record);
    const r = open(["auto"], shimmed({ ...choice, command: "echo codex said no; exit 3", headless: true }));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("codex said no");
    expect(existsSync(join(state, "osascript-args"))).toBe(false);
    expect(JSON.parse(readFileSync(join(loops, ".sessions", "prd-auto.json"), "utf8"))).toMatchObject(record);
  });
});

describe("the opened session's start (RISA-1470)", () => {
  const sessions = () => join(loops, ".sessions");

  it("a reopen while a session.sh is still starting (its start claim) is refused (RISA-1961)", () => {
    const wrapper = spawnGroup("sleep", ["30"], { stdio: "ignore", limit: 60 });
    const claim = join(sessions(), "prd-auto.pending");
    try {
      mkdirSync(sessions(), { recursive: true });
      writeFileSync(claim, JSON.stringify({ pid: wrapper.pid, started: new Date().toISOString() }));
      expect(() => choose("auto")).toThrow(
        /open: prd-auto is already starting \(its session\.sh, pid \d+, hasn't started claude yet\)/,
      );
    } finally {
      wrapper.stopGroup();
      rmSync(claim, { force: true });
    }
  });

  it("a coordinator open whose tab's session.sh exits 3, a first start live by then, counts as opened: one tab, no second claude (RISA-2123)", () => {
    writeRecord("coordinator", { kind: "coordinator", managed: true });
    const claude = join(root, "fake-claude-coordinator");
    writeFileSync(claude, `#!/usr/bin/env bash\necho "claude $*" >> "$FAKE_LOG"\n`);
    chmodSync(claude, 0o755);
    // The first start: live once the opener has opened its tab, before the tab runs its line.
    const first = spawnGroup("sleep", ["60"], { stdio: "ignore", limit: 90 });
    const staged = join(root, "coordinator-first.json");
    writeFileSync(
      staged,
      JSON.stringify({
        kind: "coordinator",
        managed: true,
        pid: first.pid,
        started: new Date().toISOString(),
      }),
    );
    const gate = join(root, "coordinator-gate");
    rmSync(gate, { force: true });
    const race = spawnGroup(
      "bash",
      [
        "-c",
        'while [[ ! -e $1 ]]; do sleep 0.05; done; cp "$2" "$3.tmp" && mv "$3.tmp" "$3" && touch "$4"',
        "race",
        join(state, "tab-count"),
        staged,
        join(sessions(), "coordinator.json"),
        gate,
      ],
      { stdio: "ignore", limit: 60 },
    );
    try {
      const r = open(["coordinator", "--background"], {
        FAKE_RUN: "1",
        FAKE_RUN_GATE_1: gate,
        RISA_CLAUDE_BIN: claude,
        RISA_OPEN_START_WAIT: "20",
        RISA_OPEN_SETTLE: "1",
      });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/Opened coordinator in a new background iTerm2 tab/);
      // The tab's session.sh ran and left the live coordinator alone.
      const tabLog = () => readFileSync(join(state, "tab.log"), "utf8");
      expect(
        waitFor(
          () => existsSync(join(state, "tab.log")) && /coordinator is already live/.test(tabLog()),
          30_000,
        ),
      ).toBe(true);
      expect(calls()).not.toMatch(/^claude /m);
      expect(calls().match(/^osascript /gm)).toHaveLength(1);
      expect(JSON.parse(readFileSync(join(sessions(), "coordinator.json"), "utf8")).pid).toBe(first.pid);
    } finally {
      race.stopGroup();
      first.stopGroup();
      killTabs();
    }
  });

  // The tab's own line runs (session.sh, on a fake claude), as the tab's shell would (RISA-1633):
  // hotfix NAME, on its own worktree and its own fake claude.
  const hotfixRun = (name, claude, extra, hold = false) => {
    const bin = join(root, `fake-claude-${name}`);
    writeFileSync(bin, `#!/usr/bin/env bash\necho "claude $*" >> "$FAKE_LOG"\n${claude}\n`);
    chmodSync(bin, 0o755);
    return runGroup(
      process.execPath,
      [join(main, "loops/commands/cli.ts"), "hotfix", name, "--by", "user", "--open"],
      {
        cwd: main,
        encoding: "utf8",
        env: { ...env, FAKE_RUN: "1", RISA_CLAUDE_BIN: bin, RISA_OPEN_START_WAIT: "20", ...extra },
        hold,
      },
    );
  };

  it("hotfix --open whose tab's session ends at once fails naming the tab, opening no second tab (RISA-1633)", () => {
    // Held claims wait for the record (hotfix opens with --claim-wait): without it a claim held
    // past the settle time read as opened, under load, exit 0 (RISA-1988, RISA-1989).
    const r = hotfixRun("ends", "exit 7", { RISA_OPEN_SETTLE: "10" });
    expect(r.status, r.stdout).toBe(1);
    expect(calls()).toMatch(/^claude /m);
    expect(r.stderr).toMatch(
      /the tab titled hotfix-ends started hotfix-ends, but it ended at once \(exit 7\)/,
    );
    expect(r.stderr).toMatch(/hotfix-ends's session didn't open/);
    expect(calls().match(/^osascript /gm)).toHaveLength(1);
    expect(r.stdout).not.toMatch(/Opened/);
    // A rerun on the existing worktree with no fix text says its session has none.
    expect(r.stderr).toMatch(/no fix given, so hotfix-ends's new session starts with none/);
  });

  it("hotfix --open whose tab's session stays live reports it opened (RISA-1633)", () => {
    // Held: the tab's shell outlives the run, so a slow start (a user's hotfix draws a
    // persona first, RISA-1688) still reaches claude. The wait ends at its first call or at
    // the tab's end, never at a fixed time a loaded start outlasts (RISA-2034).
    const r = hotfixRun("stays", "exec tail -f /dev/null", { RISA_OPEN_SETTLE: "1" }, true);
    try {
      expect(r.status, r.stderr).toBe(0);
      const tab = Number(readFileSync(join(state, "tab-pids"), "utf8").split("\n")[0]);
      waitFor(() => /^claude /m.test(calls()) || !alive(tab), 85_000);
      expect(calls()).toMatch(/^claude /m);
    } finally {
      r.stopGroup();
      killTabs();
    }
    expect(r.stdout).toMatch(/Opened hotfix-stays in a new background iTerm2 tab/);
    expect(calls().match(/^osascript /gm)).toHaveLength(1);
  });

  it("a hotfix's line whose brief holds quotes, a newline, $(…) and & starts its session through the launcher, the brief whole (RISA-1966)", () => {
    const brief = `it's a 'quoted' brief\nwith "double" quotes, $(echo run) \`echo run\` & ; done`;
    const stub = join(root, "quote-session.sh");
    const promptStub = join(root, "quote-prompt.sh");
    const got = join(state, "quote-prompt");
    // session.sh: keeps the one prompt argument it was given, then is live (its record).
    writeFileSync(
      stub,
      `#!/usr/bin/env bash
printf '%s' "\${@: -1}" > "$FAKE_STATE/quote-prompt"
printf '{"pid":%s,"started":"%s"}' $$ "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$RISA_SESSIONS_DIR/$1.json"
exec sleep 60
`,
    );
    writeFileSync(promptStub, `#!/usr/bin/env bash\nprintf '%s' "$3"\n`);
    chmodSync(stub, 0o755);
    chmodSync(promptStub, 0o755);
    rmSync(got, { force: true });
    // As hotfix-arm.ts builds it.
    const q = shellWord;
    const line = `cd ${q(root)} && ${q(stub)} quote --kind hotfix --topic x -- "$(${q(promptStub)} hotfix x ${q(brief)})"`;
    const r = runGroup(
      "bash",
      [
        join(main, "loops/sessions/open-session.sh"),
        "--command",
        line,
        "--title",
        "quote",
        "--session",
        "quote",
        "--background",
      ],
      {
        cwd: main,
        encoding: "utf8",
        env: { ...env, FAKE_RUN: "1", RISA_OPEN_SETTLE: "0", RISA_OPEN_START_WAIT: "5" },
      },
    );
    try {
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).not.toMatch(/opening it once more/);
      expect(calls().match(/^osascript /gm)).toHaveLength(1);
      expect(readFileSync(got, "utf8")).toBe(brief);
    } finally {
      killTabs();
    }
  });

  it("a --command line with no --session never waits", () => {
    const cmd = open(["--command", "echo hi", "--title", "x"], { RISA_OPEN_START_WAIT: "20" });
    expect(cmd.status, cmd.stderr).toBe(0);
    expect(cmd.stdout).toMatch(/Opened x in a new iTerm2 tab/);
    expect(tabCommand()).toBe("exec echo hi");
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
  let wrapper, gate;
  beforeAll(() => {
    wrapper = join(root, "fake-wrapper.sh");
    gate = join(root, "late-tab-gate");
    writeFileSync(wrapper, FAKE_WRAPPER);
    chmodSync(wrapper, 0o755);
  });
  beforeEach(() => {
    rmSync(join(state, "wrapper-x"), { force: true });
    rmSync(gate, { force: true });
  });
  /** Opens session x on the fake wrapper: PRE CLAIM AFTER, with the opener's ARGS and ENV. */
  const openX = (how, { args = [], env: extra = {}, tail = "" } = {}) =>
    runGroup(
      "bash",
      [
        join(main, "loops/sessions/open-session.sh"),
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
  /**
   * Lets the first tab, held at GATE, run its line, and waits for the sign that it did: its
   * pid in tab-ran, then its end (a revoked launcher exits) or a wrapper run past RAN (it
   * started one). False when neither came, so a tab that never ran proves nothing.
   */
  const lateTabRan = (ran) => {
    const pid = readFileSync(join(state, "tab-pids"), "utf8").split("\n")[0];
    const marks = join(state, "tab-ran");
    writeFileSync(gate, "");
    return waitFor(
      () =>
        existsSync(marks) &&
        readFileSync(marks, "utf8").split("\n").includes(pid) &&
        (!alive(Number(pid)) || runs().length > ran),
    );
  };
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
    const r = openX("0 - live", { env: { FAKE_RUN_GATE_1: gate, RISA_OPEN_START_WAIT: "1" } });
    expect(r.status, r.stderr).toBe(0);
    expect(tabs()).toBe(2);
    expect(lateTabRan(1)).toBe(true);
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
    waitFor(() => !alive(pid));
    expect(alive(pid)).toBe(false);
    expect(existsSync(join(sessions(), "x.json"))).toBe(false);
  });

  it("a claim followed by a death fails the open as ended at once", () => {
    // A start wait the tab's run never outlasts: a late tab revoked twice exits 65, not 66 (RISA-2404).
    const died = openX("0 1 die:3", { args: ["--claim-wait", "10"], env: { RISA_OPEN_START_WAIT: "20" } });
    expect(died.status).toBe(66);
    expect(died.stderr).toMatch(/ended at once \(exit 3\)/);
  });

  it("a launcher that ran beside a session already live under the name is refused at its wait's end, never spinning", () => {
    // The tab's process stays up with no claim or record, so only the wait's end refuses it:
    // one that ended at once would race that end with the ended-process refusal (66, RISA-4005).
    const live = spawnGroup("sleep", ["30"], { stdio: "ignore", limit: 60 });
    mkdirSync(sessions(), { recursive: true });
    writeFileSync(
      join(sessions(), "x.json"),
      JSON.stringify({ pid: live.pid, started: new Date().toISOString() }),
    );
    const r = runGroup(
      "bash",
      [
        join(main, "loops/sessions/open-session.sh"),
        "--command",
        "sleep 30",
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
    const ran = Number(r.stderr.match(/its process \(pid (\d+)\) was stopped/)?.[1]);
    expect(waitFor(() => !alive(ran), scaledWait(5_000))).toBe(true);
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
        join(main, "loops/sessions/open-session.sh"),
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
        env: { ...env, FAKE_RUN: "1", FAKE_RUN_GATE_1: gate, RISA_OPEN_START_WAIT: "20" },
      },
    );
    waitFor(() => existsSync(join(state, "tab-pids")));
    process.kill(opener.pid, "SIGTERM");
    waitFor(() => files(".revoked").length > 0);
    expect(lateTabRan(0)).toBe(true);
    expect(runs()).toHaveLength(0);
    expect(files(".revoked")).toHaveLength(1);
    expect(files(".launch")).toHaveLength(0);
  });

  it("a launcher run past its deadline (its opener killed outright) starts nothing and renames itself revoked", () => {
    const opener = spawnGroup(
      "bash",
      [
        join(main, "loops/sessions/open-session.sh"),
        "--command",
        `${wrapper} x 0 - live`,
        "--title",
        "x",
        "--session",
        "x",
      ],
      { cwd: main, stdio: "ignore", env: { ...env, RISA_OPEN_START_WAIT: "20" } },
    );
    waitFor(() => tabs() > 0);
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

  it("a session request's real line, with a brief, runs the wrapper with its rendered prompt last", () => {
    const bin = join(root, "request-bin");
    mkdirSync(bin, { recursive: true });
    const reqWrapper = join(bin, "session.sh");
    writeFileSync(reqWrapper, `#!/usr/bin/env bash\nexec ${wrapper} x 0 - live "\${@: -1}"\n`);
    writeFileSync(join(bin, "prompt.sh"), `#!/usr/bin/env bash\necho "the steps: $*"\n`);
    chmodSync(reqWrapper, 0o755);
    chmodSync(join(bin, "prompt.sh"), 0o755);
    const sh = (s) => `'${s}'`;
    const request = {
      id: "r1",
      kind: "backlog",
      name: "tides",
      session: "backlog-tides",
      remote: "backlog - tides",
      model: "opus",
      brief: "/b.md",
    };
    const line = requestLine({ request, main: bin, wrapper: reqWrapper, sh });
    const r = runGroup(
      "bash",
      [
        join(main, "loops/sessions/open-session.sh"),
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
    expect(readFileSync(join(state, "wrapper-x.last"), "utf8")).toBe("the steps: backlog --brief /b.md");
    expect(runs()).toHaveLength(1);
    expect(ranPid()).toBe(Number(runs()[0]));
  });
});
