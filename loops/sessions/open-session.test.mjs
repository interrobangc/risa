// The session opener (`pnpm prd open`: open-session.sh, open-session.ts)
// against a throwaway repo with these scripts copied in, real git worktrees, a
// temporary Claude projects folder (RISA_CLAUDE_PROJECTS), session records
// in the repo's .loops/.sessions. Nothing here starts a real claude.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseCommand, chooseFor, chooseMainCommand, chooseMainFor } from "./open-choice.ts";
import { openFacts } from "../commands/open-front.ts";
import { inboxDirOf, inboxUntrusted } from "./inbox-place.ts";
import { startChoice } from "./start-choice.ts";
import { projectFolder } from "../test-support/transcripts.ts";
import { machineProblems } from "../config/machine.ts";
import { adapterFor, keepFleetMode } from "../providers/door.ts";
import { namesOf } from "../roles/persona.ts";
import { shellWord } from "../commands/start-arms.ts";
import { sweepTabs } from "./tabs.ts";
import "../test-support/config-fixture.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { SESSION_SH as SESSION_FILES, copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { bgClaudeStub } from "../test-support/bg-claude-stub.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { lineWith } from "../test-support/line-with.ts";

const compileCache = useCompileCache();

/** The main backlog session's pool: the starfleet admirals (roles/persona.ts). */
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

let root, main, loops, log, state, projects, env;

/**
 * A stub iTerm2 (RISA-4128): an osascript answering the tab list from $FAKE_STATE/tabs.json
 * and logging each closed id to $FAKE_STATE/closed, and a ps naming a process only on the
 * ttys in $FAKE_STATE/live.json. The env the host layer reads them from.
 */
