// check-plan.mjs as a command, on the sample and fixture projects: each test spawns node and
// git in throwaway repos, so it runs in tooling:unit beside the other git-heavy tests, leaving
// core:unit to the check plan's engine (loops/check-plan.test.mjs; RISA-2535: core:unit's tier
// ceiling refused landings on runner noise). A case of many runs makes them in this process (inside).
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkPlanFor } from "./check-plan.ts";
import { CONFIG_NAME, loadConfig } from "./config/config.ts";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { inProcess } from "./test-support/in-process.ts";
import { removeTemp, runGroup, spawnGroup, tempDir, testTempDir } from "./test-support/test-temp.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";
import { lineWith } from "./test-support/line-with.ts";

const HERE = import.meta.dirname;
const CLI = join(HERE, "check-plan.mjs");

/**
 * Runs CMD and returns its output, throwing on a non-zero exit, as execFileSync does.
 * @param {string} cmd @param {string[]} args @param {Record<string, any>} [opts]
 */
function runOk(cmd, args, opts = {}) {
  const r = runGroup(cmd, args, { encoding: "utf8", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}

/** @type {Map<string, typeof import("./check-plan.ts")>} */
const loaded = new Map();
/**
 * The command's work on CONFIG in this process: what it printed and its status. The module keeps the
 * plan of the config it first reads, so each config has one of its own.
 * @param {string} config @param {string[]} argv
 */
const inside = (config, argv) =>
  inProcess(
    async () => {
      if (!loaded.has(config)) {
        vi.resetModules();
        loaded.set(config, await import("./check-plan.ts"));
      }
      return loaded.get(config)?.main(argv);
    },
    { env: { ...process.env, RISA_CONFIG: config } },
  );

describe("check-plan.mjs CLI, on the sample project", () => {
  const env = { ...process.env, RISA_CONFIG: SAMPLE_CONFIG };
  const cli = (mode, files) =>
    runGroup("node", [CLI, "--mode", mode], { input: files.join("\n"), encoding: "utf8", env }).stdout.split(
      "\n",
    );

  it("a quick check asked on a migration diff stays quick", () => {
    expect(cli("quick", ["db/migrations/1.sql"]).slice(0, 3)).toEqual(["quick", "0", ""]);
  });

  it("a quick check on a tooling diff joins the tooling tests and lists the diff's own test files", () => {
    expect(cli("quick", ["tools/x.sh", "web/a.slow.test.js"]).slice(0, 3)).toEqual([
      "quick",
      "1",
      "web/a.slow.test.js",
    ]);
  });

  it("says 2 when the browser harness joins", () => {
    expect(cli("slice", ["tools/harness/run.sh"]).slice(0, 2)).toEqual(["slice", "2"]);
  });

  it("an unknown mode is a full check", () => {
    expect(cli("other", ["web/a.js"])[0]).toBe("full");
  });

  it("--propose reads --base and --head from git, and without them any package.json asks for the suite", () => {
    const repo = tempDir("check-plan-");
    const git = (...args) =>
      runOk("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        encoding: "utf8",
      }).trim();
    const commit = (file, text) => {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), text);
      git("add", ".");
      git("commit", "-qm", "c");
      return git("rev-parse", "HEAD");
    };
    const withRefs = (base, head, file) =>
      runGroup("node", [CLI, "--propose", "--repo", repo, "--base", base, "--head", head], {
        input: file,
        encoding: "utf8",
        env,
      }).stdout.split("\n")[0];
    try {
      git("init", "-q");
      const file = "web/package.json";
      const first = commit(file, '{"name":"a","scripts":{"x":"1"}}\n');
      const scripts = commit(file, '{"name":"a","scripts":{"x":"2"}}\n');
      const version = commit(file, '{"name":"a","version":"2.0.0","scripts":{"x":"2"}}\n');
      expect(withRefs(first, scripts, file)).toBe("none");
      expect(withRefs(scripts, version, file)).toBe("e2e");
      // With --base the diff is its own: what's piped in doesn't count.
      expect(withRefs(first, scripts, "")).toBe("none");
      expect(withRefs(first, first, file)).toBe("none");
      const bare = runGroup("node", [CLI, "--propose"], { input: file, encoding: "utf8", env });
      expect(bare.stdout.split("\n")[0]).toBe("e2e");
    } finally {
      removeTemp(repo);
    }
  });

  it("--guard-tests prints the always guards and those the piped files select among the repo's tracked tests, one line (RISA-2131)", () => {
    const repo = tempDir("check-plan-guards-");
    try {
      for (const f of [
        "loops/commands/prompt-front.test.mjs",
        "loops/mktemp-template.test.mjs",
        "loops/platform.test.mjs",
      ]) {
        mkdirSync(dirname(join(repo, f)), { recursive: true });
        writeFileSync(join(repo, f), "// a guard\n");
      }
      runOk("git", ["-C", repo, "init", "-q"]);
      runOk("git", ["-C", repo, "add", "."]);
      const guards = (/** @type {string[]} */ files) =>
        runOk("node", [CLI, "--guard-tests", "--repo", repo], { input: files.join("\n"), env });
      expect(guards(["loops/landing/x.sh", "README.md"])).toBe(
        "loops/mktemp-template.test.mjs loops/platform.test.mjs\n",
      );
      expect(guards(["bin/risa"])).toBe("loops/mktemp-template.test.mjs loops/platform.test.mjs\n");
      // The whole-repo guards run on any non-empty diff (RISA-3592); a picked one (prompt-front) only for its reads.
      expect(guards(["README.md"])).toBe("loops/mktemp-template.test.mjs loops/platform.test.mjs\n");
      expect(guards(["loops/prompt.sh"])).toBe(
        "loops/commands/prompt-front.test.mjs loops/mktemp-template.test.mjs loops/platform.test.mjs\n",
      );
      expect(guards([])).toBe("\n");
    } finally {
      removeTemp(repo);
    }
  });

  /**
   * Runs the CLI with stdin left open (never written or closed), as a terminal's would be.
   * @param {string[]} args
   * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
   */
  const openStdin = (args) =>
    new Promise((resolve, reject) => {
      const child = spawnGroup("node", [CLI, ...args], { stdio: ["pipe", "pipe", "pipe"], env });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`check-plan.mjs ${args.join(" ")} waited on stdin`));
      }, scaledWait(10_000));
      child.on("close", (code) => {
        clearTimeout(timer);
        child.stdin.destroy();
        resolve({ code, stdout, stderr });
      });
    });

  it("--base dev alone exits 2 at once with usage, stdin left open", async () => {
    const r = await openStdin(["--base", "dev"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("give --mode or --propose");
    expect(r.stderr).toContain("usage: check-plan.mjs");
    expect(r.stdout).toBe("");
  });

  it.each([[["--propose", "--nope"]], [["--mode", "quick", "--verbose"]], [["--propose", "--base"]]])(
    "%j exits 2 at once with stdin left open",
    async (args) => {
      const r = await openStdin(args);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("usage: check-plan.mjs");
    },
  );

  it("--propose --base on a repo with changes computes the diff itself, stdin left open", async () => {
    const repo = tempDir("check-plan-");
    const git = (...args) =>
      runOk("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        encoding: "utf8",
      }).trim();
    try {
      git("init", "-q", "-b", "trunk");
      writeFileSync(join(repo, "README.md"), "a\n");
      git("add", ".");
      git("commit", "-qm", "base");
      git("checkout", "-qb", "work");
      mkdirSync(join(repo, "web"), { recursive: true });
      writeFileSync(join(repo, "web/a.js"), "export {};\n");
      git("add", ".");
      git("commit", "-qm", "web");
      const r = await openStdin(["--propose", "--repo", repo, "--base", "trunk"]);
      expect(r.code).toBe(0);
      expect(r.stdout.split("\n").slice(0, 3)).toEqual(["test", "web code (web/a.js)", "ok"]);
      const declared = await openStdin([
        "--propose",
        "--repo",
        repo,
        "--base",
        "trunk",
        "--head",
        "work",
        "--declared",
        "lint",
      ]);
      expect(declared.stdout.split("\n")[2]).toBe("below");
    } finally {
      removeTemp(repo);
    }
  });

  it("--propose counts only the branch's own changes after a sync, the local trunk behind origin's (RISA-1615)", async () => {
    const root = tempDir("check-plan-sync-");
    const run = (dir, ...args) =>
      runOk("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        encoding: "utf8",
      }).trim();
    const commit = (dir, file, text, msg = "c") => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
      run(dir, "add", ".");
      run(dir, "commit", "-qm", msg);
    };
    const origin = join(root, "origin.git");
    const repo = join(root, "main");
    const other = join(root, "other");
    const tier = async (head) =>
      (
        await inside(SAMPLE_CONFIG, ["--propose", "--repo", repo, "--base", "main", "--head", head])
      ).stdout.split("\n")[0];
    try {
      runOk("git", ["init", "-q", "--bare", "-b", "main", origin]);
      runOk("git", ["clone", "-q", origin, repo]);
      commit(repo, "README.md", "a\n");
      commit(repo, "ci/quarantine.txt", "# none\n");
      run(repo, "push", "-q", "origin", "main");
      run(repo, "checkout", "-qb", "topic/x");
      commit(repo, "web/a.js", "export {};\n");
      // The trunk moves on origin: a CI list (a file whose own tier is the whole suite's).
      runOk("git", ["clone", "-q", origin, other]);
      commit(other, "ci/quarantine.txt", "# none\nweb/b.test.js\tflaky\tSAM-1\n");
      run(other, "push", "-q", "origin", "main");
      run(repo, "fetch", "-q", "origin");
      expect(await tier("topic/x")).toBe("test");
      // Sync takes origin's list alone (a commit of its own), the local trunk still behind.
      run(repo, "checkout", "-q", "origin/main", "--", "ci/quarantine.txt");
      run(repo, "commit", "-qm", "take main's CI lists");
      expect(run(repo, "rev-list", "--count", "main..origin/main")).toBe("1");
      expect(await tier("topic/x")).toBe("test");
      // The trunk moves its list again: the branch's older copy is still the trunk's.
      commit(other, "ci/quarantine.txt", "# none\n");
      run(other, "push", "-q", "origin", "main");
      run(repo, "fetch", "-q", "origin");
      expect(await tier("topic/x")).toBe("test");
      // A merge of origin's trunk, taking its side of the list as sync does: the merged
      // commits aren't the branch's either.
      run(repo, "merge", "-q", "--no-ff", "--no-commit", "origin/main");
      run(repo, "checkout", "origin/main", "--", "ci/quarantine.txt");
      run(repo, "commit", "-qm", "merge");
      expect(await tier("topic/x")).toBe("test");
      // A list the branch changed itself still counts.
      commit(repo, "ci/quarantine.txt", "# mine\n");
      expect(await tier("topic/x")).toBe("e2e");
    } finally {
      removeTemp(root);
    }
  });

  it("refuses a declared tier the project doesn't have", () => {
    const r = runGroup("node", [CLI, "--propose", "--declared", "full"], {
      input: "",
      encoding: "utf8",
      env,
    });
    expect(r.status).toBe(2);
    // Every tier a landing can declare on the sample project, each by itself.
    const { PROPOSED_TIERS } = checkPlanFor(loadConfig({ path: SAMPLE_CONFIG }));
    expect(PROPOSED_TIERS).not.toEqual([]);
    for (const tier of PROPOSED_TIERS)
      expect(r.stderr, tier).toEqual(lineWith(/\bfull\b/, new RegExp(`\\b${tier}\\b`)));
  });

  it("--propose with a base git can't resolve exits 1", () => {
    const r = runGroup("node", [CLI, "--propose", "--repo", HERE, "--base", "no-such-ref-x"], {
      input: "",
      encoding: "utf8",
      env,
    });
    expect(r.status).toBe(1);
  });

  it("--propose refuses when git can't say whether a changed browser check is still there (RISA-4738)", () => {
    const root = tempDir("check-plan-spec-");
    try {
      const repo = join(root, "repo");
      const bin = join(root, "bin");
      mkdirSync(join(repo, "e2e"), { recursive: true });
      mkdirSync(bin);
      const git = (...args) =>
        runOk("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
          encoding: "utf8",
        }).trim();
      git("init", "-q", "-b", "main");
      git("commit", "-q", "--allow-empty", "-m", "base");
      const base = git("rev-parse", "HEAD");
      writeFileSync(join(repo, "e2e/a.spec.js"), "export {};\n");
      git("add", ".");
      git("commit", "-qm", "spec");
      const propose = (path) =>
        runGroup("node", [CLI, "--propose", "--repo", repo, "--base", base, "--head", "HEAD"], {
          encoding: "utf8",
          env: { ...env, PATH: path },
        });
      expect(propose(process.env.PATH).stdout.split("\n")[0]).toBe("e2e");
      // A git whose tree read fails, every other command the real one.
      const real = runOk("which", ["git"], { encoding: "utf8" }).trim();
      writeFileSync(
        join(bin, "git"),
        `#!/bin/sh\ncase " $* " in *" ls-tree "*) echo "fatal: broken" >&2; exit 128 ;; esac\nexec "${real}" "$@"\n`,
        { mode: 0o755 },
      );
      const r = propose(`${bin}:${process.env.PATH}`);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("fatal: broken");
    } finally {
      removeTemp(root);
    }
  });

  it("--propose without --base still reads the changed files from stdin (propose_tier's old way)", () => {
    const r = runGroup("node", [CLI, "--propose"], {
      input: "server/a.js\ndocs/x.md\n",
      encoding: "utf8",
      env,
    });
    expect(r.status).toBe(0);
    expect(r.stdout.split("\n").slice(0, 3)).toEqual(["lint", "server code (server/a.js)", "ok"]);
  });
});

