// The line check on throwaway repos, through its CLI: a new code file over the limit
// warns and passes, committed or not, as does an existing one pushed past it; one already
// over is left alone, Markdown is not counted, a repo with no trunk skips, and follow-ups
// names the new and pushed-past files, never one already over. The limit is the default 600 (the sample
// project's config, which sets none; its trunk is main).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fileSplits } from "./line-limit.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const SCRIPT = fileURLToPath(new URL("./line-limit.ts", import.meta.url));
const { RISA_CONFIG: _config, RISA_CONFIG_FOUND: _found, ...BASE_ENV } = process.env;
const ENV = {
  ...BASE_ENV,
  // A config of its own: a child of the checkout's tool with none refuses (RISA-4212).
  RISA_CONFIG: SAMPLE_CONFIG,
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

/** Git in REPO through a process group of its own; a failure throws. */
const git = (repo, ...args) => {
  const r = runGroup("git", ["-C", repo, ...args], { encoding: "utf8", env: ENV, limit: 30 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${String(r.stderr ?? "").trim()}`);
  return String(r.stdout ?? "").trim();
};

const lines = (n) => Array.from({ length: n }, (_, i) => `const x${i} = ${i};\n`).join("");

/** Write FILES (path -> content) in REPO and commit them as MESSAGE. */
const commit = (repo, files, message) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
};

/** A repo on `main` with FILES, then a branch `work` checked out with CHANGES. */
const repoWith = (files, changes) => {
  const repo = testTempDir("risa-line-limit-");
  git(repo, "init", "-q", "-b", "main");
  const base = commit(repo, { "README.md": "trunk\n", ...files }, "trunk");
  git(repo, "checkout", "-q", "-b", "work");
  const head = commit(repo, changes, "work");
  return { repo, base, head };
};

const run = (repo, ...args) =>
  runGroup("node", [SCRIPT, ...args], { cwd: repo, encoding: "utf8", env: ENV, limit: 60 });

describe("line-limit.ts check", () => {
  it("warns on a new code file over the limit and passes", () => {
    const { repo } = repoWith({}, { "loops/big.mjs": lines(700) });
    const r = run(repo);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("loops/big.mjs: 700 lines");
  });

  it("warns on an untracked new file over the limit, not yet committed, and passes", () => {
    const { repo } = repoWith({}, { "notes.txt": "x\n" });
    writeFileSync(join(repo, "fresh.mjs"), lines(700));
    const r = run(repo);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("fresh.mjs: 700 lines");
  });

  it("warns on an existing file pushed past the limit and passes", () => {
    const { repo } = repoWith({ "loops/grow.test.mjs": lines(550) }, { "loops/grow.test.mjs": lines(650) });
    const r = run(repo);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("loops/grow.test.mjs: 650 lines");
  });

  it("names .mts and .tsx files pushed past the limit", () => {
    const { repo } = repoWith(
      { "types/a.d.mts": lines(550), "ui/b.tsx": lines(550) },
      { "types/a.d.mts": lines(650), "ui/b.tsx": lines(650) },
    );
    const r = run(repo);
    expect(r.stdout).toContain("types/a.d.mts: 650 lines");
    expect(r.stdout).toContain("ui/b.tsx: 650 lines");
  });

  it("leaves a file already over the limit alone", () => {
    const { repo } = repoWith({ "bin/old.sh": lines(900) }, { "bin/old.sh": lines(950) });
    const r = run(repo);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("bin/old.sh");
  });

  it("counts a renamed file against its old path, not as new", () => {
    const { repo } = repoWith({ "loops/a.ts": lines(900) }, { "notes.txt": "x\n" });
    git(repo, "mv", "loops/a.ts", "loops/b.ts");
    git(repo, "commit", "-q", "-m", "rename");
    const r = run(repo);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("loops/b.ts");
  });

  it("ignores Markdown over the limit", () => {
    const { repo } = repoWith({}, { "docs/long.md": lines(900) });
    const r = run(repo);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("docs/long.md");
  });

  it("skips with one line in a repo with no trunk", () => {
    const repo = testTempDir("risa-line-limit-");
    git(repo, "init", "-q", "-b", "work");
    commit(repo, { "loops/big.mjs": lines(700) }, "only");
    const r = run(repo);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("skipped");
    expect(r.stdout.trim().split("\n")).toHaveLength(1);
  });
});

describe("line-limit.ts follow-ups", () => {
  it("prints the new and pushed-past paths, not one already over", () => {
    const { repo, base, head } = repoWith(
      { "loops/grow.mjs": lines(550), "loops/old.mjs": lines(900) },
      { "loops/grow.mjs": lines(650), "loops/old.mjs": lines(950), "loops/new.mjs": lines(700) },
    );
    const r = run(repo, "follow-ups", "--base", base, "--head", head, "--repo", repo);
    expect(r.status).toBe(0);
    expect(r.stdout.trim().split("\n").sort()).toEqual(["loops/grow.mjs", "loops/new.mjs"]);
  });
});

describe("line-limit.ts errors", () => {
  it("prints an error that isn't git's as its own, not as a git failure", () => {
    const { repo, base, head } = repoWith({}, { "risa.json": "{}\n", ".risa/config.json": "{}\n" });
    const r = run(repo, "follow-ups", "--base", base, "--head", head, "--repo", repo);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("two project configs");
    expect(r.stderr).not.toContain("git failed");
  });
});

describe("fileSplits", () => {
  /** fileSplits on a repo pushing loops/a.mjs past the limit, the backlog holding ITEMS. */
  const splitWith = (items) => {
    const pkg = JSON.stringify({ scripts: { "lines:check": "node line-limit.mjs" } });
    const { repo, base, head } = repoWith(
      { "package.json": pkg, "loops/a.mjs": lines(550) },
      { "loops/a.mjs": lines(650) },
    );
    const added = [];
    const stub = (args) => {
      if (args[0] === "list") return { status: 0, stdout: JSON.stringify(items), stderr: "" };
      added.push(args[2]);
      return { status: 0, stdout: "", stderr: "" };
    };
    const result = fileSplits({ repo, base, head, limit: 600, topic: "t", run: stub });
    return { ...result, added };
  };

  it("matches an open split by its path whole, and only while open", () => {
    const bak = splitWith([{ title: "Split loops/a.mjs.bak: pushed past", status: "todo" }]);
    expect(bak.filed).toEqual(["loops/a.mjs"]);
    expect(bak.added).toHaveLength(1);
    const open = splitWith([{ title: "Split loops/a.mjs: pushed past", status: "todo" }]);
    expect(open.skipped).toEqual(["loops/a.mjs"]);
    expect(open.added).toHaveLength(0);
    const landed = splitWith([{ title: "Split loops/a.mjs: pushed past", status: "landed" }]);
    expect(landed.filed).toEqual(["loops/a.mjs"]);
  });
});