const fakeTabs = (tabs, live) => {
  const bin = join(root, "tabs-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "osascript"),
    `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const s = process.env.FAKE_STATE;
const script = readFileSync(0, "utf8");
if (script.includes("close s")) { appendFileSync(s + "/closed", process.argv[3] + "\\n"); console.log("closed"); }
else for (const t of JSON.parse(readFileSync(s + "/tabs.json", "utf8"))) console.log([t.id, t.tty, t.name].join("\\t"));
`,
  );
  writeFileSync(
    join(bin, "ps"),
    `#!/usr/bin/env node
const { readFileSync } = require("node:fs");
const live = JSON.parse(readFileSync(process.env.FAKE_STATE + "/live.json", "utf8"));
if (live.includes(process.argv.at(-1))) console.log("  4242"); else process.exitCode = 1;
`,
  );
  for (const f of ["osascript", "ps"]) chmodSync(join(bin, f), 0o755);
  writeFileSync(join(state, "tabs.json"), JSON.stringify(tabs));
  writeFileSync(join(state, "live.json"), JSON.stringify(live));
  rmSync(join(state, "closed"), { force: true });
  return { RISA_OSASCRIPT: join(bin, "osascript"), RISA_PS: join(bin, "ps") };
};
const closedTabs = () =>
  existsSync(join(state, "closed"))
    ? readFileSync(join(state, "closed"), "utf8").split("\n").filter(Boolean)
    : [];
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
const choose = (
  name,
  { carryOn = false, machine = "", config = process.env.RISA_CONFIG, asked = undefined } = {},
) => {
  vi.stubEnv("RISA_MACHINE_CONFIG", machine);
  vi.stubEnv("RISA_CONFIG", config);
  try {
    return chooseFor(join(loops, name), openFacts, projects, join(loops, ".sessions"), { carryOn, asked });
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
  mkdirSync(state);
  mkdirSync(projects);
  const bin = join(root, "bin");
  mkdirSync(bin);
  env = {
    ...process.env,
    ...compileCache(root),
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_LOG: log,
    FAKE_STATE: state,
    FAKE_TEST_PID: String(process.pid),
    TRUNK: "dev",
    RISA_CLAUDE_PROJECTS: projects,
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
  // a prompt session.sh refuses (RISA-3557): a stub gives each session a prompt.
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
});
afterAll(() => {
  removeTemp(root);
});
beforeEach(() => {
  rmSync(log, { force: true });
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
      `cd /m && ${wrapper} backlog-x --kind backlog --managed --headless -- --model sonnet --permission-mode auto --remote-control 'backlog - x' "$(/o/prompt.sh backlog --name x)"`,
    );
    // Its mark goes with it, to the wrapper and the prompt (RISA-5728).
    const { command } = chooseMainCommand({
      ...{ name: "backlog-x", main: "/m", wrapper },
      record: { kind: "backlog", interactive: true, remote: "backlog - x" },
    });
    expect(command).toContain("--kind backlog --interactive --headless");
    expect(command).toContain("prompt.sh backlog --name x --interactive)");
  });

  it("a stopped researcher reopens as a researcher, also under the name it had before; a task is refused", () => {
    const reopen = (/** @type {string} */ name, /** @type {string} */ role) =>
      chooseMainCommand({ name, main: "/m", wrapper, record: { kind: "backlog", role, remote: name } });
    for (const name of ["researcher-tides", "backlog-tides"]) {
      const { session, command } = reopen(name, "researcher");
      expect(session).toBe(name);
      expect(command).toContain(`${wrapper} ${name} --kind backlog --role researcher `);
      expect(command).toContain('"$(/o/prompt.sh researcher tides)"');
    }
    expect(() => reopen("task-ship-v1", "task")).toThrow(/is a task.*session request task ship-v1/);
  });

  it("a lead reopens as one in the main checkout, though a worktree has its name (RISA-1427)", () => {
    const record = { kind: "backlog", role: "lead", remote: "lead - tides", model: "opus", managed: true };
    const { command } = chooseMainCommand({ name: "lead-tides", main: "/m", wrapper, record });
    expect(command).toContain(`${wrapper} lead-tides --kind backlog --role lead `);
    expect(command).toContain('"$(/o/prompt.sh lead tides)"');
    // The worktree, a topic's of that name, would be opened as its orchestrator's.
    const tree = join(loops, "lead-tides");
    git(main, "worktree", "add", "-q", "-b", "prd/lead-tides", tree, "dev");
    const live = { pid: process.pid, started: new Date().toISOString() };
    try {
      writeRecord("lead-tides", { ...record, ...live });
      expect(open(["lead-tides", "--main-checkout"]).stderr).toMatch(/lead-tides is already live/);
      writeRecord("prd-lead-tides", { kind: "prd", ...live });
      expect(open(["lead-tides"]).stderr).toMatch(/prd-lead-tides is already live/);
    } finally {
      git(main, "worktree", "remove", "--force", tree);
      git(main, "branch", "-D", "prd/lead-tides");
    }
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
      /not a backlog\b/,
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
    const trusts = (/** @type {string} */ real) =>
      adapterFor("claude").account.trusts(real, { RISA_CLAUDE_CONFIG: config });
    const opts = { projects, trusts };
    expect(inboxUntrusted(dir, opts)).toEqual(lineWith(dir, /\bexist\b/, "`pnpm prd inbox`"));
    mkdirSync(dir, { recursive: true });
    expect(inboxUntrusted(dir, opts)).toEqual(lineWith(dir, "trusted", "`pnpm prd inbox`"));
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
    // A program that asks nothing before it starts in a folder (RISA-5427).
    expect(inboxUntrusted(dir, { projects, cli: "codex" })).toBeNull();
    mkdirSync(join(projects, projectFolder(dir)), { recursive: true });
    writeFileSync(join(projects, projectFolder(dir), "s.jsonl"), "{}\n");
    expect(inboxUntrusted(dir, opts)).toBeNull();
  });

  it("pnpm prd open reopens a recorded backlog session fresh, even with conversations in the main checkout", () => {
    const folder = join(projects, projectFolder(main));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "someone-else.jsonl"), '{"type":"user"}\n');
    writeRecord("backlog", { kind: "backlog", model: "sonnet", ended: "2026-01-01T00:00:00Z" });
    const choice = chooseMainFor("backlog", main, join(loops, ".sessions"));
    expect(choice.mode).toBe("fresh");
    const out = choice.command;
    expect(out).toContain(`cd ${main} && `);
    const captain = choice.title;
    expect(ADMIRALS).toContain(captain);
    expect(out).toContain(
      `--headless -- --model sonnet --permission-mode auto --remote-control ${captain} "$(RISA_CAPTAIN=${captain} `,
    );
    expect(out).toMatch(/prompt\.sh backlog\)"$/);
    expect(out).not.toContain("--continue");
  });

  it("opens a dead orchestrator afresh on the program the machine's setting now names, never for one its row or a --model set (RISA-4383)", () => {
    const machine = join(root, "moved-machine.json");
    const on = (/** @type {object} */ agents, /** @type {object} */ more = {}) => {
      writeFileSync(machine, JSON.stringify({ repos: [], agents }));
      const codex = { cli: "codex", model: "gpt-old", headless: "true", sessionId: "s-1" };
      writeRecord("prd-auto", {
        kind: "prd",
        topic: "auto",
        ended: "2026-01-01T00:00:00Z",
        ...codex,
        ...more,
      });
      return choose("auto", { machine });
    };
    try {
      const moved = on({});
      expect(moved.mode).toBe("fresh");
      expect(moved.command).toContain("--headless -- --model opus ");
      expect(moved.command).not.toContain("codex");
      expect(on({ orchestrator: { cli: "codex", model: "gpt-role" } }).mode).toBe("resume");
      expect(on({}, { modelBy: "asked" }).mode).toBe("resume");
      expect(on({}, { pid: process.pid, started: new Date().toISOString(), ended: undefined }).mode).toBe(
        "resume",
      );
    } finally {
      rmSync(join(loops, ".sessions", "prd-auto.json"), { force: true });
    }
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
    const none = open(["nope"]);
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
      const alreadyLive = lineWith(/^open: prd-auto\b.*\blive\b/, `${live.pid}`);
      const resume = runGroup(process.execPath, [join(main, "loops/commands/cli.ts"), "open", "auto"], {
        cwd: main,
        encoding: "utf8",
        env,
      });
      expect(resume.status).toBe(1);
      expect(resume.stderr).toEqual(alreadyLive);
      // No saved conversation: the opener would start fresh, and is refused the same.
      rmSync(join(projects, projectFolder(join(loops, "auto"))), { recursive: true });
      expect(() => choose("auto")).toThrow(alreadyLive);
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

  it("every kind's command is the background launch, with no fallback (RISA-4083)", () => {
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

  it("a project config that won't parse leaves a line on stderr and the open goes on", () => {
    const main = realpathSync(testTempDir("open-session-bad-config-"));
    writeFileSync(join(main, "risa.json"), "{ not json");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // What put it on its model isn't known, so it keeps it.
      const record = { model: "fable", modelBy: /** @type {const} */ ("row") };
      const row = openFacts.rowFacts({ kind: "prd", topic: "t", main, record });
      expect(startChoice({ kind: "prd", when: "reopen", ...row })).toMatchObject({
        model: record.model,
        by: "row",
      });
      expect(err.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/^start: .*not JSON/m);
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

  it("names the projects folder as Claude Code does", () => {
    expect(projectFolder("/Users/x/git/example.com/.loops/loop-recovery")).toBe(
      "-Users-x-git-example-com--loops-loop-recovery",
    );
  });
});

describe("pnpm prd open", () => {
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

  it("reads run-through from the plan in the folder the config's paths.plans names", () => {
    const folder = join(loops, "asks/work/plans");
    const config = join(root, "elsewhere.json");
    const own = JSON.parse(readFileSync(String(process.env.RISA_CONFIG), "utf8"));
    writeFileSync(config, JSON.stringify({ ...own, paths: { ...own.paths, plans: "work/plans" } }));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "asks-plan.md"), plan("**Landing mode: run everything through**"));
    try {
      expect(choose("asks", { config }).auto).toBe(true);
      expect(choose("asks").auto).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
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

  it("moves a dead planner's old detached checkout to the trunk, never one with work of its own (RISA-4752)", () => {
    // The move comes before the launch, which has no claude to start here.
    const dir = join(loops, "plan-w");
    const was = git(dir, "rev-parse", "HEAD");
    const dead = () => writeRecord("plan-w", { pid: 1, managed: true, ended: "2026-11-21T00:00:00Z" });
    git(main, "commit", "-q", "--allow-empty", "-m", "feat: another topic's landing");
    const now = git(main, "rev-parse", "dev");
    writeFileSync(join(dir, "notes.md"), "a draft\n");
    dead();
    expect(open(["plan-w"]).stdout).toContain("work of its own");
    expect(git(dir, "rev-parse", "HEAD")).toBe(was);
    rmSync(join(dir, "notes.md"));
    dead();
    expect(open(["plan-w"]).stdout).toContain("checkout moved from");
    expect(git(dir, "rev-parse", "HEAD")).toBe(now);
    expect(git(dir, "branch", "--show-current")).toBe("");
    // An ignored file of its own where the trunk now tracks one is never replaced (RISA-5442).
    writeFileSync(join(main, ".gitignore"), "local.txt\n", { flag: "a" });
    git(main, "add", "-f", ".gitignore");
    git(main, "commit", "-q", "-m", "chore: ignore");
    const ignoring = git(main, "rev-parse", "dev");
    git(dir, "switch", "-q", "--detach", ignoring);
    writeFileSync(join(dir, "local.txt"), "its own\n");
    writeFileSync(join(main, "local.txt"), "the trunk's\n");
    git(main, "add", "-f", "local.txt");
    git(main, "commit", "-q", "-m", "feat: track it");
    dead();
    expect(open(["plan-w"]).stdout).toContain("checkout stays at");
    expect(git(dir, "rev-parse", "HEAD")).toBe(ignoring);
    expect(readFileSync(join(dir, "local.txt"), "utf8")).toBe("its own\n");
    rmSync(join(dir, "local.txt"));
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

  it("a fresh one keeps the model it was asked for, leaves a row's once its flag is off, and says who chose it", () => {
    mkdirSync(join(loops, ".sessions"), { recursive: true });
    const of = (/** @type {Record<string, unknown>} */ rec) => {
      const file = join(loops, ".sessions", "plan-v.json");
      writeFileSync(file, JSON.stringify({ kind: "plan", topic: "v", ...rec }));
      return choose("plan-v").command;
    };
    mkdirSync(join(main, "plans"), { recursive: true });
    const table = (/** @type {string} */ flags) =>
      writeFileSync(
        join(main, "plans/backlog.md"),
        `# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| \`v\` | ${flags} | — | — | — |\n`,
      );
    try {
      table("design-fable");
      expect(of({ model: "haiku", modelBy: "asked" })).toContain(
        "--model-by asked --headless -- --model haiku ",
      );
      expect(of({ model: "haiku" })).toContain("--model-by row --headless -- --model fable ");
      table("—");
      expect(of({ model: "fable", modelBy: "row" })).toContain("plan-v --headless -- --model opus ");
      expect(of({ model: "haiku" })).toContain("plan-v --headless -- --model haiku ");
    } finally {
      rmSync(join(main, "plans/backlog.md"), { force: true });
    }
  });

  it("--model starts a stopped session fresh on it, though its conversation could be resumed, and marks it asked", () => {
    const run = (/** @type {string | undefined} */ asked) => choose("asks", { asked });
    const id = "0199a7c4-2b3e-7f10-9d2c-5e6f7a8b9c0d";
    writeRecord("prd-asks", { kind: "prd", cli: "codex", model: "gpt-old", sessionId: id, headless: "true" });
    expect(run(undefined).mode).toBe("resume");
    const named = run("haiku");
    expect(named.mode).toBe("fresh");
    expect(named.command).toContain("--model-by asked --headless -- --model haiku ");
    // With no record at all, too.
    rmSync(join(loops, ".sessions/prd-asks.json"));
    expect(run("haiku").command).toContain("--model-by asked --headless -- --model haiku ");
  });

  it("--model never changes a live session, saying what does, nor one that has its own", () => {
    const live = spawnGroup("sleep", ["30"], { stdio: "ignore", limit: 60 });
    const at = { pid: live.pid, started: new Date().toISOString() };
    try {
      writeRecord("prd-auto", { ...at, kind: "prd", topic: "auto" });
      writeRecord("hotfix-trim", { ...at, kind: "hotfix", topic: "trim" });
      expect(() => choose("auto", { asked: "haiku" })).toThrow(/live.* rotate prd-auto --model haiku/);
      expect(() => choose("hotfix-trim", { asked: "haiku" })).toThrow(/live.* end hotfix-trim/);
    } finally {
      live.stopGroup();
    }
    writeRecord("tender", { kind: "tender" });
    writeRecord("task-ebb", { kind: "backlog", role: "task" });
    for (const name of ["tender", "task-ebb"])
      expect(() => chooseMainFor(name, main, join(loops, ".sessions"), { asked: "haiku" })).toThrow(
        /nothing was started/,
      );
  });

  it("reads a session's kind by the project's own branch prefixes", () => {
    const config = join(root, "prefixes.json");
    const raw = JSON.parse(readFileSync(String(process.env.RISA_CONFIG), "utf8"));
    const branches = { ...raw.branches, prefixes: { ...raw.branches?.prefixes, prd: "topic/" } };
    writeFileSync(config, JSON.stringify({ ...raw, branches }));
    git(main, "worktree", "add", "-q", "-b", "topic/crust", join(loops, "crust"), "dev");
    try {
      expect(choose("crust", { config, asked: "haiku" })).toMatchObject({
        session: "prd-crust",
        command: expect.stringContaining("--headless -- --model haiku "),
      });
      expect(choose("crust", { config }).command).toContain("-- --model opus ");
    } finally {
      git(main, "worktree", "remove", "--force", join(loops, "crust"));
      git(main, "branch", "-D", "topic/crust");
    }
  });

  it("opens a topic's session by its own name too, prd-<topic>, handing --model on", () => {
    const r = open(["prd-auto", "--model", "warble-3"]);
    expect(r.status).toBe(1);
    // It found the topic's worktree, and got as far as the model.
    expect(r.stderr).toMatch(/warble-3.*nothing was started/);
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

  it("refuses a slice, a missing worktree and unknown options", () => {
    expect(() => choose("auto-1")).toThrow(/only prd\/, plan\/ and hotfix\/ worktrees have sessions/);
    expect(open(["nope"]).stderr).toMatch(/no worktree nope/);
    expect(open(["auto", "--bogus"]).stderr).toMatch(/unknown option --bogus/);
    expect(open([]).stderr).toMatch(/usage: pnpm prd open/);
  });
});

describe("a standing session started headless (RISA-4083)", () => {
  it("runs the standing cost sweep before its background launch", () => {
    const ledger = join(state, "ledger-args");
    const headless = join(main, "loops/sessions/headless.ts");
    const costDir = join(main, "loops/commands");
    const cost = join(costDir, "cost-front.ts");
    const kept = readFileSync(headless, "utf8");
    mkdirSync(costDir, { recursive: true });
    // A background launcher that prints a row and exits, and a cost-front.ts that notes its arguments.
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
        {
          cwd: main,
          encoding: "utf8",
          // A stand-in claude: no claude on PATH (CI), and its --version is never asked.
          env: { ...env, RISA_CLAUDE_BIN: bgClaudeStub(state), RISA_SESSIONS_DIR: join(loops, ".sessions") },
        },
      );
      expect(r.status, r.stderr).toBe(0);
      expect(waitFor(() => existsSync(ledger), 20_000)).toBe(true);
      expect(readFileSync(ledger, "utf8")).toBe("ledger --standing");
    } finally {
      writeFileSync(headless, kept);
      // Only the stand-in: the folder holds the real cost modules the driver imports.
      rmSync(cost, { force: true });
    }
  });
});

describe("under a fleet lock on an account this machine doesn't list (RISA-5369)", () => {
  it("a session is chosen for, and resumes on its record's own account", () => {
    const home = testTempDir("open-lock-");
    const account = join(realpathSync(home), "work");
    const machine = join(home, "machine.json");
    const accounts = [
      { name: "personal", dir: join(home, "personal") },
      { name: "work", dir: account },
    ];
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main }], accounts }));
    const folder = join(projects, projectFolder(join(loops, "auto")));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "s-2.jsonl"), '{"type":"user"}\n');
    writeRecord("prd-auto", { kind: "prd", headless: "true", sessionId: "s-2", account: "work", configDir: account, pid: 1, ended: "2026-11-30T00:00:00Z" }); // prettier-ignore
    vi.stubEnv("RISA_HUB_URL", "postgres://fictional.invalid/open-lock");
    keepFleetMode({ ...process.env, RISA_MACHINE_CONFIG: machine }, /** @type {any} */ ({ mode: "fleet-locked", account: "pantry", why: "drain it", at: "2026-12-01T09:00:00Z" })); // prettier-ignore
    expect(choose("auto", { machine })).toMatchObject({ mode: "resume" });
  });
});

