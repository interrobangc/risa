// The project config (risa.json): the loader and its errors, `config get`, and
// lib.sh's config_get, which starts Node once however many values a script reads.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  CONFIG_DIR,
  CONFIG_FILE,
  CONFIG_NAME,
  ConfigError,
  backlogIds,
  branchKinds,
  SHAPE,
  configIn,
  configPath,
  TEST_TOOL_ROOT_KEY,
  configProblems,
  CI_LIST_KEYS,
  DRIFT_SKIP_KEYS,
  flatten,
  getOutput,
  getValue,
  inboxStore,
  lineLimit,
  loadConfig,
  neverHot,
  toolCommands,
} from "./config.ts";
import { hotCollision } from "../scheduling/pick-holds.ts";
import { projectProblems } from "../project-check.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = join(HERE, "..");

/** RUN's value with the tests' guard off (configPath's RISA-4206 refusal), then on again. */
function withoutGuard(run) {
  const g = /** @type {Record<symbol, unknown>} */ (globalThis);
  const was = g[TEST_TOOL_ROOT_KEY];
  g[TEST_TOOL_ROOT_KEY] = "";
  try {
    return run();
  } finally {
    g[TEST_TOOL_ROOT_KEY] = was;
  }
}
/** The fixture project: today's names, every path it names its own. */
const FIXTURE_PROJECT = join(HERE, "fixture-project", CONFIG_NAME);
/** The config these tests read: the fixture project's, never this checkout's. */
const FILE = FIXTURE_PROJECT;
// Pinned here, whatever the shell running the tests has set: test-setup.mjs keeps
// a RISA_CONFIG or RISA_MACHINE_CONFIG the shell already has (a session's), and
// the calls below that read the default config, and lib.sh's find_repo (which
// starts Node for a machine config), would read that one.
process.env.RISA_CONFIG = FILE;
process.env.RISA_MACHINE_CONFIG = "";
const tmp = tempDir("config-test-");
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** The fixture's config with one change made to a copy. */
const changed = (change) => {
  const raw = JSON.parse(readFileSync(FILE, "utf8"));
  change(raw);
  return raw;
};
const env = (extra = {}) => ({ ...process.env, RISA_CONFIG: FILE, ...extra });
const cli = (args, extra) =>
  spawnSync(process.execPath, [join(HERE, "config/config.ts"), ...args], {
    encoding: "utf8",
    env: env(extra),
  });
const bash = (script, extra) =>
  spawnSync("bash", ["-c", `source "${join(HERE, "shared/lib.sh")}" && ${script}`], {
    cwd: ROOT,
    encoding: "utf8",
    // With no SHLVL, bash -c on a socket stdin takes itself for a remote shell and
    // sources ~/.bashrc, which can rewrite PATH past a test's node shim (RISA-1415).
    env: env({ SHLVL: "1", ...extra }),
  });

