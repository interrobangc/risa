// risa config migrate, risa init and risa config check (loops/config/setup.ts), each
// through bin/risa once or twice and else its cli in this process, on temp repos (makeRepo's, or a bare git repo): the move to the
// .risa folder form, a new project's files, each refusal exiting 2 with one line and
// changing nothing, and the check naming the file it checked. Every machine config here
// is a temp file, none the machine's; a release folder is under a temp HOME.
import { execFileSync, spawnSync } from "node:child_process";
import { lineWith } from "../test-support/line-with.ts";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { tiersFrom } from "../../ci/tier-data.mjs";
import { checkPlanFor } from "../check-plan.mjs";
import { CONFIG_DIR, CONFIG_FILE, CONFIG_NAME, loadConfig } from "./config.ts";
import { SAMPLE_CONFIG, makeRepo } from "../sample-project/repo.mjs";
import { cli, ensureIgnores, initFiles, migratePlan, nvmrcProblem, withIgnores } from "./setup.ts";
import { readRules } from "../review/door.ts";
import { ordersIn } from "../roles/door.ts";
import { markFaults } from "../roles/orders.ts";
import { tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const RISA = join(HERE, "../../bin/risa");
const CONFIG_CLI = join(HERE, "config.ts");
const BACKLOG = join(HERE, "../commands/backlog-front.ts");
const CHECK_PLAN = join(HERE, "../check-plan.mjs");
const CHECK_HOOK = join(HERE, "../check-hook.sh");
const PROJECT_CHECK = join(HERE, "../project-check.mjs");
const tmp = realpathSync(tempDir("setup-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const machine = join(tmp, "machine.json");
writeFileSync(machine, JSON.stringify({ repos: [] }));
const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, RISA_MAIN: _m, ...base } = process.env;
const env = { ...base, RISA_MACHINE_CONFIG: machine };

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
/** The command itself. */
const start = (/** @type {string} */ cwd, /** @type {string[]} */ args, extra = {}) =>
  spawnSync(RISA, args, { cwd, encoding: "utf8", env: { ...env, ...extra } });
/** The command's work in this process: its status and what it would print, as `start` gives them. */
const run = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
  const { out, err, code } = cli(args, cwd);
  const lines = (/** @type {string[]} */ l) => l.map((x) => `${x}\n`).join("");
  return { status: code, stdout: lines(out), stderr: lines(err) };
};
/** The repo's state: status, staged names, HEAD, and every file's text under the root. */
const state = (/** @type {string} */ root) =>
  [
    git(root, "status", "--porcelain", "--untracked-files=all"),
    git(root, "diff", "--cached", "--name-status"),
    git(root, "rev-list", "--all", "--count"),
    git(root, "ls-files", "--others", "--cached", "--exclude-standard"),
  ].join("\n---\n");
const configCheck = (/** @type {string} */ root) =>
  spawnSync("node", [CONFIG_CLI, "check"], {
    cwd: root,
    encoding: "utf8",
    env: { ...env, RISA_CONFIG: join(root, CONFIG_DIR) },
  });

// A sample config in the risa.json form naming its tier data and quarantine by key (the
// two to move), a brake list whose file is missing (kept), and risa.json as tooling.
const oldConfig = join(tmp, "old-config", CONFIG_NAME);
const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
raw.paths.quarantine = "tools/quarantine.txt";
raw.paths.brakeList = "tools/brake-list.txt";
raw.paths.tooling = ["tools", CONFIG_NAME];
delete raw.paths.checkPlanRules;
mkdirSync(join(tmp, "old-config", "tools"), { recursive: true });
writeFileSync(oldConfig, `${JSON.stringify(raw, null, 2)}\n`);
writeFileSync(
  join(tmp, "old-config", "tools/tiers.json"),
  readFileSync(join(HERE, "../sample-project/tools/tiers.json")),
);
const oldRepo = () => {
  const root = mkdtempSync(join(tmp, "old-"));
  makeRepo(root, { config: oldConfig, files: { "tools/quarantine.txt": "flaky.test.mjs\n" } });
  return root;
};

describe("risa config migrate", () => {
  it("plans the moves and the new config, keeping a key whose file is missing", () => {
    const plan = migratePlan({
      root: "/r",
      raw,
      exists: (rel) => ["tools/tiers.json", "tools/quarantine.txt"].includes(rel),
    });
    expect(plan.moves).toEqual([
      [CONFIG_NAME, `${CONFIG_DIR}/${CONFIG_FILE}`],
      ["tools/tiers.json", `${CONFIG_DIR}/tiers.json`],
      ["tools/quarantine.txt", `${CONFIG_DIR}/quarantine.txt`],
    ]);
    const paths = JSON.parse(plan.text).paths;
    expect(paths.tierData).toBeUndefined();
    expect(paths.quarantine).toBeUndefined();
    expect(paths.brakeList).toBe("tools/brake-list.txt");
    expect(paths.tooling).toEqual(["tools", CONFIG_DIR]);
    expect(plan.text.endsWith("}\n")).toBe(true);
    expect(plan.text).toContain('\n  "paths": {\n    "backlog"');
  });

  it("moves the config and the named files into the folder, staged, not committed", () => {
    const root = oldRepo();
    const r = start(root, ["config", "migrate"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`moved ${CONFIG_NAME} → ${CONFIG_DIR}/${CONFIG_FILE}`);
    expect(r.stdout).toContain(`moved tools/tiers.json → ${CONFIG_DIR}/tiers.json`);
    expect(r.stdout).toContain(`moved tools/quarantine.txt → ${CONFIG_DIR}/quarantine.txt`);
    expect(r.stdout).toMatch(/git commit -m/);
    expect(git(root, "rev-list", "--all", "--count")).toBe("1");
    expect(git(root, "status", "--porcelain")).toBe(
      [
        `R  ${CONFIG_NAME} -> ${CONFIG_DIR}/${CONFIG_FILE}`,
        `R  tools/quarantine.txt -> ${CONFIG_DIR}/quarantine.txt`,
        `R  tools/tiers.json -> ${CONFIG_DIR}/tiers.json`,
      ].join("\n"),
    );
    const text = readFileSync(join(root, CONFIG_DIR, CONFIG_FILE), "utf8");
    const moved = JSON.parse(text);
    expect(moved.paths.tierData).toBeUndefined();
    expect(moved.paths.quarantine).toBeUndefined();
    expect(moved.paths.brakeList).toBe("tools/brake-list.txt");
    expect(moved.paths.tooling).toEqual(["tools", CONFIG_DIR]);
    expect(text).toBe(`${JSON.stringify(moved, null, 2)}\n`);
    // The loader finds the two by their default names.
    const loaded = loadConfig({ path: join(root, CONFIG_DIR, CONFIG_FILE) });
    expect(loaded.root).toBe(root);
    expect(loaded.config.paths.tierData).toBe(`${CONFIG_DIR}/tiers.json`);
    expect(loaded.config.paths.quarantine).toBe(`${CONFIG_DIR}/quarantine.txt`);
    expect(readFileSync(join(root, loaded.config.paths.quarantine), "utf8")).toBe("flaky.test.mjs\n");
    const check = configCheck(root);
    expect(check.stderr).toBe("");
    expect(check.status).toBe(0);
  });

  it("--dry-run prints the moves and changes nothing", () => {
    const root = oldRepo();
    const before = state(root);
    const r = run(root, ["config", "migrate", "--dry-run"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`would move tools/tiers.json → ${CONFIG_DIR}/tiers.json`);
    expect(r.stdout).toContain("nothing changed");
    expect(state(root)).toBe(before);
    expect(existsSync(join(root, CONFIG_DIR))).toBe(false);
  });

  const refusals = /** @type {const} */ ([
    ["outside a repo", () => mkdtempSync(join(tmp, "bare-")), /not in a git repo/],
    [
      "with no risa.json",
      () => {
        const root = mkdtempSync(join(tmp, "none-"));
        git(root, "init", "-q", "-b", "main");
        return root;
      },
      /no risa\.json/,
    ],
    [
      "with the folder present",
      () => {
        const root = oldRepo();
        mkdirSync(join(root, CONFIG_DIR));
        writeFileSync(join(root, CONFIG_DIR, "note.txt"), "x\n");
        return root;
      },
      /already there/,
    ],
    [
      "with a moved file dirty",
      () => {
        const root = oldRepo();
        writeFileSync(join(root, "tools/quarantine.txt"), "other.test.mjs\n");
        return root;
      },
      /tools\/quarantine\.txt: uncommitted/,
    ],
  ]);
  it.each(refusals)("refuses %s: exit 2, one line, nothing changed", (_what, make, line) => {
    const root = make();
    const inRepo = existsSync(join(root, ".git"));
    const before = inRepo ? state(root) : "";
    const r = run(root, ["config", "migrate"]);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(line);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    if (inRepo) expect(state(root)).toBe(before);
  });
});

describe("risa init", () => {
  const fresh = () => {
    const root = mkdtempSync(join(tmp, "new-"));
    git(root, "init", "-q", "-b", "trunk");
    return root;
  };
  const args = ["init", "--name", "acme", "--trunk", "trunk", "--check", "make check"];

  it("writes a config that loads, and a backlog the backlog tool reads", () => {
    const root = fresh();
    const r = start(root, args);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    for (const rel of Object.keys(initFiles({ name: "acme" })))
      expect(existsSync(join(root, rel))).toBe(true);
    expect(r.stdout).toContain(JSON.stringify({ path: root, work: true }));
    expect(r.stdout).toMatch(/git commit -m/);
    expect(git(root, "rev-list", "--all", "--count")).toBe("0");
    const check = configCheck(root);
    expect(check.stderr).toBe("");
    expect(check.stdout).toBe(`config ok: ${join(root, CONFIG_DIR, CONFIG_FILE)}\n`);
    expect(check.status).toBe(0);
    const { config } = loadConfig({ path: join(root, CONFIG_DIR, CONFIG_FILE) });
    expect(config.backlog.idPrefix).toBe("ACME");
    expect(config.branches.trunk).toBe("trunk");
    expect(config.commands.check).toBe("make check");
    expect(config.hooks.check).toBe("sh -c 'make check' check");
    expect(config.paths.tooling).toEqual([CONFIG_DIR]);
    const backlog = (/** @type {string[]} */ ...a) =>
      spawnSync("node", [BACKLOG, ...a], {
        cwd: root,
        encoding: "utf8",
        env: { ...env, RISA_CONFIG: join(root, CONFIG_DIR) },
      });
    for (const a of [["list"], ["doctor"], ["prd", "list"]]) {
      const b = backlog(...a);
      expect(b.stderr, a.join(" ")).toBe("");
      expect(b.status, a.join(" ")).toBe(0);
    }
  });

  it("writes a check risa check can run: the planner's rules, the tier data, the check hook", () => {
    const root = fresh();
    // The check prints the arguments it got: none, whatever check-hook.sh appends.
    const check = `node -e 'console.log("args:", JSON.stringify(process.argv.slice(1)))'`;
    expect(run(root, ["init", "--name", "acme", "--check", check]).status).toBe(0);
    const at = { ...env, RISA_CONFIG: join(root, CONFIG_DIR) };
    const project = loadConfig({ path: join(root, CONFIG_DIR, CONFIG_FILE) });
    expect(project.config.paths.tierData).toBe(`${CONFIG_DIR}/tiers.json`);
    expect(project.config.paths.checkPlanRules).toBe(`${CONFIG_DIR}/check-plan.json`);
    const tiers = tiersFrom(JSON.parse(readFileSync(join(root, project.config.paths.tierData), "utf8")));
    expect(tiers.TIERS).toEqual(["check"]);
    expect(tiers.narrowedJobs(["src/a.c"])).toEqual(["check"]);
    expect(tiers.ciRefName("check", "slice/x/1")).toBe("ci/check/slice-x-1");
    const plan = checkPlanFor(project);
    expect(plan.proposeTier(["src/a.c"])).toEqual({
      tier: "check",
      reason: expect.stringContaining("(src/a.c)"),
    });
    expect(plan.planCheck(["src/a.integration.test.js", "src/a.c"], "slice")).toMatchObject({
      mode: "slice",
      ownTests: ["src/a.integration.test.js"],
    });
    // The planner's CLI as prd.sh runs it: no "sets no" refusal.
    const planned = spawnSync("node", [CHECK_PLAN, "--mode", "slice"], {
      cwd: root,
      encoding: "utf8",
      env: at,
      input: "src/a.c\n",
    });
    expect(planned.stderr).toBe("");
    expect(planned.stdout.split("\n")[0]).toBe("slice");
    // The check hook as check-hook.sh runs it, mode, base and own test files appended.
    const hooked = spawnSync("bash", [CHECK_HOOK, "slice", "HEAD", "0", "a.integration.test.js"], {
      cwd: root,
      encoding: "utf8",
      env: at,
    });
    expect(hooked.stderr).toBe("");
    expect(hooked.status).toBe(0);
    expect(hooked.stdout).toContain("args: []");
  });

  it("writes a repo the project-data check passes straight after init", () => {
    const root = fresh();
    // The repo's own agents doc: init names it, never writes it.
    writeFileSync(join(root, "AGENTS.md"), "# Acme: agents\n");
    const r = run(root, args);
    expect(r.status).toBe(0);
    for (const rel of ["docs/preferences.md", "docs/planner.md", "plans/fixes-rules.md"])
      expect(r.stdout).toContain(`wrote ${rel}`);
    expect(r.stdout).not.toMatch(/kept|no role names|add them/);
    expect(r.stdout).toContain("git add .risa plans docs");
    // Its order has its mark, where the never list can still be read (RISA-5777).
    const prefs = readFileSync(join(root, "docs/preferences.md"), "utf8");
    expect(ordersIn(prefs).map((o) => o.mark?.kind)).toEqual(["code"]);
    expect(markFaults(null, prefs, () => null)).toEqual([]);
    expect(readRules(root, () => ({ file: "x", text: "# X\n\nx\n" })).neverList).toMatch(/^money/);
    const checked = spawnSync("node", [PROJECT_CHECK], {
      cwd: root,
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: join(root, CONFIG_DIR) },
    });
    expect(checked.stdout + checked.stderr).toBe("project-check: ok\n");
    expect(checked.status).toBe(0);
  });

  it("keeps the brief's docs already there, overwriting nothing, and names the steps they need", () => {
    const root = fresh();
    const ours = {
      "docs/preferences.md": "# Ours\n\nNo never list here.\n",
      "docs/notes.md": "# Notes\n",
      "plans/fixes-rules.md": "# Our fixes rules\n",
    };
    mkdirSync(join(root, "docs"));
    mkdirSync(join(root, "plans"));
    for (const [rel, text] of Object.entries(ours)) writeFileSync(join(root, rel), text);
    const r = run(root, args);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    for (const [rel, text] of Object.entries(ours)) expect(readFileSync(join(root, rel), "utf8")).toBe(text);
    expect(r.stdout).toContain("kept docs/preferences.md (already there)");
    expect(r.stdout).toEqual(lineWith(/^kept plans\/fixes-rules\.md\b/));
    expect(r.stdout).toContain("wrote docs/planner.md");
    expect(r.stdout).toMatch(/docs\/preferences\.md \(paths\.preferences\) .*\bnever list/);
    expect(r.stdout).toMatch(/docs\/notes\.md: no role names it/);
    // Read as the brief reads it: by the order's first line, whatever a later one says (RISA-5889).
    const later = "- **Default on silence:** x. Never (`--waits`): money. (a, 2026-01-02)";
    for (const text of [
      `- **Default on silence:** later.\n${later}\n`,
      // A list that names nothing is none.
      "- **Default on silence:** x. Never (`--waits`): (a, 2026-01-02)\n",
      // Nor is one of periods alone (RISA-5996).
      "- **Default on silence:** x. Never (`--waits`): ... (a, 2026-01-02)\n",
      "- **Default on silence:** x. Never (`--waits`): . . (a, 2026-01-02)\n",
    ]) {
      const other = fresh();
      mkdirSync(join(other, "docs"));
      writeFileSync(join(other, "docs/preferences.md"), text);
      expect(run(other, args).stdout).toMatch(/has no never list/);
      expect(() => readRules(other, () => ({ file: "x", text: "# X\n\nx\n" }))).toThrow(/no never list/);
    }
    // A kept doc that reads for the brief needs no step.
    const good = fresh();
    mkdirSync(join(good, "docs"));
    const prefs = initFiles({ name: "acme", date: "2026-01-02" })["docs/preferences.md"] ?? "";
    writeFileSync(join(good, "docs/preferences.md"), prefs);
    const g = run(good, args);
    expect(g.status).toBe(0);
    expect(g.stdout).toContain("kept docs/preferences.md (already there)");
    expect(g.stdout).not.toMatch(/never list|no role names/);
    expect(readFileSync(join(good, "docs/preferences.md"), "utf8")).toBe(prefs);
  });

  it("creates a .gitignore with the loops' and land's lines when there's none", () => {
    const root = fresh();
    const r = run(root, args);
    expect(r.status).toBe(0);
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(".loops/\nto-test/\n");
    expect(r.stdout).toContain("wrote .gitignore: .loops/ to-test/");
    expect(r.stdout).toContain("git add .risa plans docs .gitignore");
    expect(ensureIgnores(root)).toEqual([]);
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(".loops/\nto-test/\n");
  });

  it("appends only the missing line to a .gitignore, keeping the rest; a rerun changes nothing", () => {
    const root = fresh();
    const ours = "# ours\nnode_modules/\n\n.loops/\n*.log";
    writeFileSync(join(root, ".gitignore"), ours);
    const r = run(root, args);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("added to .gitignore: to-test/");
    expect(r.stdout).not.toContain(".gitignore: .loops/");
    const after = readFileSync(join(root, ".gitignore"), "utf8");
    expect(after).toBe(`${ours}\nto-test/\n`);
    expect(ensureIgnores(root)).toEqual([]);
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(after);
  });

  it("withIgnores counts a line with or without its slashes, and adds nothing to a full file", () => {
    expect(withIgnores(null)).toEqual({ text: ".loops/\nto-test/\n", added: [".loops/", "to-test/"] });
    expect(withIgnores("/.loops\n/to-test/\n")).toEqual({ text: "/.loops\n/to-test/\n", added: [] });
    expect(withIgnores("a\n")).toEqual({ text: "a\n.loops/\nto-test/\n", added: [".loops/", "to-test/"] });
  });

  it("a failing --check fails the check hook", () => {
    const root = fresh();
    expect(run(root, ["init", "--name", "acme", "--check", "exit 3"]).status).toBe(0);
    const hooked = spawnSync("bash", [CHECK_HOOK, "quick", "HEAD", "0"], {
      cwd: root,
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: join(root, CONFIG_DIR) },
    });
    expect(hooked.status).toBe(3);
  });

  it.each(
    /** @type {const} */ ([
      ["a second run", (/** @type {string} */ root) => run(root, args)],
      [
        "a repo with risa.json",
        (/** @type {string} */ root) => writeFileSync(join(root, CONFIG_NAME), "{}\n"),
      ],
      [
        "a repo with plans/backlog.md",
        (/** @type {string} */ root) => {
          mkdirSync(join(root, "plans"));
          writeFileSync(join(root, "plans/backlog.md"), "# Ours\n");
        },
      ],
    ]),
  )("refuses %s: exit 2, one line, nothing changed", (_what, setUp) => {
    const root = fresh();
    setUp(root);
    const before = state(root);
    const r = run(root, args);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(state(root)).toBe(before);
  });

  it("--prefix sets those kinds' branch prefixes, the rest keep the defaults", () => {
    const root = fresh();
    const r = run(root, ["init", "--name", "acme", "--prefix", "prd=feature/", "--prefix", "slice=part/"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const { config } = loadConfig({ path: join(root, CONFIG_DIR, CONFIG_FILE) });
    expect(config.branches.prefixes).toEqual({
      prd: "feature/",
      slice: "part/",
      plan: "plan/",
      hotfix: "hotfix/",
    });
  });

  it.each(
    /** @type {const} */ ([
      ["an unknown kind", "nope=x/", /^usage: .*--prefix/],
      ["a --prefix with no =", "prd", /^usage: .*--prefix/],
      [
        "a prefix the loader refuses",
        "prd=feature",
        /^risa init: \.risa\/config\.json: branches\.prefixes\.prd: /,
      ],
      ["two kinds sharing a prefix", "slice=prd/", /two kinds share a prefix/],
    ]),
  )("refuses %s: exit 2, one line, nothing written", (_what, prefix, line) => {
    const root = fresh();
    const before = state(root);
    const r = run(root, ["init", "--name", "acme", "--prefix", prefix]);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(line);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(state(root)).toBe(before);
    expect(existsSync(join(root, CONFIG_DIR))).toBe(false);
  });

  it("refuses a bad --name with the loader's line, writing nothing", () => {
    const root = fresh();
    const r = start(root, ["init", "--name", "acme_corp"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toEqual(lineWith(/^risa init: \.risa\/config\.json: name: /));
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(existsSync(join(root, CONFIG_DIR))).toBe(false);
  });
});

describe("risa config check", () => {
  // A release folder under a temp HOME: with RISA_CONFIG unset, the loader reads the
  // current directory's checkout's config, not the tool's own.
  const home = mkdtempSync(join(tmp, "home-"));
  const toolRoot = join(home, ".risa", "releases", "v9.9.9");
  mkdirSync(toolRoot, { recursive: true });
  const { RISA_CONFIG: _rc, ...unset } = env;
  const opts = { env: { ...unset, HOME: home }, toolRoot };
  const repo = (/** @type {string} */ prefix) => {
    const root = mkdtempSync(join(tmp, prefix));
    git(root, "init", "-q", "-b", "main");
    return root;
  };

  it("names the current directory's repo's config it checked", () => {
    const root = repo("checked-");
    expect(run(root, ["init", "--name", "acme"]).status).toBe(0);
    expect(cli(["config", "check"], root, opts)).toEqual({
      out: [`config ok: ${join(root, CONFIG_DIR, CONFIG_FILE)}`],
      err: [],
      code: 0,
    });
    // From a subfolder too: the checkout's config.
    mkdirSync(join(root, "sub"));
    expect(cli(["config", "check"], join(root, "sub"), opts).out).toEqual([
      `config ok: ${join(root, CONFIG_DIR, CONFIG_FILE)}`,
    ]);
    // Through bin/risa, RISA_CONFIG naming it.
    const r = start(root, ["config", "check"], { RISA_CONFIG: join(root, CONFIG_DIR) });
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe(`config ok: ${join(root, CONFIG_DIR, CONFIG_FILE)}\n`);
    expect(r.status).toBe(0);
  });

  it("a broken config there exits 2 with its problem lines", () => {
    const root = repo("broken-");
    writeFileSync(join(root, CONFIG_NAME), '{ "name": "Acme" }\n');
    const got = cli(["config", "check"], root, opts);
    expect(got.code).toBe(2);
    expect(got.out).toEqual([]);
    expect(got.err.length).toBeGreaterThan(1);
    for (const line of got.err) expect(line.startsWith(`${join(root, CONFIG_NAME)}: `)).toBe(true);
    expect(got.err.join("\n")).toMatch(/: name: /);
  });

  it("a .nvmrc naming an older Node than Risa needs exits 2, from a subfolder too", () => {
    const root = repo("nvmrc-");
    expect(run(root, ["init", "--name", "acme"]).status).toBe(0);
    const nvmrc = join(root, ".nvmrc");
    writeFileSync(nvmrc, "22.18.0\n");
    const got = cli(["config", "check"], root, opts);
    expect(got.code).toBe(2);
    expect(got.out).toEqual([]);
    expect(got.err).toHaveLength(1);
    expect(got.err[0]?.startsWith(`${nvmrc}: `)).toBe(true);
    expect(got.err[0]).toContain("22.18.0");
    // Read from the config's checkout root, not the current directory.
    mkdirSync(join(root, "sub"));
    expect(cli(["config", "check"], join(root, "sub"), opts)).toEqual(got);
    const ok = { out: [`config ok: ${join(root, CONFIG_DIR, CONFIG_FILE)}`], err: [], code: 0 };
    writeFileSync(nvmrc, "v24.22.3\n");
    expect(cli(["config", "check"], root, opts)).toEqual(ok);
    rmSync(nvmrc);
    expect(cli(["config", "check"], root, opts)).toEqual(ok);
  });

  it("nvmrcProblem flags only a readable major below Risa's", () => {
    for (const text of [null, "", "  \n", "24", "v24.22.3", "25", "lts/*", "node", "stable", "lts/iron"])
      expect(nvmrcProblem(text)).toBeNull();
    for (const [text, version] of [
      ["22", "22"],
      ["v22.18.0", "22.18.0"],
      ["20.11.1\n", "20.11.1"],
    ])
      expect(nvmrcProblem(text)).toContain(version);
  });

  it("takes no arguments", () => {
    expect(cli(["config", "check", "extra"], tmp, opts)).toMatchObject({
      code: 2,
      err: [expect.stringMatching(/^usage: /)],
    });
  });
});