describe("the opener's old path (open-session.ts)", () => {
  const old = (args, extra = {}) =>
    runGroup(process.execPath, [join(main, "loops/sessions/open-session.ts"), ...args], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, ...extra },
    });

  it("prints the choice the dispatcher's resume reads, for a session a usage limit stopped", () => {
    const home = testTempDir("open-old-home-");
    const account = join(realpathSync(home), ".claude");
    const folder = join(projects, projectFolder(join(loops, "auto")));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "s-1.jsonl"), '{"type":"user"}\n');
    writeRecord("prd-auto", {
      kind: "prd",
      headless: "true",
      managed: true,
      sessionId: "s-1",
      configDir: account,
      pid: 1,
      ended: "2026-11-30T00:00:00Z",
    });
    const r = old([join(loops, "auto"), "--carry-on"], { HOME: realpathSync(home), CLAUDE_CONFIG_DIR: "" });
    expect(r.status, r.stderr).toBe(0);
    const choice = JSON.parse(r.stdout);
    expect(choice).toMatchObject({ session: "prd-auto", mode: "resume", managed: true, headless: true });
    expect(choice.command).toContain("prd-auto --headless --resume --auto --managed -- ");
    // What it is told on, after the options: a prompt of its own, whatever its words.
    expect(choice.command).toMatch(/ -- .*\busage limit\b/s);
  });

  it("keeps its exits: 2 for a bad call, 1 with the reason when nothing can be opened", () => {
    expect(old([]).status).toBe(2);
    expect(old(["--main", "backlog"]).status).toBe(2);
    const none = old(["--main", "backlog-none", main]);
    expect(none.status).toBe(1);
    expect(none.stderr).toEqual(lineWith("no recorded", "session"));
    expect(none.stdout).toBe("");
  });
});

