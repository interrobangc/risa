// Where `pnpm prd check` starts (lib.sh: check_base). A throwaway repo with lib.sh
// copied in; the record is written by hand, as `pnpm prd check` would write it, so
// no check runs here.
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "./test-support/config-fixture.mjs";
import { sharedNames } from "./config/config.ts";
import { ROOT } from "./test-support/test-backlog-files.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { runGroup, runShort, tempDir } from "./test-support/test-temp.mjs";

let repo;
const git = (...a) => {
  const r = runShort("git", ["-C", repo, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (files, msg) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git("add", "-A");
  git("commit", "-qm", msg);
  return git("rev-parse", "HEAD");
};
const record = (line) =>
  writeFileSync(join(git("rev-parse", "--absolute-git-dir"), sharedNames().checked), `${line}\n`);

beforeEach(() => {
  repo = realpathSync(tempDir("check-gate-"));
  git("init", "-q", "-b", "dev");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  git("config", "core.hooksPath", "/dev/null");
  mkdirSync(join(repo, "loops"), { recursive: true });
  copyLoops(repo, { roots: ["loops/config/config.ts"], extra: ["shared/lib.sh"] });
  commit({ "web/a.ts": "1", "README.md": "r" }, "base");
  git("checkout", "-qb", "feature");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("check_base", () => {
  const base = (asked) =>
    runGroup("bash", ["-c", `source loops/shared/lib.sh && check_base "$PWD" ${asked}`], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, TRUNK: "dev" },
    }).stdout.trim();

  it("a quick check with no pass recorded starts where the branch left dev", () => {
    const left = git("rev-parse", "dev");
    commit({ "web/b.ts": "1" }, "work");
    expect(base("quick")).toBe(left);
  });

  it("a quick check starts from a recorded full pass", () => {
    const passed = commit({ "web/b.ts": "1" }, "work");
    record(`${passed} full`);
    commit({ "web/c.ts": "1" }, "more");
    expect(base("quick")).toBe(passed);
  });

  it("a slice starts where it left its PRD branch, whatever is recorded", () => {
    git("checkout", "-qb", "prd/topic");
    const left = commit({ "web/p.ts": "1" }, "prd work");
    git("checkout", "-qb", "slice/topic/1");
    const mine = commit({ "web/s.ts": "1" }, "slice work");
    record(`${mine} full`);
    commit({ "web/t.ts": "1" }, "more");
    expect(base("slice")).toBe(left);
  });
});

describe("slice_own_changes", () => {
  // The files a slice check lists: check_base's slice base, the diff since it, then
  // slice_own_changes (prd.sh's check case and check-hook.sh run the same).
  const listed = () =>
    runGroup(
      "bash",
      [
        "-c",
        'source loops/shared/lib.sh && base=$(check_base "$PWD" slice) && git diff --name-only "$base" HEAD | slice_own_changes "$PWD" "$base"',
      ],
      { cwd: repo, encoding: "utf8", env: { ...process.env, TRUNK: "dev" } },
    ).stdout.trim();
  const slice = () => {
    git("checkout", "-qb", "prd/topic", "dev");
    commit({ "web/p.ts": "1" }, "prd work");
    git("checkout", "-qb", "slice/topic/1");
  };
  const merge = (...more) =>
    runGroup("git", ["-C", repo, "merge", "--no-ff", "-q", "-m", "merge dev", ...more, "dev"]);

  it("a slice that merged a trunk commit lists only its own files", () => {
    slice();
    commit({ "web/a.ts": "2" }, "slice work");
    git("checkout", "-q", "dev");
    commit({ "web/b.ts": "1" }, "trunk work");
    git("checkout", "-q", "slice/topic/1");
    expect(merge().status).toBe(0);
    expect(git("diff", "--name-only", "prd/topic", "HEAD")).toContain("web/b.ts");
    expect(listed()).toBe("web/a.ts");
  });

  it("a slice that merged no trunk lists the diff since its base, as before", () => {
    slice();
    commit({ "web/a.ts": "2", "web/c.ts": "1" }, "slice work");
    commit({ "web/c.ts": "2", "web/d.ts": "1" }, "more");
    expect(listed()).toBe(git("diff", "--name-only", "prd/topic", "HEAD"));
    expect(listed()).toBe("web/a.ts\nweb/c.ts\nweb/d.ts");
  });

  it("a conflict resolved in the merge still lists that file", () => {
    slice();
    commit({ "web/a.ts": "slice\n" }, "slice work");
    git("checkout", "-q", "dev");
    commit({ "web/a.ts": "trunk\n", "web/b.ts": "1" }, "trunk work");
    git("checkout", "-q", "slice/topic/1");
    expect(merge().status).not.toBe(0);
    commit({ "web/a.ts": "both\n" }, "merge dev");
    expect(listed()).toBe("web/a.ts");
  });

  it("a merge that edits a file only the trunk changed lists that file", () => {
    slice();
    commit({ "web/c.ts": "1" }, "slice work");
    git("checkout", "-q", "dev");
    commit({ "web/a.ts": "renamed\n", "web/b.ts": "1" }, "trunk work");
    git("checkout", "-q", "slice/topic/1");
    expect(merge("--no-commit").status).toBe(0);
    commit({ "web/a.ts": "renamed, and the slice's call fixed\n" }, "merge dev");
    expect(git("rev-list", "--parents", "-n", "1", "HEAD").split(" ")).toHaveLength(3);
    expect(listed()).toBe("web/a.ts\nweb/c.ts");
  });
});

describe("changed-list.ts", () => {
  // check-hook.sh's related_tests for a slice that merged the trunk: a real
  // `vitest list --changed <list> --experimental.vcsProvider` run in the fixture.
  it("a changed module in the list selects the tests importing it, and no other", () => {
    copyLoops(repo, { roots: ["loops/changed-list.ts"] });
    commit(
      {
        "src/m.mjs": "export const m = 1;\n",
        "src/m.test.mjs":
          'import { m } from "./m.mjs";\nimport { test } from "vitest";\ntest("m", () => {});\n',
        "src/other.mjs": "export const o = 1;\n",
        "src/other.test.mjs":
          'import { o } from "./other.mjs";\nimport { test } from "vitest";\ntest("o", () => {});\n',
        "vitest.config.mjs": "export default {};\n",
      },
      "modules",
    );
    const list = join(repo, "changed.txt");
    writeFileSync(list, "src/m.mjs\n");
    const vitest = join(ROOT, "node_modules", "vitest", "vitest.mjs");
    const r = runGroup(
      process.execPath,
      [
        vitest,
        "list",
        "--filesOnly",
        "--changed",
        list,
        "--experimental.vcsProvider",
        join(repo, "loops", "changed-list.ts"),
      ],
      { cwd: repo, encoding: "utf8", limit: 60 },
    );
    expect(r.stderr).not.toMatch(/Error/);
    expect(r.stdout.trim().split("\n")).toEqual(["src/m.test.mjs"]);
  });
});