describe("check-plan.mjs --plan's budget, on a throwaway repo", () => {
  it("counts only the repo's files a slice changes: not a glob, a home path or an untracked bare name (RISA-1770)", () => {
    const repo = tempDir("check-plan-tree-");
    try {
      mkdirSync(join(repo, "web"));
      for (const i of [1, 2, 3, 4, 5]) writeFileSync(join(repo, `web/f${i}.js`), "export {};\n");
      // The slice's Check file: an untracked one is a warning (RISA-3641).
      writeFileSync(join(repo, "web/1.test.js"), "");
      // An empty sample registry: the running topics read, none running (an unread check fails).
      mkdirSync(join(repo, "work"));
      writeFileSync(
        join(repo, "work/backlog.md"),
        "# Backlog\n\n## Topics\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n\n## Items\n",
      );
      runOk("git", ["init", "-q", "-b", "main", repo]);
      runOk("git", ["-C", repo, "add", "."]);
      runOk("git", [
        "-C",
        repo,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-qm",
        "base",
      ]);
      const file = join(repo, "sample-plan.md");
      const plan = (/** @type {string} */ files) =>
        `# Plan: sample\n\nNeeds: none\n\n## Slice 1: sample\n\nStack: no · Reads: none · Tests: unit · Blocked by: none · Check: web/1.test.js · Model: sonnet\n\n**Build:** change ${files} and \`lib.sh\` for \`*.scratch.test.mjs\` and \`~/.risa/machine.json\`.\n\n**Acceptance criteria:**\n\n- Unit test.\n`;
      const four = "`web/f1.js`, `web/f2.js`, `web/f3.js`, `web/f4.js`";
      writeFileSync(file, plan(four));
      const run = () =>
        runGroup("node", [CLI, "--plan", file], {
          encoding: "utf8",
          env: { ...process.env, RISA_CONFIG: SAMPLE_CONFIG },
        });
      expect(run().status).toBe(0);
      writeFileSync(file, plan(`${four}, \`web/f5.js\``));
      const r = run();
      expect(r.status).toBe(1);
      expect(r.stderr).toEqual(lineWith("slice 1: ", /\b5 files\b/));
    } finally {
      removeTemp(repo);
    }
  });
});

