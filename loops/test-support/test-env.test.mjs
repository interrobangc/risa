import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { hubUrlOf } from "../config/machine.ts";
import { servicesPath } from "../jobs/door.ts";
import { storeRoot } from "../store/private-store-write.ts";
import { outboxDir, put } from "../messaging/outbox.ts";
import { outageFile, seenDir } from "../store/hub-outage.ts";
import {
  CHILD_KEYS,
  MAIN_IN_HOME,
  NO_CLAUDE_STATE,
  NO_TAILSCALE,
  childEnv,
  dropCallerRepoVars,
  hermeticEnv,
  scratchEnvLines,
  toolChildEnv,
} from "./test-env.mjs";
import { GIT_IDENTITY, gitInit } from "./git-init.mjs";
import { runGroup, runShort, tempDir, testTempDir } from "./test-temp.mjs";

const RECORD_TS = fileURLToPath(new URL("../sessions/record.ts", import.meta.url));
const CONFIG_TS = fileURLToPath(new URL("../config/config.ts", import.meta.url));

// A session's environment: another repo's config and a session's state.
const SESSION = {
  RISA_CONFIG: "/work/other-repo/risa.json",
  RISA_CONFIG_FOUND: "/work/other-repo/risa.json",
  RISA_MACHINE_CONFIG: "/home/sam/.risa/machine.json",
  RISA_SESSION_PID: "4242",
  RISA_SESSION_NAME: "after-split",
  RISA_SESSIONS_DIR: "/home/sam/.risa/sessions",
  RISA_USAGE_DIR: "/home/sam/.risa/usage",
  RISA_MAIN: "/work/other-repo",
  CLAUDECODE: "1",
  CLAUDE_CODE_ENTRYPOINT: "cli",
  PATH: "/usr/bin:/bin",
  HOME: "/home/sam",
};

// What a running check hands its tests (commands/arms-checkout.ts, check-run.sh, lease.sh run),
// named here, not read from CHECK_VARS, so a name dropped from the list fails.
const RUNNING_CHECK = {
  RISA_CHECK_STATE: "/tmp/risa-check-state.x",
  RISA_CHECK_COUNTS: "/tmp/risa-check-counts.x",
  RISA_LEASE_HELD: "check 1 4242",
  RISA_LEASE_QUEUED: "1",
  RISA_LEASE_ROOT: "/tmp/risa-leases.x",
  RISA_CHECK_STEPS: "4",
  RISA_CHECK_FILES: "1",
  RISA_CHECK_FILES_LIST: "/tmp/risa-check-files.x/list",
  RISA_CHECK_FILES_RUN: "1",
  RISA_CHECK_FILES_ALL: "900",
  RISA_CHECK_FILES_SHOWN: "40",
  RISA_CHECK_BUDGET_DONE: "1",
  RISA_CHECK_BUDGET_LOAD: "3.5",
  RISA_CHECK_BUDGET_FLOOR: "60",
  RISA_CHECK_GATE: "light",
  RISA_CHECK_GATE_LIST: "/tmp/risa-check-files.x/list",
  RISA_CHECK_GATE_START: "ok 3.5 32 16",
  RISA_LOAD_CHECK_EXPECT: "30",
  RISA_LOAD_CHECK_SHORT: "90",
  RISA_LOAD_CHECK_LIST: "/tmp/risa-check-files.x/list",
};

