// ship-starter.ts's starterProblem (who starts a ship, self-healing-3 US 12), ship-report.ts's
// lastShip on a throwaway repo's tags, and `prd ship --by coordinator` through prd.sh on a
// throwaway repo (a machine config listing it alone): fictional items, stub hooks that only
// log, temp ships, asks and sessions folders, and no hub (no v<version> tag: the record
// phase records none).
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parse } from "../test-support/backlog-text.ts";
import { backlogIds, loadConfig } from "../config/config.ts";
import { FIXTURE_CONFIG, stubHookConfig } from "../test-support/config-fixture.mjs";
import { itemsBetween } from "./releases.ts";
import { lastShip } from "./ship-report.ts";
import { STARTER_RULE, starterProblem } from "./ship-starter.ts";
import { shipTaskYes } from "./ship-request.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { bgClaudeStub } from "../test-support/bg-claude-stub.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { SESSION_SH as SESSION_FILES, copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const compileCache = useCompileCache();
const RULE = /`--by user`.*`--by coordinator --for <id>`/;

describe("starterProblem", () => {
  const urgent = { id: "B-7", prd: "fixes-urgent", status: "landed", notes: "" };
  const ok = {
    by: "coordinator",
    version: "0.4.2",
    last: "0.4.1",
    for: "B-7",
    item: urgent,
    inRange: true,
    breaking: false,
    urgentTopic: "fixes-urgent",
  };

  it("passes the user for any version", () => {
    for (const version of ["0.4.2", "0.5.0", "1.0.0"])
      expect(starterProblem({ by: "user", version })).toBeNull();
  });

  it("passes the coordinator's next patch for a landed urgent item, or one an agent's hotfix claimed", () => {
    expect(starterProblem(ok)).toBeNull();
    const claimed = {
      id: "B-7",
      prd: "fixes-bug",
      status: "landed",
      notes: "2026-12-01 (agent): Hotfix hotfix-urgent-7 opened by agent",
    };
    expect(starterProblem({ ...ok, item: claimed })).toBeNull();
    expect(starterProblem({ ...ok, item: { ...urgent, status: "in-progress", archived: true } })).toBeNull();
  });

  it("passes the coordinator's rerun of its own ship after the tag, and a --from rerun", () => {
    // v0.4.2 tagged: last stays 0.4.1 (lastShip below), and the record names the coordinator.
    const record = { by: "coordinator", for: "B-7" };
    expect(starterProblem({ ...ok, item: null, inRange: false, record })).toBeNull();
    expect(starterProblem({ ...ok, version: "0.4.2", last: null, record })).toBeNull();
    expect(starterProblem({ ...ok, last: null, record: { by: "user", for: "B-7" } })).toMatch(RULE);
  });

  it("refuses the coordinator anything but an urgent fix's next patch, naming the flags", () => {
    const refused = {
      minor: { version: "0.5.0" },
      major: { version: "1.0.0" },
      "skipped patch": { version: "0.4.3" },
      breaking: { breaking: true },
      "no last": { last: null },
      "no --for": { for: null },
      "another topic": { item: { ...urgent, prd: "fixes-bug" } },
      "a user's claim": {
        item: { ...urgent, prd: "fixes-bug", notes: "Hotfix hotfix-x opened by user" },
      },
      triaged: { item: { ...urgent, status: "triaged" } },
      "not in range": { inRange: false },
    };
    for (const [name, change] of Object.entries(refused))
      expect(starterProblem({ ...ok, ...change }), name).toMatch(RULE);
    for (const by of ["agent", "orchestrator"]) expect(starterProblem({ ...ok, by })).toMatch(RULE);
  });

  it("refuses a backlog session's --by user while a coordinator is live, and passes every other caller (RISA-1779)", () => {
    const user = { by: "user", version: "0.4.2" };
    for (const session of ["backlog", "backlog-20261202-174140-10db"]) {
      const why = starterProblem({ ...user, session, coordinatorLive: true });
      expect(why).toMatch(/coordinator/);
      expect(why?.endsWith(STARTER_RULE)).toBe(true);
      expect(starterProblem({ ...user, session, coordinatorLive: false })).toBeNull();
    }
    for (const session of ["coordinator", "hotfix-x", null, undefined])
      expect(starterProblem({ ...user, session, coordinatorLive: true }), String(session)).toBeNull();
    // The coordinator's own patch is judged as before, whatever the session.
    expect(starterProblem({ ...ok, session: "backlog", coordinatorLive: true })).toBeNull();
  });

  it("passes only the version's ship task with the user's recorded yes while a coordinator is live (RISA-4560)", () => {
    const yes = {
      topic: "risa-tag",
      session: "dispatch",
      answer: "Tag v0.4.2",
      answeredAt: "2026-03-01T12:00:00Z",
    };
    const passes = (session, version, asks) =>
      starterProblem({
        by: "user",
        version,
        session,
        coordinatorLive: true,
        shipTaskYes: shipTaskYes(session, version, asks, "dispatch"),
      }) === null;
    const task = "task-ship-v0-4-2";
    expect(passes(task, "0.4.2", [yes])).toBe(true);
    // One open since before tasks had names of their own.
    expect(passes("backlog-ship-v0-4-2", "0.4.2", [yes])).toBe(true);
    expect(passes("researcher-ship-v0-4-2", "0.4.2", [yes])).toBe(false);
    // Another version's task, or this one's for another version.
    expect(passes("task-ship-v0-4-1", "0.4.2", [yes])).toBe(false);
    expect(passes(task, "0.5.0", [yes, { ...yes, answer: "Tag v0.5.0" }])).toBe(false);
    for (const asks of [
      [],
      [{ ...yes, answer: "Not yet" }],
      [{ ...yes, answer: null, answeredAt: null }],
      [{ ...yes, defaulted: true }],
      [{ ...yes, topic: "other" }],
      [{ ...yes, session: "backlog" }],
    ])
      expect(passes(task, "0.4.2", asks), JSON.stringify(asks)).toBe(false);
    for (const session of ["backlog", "backlog-20261202-174140-10db", "backlog-notes"])
      expect(passes(session, "0.4.2", [yes]), session).toBe(false);
  });
});

describe("lastShip", () => {
  it("stays on the tag below the version once that version is tagged", () => {
    const root = realpathSync(tempDir("ship-starter-tags-"));
    try {
      const git = (/** @type {string[]} */ ...a) =>
        execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...a], {
          encoding: "utf8",
        });
      git("init", "-q");
      git("commit", "-q", "--allow-empty", "-m", "chore: one");
      git("tag", "v0.4.1");
      git("commit", "-q", "--allow-empty", "-m", "fix(x): two (B-7)");
      git("tag", "v0.4.2");
      const tags = git("tag", "--list", "v*").split("\n").filter(Boolean);
      expect(lastShip(tags, [], "0.4.2")).toBe("0.4.1");
      expect(lastShip(tags, ["0.4.4"], "0.5.0")).toBe("0.4.4");
      expect(lastShip(tags, [], "0.4.1")).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("prd ship --by", () => {
  let root, repo, stub, ships, asks, log;
  const BACKLOG = `# Backlog

## PRDs

## Items

### B-7 · bug · Urgent thing

- status: landed
- prd: fixes-urgent

### B-8 · bug · Plain thing

- status: landed
- prd: fixes-bug
`;
  const ship = (/** @type {string[]} */ args) =>
    runGroup(process.execPath, [join(HERE, "../commands/cli.ts"), "ship", ...args], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        RISA_CONFIG: join(repo, "risa.json"),
        RISA_CONFIG_FOUND: "",
        RISA_MAIN: repo,
        RISA_MACHINE_CONFIG: join(root, "machine.json"),
        RISA_SHIPS_DIR: ships,
        RISA_ASKS_DIR: asks,
        RISA_SESSIONS_DIR: join(root, "sessions"),
        HOME: join(root, "home"),
        STUB_LOG: log,
      },
    });
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  const reports = () =>
    readdirSync(asks)
      .filter((f) => /^a\d+\.json$/.test(f))
      .map((f) => JSON.parse(readFileSync(join(asks, f), "utf8")));

  beforeAll(() => {
    root = realpathSync(tempDir("ship-starter-"));
    repo = join(root, "repo");
    mkdirSync(repo);
    mkdirSync(join(root, "home"));
    mkdirSync(join(root, "sessions"));
    // The repo listed, so prd.sh takes it for the project (its main checkout and backlog).
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: repo }] }));
    stub = join(root, "stub.sh");
    writeFileSync(stub, 'echo "$1" >> "$STUB_LOG"\necho "ran $1"\n');
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    raw.hooks = Object.fromEntries(
      ["shipCheck", "ship", "shipSmoke", "shipNotify"].map((h) => [h, `bash ${stub} ${h}`]),
    );
    writeFileSync(join(repo, "risa.json"), JSON.stringify(raw, null, 2));
    mkdirSync(join(repo, "plans"));
    writeFileSync(join(repo, "plans/backlog.md"), BACKLOG);
    const git = (/** @type {string[]} */ ...a) =>
      execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a]);
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "chore: init");
    git("tag", "v0.4.1");
    git("commit", "-q", "--allow-empty", "-m", "fix(x): the urgent thing (B-7)");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  beforeEach(() => {
    ships = mkdtempSync(join(root, "ships-"));
    asks = mkdtempSync(join(root, "asks-"));
    log = join(mkdtempSync(join(root, "log-")), "calls");
  });

  it("refuses the coordinator a minor with 2: no hook, no record, no lock", () => {
    const r = ship(["0.5.0", "--by", "coordinator", "--for", "B-7"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(RULE);
    expect(calls()).toEqual([]);
    expect(readdirSync(ships)).toEqual([]);
  });

  it("refuses the coordinator an item in another topic", () => {
    const r = ship(["0.4.2", "--by", "coordinator", "--for", "B-8"]);
    expect(r.status).toBe(2);
    expect(calls()).toEqual([]);
  });

  it("runs the coordinator's urgent patch: the record keeps by and for, the report names them and is no notice", () => {
    const r = ship(["0.4.2", "--by", "coordinator", "--for", "b-7"]);
    expect(r.status, r.stderr).toBe(0);
    expect(calls()).toEqual(["shipCheck", "ship", "shipSmoke", "shipNotify"]);
    const rec = JSON.parse(readFileSync(join(ships, "0.4.2.json"), "utf8"));
    expect(rec).toMatchObject({ by: "coordinator", for: "B-7" });
    const [report] = reports();
    expect(report.text).toContain("coordinator");
    expect(report.text).toContain("B-7");
    expect(report).not.toHaveProperty("notice");
    expect(report).not.toHaveProperty("push");
    // Its rerun from a phase passes as its own ship.
    expect(ship(["0.4.2", "--by", "coordinator", "--for", "B-7", "--from", "notify"]).status).toBe(0);
  });

  it("still refuses a second ship while one holds the lock", () => {
    writeFileSync(join(ships, ".lock"), `${process.pid} 0.4.9\n`);
    const r = ship(["0.4.2", "--by", "coordinator", "--for", "B-7"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("is running");
    expect(calls()).toEqual([]);
  });

  it("a dry run with the coordinator and a minor runs the check phase", () => {
    const r = ship(["0.5.0", "--dry-run", "--by", "coordinator"]);
    expect(r.status, r.stderr).toBe(0);
    expect(calls()).toEqual(["shipCheck"]);
  });
});

// RISA-2156: an agent-started hotfix with no item files an urgent one (prd.sh hotfix), its
// landing commit cites it (landing-lib.sh land_subject, from the hotfix's record), and the
// coordinator's ship for it passes; a user-started one files nothing. A throwaway repo with
// the fixture backlog, commands/new.sh stubbed, and a stand-in claude for the background start.
// Most of a case is node starts (RISA-4650): they share a compile cache, the backlog is read
// from its file in-process, and a start whose session no assertion reads stops at session.sh.
describe("an agent-started hotfix with no item (RISA-2156)", () => {
  let main, env, config;
  const git = (/** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", main, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const bash = (/** @type {string[]} */ ...args) =>
    runGroup("bash", args, { cwd: main, encoding: "utf8", env });
  const run = (/** @type {string[]} */ ...args) =>
    runGroup(process.execPath, args, { cwd: main, encoding: "utf8", env });
  const hotfix = (/** @type {string[]} */ ...args) =>
    run(join(main, "loops/commands/cli.ts"), "hotfix", ...args);
  /** hotfix, its session's start stubbed: session.sh exits 0 at once. */
  const hotfixNoSession = (/** @type {string[]} */ ...args) =>
    runGroup(process.execPath, [join(main, "loops/commands/cli.ts"), "hotfix", ...args], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, STUB_NO_SESSION: "1" },
    });
  const subject = (/** @type {string} */ branch) =>
    bash(
      "-c",
      'source "$1/loops/landing/landing-lib.sh" && land_subject "$2"',
      "_",
      main,
      branch,
    ).stdout.trim();
  const backlog = (/** @type {string[]} */ ...args) =>
    execFileSync("node", [join(main, "loops/commands/backlog-front.ts"), ...args], {
      cwd: main,
      encoding: "utf8",
      env,
    });
  /** The backlog file's items, their statuses as written (the CLI's list derives them from git). */
  const items = () => parse(readFileSync(join(main, "plans/backlog.md"), "utf8")).items;
  /** The hotfix's branch with one commit naming no item, landed as land.sh merges it. */
  const land = (/** @type {string} */ name) => {
    git("switch", "-q", "-c", `hotfix/${name}`);
    writeFileSync(join(main, `${name}.txt`), "fixed\n");
    git("add", `${name}.txt`);
    git("commit", "-q", "-m", `fix(checks): ${name}'s fix, naming no item`);
    const tip = git("rev-parse", "HEAD");
    git("switch", "-q", "dev");
    const msg = subject(`hotfix/${name}`);
    git("merge", "-q", "--no-ff", "-m", msg, `hotfix/${name}`);
    return { tip, msg };
  };

  beforeAll(() => {
    const root = realpathSync(tempDir("ship-starter-hotfix-"));
    main = join(root, "repo");
    const stubDir = join(root, "stub");
    mkdirSync(stubDir);
    mkdirSync(join(root, "claude-projects"));
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git("config", k, v);
    copyLoops(main, {
      roots: [
        "loops/commands/cli.ts",
        "loops/sessions/sessions.ts",
        "loops/config/machine.ts",
        "loops/config/config.ts",
        "loops/sessions/headless.ts",
        "loops/planning/planner-model.ts",
        "loops/commands/message-pickup.ts",
        "loops/commands/prompt-front.ts",
        ...SESSION_FILES.roots,
      ],
      extra: ["shared/lib.sh", "backlog-config.sh", ...SESSION_FILES.extra],
    });
    copyBacklog(main);
    const stubs = {
      "commands/new.sh": 'mkdir -p "$(cd "$(dirname "$0")/../.." && pwd)/.loops/hotfix-$2"\n',
      "prompt.sh": 'echo "the $1 prompt"\n',
    };
    for (const [f, text] of Object.entries(stubs)) {
      writeFileSync(join(main, "loops", f), `#!/usr/bin/env bash\n${text}`);
      chmodSync(join(main, "loops", f), 0o755);
    }
    const session = join(main, "loops/sessions/session.sh");
    const [shebang, ...rest] = readFileSync(session, "utf8").split("\n");
    writeFileSync(session, [shebang, "[[ -z ${STUB_NO_SESSION:-} ]] || exit 0", ...rest].join("\n"));
    config = stubHookConfig(main);
    mkdirSync(join(main, "plans"));
    writeFileSync(
      join(main, "plans/backlog.md"),
      "# Backlog\n\n## Items\n\n### B-1 · bug · Widget export drops the last row\n\n- status: triaged\n- prd: fixes-bug\n",
    );
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git("add", ".");
    git("commit", "-q", "-m", "chore: init");
    git("tag", "v0.4.1");
    mkdirSync(join(main, ".loops"));
    env = {
      ...process.env,
      RISA_CONFIG: config,
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_MACHINE_CONFIG: "",
      RISA_OPEN_HERE: "",
      BACKLOG_BY: "",
      RISA_CLAUDE_BIN: bgClaudeStub(stubDir),
      RISA_CLAUDE_PROJECTS: join(root, "claude-projects"),
      RISA_HEADLESS_WAIT: "5",
      ...compileCache(root),
    };
  });

  it("files an urgent item its landing commit cites, and the coordinator's ship for it passes", () => {
    const r = hotfixNoSession(
      "prose-check",
      "--by",
      "coordinator",
      "--open",
      "A prose Check field counts as none",
    );
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    const filed = items().find((i) => i.id !== "B-1");
    expect(filed).toMatchObject({ prd: "fixes-urgent", status: "in-progress" });
    expect(filed.notes).toContain("Hotfix hotfix-prose-check opened by coordinator");
    const { tip, msg } = land("prose-check");
    expect(msg).toContain(`(${filed.id})`);
    expect(backlog("hotfix-landed", "hotfix/prose-check", tip).trim()).toBe(`landed: ${filed.id}`);
    // As the ship reads it: the status from git, the archive too.
    const listed = JSON.parse(backlog("list", "--all", "--json"));
    const item = listed.find((i) => i.id === filed.id);
    const run = (/** @type {string[]} */ a) => git(...a);
    const inRange = itemsBetween("v0.4.1", "HEAD", {
      git: run,
      ids: backlogIds(loadConfig({ path: config }).config),
    }).includes(filed.id);
    const facts = {
      by: "coordinator",
      urgentTopic: "fixes-urgent",
      version: "0.4.2",
      last: "0.4.1",
      for: filed.id,
      breaking: false,
    };
    expect(starterProblem({ ...facts, item, inRange })).toBeNull();
  });

  it("a retry of a start whose session didn't open claims its restored item", () => {
    const failed = bash(
      "-c",
      'STUB_BG_FAIL=hotfix-export "$1" "$2" hotfix export --by coordinator --open --item B-1',
      "_",
      process.execPath,
      join(main, "loops/commands/cli.ts"),
    );
    expect(failed.status).not.toBe(0);
    // The failure is the stub's refused `--bg`, named in the start's own error (RISA-4107).
    expect(failed.stderr).toMatch(
      /hotfix-export's session didn't start \(headless: .*stub: --bg refused for hotfix-export\)/,
    );
    expect(items().find((i) => i.id === "B-1")).toMatchObject({ status: "triaged" });
    // Its session opens for real: a claim the failed start left would refuse it here.
    const r = hotfix("export", "--by", "coordinator", "--open");
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    const claimed = items().find((i) => i.id === "B-1");
    expect(claimed).toMatchObject({ status: "in-progress" });
    expect(claimed?.notes).toContain("Hotfix hotfix-export opened by coordinator");
  });

  it("a filing the hub queued is recorded, and no retry files another", () => {
    const real = join(main, "loops/commands/backlog-front.ts");
    const saved = readFileSync(real, "utf8");
    const before = items().length;
    try {
      writeFileSync(
        real,
        'if (process.argv[2] === "add") console.log("queued f4: add … (the hub is down)");\n',
      );
      const first = hotfix("queued", "--by", "coordinator", "--open", "A queued filing");
      expect(first.stderr).toContain("queued (f4)");
      // The entry the hub queued, still waiting: a retry refuses while it is there (RISA-3712).
      const queue = join(main, ".loops/.backlog-queue");
      mkdirSync(queue, { recursive: true });
      writeFileSync(join(queue, "f4.json"), JSON.stringify({ n: 4, argv: ["add"], at: 0 }));
      const again = hotfix("queued", "--by", "coordinator", "--open", "A queued filing");
      expect(again.status).not.toBe(0);
      expect(again.stderr).toContain("still queued (f4)");
    } finally {
      writeFileSync(real, saved);
    }
    expect(items()).toHaveLength(before);
  });

  it("a user-started hotfix files nothing, and its landing cites no item", () => {
    const before = items().length;
    const r = hotfixNoSession("by-hand", "--by", "user", "--open", "A typo in the help");
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    expect(items()).toHaveLength(before);
    expect(land("by-hand").msg).toBe("fix(by-hand): land hotfix/by-hand");
  });
});