describe("check-plan.mjs --propose --branch, the wave cap's gather", () => {
  it("caps a prd/ branch's wave before its last, and runs the last at the whole PRD's tier", async () => {
    const root = tempDir("check-plan-wave-");
    const repo = join(root, "repo");
    const conf = join(root, "conf");
    try {
      const fixtureRoot = join(HERE, "fixture-project");
      const config = JSON.parse(readFileSync(join(fixtureRoot, "risa.json"), "utf8"));
      config.branches = { ...config.branches, trunk: "main", protected: ["staging"] };
      mkdirSync(conf, { recursive: true });
      copyFileSync(join(fixtureRoot, config.paths.checkPlanRules), join(conf, config.paths.checkPlanRules));
      const tiers = JSON.parse(readFileSync(join(fixtureRoot, config.paths.tierData), "utf8"));
      writeFileSync(join(conf, config.paths.tierData), JSON.stringify({ ...tiers, waveTier: "integration" }));
      writeFileSync(join(conf, CONFIG_NAME), JSON.stringify(config));
      const bare = join(root, "bare");
      mkdirSync(bare, { recursive: true });
      writeFileSync(join(bare, config.paths.tierData), JSON.stringify(tiers));
      copyFileSync(join(fixtureRoot, config.paths.checkPlanRules), join(bare, config.paths.checkPlanRules));
      writeFileSync(join(bare, CONFIG_NAME), JSON.stringify(config));

      mkdirSync(repo);
      const git = (...args) =>
        runOk("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
          encoding: "utf8",
        }).trim();
      const commit = (files) => {
        for (const [file, text] of Object.entries(files)) {
          if (text === null) rmSync(join(repo, file));
          else {
            mkdirSync(dirname(join(repo, file)), { recursive: true });
            writeFileSync(join(repo, file), text);
          }
        }
        git("add", "-A");
        git("commit", "-qm", "c");
        return git("rev-parse", "HEAD");
      };
      const land = () => {
        git("checkout", "-q", "main");
        git("merge", "-q", "--no-ff", "-m", "land", "prd/wave");
        git("checkout", "-q", "prd/wave");
      };
      const planWith = (state) =>
        `# Plan\n\n## Status\n\n| Slice | State |\n| --- | --- |\n| 1 | merged |\n| 2 | ${state} |\n`;
      const PLAN = "plans/wave-plan.md";
      const propose = async (head, branch, { more = [], dir = conf } = {}) => {
        const r = await inside(join(dir, CONFIG_NAME), [
          ...["--propose", "--repo", repo, "--base", "main"],
          ...["--head", head, "--branch", branch, ...more],
        ]);
        expect(r.stderr).toBe("");
        return r.stdout.split("\n").slice(0, 2);
      };

      git("init", "-q", "-b", "main");
      commit({ "README.md": "a\n" });
      git("checkout", "-qb", "prd/wave");
      commit({ [PLAN]: planWith("planned"), "lib/a.mjs": "export {};\n" });
      land();
      commit({ "api/b.ts": "export {};\n" });
      land();

      // A wave touching server code a component test imports runs that test's tier (RISA-1729).
      const SPEC = "web/d.browser.test.tsx";
      commit({ [SPEC]: 'import { d } from "../api/d.ts";\n' });
      land();
      const below = commit({ "api/d.ts": "export {};\n" });
      const [reached, reach] = await propose(below, "prd/wave");
      expect(reached).toBe("components");
      expect(reach).toContain(SPEC);
      // The importers read from the working tree: with the import gone, the wave stays its own.
      writeFileSync(join(repo, SPEC), "export {};\n");
      expect(await propose(below, "prd/wave")).toEqual(["integration", "server code (api/d.ts)"]);
      git("checkout", "--", SPEC);
      // The last of that diff runs the earlier full landing's tier.
      const last = commit({ [PLAN]: planWith("merged") });
      const [tier, why] = await propose(last, "prd/wave");
      expect(tier).toBe("full");
      expect(why).toEqual(lineWith(/\blast wave\b/));
      // A standing topic with no slice left proposes its own wave's diff.
      expect(await propose(last, "prd/wave", { more: ["--standing"] })).toEqual([
        "integration",
        "server code (api/d.ts)",
      ]);

      // A wave changing a browser check runs it, past the cap; one deleting it doesn't (RISA-4738).
      const CHECK = "e2e/a.spec.mjs";
      git("checkout", "-qb", "prd/checks");
      const planned = { "plans/checks-plan.md": planWith("planned") };
      const spec = commit({ ...planned, [CHECK]: "export {};\n", "e2e/fixtures.mjs": "export {};\n" });
      const ran = ["candidate", lineWith("browser check", `(${CHECK})`)];
      expect(await propose(spec, "prd/checks")).toEqual(ran);
      expect(await propose(spec, "hotfix/checks")).toEqual(ran);
      git("checkout", "-q", "main");
      git("merge", "-q", "--no-ff", "-m", "land", "prd/checks");
      git("checkout", "-q", "prd/checks");
      const gone = commit({ [CHECK]: null });
      expect(await propose(gone, "prd/checks")).toEqual(["integration", lineWith("harness", `(${CHECK})`)]);
      git("checkout", "-q", "main");
      git("reset", "-q", "--hard", "HEAD^");
      git("checkout", "-q", "prd/wave");

      // A full wave with a slice left is capped.
      const over = commit({ [PLAN]: planWith("planned"), "lib/c.mjs": "export {};\n" });
      expect(await propose(over, "prd/wave")).toEqual([
        "components",
        lineWith("components", "last wave", "full"),
      ]);
      const own = ["full", lineWith("(lib/c.mjs)")];
      // As today: a hotfix/ branch, data without waveTier.
      expect(await propose(over, "hotfix/wave")).toEqual(own);
      expect(await propose(over, "prd/wave", { dir: bare })).toEqual(own);
      // No plan to read counts as the last.
      const noPlan = commit({ [PLAN]: null });
      expect(await propose(noPlan, "prd/wave")).toEqual(own);
    } finally {
      removeTemp(root);
    }
  });
});

