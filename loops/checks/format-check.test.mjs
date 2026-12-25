// format-check.ts, the format step, in a throwaway repo's worktree: an unformatted store
// plan copy, untracked and listed in the repo's info/exclude, passes the check; a tracked
// unformatted Markdown file still fails it (RISA-1246). `--write` repeats until the files
// settle, at most 3 passes, and names a format that never does (RISA-1355). The repo's own
// .gitignore covers Vitest's default JSON output, so the check skips it (RISA-2244).
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  formatAll,
  formatTargets,
  MAX_WRITE_PASSES,
  prettierFormat,
  runFormat,
  shardsOf,
  UNSTABLE_MESSAGE,
} from "./format-check.ts";

const SCRIPT = fileURLToPath(new URL("./format-check.ts", import.meta.url));
const tmp = realpathSync(tempDir("format-check-"));
afterAll(() => removeTemp(tmp));

const UNFORMATTED = "# Plan\n\n\n\n-   one\n-   two\n";
const git = (/** @type {string} */ dir, /** @type {string[]} */ args) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** A repo with one formatted tracked file, and a worktree of it holding an excluded, unformatted plan copy. */
function worktree() {
  const main = mkdtempSync(join(tmp, "repo-"));
  git(main, ["init", "-q", "-b", "main"]);
  writeFileSync(join(main, "README.md"), "# Readme\n");
  git(main, ["add", "."]);
  git(main, ["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "init"]);
  const wt = join(tmp, `${main.split("/").pop()}-wt`);
  git(main, ["worktree", "add", "-q", "-b", "slice", wt]);
  mkdirSync(join(wt, "plans"));
  writeFileSync(join(wt, "plans", "topic-plan.md"), UNFORMATTED);
  appendFileSync(join(main, ".git", "info", "exclude"), "/plans/topic-plan.md\n");
  return wt;
}
const check = (/** @type {string} */ dir) =>
  spawnSync(process.execPath, [SCRIPT, "--check"], { cwd: dir, encoding: "utf8" });

describe("the format check", () => {
  it("skips an excluded plan copy, unformatted", () => {
    const wt = worktree();
    expect(formatTargets(wt)).toEqual(["README.md"]);
    const res = check(wt);
    expect(res.stdout + res.stderr).not.toContain("topic-plan.md");
    expect(res.status).toBe(0);
  });

  it("still fails a tracked unformatted Markdown file", () => {
    const wt = worktree();
    writeFileSync(join(wt, "notes.md"), UNFORMATTED);
    git(wt, ["add", "notes.md"]);
    const res = check(wt);
    expect(res.status).toBe(1);
    expect(res.stdout + res.stderr).toContain("notes.md");
    expect(res.stdout + res.stderr).not.toContain("topic-plan.md");
  });

  it("checks an untracked file git doesn't ignore", () => {
    const wt = worktree();
    writeFileSync(join(wt, "draft.md"), UNFORMATTED);
    expect(formatTargets(wt)?.sort()).toEqual(["README.md", "draft.md"]);
    expect(check(wt).status).toBe(1);
  });
});

const REPO_GITIGNORE = fileURLToPath(new URL("../../.gitignore", import.meta.url));

/** A repo with this repo's .gitignore (less `.vitest/` when DROP), a formatted file and malformed Vitest JSON output. */
function vitestOutputRepo(drop = false) {
  const dir = realpathSync(testTempDir("format-check-vitest-"));
  git(dir, ["init", "-q", "-b", "main"]);
  const ignore = readFileSync(REPO_GITIGNORE, "utf8");
  const kept = drop
    ? ignore
        .split("\n")
        .filter((l) => l.trim() !== ".vitest/")
        .join("\n")
    : ignore;
  expect(kept === ignore).toBe(!drop);
  writeFileSync(join(dir, ".gitignore"), kept);
  writeFileSync(join(dir, "README.md"), "# Readme\n");
  mkdirSync(join(dir, ".vitest", "json"), { recursive: true });
  writeFileSync(join(dir, ".vitest", "json", "output.json"), '{"numTotalTests": 3,, "testResults": [');
  return dir;
}

describe("Vitest's default JSON output (RISA-2244)", () => {
  it("is ignored by the repo's .gitignore, so the check passes", () => {
    const dir = vitestOutputRepo();
    expect(formatTargets(dir)).not.toContain(".vitest/json/output.json");
    expect(check(dir).status).toBe(0);
  });

  it("is listed and fails the check without the .vitest/ line", () => {
    const dir = vitestOutputRepo(true);
    expect(formatTargets(dir)).toContain(".vitest/json/output.json");
    expect(check(dir).status).not.toBe(0);
  });
});

describe("the format pass", () => {
  it("formats an ordinary unformatted file in one pass", () => {
    const wt = worktree();
    writeFileSync(join(wt, "notes.md"), UNFORMATTED);
    git(wt, ["add", "notes.md"]);
    /** @type {string[]} */
    const modes = [];
    /** @type {import("./format-check.ts").Formatter} */
    const real = (mode, targets, dir, quiet) => (modes.push(mode), prettierFormat(mode, targets, dir, quiet));
    expect(runFormat("--write", wt, real)).toBe(0);
    expect(readFileSync(join(wt, "notes.md"), "utf8")).toBe("# Plan\n\n- one\n- two\n");
    // One write pass, then the quiet check that it settled.
    expect(modes).toEqual(["--write", "--check"]);
    expect(check(wt).status).toBe(0);
  });

  it("stops after 3 write passes on a format that never settles", () => {
    const wt = worktree();
    /** @type {string[]} */
    const modes = [];
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const status = runFormat("--write", wt, (mode) => {
        modes.push(mode);
        return mode === "--write" ? 0 : 1;
      });
      expect(status).not.toBe(0);
      expect(modes.filter((m) => m === "--write")).toHaveLength(MAX_WRITE_PASSES);
      expect(MAX_WRITE_PASSES).toBe(3);
      expect(err).toHaveBeenCalledWith(UNSTABLE_MESSAGE);
      expect(UNSTABLE_MESSAGE).toContain("prettier --write did not settle after 3 passes");
    } finally {
      err.mockRestore();
    }
  });

  it("leaves --check a single pass", () => {
    const wt = worktree();
    /** @type {string[]} */
    const modes = [];
    expect(runFormat("--check", wt, (mode) => (modes.push(mode), 1))).toBe(1);
    expect(modes).toEqual(["--check"]);
  });
});

// RISA-4057: `pnpm format:check` fixes locally and only checks in CI.
describe("--fix", () => {
  const fix = (/** @type {string} */ dir, /** @type {Record<string, string>} */ env) =>
    runGroup(process.execPath, [SCRIPT, "--fix"], {
      cwd: dir,
      encoding: "utf8",
      limit: 60,
      env: { ...process.env, CI: "", RISA_CHECK_STATE: "", ...env },
    });

  it("fixes and names a badly formatted file locally and passes; in CI it fails and leaves it", () => {
    const wt = worktree();
    const notes = join(wt, "notes.md");
    writeFileSync(notes, UNFORMATTED);
    expect(fix(wt, { CI: "true" }).status).toBe(1);
    expect(readFileSync(notes, "utf8")).toBe(UNFORMATTED);

    const state = mkdtempSync(join(tmp, "state-"));
    expect(fix(wt, { RISA_CHECK_STATE: state }).status).toBe(0);
    expect(check(wt).status).toBe(0);
    // The check reads the names here: the fix isn't in the commit it judges.
    expect(readFileSync(join(state, "formatted"), "utf8").trim().split("\n")).toEqual(["notes.md"]);
  });

  // RISA-4807
  it("finds a file gone bad since a cached pass, and keeps each file in one shard", () => {
    const wt = worktree();
    const notes = join(wt, "notes.md");
    writeFileSync(notes, "# Notes\n");
    for (let i = 0; i < 2; i++) expect(fix(wt, {}).status).toBe(0);
    writeFileSync(notes, UNFORMATTED);
    expect(check(wt).status).toBe(1);
    expect(fix(wt, {}).stdout).toContain("notes.md");
    expect(readFileSync(notes, "utf8")).toBe("# Plan\n\n- one\n- two\n");

    const names = Array.from({ length: 40 }, (_, i) => `src/file-${i}.ts`);
    const parts = shardsOf(names, 4);
    expect(parts.flat().sort()).toEqual([...names].sort());
    const fewer = shardsOf(names.slice(1), 4);
    expect(fewer).toEqual(parts.map((part) => part.filter((f) => f !== names[0])));
  });

  // RISA-5282
  it("--write over git's list fixes the bad file and says nothing of a check", async () => {
    const wt = worktree();
    const notes = join(wt, "notes.md");
    writeFileSync(notes, UNFORMATTED);
    const state = mkdtempSync(join(tmp, "state-"));
    vi.stubEnv("RISA_CHECK_STATE", state);
    vi.stubEnv("CI", "true");
    try {
      expect(await formatAll("--write", wt)).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(readFileSync(notes, "utf8")).toBe("# Plan\n\n- one\n- two\n");
    expect(existsSync(join(state, "formatted"))).toBe(false);
  });

  it("fails when Prettier can't start, checking or fixing", async () => {
    const wt = worktree();
    const node = process.execPath;
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    process.execPath = join(tmp, "no-node");
    try {
      vi.stubEnv("CI", "");
      expect(await formatAll("--check", wt)).toBe(1);
      expect(await formatAll("--fix", wt)).toBe(1);
      expect(err.mock.calls.join("")).toContain("Prettier could not run");
    } finally {
      process.execPath = node;
      err.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("fails on a file it can't parse, locally and in CI", () => {
    const wt = worktree();
    writeFileSync(join(wt, "broken.json"), '{"a": ,,');
    for (const CI of ["", "true"]) expect(fix(wt, { CI }).status).not.toBe(0);
  });
});

// RISA-2449: landing's context gate checks just the context map's format.
describe("--check given files", () => {
  it("hands the formatter exactly those files, or git's list with none; its exit code either way", () => {
    const wt = worktree();
    /** @type {string[][]} */
    const seen = [];
    expect(runFormat("--check", wt, (_m, targets) => (seen.push(targets), 3), ["docs/map.json"])).toBe(3);
    expect(runFormat("--check", wt, (_m, targets) => (seen.push(targets), 4))).toBe(4);
    expect(seen).toEqual([["docs/map.json"], ["README.md"]]);
  });

  it("checks the named file from the command line, not the rest", () => {
    const wt = worktree();
    writeFileSync(join(wt, "notes.md"), UNFORMATTED);
    git(wt, ["add", "notes.md"]);
    const ok = runGroup(process.execPath, [SCRIPT, "--check", "README.md"], {
      cwd: wt,
      encoding: "utf8",
      limit: 60,
    });
    expect(ok.status).toBe(0);
    const bad = runGroup(process.execPath, [SCRIPT, "--check", "notes.md"], {
      cwd: wt,
      encoding: "utf8",
      limit: 60,
    });
    expect(bad.status).toBe(1);
  });
});