describe("the loader", () => {
  it("accepts the fixture project's config, and every path in it exists", () => {
    // The configured project's own paths are the project-data check's.
    const { config, root, path } = loadConfig({ path: FIXTURE_PROJECT });
    expect(path).toBe(FIXTURE_PROJECT);
    expect(config.name).toMatch(/^[a-z]/);
    expect(config.branches.trunk).toBe("dev");
    const paths = [...Object.values(config.paths).flat(), ...(config.boundary?.appPaths ?? [])];
    for (const p of paths) expect(existsSync(join(root, p)), p).toBe(true);
  });

  it("loads a config naming the retired prompt golden, dropping it with one stderr line (RISA-2879)", () => {
    const file = join(tmp, "golden.json");
    writeFileSync(file, JSON.stringify(changed((c) => (c.paths.promptGolden = "tools/prompt-golden.txt"))));
    const r = cli(["check"], { RISA_CONFIG: file });
    expect(r.status).toBe(0);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain("paths.promptGolden");
    expect(cli(["get", "paths.promptGolden"], { RISA_CONFIG: file }).status).toBe(1);
  });

  it("tells an ignored key only for the command's own config, never another fleet project's (RISA-3088)", () => {
    const fleet = join(tmp, "fleet-3088");
    const own = join(fleet, "sample-app", CONFIG_NAME);
    const other = join(fleet, "sample-peer", CONFIG_NAME);
    mkdirSync(dirname(own), { recursive: true });
    mkdirSync(dirname(other), { recursive: true });
    writeFileSync(own, JSON.stringify(changed(() => {})));
    writeFileSync(other, JSON.stringify(changed((c) => (c.paths.promptGolden = "tools/prompt-golden.txt"))));
    const load = (config, path) =>
      spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `const { loadConfig } = await import(${JSON.stringify(join(HERE, "config/config.ts"))});
           loadConfig(${path ? `{ path: ${JSON.stringify(path)} }` : ""});`,
        ],
        { encoding: "utf8", env: env({ RISA_CONFIG: config }) },
      );
    const peer = load(own, other);
    expect(peer.status).toBe(0);
    expect(peer.stderr).toBe("");
    const self = load(other);
    expect(self.status).toBe(0);
    expect(self.stderr).toContain(`${other}: paths.promptGolden is ignored`);
    expect(load(other, other).stderr).toContain("paths.promptGolden");
  });

  it("tells the own repo's ignored key by explicit path from another worktree, and traces a failed own-config check (RISA-3102)", () => {
    const fleet = join(tmp, "fleet-3102");
    const main = join(fleet, "sample-app");
    const peer = join(fleet, "sample-peer");
    const worktree = join(fleet, "sample-app-wt");
    const golden = JSON.stringify(changed((c) => (c.paths.promptGolden = "tools/prompt-golden.txt")));
    for (const dir of [main, peer]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, CONFIG_NAME), golden);
      const git = (...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
      git("init", "-q");
      git("add", CONFIG_NAME);
      git("-c", "user.name=Sample", "-c", "user.email=sample@example.test", "commit", "-qm", "sample");
    }
    execFileSync("git", ["-C", main, "worktree", "add", "-q", "-b", "wt", worktree], { stdio: "ignore" });
    const load = (path, times = 1) =>
      spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `const { loadConfig } = await import(${JSON.stringify(join(HERE, "config/config.ts"))});
           for (let i = 0; i < ${times}; i++) loadConfig({ path: ${JSON.stringify(path)} });`,
        ],
        { cwd: worktree, encoding: "utf8", env: env({ RISA_CONFIG: join(worktree, CONFIG_NAME) }) },
      );
    const ownMain = join(main, CONFIG_NAME);
    const self = load(ownMain);
    expect(self.status).toBe(0);
    expect(self.stderr).toContain(`${ownMain}: paths.promptGolden is ignored`);
    expect(load(join(peer, CONFIG_NAME)).stderr).toBe("");
    // An unreadable `.git` file is no expected not-a-repo case: one line per process, however
    // many loads (RISA-3118), still quiet on the key.
    rmSync(join(peer, ".git"), { recursive: true, force: true });
    writeFileSync(join(peer, ".git"), "not a gitdir line\n");
    const broken = load(join(peer, CONFIG_NAME), 2);
    expect(broken.status).toBe(0);
    expect(broken.stderr.trim().split("\n")).toHaveLength(1);
    expect(broken.stderr).not.toContain("paths.promptGolden is ignored");
  });

  it("reads another project's config past the keys this release doesn't know, and refuses the command's own (RISA-6254)", () => {
    const fleet = join(tmp, "fleet-6254");
    const file = (/** @type {string} */ name, /** @type {(c: any) => void} */ change) => {
      const path = join(fleet, name, CONFIG_NAME);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(changed(change)));
      return path;
    };
    const own = file("sample-app", () => {});
    // One more key in a group, a group of nothing else, and one whose only key is new: `inbox` alone needs its repo.
    const newer = file("sample-peer", (c) => {
      c.paths.lamp = "a";
      c.extras = { a: 1 };
      c.inbox = { shade: "b" };
    });
    const wrong = file("sample-wrong", (c) => ((c.extras = 1), (c.branches.trunk = 7)));
    const load = (/** @type {string} */ path, config = own) =>
      loadConfig({ path, peer: true, env: { RISA_CONFIG: config } }).config;
    expect(load(newer)).toEqual(load(own));
    expect(() => load(newer, newer)).toThrow(/extras: unknown key/);
    expect(() => loadConfig({ path: newer, env: { RISA_CONFIG: own } })).toThrow(/extras: unknown key/);
    expect(() => load(wrong)).toThrow(/branches\.trunk: must be/);
  });

  it("keeps the file where RISA_CONFIG says, else at the root of this checkout", () => {
    expect(withoutGuard(() => configPath({}))).toBe(join(ROOT, CONFIG_NAME));
    expect(configPath({ RISA_CONFIG: "/x/sample.json" })).toBe("/x/sample.json");
  });

  it("refuses a test the checkout's own config through an env with no RISA_CONFIG (RISA-4206)", () => {
    expect(() => configPath({})).toThrow(/a test reached the checkout's own config.*RISA-4206/);
    expect(() => loadConfig({ env: {} })).toThrow(ConfigError);
    // Another tool root (a temp copy of loops/) and a named config stand.
    expect(configPath({}, ROOT, join(ROOT, "no-such-tool"))).toBe(join(ROOT, "no-such-tool", CONFIG_NAME));
    expect(configPath({ RISA_CONFIG: "/x/sample.json" })).toBe("/x/sample.json");
  });

  it("refuses a child of the checkout's tool with the tests' marker and no RISA_CONFIG the checkout's config (RISA-4212)", () => {
    const code = `import { configPath } from ${JSON.stringify(join(HERE, "config/config.ts"))}; console.log(configPath());`;
    const run = (/** @type {Record<string, string>} */ named) =>
      runGroup(process.execPath, ["--input-type=module", "-e", code], {
        cwd: ROOT,
        encoding: "utf8",
        env: childEnv({ PATH: process.env.PATH, ...named }),
      });
    const marked = run({});
    expect(marked.status).not.toBe(0);
    expect(marked.stderr).toMatch(/a test reached the checkout's own config/);
    expect(run({ RISA_TEST_TOOL_ROOT: "" }).stdout.trim()).toBe(join(ROOT, CONFIG_NAME));
  });

  it("else, for an installed package, at the root of the current directory's checkout when it has one", () => {
    const tmp = realpathSync(tempDir("config-path-"));
    try {
      const project = join(tmp, "project");
      const pkg = join(project, "node_modules/risa");
      mkdirSync(join(project, ".git"), { recursive: true });
      mkdirSync(pkg, { recursive: true });
      writeFileSync(join(project, CONFIG_NAME), "{}\n");
      expect(configPath({}, pkg, pkg)).toBe(join(project, CONFIG_NAME));
      expect(configPath({}, join(project, "sub"), pkg)).toBe(join(project, CONFIG_NAME));
      expect(configPath({ RISA_CONFIG: "/x/sample.json" }, project, pkg)).toBe("/x/sample.json");
      // A worktree's .git is a file.
      const worktree = join(tmp, "worktree");
      mkdirSync(worktree);
      writeFileSync(join(worktree, ".git"), "gitdir: elsewhere\n");
      writeFileSync(join(worktree, CONFIG_NAME), "{}\n");
      expect(configPath({}, worktree, pkg)).toBe(join(worktree, CONFIG_NAME));
      // A checkout with no config, or no checkout: the package's own.
      const bare = join(tmp, "bare");
      mkdirSync(join(bare, ".git"), { recursive: true });
      expect(configPath({}, bare, pkg)).toBe(join(pkg, CONFIG_NAME));
      expect(configPath({}, tmp, pkg)).toBe(join(pkg, CONFIG_NAME));
      // Not a package (a checkout): its own, wherever it runs from.
      expect(configPath({}, project, join(tmp, "tool"))).toBe(join(tmp, "tool", CONFIG_NAME));
      expect(withoutGuard(() => configPath({}, project))).toBe(join(ROOT, CONFIG_NAME));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("else, for a release in $HOME/.risa/releases, at the root of the current directory's checkout when it has one", () => {
    const tmp = realpathSync(tempDir("config-release-"));
    try {
      const home = join(tmp, "home");
      const release = join(home, ".risa/releases/v9.9.9");
      mkdirSync(join(release, ".git"), { recursive: true });
      writeFileSync(join(release, CONFIG_NAME), "{}\n");
      const repo = join(tmp, "repo");
      mkdirSync(join(repo, ".git"), { recursive: true });
      mkdirSync(join(repo, "sub"));
      writeFileSync(join(repo, CONFIG_NAME), "{}\n");
      const at = { HOME: home };
      // In the repo's main checkout and a subfolder: the repo's.
      expect(configPath(at, repo, release)).toBe(join(repo, CONFIG_NAME));
      expect(configPath(at, join(repo, "sub"), release)).toBe(join(repo, CONFIG_NAME));
      // Outside any checkout: the release's own.
      const outside = join(tmp, "outside");
      mkdirSync(outside);
      expect(configPath(at, outside, release)).toBe(join(release, CONFIG_NAME));
      // RISA_CONFIG wins.
      expect(configPath({ ...at, RISA_CONFIG: "/x/sample.json" }, repo, release)).toBe("/x/sample.json");
      // Through a symlink to the release folder, and to the releases folder in HOME.
      const link = join(tmp, "link");
      symlinkSync(release, link);
      expect(configPath(at, repo, link)).toBe(join(repo, CONFIG_NAME));
      const otherHome = join(tmp, "other-home");
      mkdirSync(join(otherHome, ".risa"), { recursive: true });
      symlinkSync(join(home, ".risa/releases"), join(otherHome, ".risa/releases"));
      expect(configPath({ HOME: otherHome }, repo, release)).toBe(join(repo, CONFIG_NAME));
      // A tool folder elsewhere: unchanged, its own. A release is one whatever HOME says (RISA-5343).
      const elsewhere = join(tmp, "elsewhere/v9.9.9");
      mkdirSync(elsewhere, { recursive: true });
      expect(configPath(at, repo, elsewhere)).toBe(join(elsewhere, CONFIG_NAME));
      expect(configPath({ HOME: join(tmp, "nobody") }, repo, release)).toBe(join(repo, CONFIG_NAME));
      expect(configPath({}, repo, release)).toBe(join(repo, CONFIG_NAME));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("gives the shape one line per key, each with a known type", () => {
    const keys = SHAPE.map(([key]) => key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const [key, type] of SHAPE)
      expect(type, key).toMatch(
        /^(slug|text|command|plainCommand|path|branch|prefix|heading|item|idPrefix|flag|check|count|minutes|version)(\[\])?\??$/,
      );
  });

  it.each([
    ["name", (c) => delete c.name, "name: missing"],
    ["name", (c) => (c.name = "Care Took"), "name: must be a lowercase name"],
    ["risaVersion", (c) => (c.risaVersion = "soon"), "risaVersion: must be a version"],
    ["tool.prd", (c) => delete c.tool.prd, "tool.prd: missing"],
    ["tool.prd", (c) => (c.tool.prd = ""), "tool.prd: must be a command"],
    ["tool.backlog", (c) => (c.tool.backlog = "a\nb"), "tool.backlog: must be a command"],
    ["tool.self", (c) => (c.tool.self = "yes"), "tool.self: must be true or false"],
    ["paths.backlog", (c) => delete c.paths.backlog, "paths.backlog: missing"],
    ["paths.inbox", (c) => (c.paths.inbox = "/abs/inbox.md"), "paths.inbox: must be a path"],
    ["paths.archive", (c) => (c.paths.archive = "../archive.md"), "paths.archive: must be a path"],
    ["paths.plans", (c) => (c.paths.plans = "plans/"), "paths.plans: must be a path"],
    ["paths.docs", (c) => (c.paths.docs = 7), "paths.docs: must be a path"],
    ["paths.agentsDoc", (c) => (c.paths.agentsDoc = null), "paths.agentsDoc: must be a path"],
    ["paths.tierData", (c) => (c.paths.tierData = "a b"), "paths.tierData: must be a path"],
    ["an unknown key", (c) => (c.paths.backlgo = "x"), "paths.backlgo: unknown key"],
    ["an unknown group", (c) => (c.extras = { a: 1 }), "extras: unknown key"],
    [
      "roles",
      (c) => (c.roles = { loop: { additions: "a.md", replacement: "b.md" } }),
      "roles.loop: give additions or a replacement, not both",
    ],
    [
      "roles.*.additions",
      (c) => (c.roles = { loop: { additions: "" } }),
      "roles.loop.additions: must be a path",
    ],
    ["roles.*", (c) => (c.roles = { loop: { extra: "a.md" } }), "roles.loop.extra: unknown key"],
    [
      "roles.*.context.urgent",
      (c) => (c.roles = { orchestrator: { context: { soft: 150_000, urgent: 140_000 } } }),
      "roles.orchestrator.context.urgent: must not be below roles.orchestrator.context.soft",
    ],
    [
      "roles.*.context.hard",
      (c) => (c.roles = { planner: { context: { soft: 150_000, urgent: 200_000, hard: 180_000 } } }),
      "roles.planner.context.hard: must not be below roles.planner.context.urgent",
    ],
    [
      "roles.*.context.soft",
      (c) => (c.roles = { backlog: { context: { soft: 1.5 } } }),
      "roles.backlog.context.soft: must be a whole number above 0",
    ],
    ["branches.trunk", (c) => (c.branches.trunk = "de v"), "branches.trunk: must be a branch name"],
    ["branches.protected", (c) => (c.branches.protected = "main"), "branches.protected: must be a list"],
    ["branches.protected", (c) => (c.branches.protected = []), "branches.protected: must be a list"],
    [
      "branches.protected",
      (c) => (c.branches.protected = ["main", ""]),
      "branches.protected.1: must be a branch name",
    ],
    [
      "branches.protected",
      (c) => (c.branches.protected = ["main", "main"]),
      "branches.protected: lists a value twice",
    ],
    [
      "branches.protected",
      (c) => (c.branches.protected = ["dev"]),
      "branches.protected: must not list the trunk",
    ],
    [
      "branches.prefixes.prd",
      (c) => (c.branches.prefixes.prd = "prd"),
      "branches.prefixes.prd: must be a branch prefix",
    ],
    [
      "branches.prefixes",
      (c) => (c.branches.prefixes.plan = "prd/"),
      "branches.prefixes: two kinds share a prefix",
    ],
    [
      "branches.prefixes.hotfix",
      (c) => delete c.branches.prefixes.hotfix,
      "branches.prefixes.hotfix: missing",
    ],
    [
      "backlog.prdsHeading",
      (c) => (c.backlog.prdsHeading = "PRDs"),
      "backlog.prdsHeading: must be a Markdown heading",
    ],
    [
      "backlog.zoneOverflowItem",
      (c) => (c.backlog.zoneOverflowItem = "750"),
      "backlog.zoneOverflowItem: must be a backlog id",
    ],
    ["backlog.idPrefix", (c) => (c.backlog.idPrefix = "b-"), "backlog.idPrefix: must be an id prefix"],
    ["backlog.idPrefix", (c) => delete c.backlog.idPrefix, "backlog.idPrefix: missing"],
    ["paths.tooling", (c) => (c.paths.tooling = "tools"), "paths.tooling: must be a list"],
    ["commands.check", (c) => delete c.commands.check, "commands.check: missing"],
    ["commands.install", (c) => (c.commands.install = ["pnpm"]), "commands.install: must be a command"],
    ["commands.quickCheck", (c) => (c.commands.quickCheck = " x "), "commands.quickCheck: must be a command"],
    ...[
      "cd apps && node try.mjs",
      "node try.mjs > out.txt",
      "node try.mjs $DEVICE",
      'node try.mjs "$DEVICE"',
      "node 'try.mjs",
    ].map((/** @type {string} */ line) => [
      `commands.heavy (${line})`,
      (/** @type {any} */ c) =>
        (c.commands.heavy = ["node try.mjs --device 'iPhone SE (3rd generation)'", line]),
      "commands.heavy.1: must be one plain command",
    ]),
    [
      "testProjects.tooling",
      (c) => (c.testProjects = { tooling: "a" }),
      "testProjects.tooling: must be a list",
    ],
    [
      "checks.lineLimit",
      (c) => (c.checks = { lineLimit: 0 }),
      "checks.lineLimit: must be a whole number above 0",
    ],
    [
      "checks.lineLimit",
      (c) => (c.checks = { lineLimit: "600" }),
      "checks.lineLimit: must be a whole number above 0",
    ],
    ["hooks.check", (c) => (c.hooks = { check: 1 }), "hooks.check: must be a command"],
    ["hooks.landPrepare", (c) => (c.hooks = { landPrepare: 1 }), "hooks.landPrepare: must be a command"],
    ["codeRabbit.topic", (c) => (c.codeRabbit = { topic: true }), "codeRabbit.topic: must be"],
    ["landing.skipRetest", (c) => (c.landing = { skipRetest: "yes" }), "landing.skipRetest: must be"],
    ["landing.shortReviews", (c) => (c.landing = { shortReviews: 1 }), "landing.shortReviews: must be"],
    ["builder.default", (c) => (c.builder = { default: "no" }), "builder.default: must be"],
    ["builder", (c) => (c.builder = { fixes: true }), "builder.fixes: unknown key"],
    ["hooks.landCheck", (c) => (c.hooks = { landCheck: ["x"] }), "hooks.landCheck: must be a command"],
    ["hooks.landed", (c) => (c.hooks = { landed: true }), "hooks.landed: must be a command"],
    ["hooks", (c) => (c.hooks = { stakUp: "x" }), "hooks.stakUp: unknown key"],
    [
      "boundary.appPaths",
      (c) => (c.boundary = { ...c.boundary, appPaths: ["web/"] }),
      "boundary.appPaths.0: must be a path",
    ],
  ])("rejects a wrong %s", (_key, change, problem) => {
    const problems = configProblems(changed(change));
    expect(problems.join("\n")).toContain(problem);
    expect(problems).toHaveLength(1);
  });

  it("reports every problem at once, each naming its field", () => {
    const problems = configProblems(changed((c) => ((c.name = 1), delete c.commands.check, (c.nope = true))));
    expect(problems).toEqual([
      "name: must be a lowercase name (letters, digits and hyphens)",
      "nope: unknown key",
      "commands.check: missing",
    ]);
    expect(configProblems([])).toEqual(["the file must hold one JSON object"]);
    const flat = configProblems(changed((c) => (c.tool = "pnpm")));
    expect(flat).toEqual(["tool: must be a group of keys", "tool.prd: missing", "tool.backlog: missing"]);
  });

  it("refuses a loop of backlog redirects once, naming its topics alone; a chain is fine (RISA-4535)", () => {
    const problems = (redirects) => configProblems(changed((c) => (c.backlog.redirects = redirects)));
    const loop = problems({ "topic-in": "topic-a", "topic-a": "topic-b", "topic-b": "topic-a" });
    expect(loop).toHaveLength(1);
    expect(new Set(loop[0].match(/topic-\w+/g))).toEqual(new Set(["topic-a", "topic-b"]));
    expect(problems({ "topic-a": "topic-a" })).toHaveLength(1);
    expect(problems({ "topic-b": "topic-c", "topic-a": "topic-b", "topic-d": "topic-b" })).toEqual([]);
  });

  it("accepts each optional key, set", () => {
    const full = changed((c) => {
      c.risaVersion = "1.2.3";
      Object.assign(c.paths, {
        tierData: "scripts/project/tiers.json",
        checkPlanRules: "scripts/project/rules.json",
      });
      c.roles = {
        loop: { additions: "docs/agents/loop.md" },
        planner: { replacement: "docs/agents/planner.md", context: { soft: 150_000, urgent: 190_000 } },
        orchestrator: { context: { soft: 100_000, urgent: 150_000, hard: 200_000 } },
      };
      Object.assign(c.commands, { quickCheck: "pnpm check:quick", projectTests: "pnpm test:project" });
      c.testProjects = { tooling: ["tooling:unit", "scripts:unit"], browserHarness: "tooling:browser" };
      c.hooks = Object.fromEntries(
        SHAPE.filter(([k]) => k.startsWith("hooks.")).map(([k]) => [k.slice(6), "bash x.sh"]),
      );
    });
    expect(configProblems(full)).toEqual([]);
    expect(getValue(full, "roles.loop.additions")).toEqual({ known: true, value: "docs/agents/loop.md" });
    expect(getValue(full, "roles.loop.replacement")).toEqual({ known: true });
    expect(getValue(full, "testProjects.tooling").value).toEqual(["tooling:unit", "scripts:unit"]);
    expect(getValue(full, "roles")).toEqual({ known: false });
  });

  it("throws one ConfigError for a missing file, bad JSON or a wrong field, naming the file", () => {
    const missing = join(tmp, "none.json");
    expect(() => loadConfig({ path: missing })).toThrow(
      `${missing}: no project config (${CONFIG_NAME}) there`,
    );
    const bad = join(tmp, "bad.json");
    writeFileSync(bad, "{ nope");
    expect(() => loadConfig({ path: bad })).toThrow(/bad\.json: not JSON/);
    writeFileSync(bad, JSON.stringify(changed((c) => (c.branches.trunk = ""))));
    let error;
    try {
      loadConfig({ env: { RISA_CONFIG: bad } });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect(error.problems).toEqual([`${bad}: branches.trunk: must be a branch name`]);
  });
});

describe("lineLimit", () => {
  it("reads checks.lineLimit, else 600", () => {
    const set = changed((c) => (c.checks = { lineLimit: 450 }));
    expect(configProblems(set)).toEqual([]);
    expect(lineLimit(set)).toBe(450);
    expect(lineLimit(changed(() => {}))).toBe(600);
  });
});

describe("never-hot paths (RISA-3325)", () => {
  it("two rows sharing only an add-only list don't collide; a project's hot.never is honoured; a real module still does", () => {
    expect(
      hotCollision(["tsconfig.json", "loops/a.mjs"], ["ci/test-times.json", "tsconfig.json"]),
    ).toBeNull();
    expect(hotCollision(["loops/a.mjs", "tsconfig.json"], ["loops/a.mjs"])).toBe("loops/a.mjs");
    const file = join(tmp, "never-hot.json");
    writeFileSync(
      file,
      JSON.stringify(changed((c) => (c.hot = { never: ["db/migrations", "pnpm-lock.yaml"] }))),
    );
    const never = neverHot(loadConfig({ path: file }).config);
    const a = ["db/migrations/0042_x.sql", "pnpm-lock.yaml"];
    expect(hotCollision(a, ["db/migrations/", "pnpm-lock.yaml"], never)).toBeNull();
    expect(hotCollision(a, ["db/migrations/"])).toBe("db/migrations/0042_x.sql");
    expect(hotCollision([...a, "src/app.ts"], ["src/app.ts"], never)).toBe("src/app.ts");
  });
});

describe("the folder form (.risa/config.json)", () => {
  const fixture = readFileSync(FILE, "utf8");
  /** A temp repo (a .git folder) with the folder form, risa.json, both or neither. */
  const repoWith = (name, { folder = false, file = false } = {}) => {
    const dir = realpathSync(mkdtempSync(join(tmp, `${name}-`)));
    mkdirSync(join(dir, ".git"));
    if (folder) {
      mkdirSync(join(dir, CONFIG_DIR));
      writeFileSync(join(dir, CONFIG_DIR, CONFIG_FILE), fixture);
    }
    if (file) writeFileSync(join(dir, CONFIG_NAME), fixture);
    return dir;
  };
  const where = (args, cwd) =>
    spawnSync(process.execPath, [join(HERE, "config/config.ts"), "where", ...args], {
      cwd,
      encoding: "utf8",
      env: env(),
    });

  it("names the folder and its file beside risa.json", () => {
    expect([CONFIG_DIR, CONFIG_FILE, CONFIG_NAME]).toEqual([".risa", "config.json", "risa.json"]);
  });

  it("finds the folder's file, else risa.json, else none; both is an error naming both", () => {
    const folder = repoWith("folder", { folder: true });
    expect(configIn(folder)).toBe(join(folder, ".risa/config.json"));
    const file = repoWith("file", { file: true });
    expect(configIn(file)).toBe(join(file, "risa.json"));
    expect(configIn(repoWith("neither"))).toBeNull();
    // A .risa folder with no config.json in it is not the folder form.
    const empty = repoWith("empty", { file: true });
    mkdirSync(join(empty, CONFIG_DIR));
    expect(configIn(empty)).toBe(join(empty, "risa.json"));
    const both = repoWith("both", { folder: true, file: true });
    let error;
    try {
      configIn(both);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect(error.message).toContain(join(both, ".risa/config.json"));
    expect(error.message).toContain(join(both, "risa.json"));
  });

  it("takes RISA_CONFIG as a file or a .risa folder, else the tool root's folder form", () => {
    const folder = repoWith("env", { folder: true });
    expect(configPath({ RISA_CONFIG: join(folder, "risa.json") })).toBe(join(folder, "risa.json"));
    expect(configPath({ RISA_CONFIG: join(folder, CONFIG_DIR) })).toBe(join(folder, ".risa/config.json"));
    expect(configPath({ RISA_CONFIG: join(folder, CONFIG_DIR, CONFIG_FILE) })).toBe(
      join(folder, ".risa/config.json"),
    );
    // Unset: the tool's own checkout in the folder form, and an installed package's project.
    expect(configPath({}, tmp, folder)).toBe(join(folder, ".risa/config.json"));
    const pkg = join(folder, "node_modules/risa");
    mkdirSync(pkg, { recursive: true });
    expect(configPath({}, join(folder, "sub"), pkg)).toBe(join(folder, ".risa/config.json"));
    // Neither form in the tool's root: its risa.json, as before.
    const neither = repoWith("bare");
    expect(configPath({}, tmp, neither)).toBe(join(neither, "risa.json"));
  });

  it("gives the repo's root as root in both forms", () => {
    const folder = repoWith("root-folder", { folder: true });
    expect(loadConfig({ env: { RISA_CONFIG: join(folder, CONFIG_DIR) } })).toMatchObject({
      path: join(folder, ".risa/config.json"),
      root: folder,
    });
    expect(loadConfig({ path: join(folder, ".risa/config.json") }).root).toBe(folder);
    const file = repoWith("root-file", { file: true });
    expect(loadConfig({ path: join(file, "risa.json") }).root).toBe(file);
  });

  it("names both forms when there is no config", () => {
    const missing = join(tmp, "nowhere", CONFIG_NAME);
    expect(() => loadConfig({ path: missing })).toThrow(/\.risa\/config\.json or risa\.json/);
  });

  it("prints a checkout's config with `where`, and exits 1 with none, 2 with both", () => {
    const folder = repoWith("where-folder", { folder: true });
    const file = repoWith("where-file", { file: true });
    expect(where([folder])).toMatchObject({ status: 0, stdout: `${join(folder, ".risa/config.json")}\n` });
    expect(where([file])).toMatchObject({ status: 0, stdout: `${join(file, "risa.json")}\n` });
    expect(where([], folder)).toMatchObject({ status: 0, stdout: `${join(folder, ".risa/config.json")}\n` });
    expect(where([repoWith("where-none")])).toMatchObject({ status: 1, stdout: "" });
    const both = where([repoWith("where-both", { folder: true, file: true })]);
    expect(both.status).toBe(2);
    expect(both.stderr).toMatch(/two project configs/);
    expect(where(["a", "b"]).status).toBe(2);
  });

  it("dumps the folder form's repo root as _root", () => {
    const folder = repoWith("dump", { folder: true });
    const r = cli(["dump"], { RISA_CONFIG: join(folder, CONFIG_DIR) });
    const [path, root] = r.stdout.split("\n");
    expect([path, root]).toEqual([`_path=${join(folder, ".risa/config.json")}`, `_root=${folder}`]);
  });
});

describe("the inbox group", () => {
  const REPO = "git@github.com:someone/ideas.git";

  it("accepts it with both keys, and with the repo only (the file defaults to <name>.md)", () => {
    const both = changed((c) => (c.inbox = { repo: REPO, file: "notes.md" }));
    expect(configProblems(both)).toEqual([]);
    expect(inboxStore(both)).toEqual({ repo: REPO, file: "notes.md" });
    expect(getValue(both, "inbox.file")).toEqual({ known: true, value: "notes.md" });
    const repoOnly = changed((c) => (c.inbox = { repo: REPO }));
    expect(configProblems(repoOnly)).toEqual([]);
    expect(inboxStore(repoOnly)).toEqual({ repo: REPO, file: `${repoOnly.name}.md` });
  });

  it("is no store when the config has no inbox group", () => {
    expect(inboxStore(changed(() => {}))).toBeNull();
  });

  it.each([
    [
      "an unknown key under it",
      (c) => (c.inbox = { repo: REPO, branch: "main" }),
      "inbox.branch: unknown key",
    ],
    ["a file with no repo", (c) => (c.inbox = { file: "notes.md" }), "inbox.repo: missing"],
    ["an empty group", (c) => (c.inbox = {}), "inbox.repo: missing"],
    ["a value, not a group", (c) => (c.inbox = REPO), "inbox: must be a group of keys"],
    ["a repo on two lines", (c) => (c.inbox = { repo: "a\nb" }), "inbox.repo: must be one line of text"],
    [
      "a file in a folder",
      (c) => (c.inbox = { repo: REPO, file: "x/notes.md" }),
      "inbox.file: must be a file name ending in .md",
    ],
    [
      "a file that isn't Markdown",
      (c) => (c.inbox = { repo: REPO, file: "notes.txt" }),
      "inbox.file: must be a file name ending in .md",
    ],
  ])("refuses %s", (_what, change, problem) => {
    const problems = configProblems(changed(change));
    expect(problems.join("\n")).toContain(problem);
    expect(problems).toHaveLength(1);
  });

  /** The project-data check on a copy of the fixture project with its config changed and no trunk inbox file. */
  const checked = (/** @type {(c: any) => void} */ change) => {
    const dir = realpathSync(mkdtempSync(join(tmp, "inbox-check-")));
    cpSync(dirname(FIXTURE_PROJECT), dir, { recursive: true });
    rmSync(join(dir, "plans/inbox.md"), { force: true });
    writeFileSync(join(dir, CONFIG_NAME), JSON.stringify(changed(change)));
    try {
      return projectProblems(loadConfig({ path: join(dir, CONFIG_NAME) }));
    } catch (e) {
      return e instanceof ConfigError
        ? e.problems.map((p) => p.replace(`${dir}/${CONFIG_NAME}: `, ""))
        : [String(e)];
    }
  };

  it("needs neither paths.inbox nor its file with inbox.repo set", () => {
    expect(checked((c) => ((c.inbox = { repo: REPO }), delete c.paths.inbox))).toEqual([]);
    expect(checked((c) => (c.inbox = { repo: REPO }))).toEqual([]);
  });

  it("names the missing inbox with neither", () => {
    expect(checked((c) => delete c.paths.inbox)).toEqual(["paths.inbox: missing"]);
    expect(checked(() => {})).toEqual(["plans/inbox.md: missing (paths.inbox)"]);
  });

  it("gives readers a trunk inbox path when a store holds the inbox and paths.inbox is left out", () => {
    const path = join(tmp, "store-only.json");
    writeFileSync(path, JSON.stringify(changed((c) => ((c.inbox = { repo: REPO }), delete c.paths.inbox))));
    expect(loadConfig({ path }).config.paths.inbox).toBe("plans/inbox.md");
    expect(loadConfig({ path: FILE }).config).toEqual(JSON.parse(readFileSync(FILE, "utf8")));
  });
});

describe("backlogIds", () => {
  it("builds the ids from the config's prefix: the fixture's, and another's", () => {
    const here = backlogIds();
    expect(here.prefix).toBe(`${loadConfig({ path: FILE }).config.backlog.idPrefix}-`);
    const risa = backlogIds(changed((c) => (c.backlog.idPrefix = "RISA")));
    expect(risa).toMatchObject({ prefix: "RISA-", pattern: "RISA-\\d+" });
    expect(risa.id(772)).toBe("RISA-772");
    expect(risa.num("RISA-772")).toBe(772);
    expect(risa.normalize("12")).toBe("RISA-12");
    expect(risa.normalize("risa-12")).toBe("RISA-12");
    expect([
      risa.is("RISA-1"),
      risa.is("risa-1"),
      risa.is("B-1"),
      risa.is("RISA-"),
      risa.is("XRISA-1"),
    ]).toEqual([true, true, false, false, false]);
    expect(new RegExp(`\\((${risa.pattern})\\)`).exec("a line (RISA-9)")?.[1]).toBe("RISA-9");
    expect(risa.formerPrefix).toBeNull();
    expect(risa.lookupPattern).toBe(risa.pattern);
  });

  it("reads a former prefix's ids as its own, and makes none with it", () => {
    const risa = backlogIds(
      changed((c) => {
        c.backlog.idPrefix = "RISA";
        c.backlog.formerIdPrefix = "B";
      }),
    );
    expect(risa).toMatchObject({ prefix: "RISA-", pattern: "RISA-\\d+", formerPrefix: "B-" });
    expect(["B-772", "b-772", "RISA-772", "772"].map(risa.normalize)).toEqual(Array(4).fill("RISA-772"));
    expect([risa.is("B-1"), risa.is("b-1"), risa.is("XB-1"), risa.is("B-")]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(risa.num("B-9")).toBe(9);
    expect(risa.id(9)).toBe("RISA-9");
    expect("B-1 RISA-2 XB-3 C-4".match(new RegExp(`\\b${risa.lookupPattern}\\b`, "g"))).toEqual([
      "B-1",
      "RISA-2",
    ]);
  });

  it("allows the prefixes the loader allows, and refuses the rest with one clear line", () => {
    const line = "backlog.idPrefix: must be an id prefix (capitals: B, RISA)";
    for (const p of ["B", "RISA", "R2"]) {
      const c = changed((c) => {
        c.backlog.idPrefix = p;
        c.backlog.zoneOverflowItem = `${p}-750`;
      });
      expect(configProblems(c), p).toEqual([]);
      expect(backlogIds(c).id(1)).toBe(`${p}-1`);
    }
    for (const p of ["b", "2R", "B-", "RI SA", ""]) {
      const c = changed((c) => (c.backlog.idPrefix = p));
      expect(configProblems(c), p).toEqual([line]);
      expect(() => backlogIds(c), p).toThrow(new ConfigError([line]));
    }
    expect(configProblems(changed((c) => (c.backlog.zoneOverflowItem = "R2X-750")))).toEqual([]);
    expect(configProblems(changed((c) => (c.backlog.zoneOverflowItem = "2R-750")))).toEqual([
      "backlog.zoneOverflowItem: must be a backlog id (B-12)",
    ]);
    expect(configProblems(changed((c) => (c.backlog.formerIdPrefix = c.backlog.idPrefix)))).toEqual([
      "backlog.formerIdPrefix: must differ from backlog.idPrefix",
    ]);
    expect(configProblems(changed((c) => (c.backlog.formerIdPrefix = "b")))).toEqual([
      "backlog.formerIdPrefix: must be an id prefix (capitals: B, RISA)",
    ]);
    expect(() => backlogIds(changed((c) => (c.backlog.formerIdPrefix = "b-")))).toThrow(
      "backlog.formerIdPrefix: must be an id prefix",
    );
  });
});

describe("backlog.shared", () => {
  it("is a yes or no, and never beside tool.self", () => {
    expect(configProblems(changed((c) => (c.backlog.shared = true)))).toEqual([]);
    expect(configProblems(changed((c) => (c.backlog.shared = "yes")))).toHaveLength(1);
    const both = (/** @type {boolean} */ shared) =>
      configProblems(
        changed((c) => {
          c.backlog.shared = shared;
          c.tool.self = true;
        }),
      );
    for (const shared of [true, false])
      expect(both(shared)).toEqual([expect.stringMatching(/^backlog\.shared: .*tool\.self/)]);
  });
});

describe("branchKinds", () => {
  it("reads the fixture's branches, and another's prefixes", () => {
    const here = branchKinds();
    expect(here.prefixes).toEqual(loadConfig({ path: FILE }).config.branches.prefixes);
    const other = branchKinds(
      changed((c) => {
        c.branches.trunk = "trunk";
        c.branches.protected = ["live"];
        c.branches.prefixes = { prd: "topic/", slice: "part/", plan: "draft/", hotfix: "quick/" };
      }),
    );
    expect(["topic/x", "part/x/2", "draft/x", "quick/x", "prd/x", "trunk"].map(other.kindOf)).toEqual([
      "prd",
      "slice",
      "plan",
      "hotfix",
      null,
      null,
    ]);
    expect([other.is("part/x/2", "slice"), other.is("slice/x/2", "slice")]).toEqual([true, false]);
    expect(other.branch("prd", "x")).toBe("topic/x");
    expect(other.branch("slice", "x", 2)).toBe("part/x/2");
    expect([other.sliceOf("part/x/2"), other.sliceOf("part/x"), other.sliceOf("part/x/2/3")]).toEqual([
      { topic: "x", n: "2" },
      null,
      null,
    ]);
    expect(["part/x/2", "topic/y", "quick/z/w", "slice/q/1", undefined].map(other.topicOf)).toEqual([
      "x",
      "y",
      "z",
      "",
      "",
    ]);
    expect([other.parentOf("part/x/2"), other.parentOf("topic/x")]).toEqual(["topic/x", "trunk"]);
    expect([other.nameOf("quick/a/b", "hotfix"), other.nameOf("topic/a", "hotfix")]).toEqual(["a/b", null]);
    expect(other.kept).toEqual(["trunk", "live"]);
  });

  it("keeps only the trunk when the config protects no other branch", () => {
    const only = branchKinds(changed((c) => delete c.branches.protected));
    expect(only.kept).toEqual([only.trunk]);
  });
});

describe("config get", () => {
  const { config } = loadConfig({ path: FILE });
  const keys = SHAPE.map(([key]) => key).filter((key) => !key.includes("*"));

  it("prints what the loader holds, for every key of the shape", () => {
    // In-process for every key (getOutput is all `get` prints), then end to end for one
    // key of each kind: a value, a list, and one not set.
    const outs = keys.map((key) => [key, getOutput(config, key)]);
    for (const [key, out] of outs) {
      const { value } = getValue(config, key);
      if (value === undefined)
        expect([key, out]).toEqual([
          key,
          { code: 1, stdout: "", stderr: `${CONFIG_NAME}: ${key} is not set\n` },
        ]);
      else
        expect([key, out]).toEqual([key, { code: 0, stdout: `${[value].flat().join("\n")}\n`, stderr: "" }]);
    }
    const kinds = [
      keys.find((key) => typeof getValue(config, key).value === "string"),
      keys.find(
        (key) => Array.isArray(getValue(config, key).value) && getValue(config, key).value.length > 1,
      ),
      keys.find((key) => getValue(config, key).value === undefined),
    ];
    expect(kinds.every(Boolean), String(kinds)).toBe(true);
    // One child: a shell running `get` once per kind.
    const get = `"${process.execPath}" "${join(HERE, "config/config.ts")}" get`;
    const r = bash(kinds.map((key) => `${get} ${key}; echo "rc=$?"`).join("; "));
    const want = kinds.map((key) => {
      const out = getOutput(config, key);
      return `${out.stdout}rc=${out.code}\n`;
    });
    expect(r.stdout).toBe(want.join(""));
    expect(r.stderr).toBe(kinds.map((key) => getOutput(config, key).stderr).join(""));
  });

  it("exits 2 on a key the shape doesn't have, a config that doesn't load, and a wrong call", () => {
    expect(cli(["get", "paths.nope"])).toMatchObject({
      status: 2,
      stderr: `${CONFIG_NAME}: no key paths.nope\n`,
    });
    const r = cli(["get", "name"], { RISA_CONFIG: join(tmp, "none.json") });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("no project config");
    expect(cli([]).status).toBe(2);
    expect(cli(["get"]).status).toBe(2);
  });

  it("says which file `check` checked, and on a bad config prints its problems and exits 2", () => {
    expect(cli(["check"])).toMatchObject({ status: 0, stdout: `config ok: ${FILE}\n`, stderr: "" });
    const bad = join(tmp, "bad.json");
    writeFileSync(bad, `${JSON.stringify(changed((c) => delete c.name))}\n`);
    const r = cli(["check"], { RISA_CONFIG: bad });
    expect(r).toMatchObject({ status: 2, stdout: "" });
    expect(r.stderr).toContain("name: missing");
  });

  it("dumps its file, then every set value as key=value, a list one item a line", () => {
    const [path, root, ...rest] = cli(["dump"]).stdout.trimEnd().split("\n");
    // First the config's own file (_path, for lib.sh's stack_hook), its repo root and
    // CI's list keys (lib.sh's ci_lists) and the drift test's skipped keys (landing-lib.sh's drift_skipped),
    // then the values.
    expect(path).toMatch(/^_path=\/.+\.json$/);
    expect(root).toBe(`_root=${dirname(FILE)}`);
    const n = CI_LIST_KEYS.length + DRIFT_SKIP_KEYS.length;
    expect(rest.slice(0, n)).toEqual([
      ...CI_LIST_KEYS.map((k, i) => `_ciListKeys.${i}=${k}`),
      ...DRIFT_SKIP_KEYS.map((k, i) => `_driftSkipKeys.${i}=${k}`),
    ]);
    const lines = rest.slice(n);
    expect(lines).toEqual(flatten(config).map(([k, v]) => `${k}=${v}`));
    expect(lines).toContain("branches.protected.0=main");
    expect(lines).toContain("backlog.prdsHeading=## PRDs");
  });

  it("gives bash the same values through lib.sh's config_get", () => {
    const set = keys.filter((key) => getValue(config, key).value !== undefined);
    const r = bash(`for k in ${set.join(" ")}; do echo "<$k>"; config_get "$k"; done`);
    expect(r.stderr).toBe("");
    const want = set.map((key) => `<${key}>\n${[getValue(config, key).value].flat().join("\n")}\n`).join("");
    expect(r.stdout).toBe(want);
  });

  it("fails in bash, with a line, on a key with no value", () => {
    const r = bash('config_get commands.quickCheck; echo "rc=$?"; v=$(config_get paths.nope) || echo "none"');
    expect(r.stdout).toBe("rc=1\nnone\n");
    expect(r.stderr).toBe(
      `${CONFIG_NAME}: no value for commands.quickCheck\n${CONFIG_NAME}: no value for paths.nope\n`,
    );
  });

  it("takes lib.sh's trunk from the config, and TRUNK still wins", () => {
    expect(bash('echo "$trunk"').stdout).toBe(`${config.branches.trunk}\n`);
    expect(bash('echo "$trunk"', { TRUNK: "other" }).stdout).toBe("other\n");
    const sample = join(tmp, "sample.json");
    writeFileSync(sample, JSON.stringify(changed((c) => (c.branches.trunk = "trunk"))));
    expect(bash('echo "$trunk"', { RISA_CONFIG: sample }).stdout).toBe("trunk\n");
  });

  it("takes lib.sh's other names from the config: prefixes, files, exempt paths", () => {
    const sample = join(tmp, "names.json");
    writeFileSync(
      sample,
      JSON.stringify(
        changed((c) => {
          c.name = "acme";
          c.branches.protected = ["live"];
          c.branches.prefixes = { prd: "topic/", slice: "part/", plan: "draft/", hotfix: "quick/" };
          Object.assign(c.paths, { backlog: "todo/list.md", inbox: "todo/in.md", archive: "todo/old.md" });
          c.paths.tooling = ["tools", "acme.json"];
          delete c.paths.brakeList;
          c.paths.quarantine = "lists/q.txt";
        }),
      ),
    );
    const r = bash(
      [
        'echo "$project_name"',
        "parent_of part/x/3",
        "parent_of topic/x",
        `source "${join(HERE, "landing/landing-lib.sh")}"`,
        "pr_branch x",
        "land_dir draft/y",
        'echo "${backlog_files[*]}|${ci_lists[*]}"',
        'printf \'a\\ntodo/in.md\\nlists/q.txt\\n\' | not_files "${backlog_files[@]}" "${ci_lists[@]}"',
        'for f in tools/a.sh acme.json acmexjson toolsx/a loops/x.sh docs/a.md app.ts; do grep -qE "$exempt_re" <<< "$f" && echo "exempt $f"; done',
      ].join("; "),
      { RISA_CONFIG: sample },
    );
    expect(r.stderr).toBe("");
    expect(r.stdout.replaceAll(`${ROOT}/.loops`, "$loops").replace(/^.*\.loops/m, "$loops")).toBe(
      [
        "acme",
        "topic/x",
        "dev",
        "topic/x",
        "$loops/plan-y",
        "todo/list.md todo/in.md todo/old.md|lists/q.txt",
        "a",
        "exempt tools/a.sh",
        "exempt acme.json",
        "exempt loops/x.sh",
        "exempt docs/a.md",
        "",
      ].join("\n"),
    );
  });

  it("names a branch after its kind's prefix, and reads ids of a former prefix, in bash", () => {
    const sample = join(tmp, "branch-name.json");
    writeFileSync(
      sample,
      JSON.stringify(
        changed((c) => {
          c.branches.prefixes = { prd: "topic/", slice: "part/", plan: "draft/", hotfix: "quick/" };
          Object.assign(c.backlog, { idPrefix: "RISA", formerIdPrefix: "B", zoneOverflowItem: "RISA-750" });
        }),
      ),
    );
    const r = bash(
      [
        "for b in topic/x part/x/2 draft/y quick/topic/z other/w; do branch_name $b; done",
        "for i in B-7 RISA-8 C-9 B-x; do backlog_id_normalize $i; done",
        'for i in B-7 RISA-8 C-9; do [[ $i =~ ^$backlog_id_re$ ]] && echo "id $i"; done',
        'grep -qE "^$(re_escape "a.b+(c)/[d]|e")$" <<< "a.b+(c)/[d]|e" && echo "escaped"',
        'grep -qE "^$(re_escape "a.b")$" <<< "axb" || echo "only itself"',
      ].join("; "),
      { RISA_CONFIG: sample },
    );
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe(
      [
        ...["x", "x/2", "y", "topic/z", "other/w"],
        ...["RISA-7", "RISA-8", "C-9", "B-x", "id B-7", "id RISA-8"],
        ...["escaped", "only itself", ""],
      ].join("\n"),
    );
    // With no former prefix, only the current one is an id, and nothing is rewritten.
    expect(bash('backlog_id_normalize B-7; [[ A-7 =~ ^$backlog_id_re$ ]] || echo "not A-7"').stdout).toBe(
      "B-7\nnot A-7\n",
    );
  });

  it("stops a script that sources lib.sh when the config doesn't load", () => {
    const r = bash("echo reached", { RISA_CONFIG: join(tmp, "none.json") });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("lib.sh: the project config didn't load");
  });

  it("starts Node once for the config, however many values a script reads", () => {
    const bin = mkdtempSync(join(tmp, "bin-"));
    const starts = join(bin, "starts");
    writeFileSync(
      join(bin, "node"),
      `#!/bin/bash\necho "$*" >> "${starts}"\nexec "${process.execPath}" "$@"\n`,
    );
    chmodSync(join(bin, "node"), 0o755);
    const r = bash(
      'config_get name; a=$(config_get tool.prd); b=$(config_get branches.protected); config_load; (config_get paths.plans); echo "$a|$trunk"',
      // An empty cache folder: a warm one (lib.sh keeps the dump while the file is unchanged) starts none.
      { PATH: `${bin}:${process.env.PATH}`, TMPDIR: bin },
    );
    expect(r.stdout).toBe(
      `${config.name}\n${config.paths.plans}\n${config.tool.prd}|${config.branches.trunk}\n`,
    );
    const lines = readFileSync(starts, "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/config\.ts dump$/);
  });
});

// The tool's names for its own commands, the project's commands it runs, and how
// a command finds its repo: lib.sh's tool_command, project_command, run_project
// and find_repo, and config.ts's toolCommands.
describe("commands through the config", () => {
  const sample = join(tmp, "commands.json");
  writeFileSync(
    sample,
    JSON.stringify(
      changed((c) => {
        c.tool = { prd: "risa", backlog: "risa backlog" };
        c.commands.typegen = "echo gen";
        c.commands.install = "printf '%s|' install";
        delete c.commands.hooksInstall;
        c.backlog.idPrefix = "RISA";
      }),
    ),
  );

  it("names the tool's own commands as configured, in Node and in bash", () => {
    const { config } = loadConfig({ path: FILE });
    expect(toolCommands()).toEqual({ prd: config.tool.prd, backlog: config.tool.backlog });
    expect(toolCommands(loadConfig({ path: sample }).config)).toEqual({
      prd: "risa",
      backlog: "risa backlog",
    });
    expect(bash("tool_command prd; tool_command backlog").stdout).toBe(
      `${config.tool.prd}\n${config.tool.backlog}\n`,
    );
    expect(bash("tool_command prd; tool_command backlog", { RISA_CONFIG: sample }).stdout).toBe(
      "risa\nrisa backlog\n",
    );
  });

  it("runs the configured command with its arguments, and 127 for one the config doesn't set", () => {
    const r = bash(
      'project_command typegen; run_project typegen "a b" c; run_project install x "y z"; echo; ' +
        'run_project hooksInstall; echo "rc=$?"; echo "$backlog_id_prefix"',
      { RISA_CONFIG: sample },
    );
    expect(r.stdout).toBe("echo gen\ngen a b c\ninstall|x|y z|\nrc=127\nRISA-\n");
    expect(r.stderr).toBe(`${CONFIG_NAME}: no value for commands.hooksInstall\n`);
  });

  it("runs the command in a subshell: a cd or exit in it leaves the caller as it was", () => {
    const moved = join(tmp, "moved.json");
    writeFileSync(
      moved,
      JSON.stringify(
        changed((c) => {
          c.commands.install = "cd /; exit 3";
        }),
      ),
    );
    const r = bash('run_project install; echo "rc=$? $PWD"', { RISA_CONFIG: moved });
    expect(r.stdout).toBe(`rc=3 ${ROOT}\n`);
  });

  it("runs a hook from the top of the checkout it is called in, with its arguments and stdin", () => {
    const hooked = join(tmp, "hooks.json");
    writeFileSync(
      hooked,
      JSON.stringify(changed((c) => (c.hooks = { checkAreas: "pwd; cat; printf '%s|'" }))),
    );
    const repo = realpathSync(mkdtempSync(join(tmp, "hook-repo-")));
    execFileSync("git", ["init", "-q", repo]);
    mkdirSync(join(repo, "a", "b"), { recursive: true });
    const r = spawnSync(
      "bash",
      [
        "-c",
        `source "${join(HERE, "shared/lib.sh")}" && echo in | run_hook checkAreas resolve "x y"; ` +
          'run_hook docBudget land; echo "rc=$?"',
      ],
      { cwd: join(repo, "a", "b"), encoding: "utf8", env: env({ RISA_CONFIG: hooked }) },
    );
    expect(r.stdout).toBe(`${repo}\nin\nresolve|x y|rc=127\n`);
    expect(r.stderr).toBe(`${CONFIG_NAME}: no value for hooks.docBudget\n`);
  });

  it("runs the landing hook for the reports, and prints nothing when the config sets none", () => {
    const hooked = join(tmp, "landing.json");
    writeFileSync(hooked, JSON.stringify(changed((c) => (c.hooks = { landing: "printf '%s|'" }))));
    const none = join(tmp, "no-landing.json");
    writeFileSync(none, JSON.stringify(changed((c) => (c.hooks = {}))));
    const script = 'source loops/landing/landing-lib.sh; landing_hook try "/m"; echo "rc=$?"';
    expect(bash(script, { RISA_CONFIG: hooked }).stdout).toBe("try|/m|rc=0\n");
    const r = bash(script, { RISA_CONFIG: none });
    expect(r.stdout).toBe("rc=0\n");
    expect(r.stderr).toBe("");
  });

  it("finds the repo's main checkout and its .loops, from the main checkout and from a worktree", () => {
    const repo = realpathSync(mkdtempSync(join(tmp, "repo-")));
    const g = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: "pipe" });
    g("init", "-q", "-b", "dev");
    g("-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "init");
    g("worktree", "add", "-q", "-b", "prd/x", join(repo, ".loops", "x"));
    const found = (dir) => bash(`find_repo "${dir}" && echo "$main|$loops"`).stdout;
    expect(found(repo)).toBe(`${repo}|${repo}/.loops\n`);
    expect(found(join(repo, ".loops", "x"))).toBe(`${repo}|${repo}/.loops\n`);
    const r = bash(`find_repo "${tmp}"; echo "rc=$? <$main>"`);
    expect(r.stdout).toBe("rc=1 <>\n");
    // With no directory, the repo this tooling is in: today's answer, the first worktree.
    const first = execFileSync("git", ["-C", HERE, "worktree", "list", "--porcelain"], { encoding: "utf8" })
      .split("\n")[0]
      .replace(/^worktree /, "");
    expect(bash('echo "$main|$loops"; find_repo && echo "$main"').stdout).toBe(
      `${first}|${first}/.loops\n${first}\n`,
    );
  });
});
