// ./rm.sh when one of its fronts fails (rewrite-workshop-20): a front's failure is never read as its answer.
// Before the removal the script ends with nothing removed; after it, nothing more is skipped than what failed,
// and rm ends non-zero where the shell's own step ended it. Each front is broken in the fixture's copy.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { git, makeRepo, newShEnv } from "../test-support/new-sh-fixture.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { lineWith } from "../test-support/line-with.ts";

const compileCache = useCompileCache();

describe("rm.sh, a front of its own failing", () => {
  let root = "";
  let repo = "";
  /** @type {Record<string, string | undefined>} */
  let env = {};
  const tree = (/** @type {string} */ name) => join(repo, ".loops", name);
  const rm = (/** @type {string[]} */ ...args) => {
    const r = runGroup("bash", [join(repo, "loops/commands/rm.sh"), ...args], {
      cwd: repo,
      env,
      encoding: "utf8",
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  /** The fixture's copy of FILE (a path from loops/) as CHANGE makes it, for RUN; then as it was. @template T @param {string} file @param {(text: string) => string} change @param {() => T} run */
  const broken = (file, change, run) => {
    const path = join(repo, "loops", file);
    const was = readFileSync(path, "utf8");
    expect(change(was), file).not.toBe(was);
    writeFileSync(path, change(was));
    try {
      return run();
    } finally {
      writeFileSync(path, was);
    }
  };
  const thrown = (/** @type {string} */ text) => `throw new Error("broken on purpose");\n${text}`;
  /** A worktree NAME on BRANCH from FROM, with the slot and record an older release leaves. @param {string} name @param {string} branch @param {string} from @param {string} slot @param {string} record */
  const laid = (name, branch, from, slot, record) => {
    git(repo, "worktree", "add", "-q", "-b", branch, tree(name), from);
    for (const dir of [`.slots/${slot}`, ".sessions"]) mkdirSync(tree(dir), { recursive: true });
    writeFileSync(tree(`.slots/${slot}/name`), `${name}\n`);
    writeFileSync(tree(`.sessions/${record}.json`), `${JSON.stringify({ name: record, pid: 999999 })}\n`);
  };
  const there = (/** @type {string[]} */ ...paths) => paths.map((p) => existsSync(tree(p)));
  const record = (/** @type {string} */ name) =>
    JSON.parse(readFileSync(tree(`.sessions/${name}.json`), "utf8"));

  beforeAll(() => {
    root = tempDir("rm-fronts-");
    repo = join(root, "repo");
    env = newShEnv(root, {
      ...compileCache(root),
      HOME: join(root, "home"),
      RISA_MAIN: repo,
      RISA_MACHINE_CONFIG: "",
    });
    mkdirSync(join(root, "home"));
    env.RISA_CONFIG = makeRepo(repo, { tool: true });
    git(repo, "branch", "prd/kit", "dev");
  });
  afterAll(() => removeTemp(root));

  it("the checks that throw end rm before anything is removed or marked", () => {
    laid("mill", "prd/mill", "dev", "2", "prd-mill");
    const r = broken("commands/rm-checks.ts", thrown, () => rm("mill", "--no-registry"));
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain("broken on purpose");
    expect(r.stdout).toBe("");
    expect(there("mill", ".slots/2", ".sessions/prd-mill.json")).toEqual([true, true, true]);
    expect(record("prd-mill").removing).toBeUndefined();
    expect(git(repo, "branch", "--list", "prd/mill")).not.toBe("");
  });

  it("the checks that end well and say nothing of the worktree remove nothing", () => {
    laid("quiet", "prd/quiet", "dev", "3", "prd-quiet");
    // No branch, no record, no path: what git then refuses is the script's end, the worktree as it was.
    const r = broken(
      "commands/rm-checks.ts",
      () => "process.exit(7);\n",
      () => rm("quiet", "--no-registry"),
    );
    expect(r.status, r.stderr).toBe(7);
    expect(there("quiet", ".slots/3", ".sessions/prd-quiet.json")).toEqual([true, true, true]);
  });

  it("the checks that end well with half an answer remove nothing", () => {
    laid("half", "prd/half", "dev", "10", "prd-half");
    const stub =
      'import { writeSync } from "node:fs";\nwriteSync(3, "branch=prd/half\\nrecord=prd-half\\n");\n';
    const r = broken(
      "commands/rm-checks.ts",
      () => stub,
      () => rm("half", "--no-registry"),
    );
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toEqual(lineWith(/^rm: rm-checks\.ts/));
    expect(there("half", ".slots/10", ".sessions/prd-half.json")).toEqual([true, true, true]);
    expect(record("prd-half").removing).toBeUndefined();
  });

  it("a side's slice folders that can't be read end rm with the home's worktree kept", () => {
    laid("far", "prd/far", "dev", "4", "prd-far");
    const facts = [
      "branch=prd/far",
      "record=prd-far",
      "checked=1",
      `side=side\t${root}/none\tx-far\t${root}/none/.loops/x-far\t${root}/none/risa.json`,
    ];
    const stub = `import { writeSync } from "node:fs";\nif (process.argv[2] === "side-dirs") {\n  console.error("side-dirs broken on purpose");\n  process.exit(1);\n}\nwriteSync(3, ${JSON.stringify(`${facts.join("\n")}\n`)});\n`;
    const r = broken(
      "commands/rm-checks.ts",
      () => stub,
      () => rm("far", "--no-registry"),
    );
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain("side-dirs broken on purpose");
    expect(r.stdout).not.toContain("Removed");
    expect(there("far", ".slots/4", ".sessions/prd-far.json")).toEqual([true, true, true]);
  });

  it("a side's rm that reads its stdin takes none of the side's other slice folders", () => {
    laid("wide", "prd/wide", "dev", "10", "prd-wide");
    const log = join(root, "sides.log");
    const side = `side=side\t${repo}\tx-wide\t${root}/none\t${env.RISA_CONFIG}`;
    // The home's answer names a side; each of the side's own rm reads all of its stdin, as a hook of its may.
    const stub = `import { appendFileSync, readFileSync, writeSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "side-dirs") console.log("x-wide-1\\nx-wide-2");
else {
  const name = args[args.indexOf("--name") + 1];
  if (name === "wide") writeSync(3, ${JSON.stringify(`branch=prd/wide
record=prd-wide
checked=1
${side}
`)});
  else {
    try {
      readFileSync(0);
    } catch {}
    appendFileSync(${JSON.stringify(log)}, name + "\\n");
    writeSync(3, "gone=1\\nbranch=\\nrecord=\\nchecked=1\\n");
  }
}
`;
    const r = broken(
      "commands/rm-checks.ts",
      () => stub,
      () => rm("wide", "--no-registry"),
    );
    expect(readFileSync(log, "utf8"), r.stderr).toBe("x-wide-1\nx-wide-2\n");
  });

  it("folders that can't be listed end the checks: no list is never read as no folders", async () => {
    const { siblingsOf } = await import("./rm-first.ts");
    const { Ended } = await import("./rm-read.ts");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("PATH", join(root, "nowhere"));
    try {
      expect(() => siblingsOf(tree(""))).toThrow(Ended);
      expect(said.mock.calls.join("")).toMatch(
        /^rm: couldn't list the folders in .*\.loops \(spawnSync bash ENOENT\)$/,
      );
    } finally {
      vi.unstubAllEnvs();
      said.mockRestore();
    }
    expect(siblingsOf(tree(""), "no-such-").map((s) => s.name)).toEqual(["no-such-*"]);
  });

  it("a side's slice folders that can't be read say so in words of their own: an earlier side may be gone", () => {
    const r = runGroup(
      process.execPath,
      [join(repo, "loops/commands/rm-checks.ts"), "side-dirs", "p", "far", "x-far", join(root, "none")],
      { cwd: repo, env, encoding: "utf8" },
    );
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toMatch(
      /^rm: a side's slice folders couldn't be read \(.*\); the sides not yet removed stay\n$/,
    );
    expect(r.stderr).not.toContain("nothing was removed");
    expect(r.stdout).toBe("");
  });

  it("a slot that can't be released ends rm once the worktree is gone, its record kept, as the shell's release did", () => {
    laid("held", "prd/held", "dev", "5", "prd-held");
    const fails = (/** @type {string} */ text) =>
      text.replace(
        "export function releaseSlot(loops: string, name: string) {",
        (m) => `${m}\n  throw new Error("broken on purpose");`,
      );
    const r = broken("build/slots.ts", fails, () => rm("held", "--no-registry"));
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain("broken on purpose\nslot-front.ts release held: failed (exit 1)\n");
    expect(r.stdout).not.toContain("Removed");
    expect(there("held", ".slots/5", ".sessions/prd-held.json")).toEqual([false, true, true]);
    expect(git(repo, "branch", "--list", "prd/held")).not.toBe("");
  });

  it("the steps after the removal that throw fail nothing: the record goes and the branch gets its fate", () => {
    laid("kit-1", "slice/kit/1", "prd/kit", "6", "slice-kit-1");
    const r = broken("commands/rm-steps.ts", thrown, () => rm("kit-1"));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      "rm: kit-1's steps after its removal stopped part way (commands/rm-steps.ts, exit 1)",
    );
    expect(r.stdout).toContain("Removed kit-1 and its branch slice/kit/1 (merged into prd/kit)");
    expect(there("kit-1")).toEqual([false]);
    expect(git(repo, "branch", "--list", "slice/kit/1")).toBe("");
  });

  it("a step that throws before a slice's fate leaves the fate to the script, which asks it", () => {
    laid("kit-2", "slice/kit/2", "prd/kit", "7", "slice-kit-2");
    const fails = (/** @type {string} */ text) =>
      text.replace('  if (steps["slice-end"]) {', (m) => `  throw new Error("broken on purpose");\n${m}`);
    const r = broken("commands/rm-steps.ts", fails, () => rm("kit-2"));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toBe("broken on purpose\n");
    expect(r.stdout).toContain("Removed kit-2 and its branch slice/kit/2 (merged into prd/kit)");
    expect(there("kit-2", ".slots/7")).toEqual([false, false]);
    expect(git(repo, "branch", "--list", "slice/kit/2")).toBe("");
  });

  it("a removed branch takes origin's copy with it when origin has nothing past it, a dropped tail's too, and keeps one with more (RISA-4171)", async () => {
    const { runFate } = await import("./rm-fate.ts");
    const origin = join(root, "origin-fate.git");
    expect(runGroup("git", ["init", "-q", "--bare", "-b", "dev", origin]).status).toBe(0);
    git(repo, "remote", "add", "origin", origin);
    const said = vi.spyOn(console, "log").mockImplementation(() => {});
    const onOrigin = (/** @type {string} */ b) =>
      git(repo, "ls-remote", "--heads", "origin", `refs/heads/${b}`);
    const commit = (/** @type {string} */ b, /** @type {string} */ m) => {
      git(repo, "checkout", "-q", b);
      git(repo, "commit", "-q", "--allow-empty", "-m", m);
      git(repo, "checkout", "-q", "dev");
    };
    try {
      git(repo, "push", "-q", "origin", "dev");
      // Merged, pushed as it is: both go.
      git(repo, "branch", "prd/pier", "dev");
      git(repo, "push", "-q", "origin", "prd/pier");
      expect(runFate({ main: repo, name: "pier", branch: "prd/pier", parent: "dev" })).toBe(0);
      expect(onOrigin("prd/pier")).toBe("");
      // A dropped tail the dispatcher pushed one commit short of: origin's earlier commit is within it, and goes.
      git(repo, "branch", "prd/jetty", "dev");
      commit("prd/jetty", "docs: plan, pushed");
      git(repo, "push", "-q", "origin", "prd/jetty");
      commit("prd/jetty", "docs: plan, not pushed");
      const tail = { "drop-tail": "empty", "tail-n": "2", "mark-done": "jetty" };
      expect(runFate({ main: repo, name: "jetty", branch: "prd/jetty", parent: "dev", ...tail })).toBe(0);
      expect(git(repo, "branch", "--list", "prd/jetty")).toBe("");
      expect(onOrigin("prd/jetty")).toBe("");
      // Origin holds a commit the removed branch never had: kept, and said.
      git(repo, "branch", "prd/wharf", "dev");
      commit("prd/wharf", "feat: another machine's");
      git(repo, "push", "-q", "origin", "prd/wharf");
      git(repo, "branch", "-f", "prd/wharf", "dev");
      commit("prd/wharf", "docs: this machine's");
      expect(runFate({ main: repo, name: "wharf", branch: "prd/wharf", parent: "dev", ...tail })).toBe(0);
      expect(onOrigin("prd/wharf")).not.toBe("");
      expect(said.mock.calls.join("\n")).toContain("Kept origin/prd/wharf");
    } finally {
      said.mockRestore();
      git(repo, "remote", "remove", "origin");
    }
  });

  it("a fate with no row left reads no tool name: a config that won't load fails nothing once the branch is gone", async () => {
    const { runFate } = await import("./rm-fate.ts");
    const { toolCmd } = await import("../config/config.ts");
    const fails = () => {
      throw new Error("no config");
    };
    const names = [vi.spyOn(toolCmd, "prd", "get"), vi.spyOn(toolCmd, "backlog", "get")];
    for (const n of names) n.mockImplementation(fails);
    const said = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      git(repo, "branch", "prd/quay", "dev");
      expect(runFate({ main: repo, name: "quay", branch: "prd/quay", parent: "dev" })).toBe(0);
      expect(said.mock.calls.join("")).toEqual(lineWith(/^Removed quay\b/, "prd/quay", "dev"));
      expect(git(repo, "branch", "--list", "prd/quay")).toBe("");
      // A row left is where they are read, as the script's two lines read them.
      expect(() => runFate({ main: repo, name: "quay", branch: "", parent: "dev", "row-left": "1" })).toThrow(
        "no config",
      );
    } finally {
      for (const n of [...names, said]) n.mockRestore();
    }
  });

  it.each([
    ["a topic's", "bay", "prd/bay", "dev", ["--no-registry"]],
    ["a slice's", "kit-3", "slice/kit/3", "prd/kit", []],
  ])("%s fate that throws ends rm non-zero with the branch left as it is", (_, name, branch, from, args) => {
    laid(name, branch, from, name === "bay" ? "8" : "9", name === "bay" ? "prd-bay" : "slice-kit-3");
    const r = broken("commands/rm-fate.ts", thrown, () => rm(name, ...args));
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain("broken on purpose");
    expect(r.stdout).not.toContain("Removed");
    expect(there(name)).toEqual([false]);
    expect(git(repo, "branch", "--list", branch)).not.toBe("");
  });
});
