// `risa tidy` and done PRD rows (RISA-2112): the pure sorter's `registry-archive`
// finding, then tidy-cli.mjs --yes against a throwaway repo with a fictional
// backlog, the real backlog tool archiving (stub hooks, a stub lsof; no session,
// stack or GitHub is touched).
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tidy as sortFacts } from "./tidy.mjs";
import { fixtureTierData, stubHookConfig } from "../test-support/config-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./tidy-cli.mjs", import.meta.url).pathname;
const BACKLOG_CLI = new URL("../../backlog/backlog.mjs", import.meta.url).pathname;

describe("the sorter and done registry rows", () => {
  const row = { flags: [], state: "planned", waiting: 2, notes: "" };
  const done = (/** @type {string} */ topic) => ({ ...row, topic, flags: ["done"], state: "done" });

  it("lists the done rows with no prd/ worktree in one safe finding; one with a worktree is kept", () => {
    const { safe, kept } = sortFacts({
      registry: [done("alpha"), done("beta"), done("gamma"), { ...row, topic: "delta" }],
      prdWorktrees: ["beta", "delta"],
    });
    const found = safe.filter((f) => f.kind === "registry-archive");
    expect(found.map((f) => f.ids)).toEqual([["alpha", "gamma"]]);
    expect(kept.filter((f) => f.kind === "registry-archive").map((f) => f.target)).toEqual(["beta"]);
  });

  it("archives none while the worktrees can't be read", () => {
    const { safe, kept } = sortFacts({ registry: [done("alpha")], prdWorktrees: null });
    expect(safe).toEqual([]);
    expect(kept.map((f) => f.target)).toEqual(["alpha"]);
  });

  it("no done rows, no finding; a planned row with nothing waiting stays an ask", () => {
    const { safe, ask } = sortFacts({
      registry: [{ ...row, topic: "all-in", waiting: 0 }],
      prdWorktrees: [],
    });
    expect(safe).toEqual([]);
    expect(ask.map((a) => `${a.kind} ${a.target}`)).toEqual(["registry all-in"]);
  });
});

// alpha is done with no worktree, beta done with one; gamma is held after alpha;
// delta is planned with nothing waiting (it only looks done).
const BACKLOG = `# Backlog tracker

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`alpha\` | done | — | — | [PRD](alpha-prd.md): **done** |
| \`beta\` | done | — | — | [PRD](beta-prd.md): **done** |
| \`gamma\` | hold | \`alpha\` | — | follows alpha |
| \`delta\` | — | — | — | [plan](delta-plan.md) |

## Items

### B-1 · bug · A gamma thing

- status: triaged
- prd: gamma
`;

describe("tidy-cli.mjs --yes and done registry rows", () => {
  it("archives the done rows with no worktree in one commit, keeping the others and the stored After", () => {
    const root = realpathSync(testTempDir("tidy-rows-"));
    const main = join(root, "repo");
    const bin = join(root, "bin");
    for (const d of [main, bin]) mkdirSync(d, { recursive: true });
    // No process works anywhere; no notifier pops up.
    writeFileSync(join(bin, "lsof"), "#!/bin/sh\nexit 1\n");
    writeFileSync(join(bin, "osascript"), "#!/bin/sh\nexit 0\n");
    for (const f of ["lsof", "osascript"]) chmodSync(join(bin, f), 0o755);
    const git = (/** @type {string[]} */ a) => {
      const g = runGroup("git", ["-C", main, ...a], { encoding: "utf8" });
      if (g.status !== 0) throw new Error(`git ${a.join(" ")}: ${g.stderr}`);
      return String(g.stdout).trim();
    };
    git(["init", "-q", "-b", "dev"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    git(["config", "commit.gpgsign", "false"]);
    /** @type {Record<string, string | undefined>} */
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TRUNK: "dev",
      BACKLOG_BY: "",
      RISA_MAIN: main,
      RISA_JOBS_DIR: join(root, "jobs"),
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_ASKS_DIR: join(root, "asks"),
      RISA_ASK_NOTIFY: "",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_TMP_ROOT: join(root, "tmp"),
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_RELEASES_DIR: join(root, "releases"),
      SAMPLE_STACK_STATE: join(root, "stack-state"),
      SAMPLE_STACK_LOG: join(root, "stack.log"),
    };
    env.RISA_CONFIG = stubHookConfig(main);
    fixtureTierData(main);
    mkdirSync(join(main, "plans"));
    writeFileSync(join(main, "plans/backlog.md"), BACKLOG);
    writeFileSync(join(main, "plans/delta-plan.md"), "# Plan: delta\n");
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git(["add", "."]);
    git(["commit", "-q", "-m", "chore: init"]);
    git(["worktree", "add", "-q", "-b", "prd/beta", join(main, ".loops", "prd-beta")]);

    const r = runGroup(process.execPath, [CLI, "--yes"], { cwd: main, encoding: "utf8", env });
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(r.stdout).toMatch(/^archived 1 done row$/m);

    expect(git(["show", "--name-only", "--format=", "HEAD"]).split("\n").sort()).toEqual([
      "plans/backlog-archive.md",
      "plans/backlog.md",
    ]);
    const listed = runGroup(process.execPath, [BACKLOG_CLI, "prd", "list", "--json"], {
      cwd: main,
      encoding: "utf8",
      env,
    }).stdout.toString();
    expect(JSON.parse(listed).map((/** @type {{ topic: string }} */ x) => x.topic)).toEqual([
      "beta",
      "gamma",
      "delta",
    ]);
    // The held row still names the archived topic in its stored After.
    expect(readFileSync(join(main, "plans/backlog.md"), "utf8")).toMatch(
      /^\| `gamma` \| hold \| `alpha` \|/m,
    );
  });
});