describe("hermeticEnv", () => {
  it("turns a session's environment into the fixture's", () => {
    const env = hermeticEnv(SESSION);
    expect(env.RISA_CONFIG).toBe(FIXTURE_CONFIG);
    expect(env.RISA_MACHINE_CONFIG).toBe("");
    for (const name of [
      "RISA_CONFIG_FOUND",
      "RISA_SESSION_PID",
      "RISA_SESSION_NAME",
      "RISA_SESSIONS_DIR",
      "RISA_USAGE_DIR",
      "RISA_MAIN",
      "CLAUDECODE",
      "CLAUDE_CODE_ENTRYPOINT",
    ])
      expect(env).not.toHaveProperty(name);
  });

  it("drops an inherited RISA_CHECK_CAPPED, so an over-cap check-hook test never marks the caller's run capped (RISA-2374)", () => {
    const env = hermeticEnv({ ...SESSION, RISA_CHECK_CAPPED: "/tmp/risa-tooling-capped-x/capped" });
    expect(env).not.toHaveProperty("RISA_CHECK_CAPPED");
  });

  it("drops a running check's state, file list and gate, so a test's lease take never beats into the outer check's lease-wait file nor its load gate reads the outer list (RISA-3678, RISA-3969)", () => {
    const env = hermeticEnv({ ...SESSION, ...RUNNING_CHECK });
    for (const name of Object.keys(RUNNING_CHECK)) expect(env).not.toHaveProperty(name);
  });

  it("drops an inherited CLAUDE_CONFIG_DIR (RISA-1076)", () => {
    const env = hermeticEnv({ ...SESSION, CLAUDE_CONFIG_DIR: "/home/sam/.claude-second" });
    expect(env).not.toHaveProperty("CLAUDE_CONFIG_DIR");
  });

  it("drops an inherited NODE_COMPILE_CACHE, so no throwaway repo's modules fill a session's (RISA-3915)", () => {
    const env = hermeticEnv({ ...SESSION, NODE_COMPILE_CACHE: "/home/sam/.risa/tmp/a/node-compile-cache" });
    expect(env).not.toHaveProperty("NODE_COMPILE_CACHE");
  });

  it("takes RISA_TEST_COMPILE_CACHE as the tests' one compile cache over a session's (RISA-3997)", () => {
    const shared = "/runner/temp/node-compile-cache";
    const env = hermeticEnv({
      ...SESSION,
      NODE_COMPILE_CACHE: "/home/sam/.risa/tmp/a/node-compile-cache",
      RISA_TEST_COMPILE_CACHE: shared,
    });
    expect(env.NODE_COMPILE_CACHE).toBe(shared);
  });

  it("reads no Claude state file, never the machine's ~/.claude.json, whatever the shell held", () => {
    for (const input of [SESSION, { ...SESSION, RISA_CLAUDE_CONFIG: "/home/sam/.claude.json" }])
      expect(hermeticEnv(input).RISA_CLAUDE_CONFIG).toBe(NO_CLAUDE_STATE);
    expect(existsSync(NO_CLAUDE_STATE)).toBe(false);
  });

  it("names no services file, never the machine's ~/.risa/services.json (RISA-1364)", () => {
    for (const input of [SESSION, { ...SESSION, RISA_SERVICES_CONFIG: "/home/sam/.risa/services.json" }]) {
      const env = hermeticEnv(input);
      expect(env.RISA_SERVICES_CONFIG).toBe("");
      expect(servicesPath(env)).toBeNull();
    }
  });

  it("names no hub, never the machine's, whatever the shell held (RISA-1617)", () => {
    for (const input of [
      SESSION,
      { ...SESSION, RISA_HUB_URL: "postgres://fleet:secret@hub.example.test:5432/fleet" },
    ]) {
      const env = hermeticEnv(input);
      expect(env.RISA_HUB_URL).toBe("");
      expect(hubUrlOf({ hub: { url: "postgres://fleet@machine.example.test/fleet" } }, env)).toBeNull();
    }
  });

  it("runs no real tailscale, whatever the shell held", () => {
    for (const input of [SESSION, { ...SESSION, RISA_TAILSCALE: "/usr/local/bin/tailscale" }])
      expect(hermeticEnv(input).RISA_TAILSCALE).toBe(NO_TAILSCALE);
    expect(existsSync(NO_TAILSCALE)).toBe(false);
  });

  it("points the inbox store at the given folder, never an inherited one (RISA-2184)", () => {
    const input = { ...SESSION, RISA_INBOX_STORE: "/home/sam/.risa/inbox-store" };
    expect(hermeticEnv(input, { inboxStore: "/tmp/t" }).RISA_INBOX_STORE).toBe("/tmp/t");
    expect(hermeticEnv(input)).not.toHaveProperty("RISA_INBOX_STORE");
  });

  it("runs this test with an inbox store under the OS temp folder, never the machine's ~/.risa/inbox-store (RISA-2184)", () => {
    // A session's TMPDIR may itself sit in the home folder (~/.risa/tmp/<session>,
    // RISA-2716), so the guarantee is the machine's own store, not the home folder.
    const store = process.env.RISA_INBOX_STORE;
    const within = (root, path) => {
      const rel = relative(root, path);
      return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
    };
    const machineStore = storeRoot({ HOME: homedir() });
    expect(store).toBeTruthy();
    expect(within(tmpdir(), store) && store !== tmpdir()).toBe(true);
    expect(within(machineStore, store)).toBe(false);
    expect(within(store, machineStore)).toBe(false);
  });

  it("drops git's repository variables and a job's, so no fixture's git or CLI child reaches the caller's repo or job store (RISA-3564, RISA-3572)", () => {
    const env = hermeticEnv({
      ...SESSION,
      GIT_DIR: "/work/other-repo/.git",
      GIT_WORK_TREE: "/work/other-repo",
      GIT_INDEX_FILE: "/work/other-repo/.git/index",
      RISA_JOBS_DIR: "/work/other-repo/.loops/.jobs",
      RISA_JOB_ID: "j-7",
      GIT_AUTHOR_NAME: "Sam",
    });
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "RISA_JOBS_DIR", "RISA_JOB_ID"])
      expect(env).not.toHaveProperty(name);
    expect(env.GIT_AUTHOR_NAME).toBe("Sam");
  });

  it("leaves the repo an inherited GIT_DIR names untouched by a fixture's git (RISA-3564)", () => {
    const root = tempDir("git-dir-leak-");
    try {
      const other = join(root, "other");
      const fixture = join(root, "fixture");
      for (const dir of [other, fixture]) gitInit(["-q", "-b", "main", dir]);
      const env = hermeticEnv({ ...process.env, GIT_DIR: join(other, ".git"), GIT_WORK_TREE: other });
      const git = (/** @type {string[]} */ ...args) =>
        runShort("git", args, { cwd: fixture, env, encoding: "utf8" });
      expect(git("config", "garden.bed", "cedar").status).toBe(0);
      expect(git("commit", "-q", "--allow-empty", "-m", "fixture").status).toBe(0);
      const inOther = (/** @type {string[]} */ ...args) =>
        runShort("git", ["-C", other, ...args], { env: hermeticEnv(process.env), encoding: "utf8" });
      expect(inOther("config", "--get", "garden.bed").status).not.toBe(0);
      expect(inOther("rev-parse", "--verify", "-q", "HEAD").status).not.toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("puts a test's sends and hub outage files in the run's temp home while HOME is the account's, never the machine's ~/.risa (RISA-1863, RISA-2220)", () => {
    const realRisa = join(userInfo().homedir, ".risa");
    const testHome = process.env.RISA_TEST_HOME;
    expect(testHome).toBeTruthy();
    // A session's TMPDIR may itself sit in ~/.risa/tmp (RISA-2716): the machine's own files are the check.
    expect([outboxDir(), outageFile(), seenDir()]).toEqual(
      ["outbox", "hub-outage.json", "hub-outage-seen"].map((name) => join(testHome, ".risa", name)),
    );
    expect(join(testHome, ".risa")).not.toBe(realRisa);
    // A test's own HOME is kept.
    expect(outboxDir({ ...process.env, HOME: "/home/sam" })).toBe("/home/sam/.risa/outbox");
    // A message sent from a fixture project lands in the temp home's outbox.
    const record = {
      id: "shed-mac-1-test",
      from: { project: "sample", machine: "shed-mac", session: "backlog" },
      to: "sample",
      text: "the cedar boards are in",
      sentAt: "2026-01-01T00:00:00Z",
    };
    put(record);
    expect(existsSync(join(testHome, ".risa", "outbox", `${record.id}.json`))).toBe(true);
    expect(existsSync(join(realRisa, "outbox", `${record.id}.json`))).toBe(false);
  });

  it("commits in a fresh repo only with an identity of the test's own, never the machine's, as on CI (RISA-2478)", () => {
    const root = tempDir("git-identity-");
    try {
      const repo = join(root, "repo");
      gitInit(["-q", "-b", "main", repo]);
      const base = hermeticEnv(process.env, { home: join(root, "home") });
      for (const name of Object.keys(base)) if (/^GIT_(AUTHOR|COMMITTER)_/.test(name)) delete base[name];
      // HOME stays the account's, whose ~/.gitconfig may name one: git must not read it.
      const commit = (/** @type {Record<string, string | undefined>} */ env) =>
        runShort("git", ["commit", "-q", "--allow-empty", "-m", "beds"], {
          cwd: repo,
          env,
          encoding: "utf8",
        });
      const bare = commit(base);
      expect(bare.status).not.toBe(0);
      expect(bare.stderr).toMatch(/identity/i);
      const own = commit({ ...base, ...GIT_IDENTITY });
      expect(own.stderr).toBe("");
      expect(own.status).toBe(0);
      // The core's test setup names the fixture's identity, never the machine's, as CI's global config does.
      const withSetup = commit(hermeticEnv(base, { home: join(root, "setup-home"), gitIdentity: true }));
      expect(withSetup.status).toBe(0);
      const author = runShort("git", ["log", "-1", "--format=%ae"], {
        cwd: repo,
        env: base,
        encoding: "utf8",
      });
      expect(author.stdout.trim()).toBe(GIT_IDENTITY.GIT_AUTHOR_EMAIL);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("names the test home only when given one, never an inherited one", () => {
    const input = { ...SESSION, RISA_TEST_HOME: "/home/sam/elsewhere" };
    expect(hermeticEnv(input, { home: "/tmp/h" }).RISA_TEST_HOME).toBe("/tmp/h");
    expect(hermeticEnv(input)).not.toHaveProperty("RISA_TEST_HOME");
  });

  it("names a main checkout no real checkout is at on request, never an inherited one, and keeps the caller's (RISA-3656)", () => {
    // The real main checkout: the first worktree of the repo this file is in.
    const real = runShort("git", ["worktree", "list", "--porcelain"], {
      cwd: import.meta.dirname,
      encoding: "utf8",
    })
      .stdout.split("\n")[0]
      .replace(/^worktree /, "");
    const testHome = process.env.RISA_TEST_HOME;
    expect(testHome).toBeTruthy();
    // The core's test setup arms it, so this very test runs with no real main (RISA-3665).
    expect(process.env.RISA_MAIN).toBe(join(testHome, MAIN_IN_HOME));
    const env = hermeticEnv({ ...process.env, ...SESSION }, { home: testHome, main: true });
    expect(env.RISA_MAIN).toBe(join(testHome, MAIN_IN_HOME));
    expect(env.RISA_MAIN).not.toBe(real);
    expect(hermeticEnv(SESSION, { main: "/tmp/m" }).RISA_MAIN).toBe("/tmp/m");
    // A child with RISA_SESSIONS_DIR dropped reads its records under the test home, never the real checkout's.
    const r = runGroup(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { defaultDir } from ${JSON.stringify(RECORD_TS)}; console.log(defaultDir())`,
      ],
      { env, encoding: "utf8" },
    );
    expect(r.stderr).toBe("");
    expect(r.stdout.trim()).toBe(join(testHome, MAIN_IN_HOME, ".loops", ".sessions"));
  });

  it("keeps RISA_TEST_CONFIG as the config", () => {
    const env = hermeticEnv({ ...SESSION, RISA_TEST_CONFIG: "/tmp/test/risa.json" });
    expect(env.RISA_CONFIG).toBe("/tmp/test/risa.json");
  });

  it("passes unrelated variables through and leaves its input alone", () => {
    const input = { ...SESSION };
    const env = hermeticEnv(input);
    expect(env.PATH).toBe("/usr/bin:/bin");
    expect(env.HOME).toBe("/home/sam");
    expect(input).toEqual(SESSION);
  });
});

describe("dropCallerRepoVars", () => {
  it("deletes a running check's, a git repo's and a job's variables in place, so no test file inherits them whatever env it builds (RISA-3610)", () => {
    const caller = {
      ...RUNNING_CHECK,
      GIT_DIR: "/work/other-repo/.git",
      RISA_JOB_ID: "j-1",
      PATH: "/usr/bin:/bin",
    };
    dropCallerRepoVars(caller);
    expect(caller).toEqual({ PATH: "/usr/bin:/bin" });
  });
});

describe("childEnv", () => {
  it("carries the hub connect's stretched wait, so a started command waits as its test does (RISA-4997)", () => {
    const from = { ...process.env, RISA_HUB_CONNECT_SECS: "25" };
    expect(childEnv({ PATH: "" }, from).RISA_HUB_CONNECT_SECS).toBe("25");
    expect(toolChildEnv({ PATH: "" }, from).RISA_HUB_CONNECT_SECS).toBe("25");
    expect(childEnv({ PATH: "", RISA_HUB_CONNECT_SECS: "2" }, from).RISA_HUB_CONNECT_SECS).toBe("2");
    const none = { ...process.env, RISA_HUB_CONNECT_SECS: undefined };
    expect(childEnv({ PATH: "" }, none)).not.toHaveProperty("RISA_HUB_CONNECT_SECS");
  });

  it("carries the tests' git config, test home and no hub under the named keys, which win", () => {
    const env = childEnv({ PATH: "/usr/bin:/bin", HOME: "/home/sam" });
    for (const name of CHILD_KEYS) expect(env[name]).toBe(process.env[name]);
    expect(env.GIT_CONFIG_GLOBAL).toBeTruthy();
    expect(env.RISA_TEST_HOME).toBeTruthy();
    expect(env.RISA_HUB_URL).toBe("");
    expect(env.HOME).toBe("/home/sam");
    expect(env).not.toHaveProperty("RISA_CONFIG");
    expect(childEnv({ PATH: "", RISA_HUB_URL: "postgres://galley.example.test/fleet" }).RISA_HUB_URL).toBe(
      "postgres://galley.example.test/fleet",
    );
    expect(() => childEnv({ PATH: "" }, { PATH: "/usr/bin" })).toThrow(/GIT_CONFIG_GLOBAL/);
  });

  it("gives a child no real tailscale unless the test names one (RISA-6280)", () => {
    const from = { ...process.env, RISA_TAILSCALE: "/usr/local/bin/tailscale" };
    expect(childEnv({}, from).RISA_TAILSCALE).toBe(NO_TAILSCALE);
    expect(toolChildEnv({}, from).RISA_TAILSCALE).toBe(NO_TAILSCALE);
    expect(childEnv({ RISA_TAILSCALE: "/stub/tailscale" }, from).RISA_TAILSCALE).toBe("/stub/tailscale");
  });

  it("carries the tests' shared compile cache, if any, into an env built from scratch (RISA-3997)", () => {
    const from = { ...process.env, RISA_TEST_COMPILE_CACHE: "/runner/temp/node-compile-cache" };
    expect(childEnv({ PATH: "" }, from).NODE_COMPILE_CACHE).toBe("/runner/temp/node-compile-cache");
    const { RISA_TEST_COMPILE_CACHE: _, ...none } = from;
    expect(childEnv({ PATH: "" }, none)).not.toHaveProperty("NODE_COMPILE_CACHE");
  });

  it("carries the tests' inbox store unless the child has a HOME of its own (RISA-2184)", () => {
    const store = process.env.RISA_INBOX_STORE;
    expect(store).toBeTruthy();
    expect(storeRoot(childEnv({ PATH: "" }))).toBe(store);
    expect(storeRoot(childEnv({ PATH: "", HOME: process.env.HOME }))).toBe(store);
    expect(storeRoot(childEnv({ PATH: "", HOME: "/home/sam" }))).toBe("/home/sam/.risa/inbox-store");
    expect(storeRoot(childEnv({ PATH: "", RISA_INBOX_STORE: "/s" }))).toBe("/s");
  });

  it("carries the temp root the test's dirs are under, set or not in the parent (RISA-3983)", () => {
    const from = { GIT_CONFIG_GLOBAL: "/g", GIT_CONFIG_NOSYSTEM: "1", RISA_TEST_HOME: "/h" };
    expect(childEnv({ PATH: "" }, { ...from, RISA_TEST_TEMP: "/scratch/run" }).RISA_TEST_TEMP).toBe(
      "/scratch/run",
    );
    expect(childEnv({ PATH: "" }, from).RISA_TEST_TEMP).toBe(tmpdir());
    expect(childEnv({ PATH: "", RISA_TEST_TEMP: "/elsewhere" }, from).RISA_TEST_TEMP).toBe("/elsewhere");
  });

  it("gives a child with a HOME of its own the fixture's git identity, never that HOME's (RISA-3696)", () => {
    const home = testTempDir("child-env-home-");
    writeFileSync(join(home, ".gitconfig"), "[user]\n\temail = sam@galley.example.test\n");
    const r = runShort("git", ["config", "user.email"], {
      env: childEnv({ PATH: process.env.PATH, HOME: home }),
      encoding: "utf8",
    });
    expect(r.stdout.trim()).toBe(GIT_IDENTITY.GIT_AUTHOR_EMAIL);
  });
});

describe("toolChildEnv", () => {
  it("gives a child of the checkout's tool the fixture project's config, never the checkout's own (RISA-4212)", () => {
    const code = `import { configPath } from ${JSON.stringify(CONFIG_TS)}; console.log(configPath());`;
    const read = (/** @type {Record<string, string | undefined>} */ named, from = process.env) =>
      runShort(process.execPath, ["--input-type=module", "-e", code], {
        env: toolChildEnv({ PATH: process.env.PATH, ...named }, from),
        encoding: "utf8",
      }).stdout.trim();
    expect(read({})).toBe(FIXTURE_CONFIG);
    expect(read({ RISA_CONFIG: "" })).toBe(FIXTURE_CONFIG);
    expect(read({}, { ...process.env, RISA_CONFIG: "" })).toBe(FIXTURE_CONFIG);
    expect(read({ RISA_CONFIG: "/work/orchard/risa.json" })).toBe("/work/orchard/risa.json");
  });
});

describe("scratch child envs", () => {
  it("flags an env literal naming PATH built from scratch, never one on childEnv or on another env", () => {
    const file = join(testTempDir("scratch-env-"), "galley.test.mjs");
    writeFileSync(
      file,
      [
        'runGroup("git", [], { ENV { PATH: process.env.PATH, HOME: home } });',
        'runGroup("git", [], {',
        "  ENV {",
        "    HOME: home,",
        "    PATH,",
        "  },",
        "});",
        'runGroup("git", [], { ENV childEnv({ PATH: process.env.PATH }) });',
        'runGroup("git", [], { ENV { ...process.env, PATH: `${bin}:${process.env.PATH}` } });',
        'runGroup("git", [], { ENV { HOME: home } });',
      ]
        .join("\n")
        // Spelled apart, so this file holds no literal the repo scan would flag.
        .replaceAll("ENV", ["env", ":"].join("")),
    );
    expect(scratchEnvLines(readFileSync(file, "utf8"))).toEqual([1, 3]);
  });

  it("finds one built first and passed later: a const, a typed one, and what a function returns (RISA-3799)", () => {
    // `%` stands for the variable's name, so this file holds no literal the repo scan would flag.
    const at = (/** @type {string[]} */ ...lines) => scratchEnvLines(lines.join("\n").replaceAll("%", "env"));
    expect(at("const root = 1;", "const % = { PATH: process.env.PATH, HOME: home };")).toEqual([2]);
    expect(at("", "const %: Env = {", "  PATH: process.env.PATH,", "};")).toEqual([2]);
    expect(at("let %;", "% = /** @type {any} */ ({ PATH });")).toEqual([2]);
    expect(at("const % = (extra = {}) => ({", "  PATH,", "  ...extra,", "});")).toEqual([1]);
    // Another name counts once an env takes it, whole or spread first.
    expect(at("const plain = { PATH };", "run(cmd, { %: { ...plain, A: b } });")).toEqual([1]);
    expect(
      at("const made = (url: string): Env => {", "  return { PATH };", "};", "const % = f.made(u);"),
    ).toEqual([2]);
    expect(
      at(
        "function made(name) {",
        "  go({});",
        "  return {",
        "    PATH,",
        "  };",
        "}",
        "run({ %: made(1) });",
      ),
    ).toEqual([3]);
  });

  it("flags no env on a spread or on childEnv, none without PATH, and no extras merged over a full env (RISA-3799)", () => {
    const source = [
      "const % = { ...process.env, PATH };",
      "const % = () => ({ ...base(), PATH });",
      "const %: Env = childEnv({ PATH });",
      "const % = () => childEnv({ PATH });",
      "const % = { HOME: home };",
      "const extra = { PATH };",
      "run(cmd, { %: { ...process.env, ...extra } });",
      "expect(%).toEqual({ PATH });",
    ].join("\n");
    expect(scratchEnvLines(source.replaceAll("%", "env"))).toEqual([]);
  });

  it("finds none in the repo's test files and fixtures", () => {
    const root = join(import.meta.dirname, "..", "..");
    const globs = ["*.test.mjs", "*-fixture.mjs", "*-fixture.ts"];
    const support = ["loops/test-support/*.mjs", "loops/test-support/*.ts"];
    const listed = runShort("git", ["ls-files", ...globs, ...support], { cwd: root, encoding: "utf8" });
    const files = [...new Set(listed.stdout.trim().split("\n"))];
    expect(files).toContain("loops/test-support/mailbox-fixture.ts");
    const offenders = files.flatMap((f) =>
      scratchEnvLines(readFileSync(join(root, f), "utf8")).map((line) => `${f}:${line}`),
    );
    expect(offenders, "build these child envs with childEnv (test-env.mjs)").toEqual([]);
  });
});
