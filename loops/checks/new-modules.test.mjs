// The module-kind check on a throwaway repo, through its CLI: a new non-test .mjs
// module under loops/ fails; a new .ts module, a new test, an edit to an existing .mjs
// and a rename of one pass.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const SCRIPT = fileURLToPath(new URL("./new-modules.ts", import.meta.url));
const ENV = {
  ...process.env,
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

/** Write FILES (path -> content) in REPO and commit them. */
const commit = (repo, files) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "c");
};

/** A repo on `main` with loops/old.mjs and loops/kept.mjs, then a branch `work` with CHANGES; the check's run. */
const check = (changes, rename = false) => {
  const repo = testTempDir("risa-new-modules-");
  git(repo, "init", "-q", "-b", "main");
  commit(repo, { "loops/old.mjs": "export const old = 1;\n", "loops/kept.mjs": "export const kept = 1;\n" });
  git(repo, "checkout", "-q", "-b", "work");
  if (rename) git(repo, "mv", "loops/old.mjs", "loops/renamed.mjs");
  commit(repo, { "README.md": "work\n", ...changes });
  return runGroup("node", [SCRIPT], { cwd: repo, encoding: "utf8", env: ENV, limit: 60 });
};

describe("new-modules.ts", () => {
  it("fails a new non-test .mjs module under loops/", () => {
    const r = check({ "loops/fresh.mjs": "export const x = 1;\n", "loops/sub/deep.mjs": "export {};\n" });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("loops/fresh.mjs");
    expect(r.stdout).toContain("loops/sub/deep.mjs");
  });

  it("passes a module moved with a door left at its old path, and still fails a new one beside it", () => {
    const body = Array.from({ length: 40 }, (_, i) => `export const v${i} = ${i};\n`).join("");
    const moved = (/** @type {Record<string, string>} */ more) => {
      const repo = testTempDir("risa-new-modules-");
      git(repo, "init", "-q", "-b", "main");
      commit(repo, { "loops/big.mjs": body });
      git(repo, "checkout", "-q", "-b", "work");
      commit(repo, { "loops/sub/big.mjs": body, "loops/big.mjs": 'import "./sub/big.mjs";\n', ...more });
      return runGroup("node", [SCRIPT], { cwd: repo, encoding: "utf8", env: ENV, limit: 60 });
    };
    expect(moved({}).status).toBe(0);
    const r = moved({ "loops/sub/fresh.mjs": "export const x = 1;\n" });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("loops/sub/fresh.mjs");
    expect(r.stdout).not.toContain("loops/sub/big.mjs");
  });

  it("passes a new .mjs a shell start reaches, naming the start, and still fails one nothing starts (RISA-2615)", () => {
    const r = check({
      "loops/check-hook.sh": 'node "$here/gate.mjs"\n',
      "loops/gate.mjs": 'import "./helper.mjs";\n',
      "loops/helper.mjs": "export {};\n",
      "loops/fresh.mjs": "export {};\n",
    });
    expect(r.status).toBe(1);
    const lines = r.stdout.split("\n");
    expect(lines.find((l) => l.startsWith("loops/helper.mjs"))).toContain("./loops/gate.mjs");
    expect(lines.find((l) => l.startsWith("loops/gate.mjs"))).toContain("./loops/gate.mjs");
    expect(lines.find((l) => l.startsWith("loops/fresh.mjs"))).not.toContain("./loops/");
  });

  it("passes a new .ts module, a new test, an edit and a rename of an existing .mjs", () => {
    const r = check(
      {
        "loops/fresh.ts": "export const x = 1;\n",
        "loops/fresh.test.mjs": "// a test\n",
        "loops/kept.mjs": "export const kept = 2;\n",
        "ci/tool.mjs": "export {};\n",
      },
      true,
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
});
