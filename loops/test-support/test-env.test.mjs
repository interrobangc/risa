import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { hubUrlOf } from "../config/machine.mjs";
import { servicesPath } from "../config/service-config.ts";
import { storeRoot } from "../../backlog/inbox-store.mjs";
import { outboxDir, put } from "../asks/outbox.mjs";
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
} from "./test-env.mjs";
import { GIT_IDENTITY, gitInit } from "./git-init.mjs";
import { runGroup, runShort, tempDir, testTempDir } from "./test-temp.mjs";

const SESSIONS_MJS = fileURLToPath(new URL("../sessions/sessions.mjs", import.meta.url));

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

  it("drops a running check's state, so a test's lease take never beats into the outer check's lease-wait file (RISA-3678)", () => {
    const check = {
      RISA_CHECK_STATE: "/tmp/risa-check-state.x",
      RISA_CHECK_COUNTS: "/tmp/risa-check-counts.x",
      RISA_LEASE_HELD: "check 1 4242",
      RISA_LEASE_QUEUED: "1",
    };
    const env = hermeticEnv({ ...SESSION, ...check });
    for (const name of Object.keys(check)) expect(env).not.toHaveProperty(name);
  });

  it("drops an inherited CLAUDE_CONFIG_DIR (RISA-1076)", () => {
    const env = hermeticEnv({ ...SESSION, CLAUDE_CONFIG_DIR: "/home/sam/.claude-second" });
    expect(env).not.toHaveProperty("CLAUDE_CONFIG_DIR");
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
        `import { defaultDir } from ${JSON.stringify(SESSIONS_MJS)}; console.log(defaultDir())`,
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
      RISA_CHECK_STATE: "/tmp/risa-check-state.x",
      RISA_CHECK_COUNTS: "/tmp/risa-check-counts.x",
      RISA_LEASE_HELD: "check 1 4242",
      RISA_LEASE_QUEUED: "1",
      GIT_DIR: "/work/other-repo/.git",
      RISA_JOB_ID: "j-1",
      PATH: "/usr/bin:/bin",
    };
    dropCallerRepoVars(caller);
    expect(caller).toEqual({ PATH: "/usr/bin:/bin" });
  });
});

describe("childEnv", () => {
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

  it("carries the tests' inbox store unless the child has a HOME of its own (RISA-2184)", () => {
    const store = process.env.RISA_INBOX_STORE;
    expect(store).toBeTruthy();
    expect(storeRoot(childEnv({ PATH: "" }))).toBe(store);
    expect(storeRoot(childEnv({ PATH: "", HOME: process.env.HOME }))).toBe(store);
    expect(storeRoot(childEnv({ PATH: "", HOME: "/home/sam" }))).toBe("/home/sam/.risa/inbox-store");
    expect(storeRoot(childEnv({ PATH: "", RISA_INBOX_STORE: "/s" }))).toBe("/s");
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

/**
 * Test files whose child envs, built as a variable, still skip childEnv: each names a temp HOME
 * of its own, so none reaches the account's (RISA-3799). Only shrinks: fix a file, drop its line.
 */
const OWN_HOME_PENDING = [
  "loops/asks/messages-wait-hub.test.mjs",
  "loops/asks/messages-wait-own.test.mjs",
  "loops/commands/here.test.mjs",
  "loops/config/account-headroom.test.mjs",
  "loops/dispatch/pause-command.test.mjs",
  "loops/fleet/fleet-budget.test.mjs",
  "loops/fleet/fleet-claims-live.test.mjs",
  "loops/fleet/fleet-drop.test.mjs",
  "loops/fleet/fleet-hard.test.mjs",
  "loops/fleet/fleet-prompt.test.mjs",
  "loops/fleet/fleet-records.test.mjs",
  "loops/fleet/fleet.test.mjs",
  "loops/fleet/home.test.mjs",
  "loops/headless-hooks.test.mjs",
  "loops/inbox-prompt.test.mjs",
  "loops/landing/install-hooks.test.mjs",
  "loops/landing/install-steps.test.mjs",
  "loops/landing/land-fence.test.mjs",
  "loops/landing/workspace-run.test.mjs",
  "loops/lane-account.test.mjs",
  "loops/prompt-store.test.mjs",
  "loops/sessions/context.test.mjs",
  "loops/store/db-clear.test.mjs",
  "loops/store/db-reader.test.mjs",
  "loops/store/hub-answers.test.mjs",
  "loops/store/hub-digests.test.mjs",
  "release/ship-queue-hold.test.mjs",
  "release/ship-queue.test.mjs",
];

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
    const hits = files.flatMap((f) =>
      scratchEnvLines(readFileSync(join(root, f), "utf8")).map((line) => ({ f, line })),
    );
    const offenders = hits
      .filter(({ f }) => !OWN_HOME_PENDING.includes(f))
      .map(({ f, line }) => `${f}:${line}`);
    expect(offenders, "build these child envs with childEnv (test-env.mjs)").toEqual([]);
    const fixed = OWN_HOME_PENDING.filter((f) => !hits.some((hit) => hit.f === f));
    expect(fixed, "fixed: drop from OWN_HOME_PENDING").toEqual([]);
  });
});