describe("check-plan.mjs --script-tests, on a throwaway repo", () => {
  it("--script-tests picks the front-door test naming a changed command file's word from the repo's route table (RISA-3697)", () => {
    const repo = testTempDir("check-plan-routes-");
    const file = "loops/checks/check-run.ts";
    mkdirSync(join(repo, "loops/commands"), { recursive: true });
    mkdirSync(join(repo, "loops/checks"));
    writeFileSync(join(repo, file), "export const run = () => 0;\n");
    writeFileSync(
      join(repo, "loops/runs-bin.test.mjs"),
      'spawnSync(join(ROOT, "bin", "risa"), ["check"]);\n',
    );
    const table = join(repo, "loops/commands/routes.ts");
    writeFileSync(table, `export const routes = [\n  ts("check", "checks", "${file}"),\n];\n`);
    runOk("git", ["-C", repo, "init", "-q"]);
    runOk("git", ["-C", repo, "add", "."]);
    const run = () =>
      runGroup("node", [CLI, "--script-tests", "--repo", repo], { input: `${file}\n`, encoding: "utf8" })
        .stdout;
    expect(run().split("\n")[1]).toBe("loops/runs-bin.test.mjs");
    rmSync(table);
    expect(run().split("\n")[1]).toBe("");
  });
});

