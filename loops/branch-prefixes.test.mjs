// The branch prefixes come from the config everywhere: the sample project names its
// kinds topic/, part/, draft/ and quick/ (not prd/, slice/, plan/, hotfix/), and
// the scripts that read a branch's kind honour them, in Node and in bash.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prdOf } from "./testing/check-times.ts";
import { worktreeKind } from "./dispatch/dispatch-pick.ts";
import { parentOf } from "./commands/inventory-facts.ts";
import { classify } from "./commands/inventory.ts";
import { branchKind } from "./cost/metrics.ts";
import { sessionOfBranch } from "./dispatch/resume-decision.ts";
import { topicOfBranch } from "./landing/run-log.ts";
import { makeRepo, SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { protectedBranches } from "./commands/tidy.ts";
import { tempDir } from "./test-support/test-temp.mjs";

const HERE = import.meta.dirname;

describe("the Node modules, on the sample project's prefixes", () => {
  const before = process.env.RISA_CONFIG;
  beforeAll(() => {
    process.env.RISA_CONFIG = SAMPLE_CONFIG;
  });
  afterAll(() => {
    if (before === undefined) delete process.env.RISA_CONFIG;
    else process.env.RISA_CONFIG = before;
  });

  it("reads a branch's kind and topic by the config's prefixes, not the built-in ones", () => {
    expect(["part/x/2", "topic/x", "draft/x", "quick/x", "slice/x/2", "prd/x"].map(topicOfBranch)).toEqual([
      "x",
      "x",
      "x",
      "x",
      "",
      "",
    ]);
    expect(["topic/x", "draft/x", "prd/x", "plan/x"].map(sessionOfBranch)).toEqual([
      "prd-x",
      "plan-x",
      null,
      null,
    ]);
    expect([worktreeKind("draft/x"), worktreeKind("plan/x")]).toEqual([{ kind: "plan", topic: "x" }, null]);
    expect(["quick/x", "part/x/1", "hotfix/x"].map(branchKind)).toEqual(["hotfix", "slice", "other"]);
    expect(prdOf({ branch: "part/x/1", worktree: "w" })).toBe("x");
    expect([parentOf("part/x/1"), parentOf("topic/x"), parentOf("slice/x/1")]).toEqual([
      "topic/x",
      "main",
      "main",
    ]);
    expect(classify({ branch: "topic/x" }).class).toBe("prd");
    expect(classify({ branch: "part/x/1", merged: true }).class).toBe("merged");
    expect(classify({ branch: "prd/x" }).why).toBe(
      "prd/x isn't a topic/, draft/ or part/ branch: nothing to bring back",
    );
    expect(protectedBranches()).toEqual(["main", "release"]);
  });
});

describe("the bash scripts, on the sample project's prefixes", () => {
  let root, main;
  const env = { ...process.env };
  delete env.RISA_CONFIG;
  const git = (cwd, ...a) =>
    execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const sh = (cwd, script, ...a) => {
    const r = spawnSync(
      script.endsWith(".sh") ? "bash" : process.execPath,
      [join(main, "loops", script), ...a],
      { cwd, encoding: "utf8", env },
    );
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  beforeAll(() => {
    root = realpathSync(tempDir("prefixes-"));
    main = join(root, "main");
    makeRepo(main);
    git(main, "worktree", "add", "-q", "-b", "topic/x", join(main, ".loops/x"));
    git(main, "worktree", "add", "-q", "-b", "part/x/1", join(main, ".loops/x-1"), "topic/x");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("the sample repo has the scripts, not their tests", () => {
    expect(existsSync(join(main, "loops/shared/lib.sh"))).toBe(true);
    expect(existsSync(join(main, "loops/config/config.test.mjs"))).toBe(false);
  });

  it("pr takes the PRD and hotfix kinds and refuses a draft by their prefixes", () => {
    expect(sh(main, "landing/pr.sh", "draft/x")).toMatchObject({
      status: 1,
      out: expect.stringContaining("lands locally"),
    });
    expect(sh(main, "landing/pr.sh", "prd/x").out).toContain("prd/x: pr takes a topic/ or quick/ branch");
  });

  it("prd's help names the branches by their prefixes", () => {
    const runs = ["help", "land", "check"].map((w) =>
      w === "help" ? sh(main, "commands/cli.ts", w) : sh(main, "commands/cli.ts", w, "--help"),
    );
    expect(runs.map((r) => r.status)).toEqual([0, 0, 0]);
    const out = runs.map((r) => r.out).join("");
    expect(out).toContain("land quick/<name> --pr|--local");
    expect(out).toContain("land draft/<topic>");
    expect(out).toContain("On a part/ branch that is all");
    expect(out).not.toMatch(/(?<![\w-])(prd|slice|plan|hotfix)\/</);
    expect(out).not.toMatch(/(?<![\w-])(prd|slice|plan|hotfix)\/ (branch|worktree)/);
  });

  it("prd's help prints its backticked words verbatim, with nothing on stderr (B-766)", () => {
    const runs = ["plan", "wait", "inbox"].map((w) =>
      spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), w, "--help"], {
        cwd: main,
        encoding: "utf8",
        env,
      }),
    );
    const r = {
      status: Math.max(...runs.map((x) => x.status ?? 1)),
      stderr: runs.map((x) => x.stderr).join(""),
      stdout: runs.map((x) => x.stdout).join(""),
    };
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("a `design-fable` row's planner");
    expect(r.stdout).toContain("never `pgrep -f`");
    expect(r.stdout).toMatch(/\(\$[A-Z]+_INBOX_DIR,/); // the variable printed, not expanded
    expect(r.stdout).not.toContain("${");
  });

  it("rotate finds a PRD worktree, and refuses a slice's shell, by their prefixes", () => {
    expect(sh(main, "sessions/rotate.sh", "y").out).toContain("rotate: no PRD worktree for y");
    expect(sh(main, "sessions/rotate.sh", "y").out).toContain("on topic/y)");
    expect(sh(join(main, ".loops/x-1"), "sessions/rotate.sh", "--self").out).toContain(
      "refused on a slice branch",
    );
  });

  it("rm refuses a PRD worktree while its slice worktree is left", () => {
    expect(sh(main, "commands/rm.sh", "x").out).toContain("slice worktree x-1 still exists");
  });

  it("slice_merged reads a slice by its prefix and finds it merged into its PRD branch", () => {
    const slice = join(main, ".loops/x-1");
    writeFileSync(join(slice, "a.txt"), "a\n");
    git(slice, "add", "a.txt");
    git(slice, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "-m", "feat: a");
    const merged = () =>
      spawnSync(
        "bash",
        ["-c", `source "${join(main, "loops/commands/stack-lib.sh")}" && slice_merged "$1"`, "_", slice],
        {
          cwd: main,
          env,
        },
      ).status;
    expect(merged()).toBe(1);
    git(
      join(main, ".loops/x"),
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "merge",
      "-q",
      "--no-ff",
      "--no-verify",
      "-m",
      "m",
      "part/x/1",
    );
    expect(merged()).toBe(0);
  });

  it("the slice check on a part/ branch runs nothing when the check plan fails", () => {
    const slice = join(main, ".loops/x-1");
    const tiers = join(main, "tools/tiers.json");
    const good = readFileSync(tiers, "utf8");
    // The check plan reads the tier data through the core's reader in ci.
    mkdirSync(join(main, "ci"), { recursive: true });
    copyFileSync(join(HERE, "../ci/tier-data.mjs"), join(main, "ci/tier-data.mjs"));
    writeFileSync(tiers, "not json");
    try {
      const r = sh(slice, "commands/cli.ts", "check", "--quick", "t");
      expect(r.status).not.toBe(0);
      expect(r.out).toMatch(/check-plan: .*tiers\.json: can't read the tier data/);
      expect(r.out).toContain("no check ran");
      expect(r.out).not.toContain("The  check");
    } finally {
      writeFileSync(tiers, good);
    }
  });

  it("the check tells a git diff that fails from a check plan that fails", () => {
    const bin = join(root, "fake-bin");
    mkdirSync(bin, { recursive: true });
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    // git fails only on the check's own diff of the changed names.
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncase " $* " in *" diff --name-only "*) echo "fatal: a broken diff" >&2; exit 128 ;; esac\nexec '${real}' "$@"\n`,
      { mode: 0o755 },
    );
    const r = spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), "check", "--quick", "t"], {
      cwd: join(main, ".loops/x-1"),
      encoding: "utf8",
      env: { ...env, PATH: `${bin}:${env.PATH}` },
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("check: git couldn't list the changes since");
    expect(r.stderr).not.toContain("the check plan (check-plan.mjs) failed");
  });
});
