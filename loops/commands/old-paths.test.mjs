// The workshop's scripts as an older release starts them: a dispatcher, a rotation and a lander run them by
// path from the project's pinned release, so each path and command line below is a contract. Each line is
// written out as its starter builds it, never taken from it: a change to both would pass.
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { releaseCommand } from "../sessions/door.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { git, makeRepo, newShEnv } from "../test-support/new-sh-fixture.ts";
import { env as recoverEnv, loops, main, useRecoverRepo } from "../test-support/recover-fixture.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

describe("the workshop's scripts, by an older release's command lines", () => {
  const compileCache = useCompileCache();
  let root = "";
  let repo = "";
  /** @type {Record<string, string | undefined>} */
  let env = {};
  /** CMD ARGS from the main checkout, as a tick runs it. @param {string} cmd @param {string[]} args */
  const run = (cmd, args) => {
    const r = runGroup(cmd, args, { cwd: repo, env, encoding: "utf8" });
    return { status: r.status, stdout: r.stdout, said: `${r.stdout}${r.stderr}` };
  };
  const script = (/** @type {string} */ name) => join(repo, "loops/commands", name);
  const tree = (/** @type {string} */ name) => join(repo, ".loops", name);

  beforeAll(() => {
    root = tempDir("old-paths-");
    repo = join(root, "repo");
    // The tidy clears folders of the machine's too: each is one of this test's own.
    const own = Object.fromEntries(
      ["JOBS_DIR", "ASKS_DIR", "RELEASES_DIR", "TMP_ROOT"].map((n) => [
        `RISA_${n}`,
        join(root, n.toLowerCase()),
      ]),
    );
    env = newShEnv(root, {
      ...own,
      ...compileCache(root),
      HOME: join(root, "home"),
      RISA_MAIN: repo,
      RISA_ASK_NOTIFY: "",
    });
    mkdirSync(join(root, "home"));
    env.RISA_CONFIG = makeRepo(repo, { tool: true });
  });
  afterAll(() => removeTemp(root));

  it("are where a release is asked for them", () => {
    for (const name of ["new.sh", "rm.sh", "tidy-cli.ts"])
      expect(releaseCommand(join(repo, "loops"), name)).toBe(script(name));
  });

  it("new.sh prd <topic> (dispatch/start-door.ts), stack.sh down <name> --if-up (build/handoff-stack.ts), rm.sh <name> --no-registry (dispatch/launch-left.ts)", () => {
    const made = run("bash", [script("new.sh"), "prd", "shelf"]);
    expect(made.status, made.said).toBe(0);
    expect(git(tree("shelf"), "branch", "--show-current")).toBe("prd/shelf");
    const down = run("bash", [script("stack.sh"), "down", "shelf", "--if-up"]);
    expect(down.status, down.said).toBe(0);
    expect(down.stdout).toContain("Stack down for shelf");
    const again = run("bash", [script("stack.sh"), "down", "shelf", "--if-up"]);
    expect([again.status, again.said]).toEqual([0, ""]);
    const gone = run("bash", [script("rm.sh"), "shelf", "--no-registry"]);
    expect(gone.status, gone.said).toBe(0);
    expect(existsSync(tree("shelf"))).toBe(false);
  });

  it("new.sh plan <topic> (commands/start-arms.ts), hotfix <name> (commands/hotfix-arm.ts), review <name> as a program (commands/prototype.ts), and slice <topic> <n> --restart as the lander's `risa slice` hands it on (build/lander-handlers.ts)", () => {
    for (const [kind, name, folder] of [
      ["plan", "mill", "plan-mill"],
      ["hotfix", "leak", "hotfix-leak"],
    ]) {
      const made = run("bash", [script("new.sh"), kind, name]);
      expect(made.status, made.said).toBe(0);
      expect(git(tree(folder), "branch", "--show-current")).toBe(`${kind}/${name}`);
    }
    const review = run(script("new.sh"), ["review", "kit"]);
    expect(review.status, review.said).toBe(0);
    expect(git(tree("review-kit"), "branch", "--show-current")).toBe("review/kit");
    // A slice the lander starts again: its worktree and branch stay.
    mkdirSync(join(repo, "plans"), { recursive: true });
    writeFileSync(
      join(repo, "plans/lathe-plan.md"),
      "# Plan: Lathe\n\n## Slice 1: First\n\nStack: no · Reads: none · Tests: unit\n",
    );
    git(repo, "add", "plans");
    git(repo, "commit", "-q", "-m", "docs: plan lathe");
    git(repo, "branch", "prd/lathe", "dev");
    const first = run("bash", [script("new.sh"), "slice", "lathe", "1"]);
    expect(first.status, first.said).toBe(0);
    const head = git(tree("lathe-1"), "rev-parse", "HEAD");
    const again = run("bash", [script("new.sh"), "slice", "lathe", "1", "--restart"]);
    // The words are taken and the slice's own start is reached: this fixture has no prompt to build, which ends it.
    expect(again.said).toMatch(/prompt\.sh slice lathe 1 exited 1/);
    expect(again.said).not.toMatch(/slice takes|already exists|Preparing worktree/);
    expect(git(tree("lathe-1"), "rev-parse", "HEAD")).toBe(head);
    expect(git(tree("lathe-1"), "branch", "--show-current")).toBe("slice/lathe/1");
  });

  it("rm.sh <name> --no-registry --force (dispatch/launch-left.ts), after a refusal without it", () => {
    expect(run("bash", [script("new.sh"), "prd", "mill"]).status).toBe(0);
    writeFileSync(join(tree("mill"), "wip.txt"), "uncommitted\n");
    expect(run("bash", [script("rm.sh"), "mill", "--no-registry"]).status).toBe(1);
    expect(existsSync(tree("mill"))).toBe(true);
    const forced = run("bash", [script("rm.sh"), "mill", "--no-registry", "--force"]);
    expect(forced.status, forced.said).toBe(0);
    expect(existsSync(tree("mill"))).toBe(false);
  });

  /** What an older release leaves beside a worktree, as literal files: its slot's lease and its session's record, long ended. @param {string} name @param {string} slot @param {string} record */
  const leftBy = (name, slot, record) => {
    for (const dir of [`.slots/${slot}`, ".sessions"]) mkdirSync(tree(dir), { recursive: true });
    writeFileSync(tree(`.slots/${slot}/name`), `${name}\n`);
    writeFileSync(tree(`.sessions/${record}.json`), `${JSON.stringify({ name: record, pid: 999999 })}\n`);
  };

  it("rm.sh <topic>-<n> (dispatch/finish-act.ts), on a slice's worktree, slot, branch and record laid down as an older release leaves them", () => {
    git(repo, "branch", "prd/kit", "dev");
    git(repo, "worktree", "add", "-q", "-b", "slice/kit/1", tree("kit-1"), "prd/kit");
    leftBy("kit-1", "7", "slice-kit-1");
    const r = run("bash", [script("rm.sh"), "kit-1"]);
    expect(r.status, r.said).toBe(0);
    expect(r.stdout).toContain("Removed kit-1 and its branch slice/kit/1 (merged into prd/kit)");
    expect([tree("kit-1"), tree(".slots/7")].map((f) => existsSync(f))).toEqual([false, false]);
    expect(git(repo, "branch", "--list", "slice/kit/1")).toBe("");
    // A slice's record stays, its end written (RISA-3500).
    expect(JSON.parse(readFileSync(tree(".sessions/slice-kit-1.json"), "utf8")).ended).toBeTruthy();
  });

  it("rm.sh <topic> and rm.sh <topic> --replan as a program from the main checkout (sessions/rotate.sh), which reads `Marked <topic> done`", () => {
    const rows = ["fin", "pan"].map((t) => `| \`${t}\` | — | — | — | finished |`).join("\n");
    const registry = `# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n${rows}\n\n## Items\n`;
    const plan =
      "# Plan\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n| 1 | 1 | **landed** in `dev` | abc |\n";
    mkdirSync(join(repo, "plans"), { recursive: true });
    for (const [f, text] of [["backlog.md", registry], ["fin-plan.md", plan], ["pan-plan.md", plan]]) writeFileSync(join(repo, "plans", f), text); // prettier-ignore
    git(repo, "add", "plans");
    git(repo, "commit", "-q", "-m", "chore: the registry");
    for (const [topic, args] of /** @type {[string, string[]][]} */ ([
      ["fin", []],
      ["pan", ["--replan"]],
    ])) {
      git(repo, "worktree", "add", "-q", "-b", `prd/${topic}`, tree(topic), "dev");
      leftBy(topic, topic === "fin" ? "8" : "9", `prd-${topic}`);
      // As rotate.sh starts it: the file itself, never `bash <file>`.
      const r = run(script("rm.sh"), [topic, ...args]);
      expect(r.status, r.said).toBe(0);
      expect(r.stdout).toMatch(new RegExp(`^Marked ${topic} done`, "m"));
      expect([tree(topic), tree(`.sessions/prd-${topic}.json`)].map((f) => existsSync(f))).toEqual([
        false,
        false,
      ]);
      expect(git(repo, "branch", "--list", `prd/${topic}`)).toBe("");
    }
    expect([tree(".slots/8"), tree(".slots/9")].map((f) => existsSync(f))).toEqual([false, false]);
  });

  it("tidy-cli.ts --yes (dispatch/step-tidy.ts)", () => {
    const old = tree("old.txt");
    writeFileSync(old, "scratch\n");
    const at = new Date(Date.now() - 30 * 86_400_000);
    utimesSync(old, at, at);
    const r = run("node", [join(import.meta.dirname, "tidy-cli.ts"), "--yes"]);
    expect(r.status, r.said).toBe(0);
    expect(existsSync(old)).toBe(false);
    // The tick says how a tidy went by its last line (tidyResult).
    expect(r.said.trim().split("\n").at(-1)).toMatch(/^tidy: went through \d+ safe$/);
  });
});

describe("recover.sh, by the watchdog's command line", () => {
  useRecoverRepo();
  it("recover.sh --unattended (dispatch/watchdog.ts) runs as a program, and answers 75 while another recover runs", () => {
    writeFileSync(join(loops, ".recover.lock"), `${process.pid}\n`);
    const r = runGroup(join(main, "loops/commands/recover.sh"), ["--unattended"], {
      cwd: main,
      env: recoverEnv,
      encoding: "utf8",
    });
    rmSync(join(loops, ".recover.lock"));
    expect(r.status, r.stderr).toBe(75);
  });
});