describe("check-plan.mjs --plan on a plan of parts (RISA-4686)", () => {
  it("passes a clean one with no model or budget line; a running topic's hot file, a file of a context it claims, a Repo field and no units each fail", async () => {
    const repo = tempDir("check-plan-parts-");
    try {
      mkdirSync(join(repo, "web"));
      for (const i of [1, 2, 3, 4, 5]) writeFileSync(join(repo, `web/f${i}.js`), "export {};\n");
      writeFileSync(join(repo, "web/hot.js"), "export {};\n");
      mkdirSync(join(repo, "work"));
      writeFileSync(
        join(repo, "work/backlog.md"),
        "# Backlog\n\n## Topics\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| `wick` | — | — | `web/hot.js`, `context:shed` | — |\n\n## Items\n",
      );
      // The claim `context:shed` is that context's modules, by the repo's map (RISA-1908).
      mkdirSync(join(repo, "docs"));
      writeFileSync(
        join(repo, "docs/context-map.json"),
        JSON.stringify({ contexts: [{ name: "shed", purpose: "Tools.", modules: ["web/f5.js"] }] }),
      );
      const git = (...a) =>
        runOk("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]);
      git("init", "-q", "-b", "main");
      git("add", ".");
      git("commit", "-qm", "base");
      git("worktree", "add", "-q", "-b", "topic/wick", join(repo, ".loops/wick"));
      const file = join(repo, "lamp-plan.md");
      const run = (/** @type {string} */ body, needs = "Needs: none\n\n") => {
        writeFileSync(file, `# Plan: lamp\n\n${needs}${body}`);
        return inside(SAMPLE_CONFIG, ["--plan", file]);
      };
      const part = (/** @type {string} */ files, fields = "") =>
        `## Part 1: Lamp\n\n${fields}**Build:** change ${files}.\n\n**Accept:**\n\n- It lights.\n`;
      const clean = await run(part("`web/f1.js`, `web/f2.js`, `web/f3.js`, `web/f4.js`, `lib.sh`"));
      expect(clean.stderr).toBe("");
      expect(clean.status).toBe(0);
      expect(clean.stdout).toContain("1 open part");
      // What it needs of a machine unsaid (RISA-6299): its landing would refuse it.
      const unsaid = await run(part("`web/f1.js`"), "");
      expect(unsaid.status).toBe(1);
      expect(unsaid.stderr).toMatch(/^needs: .*`Needs: none`/m);
      const hot = await run(part("`web/hot.js`"));
      expect(hot.status).toBe(1);
      expect(hot.stderr).toMatch(/^part 1: .*wick/m);
      const claimed = await run(part("`web/f5.js`"));
      expect(claimed.status).toBe(1);
      expect(claimed.stderr).toMatch(/^part 1: names web\/f5\.js, under wick's hot files \(web\/f5\.js\)/m);
      const side = await run(part("`web/f1.js`", "Repo: other\n\n"));
      expect(side.status).toBe(1);
      expect(side.stderr).toMatch(/^error: part 1: .*Repo/m);
      expect((await run("Nothing cut yet.\n")).status).toBe(1);
    } finally {
      removeTemp(repo);
    }
  });
});