describe("reading the chooser's answer (RISA-3499)", () => {
  // A node on PATH that logs each -e start and, with $FAKE_CHOICE set, answers for open-front.ts.
  const shimmed = (choice) => {
    const bin = join(root, "node-shim");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "node"),
      `#!/usr/bin/env bash
[[ $1 != -e ]] || echo "node -e" >> "$FAKE_LOG"
if [[ -n \${FAKE_CHOICE:-} && $1 == */open-front.ts ]]; then exec cat "$FAKE_CHOICE"; fi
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

  it("a live background session prints its attach line and that it is reachable from Remote Control, opening nothing", () => {
    rmSync(join(state, "launched"), { force: true });
    const attach = "env CLAUDE_CONFIG_DIR=/acct claude attach cefb5bdd";
    const r = open(["auto"], shimmed({ session: "prd-auto", mode: "attach", command: attach }));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toEqual(lineWith("prd-auto is live"));
    expect(r.stdout).toContain(`  ${attach}`);
    expect(existsSync(join(state, "launched"))).toBe(false);
  });

  it("a live planner that takes the prompt as input keeps its checkout where it works (RISA-4752)", () => {
    const dir = join(loops, "plan-w");
    const old = git(main, "rev-list", "--max-parents=0", "dev");
    git(dir, "switch", "-q", "--detach", old);
    git(main, "commit", "-q", "--allow-empty", "-m", "feat: a landing meanwhile");
    const planner = { session: "plan-w", mode: "resume", headless: true, command: "true" };
    ok(["plan-w"], shimmed({ ...planner, live: true }));
    expect(git(dir, "rev-parse", "HEAD")).toBe(old);
    ok(["plan-w"], shimmed(planner));
    expect(git(dir, "rev-parse", "HEAD")).toBe(git(main, "rev-parse", "dev"));
  });

  it("starts node once to read it", () => {
    ok(["auto"], shimmed(choice));
    expect(calls().match(/^node -e$/gm)).toHaveLength(1);
  });

  it("a command holding newlines and quotes reaches the headless launch whole", () => {
    ok(["auto"], shimmed({ ...choice, headless: true }));
    expect(readFileSync(join(state, "launched"), "utf8")).toBe(words);
  });

  it("a background reopen closes the session's ended tab, never one whose process is live, nor another session's (RISA-4128)", () => {
    const tabs = fakeTabs(
      [
        { id: "ended", tty: "/dev/ttys001", name: "prd-auto" },
        { id: "live", tty: "/dev/ttys002", name: "prd-auto" },
        { id: "other", tty: "", name: "prd-asks" },
      ],
      ["ttys002"],
    );
    ok(["auto"], { ...shimmed(choice), ...tabs });
    expect(closedTabs()).toEqual(["ended"]);
  });

  it("a failed headless launch with no fallback (Codex's) fails naming its line, the record kept (RISA-4042)", () => {
    const record = { headless: "true", sessionId: "s-1", configDir: "/c" };
    writeRecord("prd-auto", record);
    const r = open(["auto"], shimmed({ ...choice, command: "echo codex said no; exit 5", headless: true }));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("codex said no");
    expect(JSON.parse(readFileSync(join(loops, ".sessions", "prd-auto.json"), "utf8"))).toMatchObject(record);
  });
});

describe("the sweep of Risa's ended tabs (RISA-4128)", () => {
  const tabs = [
    { id: "a", tty: "/dev/ttys001", name: "prd-gone (bash)" },
    { id: "b", tty: "/dev/ttys002", name: "backlog" },
    { id: "c", tty: "/dev/ttys003", name: "zsh" },
  ];

  it("lists Risa's tabs whose process ended and closes none unless told", () => {
    const sweep = sweepTabs({ env: { VITEST: "1", ...env, ...fakeTabs(tabs, ["ttys002"]) } });
    expect(sweep?.ended.map((t) => t.id)).toEqual(["a"]);
    expect(closedTabs()).toEqual([]);
  });

  it("told to close, closes only those: a live tab and another program's stay", () => {
    const sweep = sweepTabs({ close: true, env: { VITEST: "1", ...env, ...fakeTabs(tabs, ["ttys002"]) } });
    expect(sweep?.closed.map((t) => t.id)).toEqual(["a"]);
    expect(closedTabs()).toEqual(["a"]);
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
      expect(() => choose("auto")).toThrow(lineWith(/^open: prd-auto\b.*\bstarting\b.*\bpid \d+/));
    } finally {
      wrapper.stopGroup();
      rmSync(claim, { force: true });
    }
  });

  it("a coordinator open whose background launch's session.sh exits 3, a first start live by then, counts as opened: no second claude (RISA-2123)", () => {
    writeRecord("coordinator", { kind: "coordinator", managed: true });
    const claude = join(root, "fake-claude-coordinator");
    writeFileSync(claude, `#!/usr/bin/env bash\necho "claude $*" >> "$FAKE_LOG"\n`);
    chmodSync(claude, 0o755);
    // The first start turns live after the opener's checks, before its launch's session.sh
    // claims the name: the launch line's prompt ("$(prompt.sh coordinator)", run before
    // session.sh) is a stand-in that writes the live record, then prints a prompt.
    const first = spawnGroup("sleep", ["60"], { stdio: "ignore", limit: 90 });
    const promptSh = join(main, "loops/prompt.sh");
    const kept = readFileSync(promptSh, "utf8");
    const live = JSON.stringify({
      kind: "coordinator",
      managed: true,
      pid: first.pid,
      started: new Date().toISOString(),
    });
    try {
      writeFileSync(
        promptSh,
        `#!/usr/bin/env bash\nprintf '%s' ${shellWord(live)} > ${shellWord(join(sessions(), "coordinator.json"))}\necho "a prompt"\n`,
      );
      const r = open(["coordinator"], { RISA_CLAUDE_BIN: claude });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toEqual(lineWith("Opened coordinator: ", "already"));
      expect(calls()).not.toMatch(/^claude /m);
      expect(JSON.parse(readFileSync(join(sessions(), "coordinator.json"), "utf8")).pid).toBe(first.pid);
    } finally {
      writeFileSync(promptSh, kept);
      first.stopGroup();
    }
  });
});
