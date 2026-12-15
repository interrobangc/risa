// plan-sync.ts aside decides the plan home by the trunk's config (RISA-1314): a standing
// prd/ branch whose risa.json predates `inbox.planning`, synced with a trunk that set it
// and moved the topic's plan to the store. A throwaway repo and bare store in the OS temp
// folder, with the fixture project's config.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { aside } from "../backlog/plan-sync.ts";
import { storeFor } from "../backlog/inbox-store-write.ts";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { loadConfig } from "./config/config.ts";
import { testTempDir } from "./test-support/test-temp.mjs";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const PLAN = "plans/throwaway-x-plan.md";
const PRD = "plans/throwaway-x-prd.md";
const OLD = "# Plan: throwaway-x\n\n## Status\n\nwave 1 planned\n";
const NEW = `${OLD}\nwave 1 landed; hand-over: slice 3 next\n`;
const PRD_TEXT = "# PRD: throwaway-x\n";
const BASE = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));

/**
 * A repo on `dev` with the fixture config (no planning key) and the topic's plan files;
 * `prd/throwaway-x` edits the plan; the trunk then sets PLANNING in its risa.json (true:
 * the store, false: the key as the repo home), seeds the store and deletes the plan files.
 * @param {boolean} planning
 */
function setUp(planning) {
  const root = testTempDir("sync-trunk-config-");
  const repo = join(root, "repo");
  const store = join(root, "store.git");
  const env = { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(root, "clones") };
  const git = (/** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: "pipe", env }).trim();
  const commit = (/** @type {Record<string, string>} */ files, /** @type {string} */ msg) => {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, rel)), { recursive: true });
      writeFileSync(join(repo, rel), text);
    }
    git("add", "-A");
    git("commit", "-qm", msg);
  };
  execFileSync("git", ["init", "-q", "--bare", store]);
  mkdirSync(repo);
  git("init", "-q", "-b", "dev");
  git("config", "core.hooksPath", "/dev/null");
  commit({ "risa.json": JSON.stringify(BASE, null, 2), [PLAN]: OLD, [PRD]: PRD_TEXT }, "start");
  git("checkout", "-qb", "prd/throwaway-x");
  commit({ [PLAN]: NEW, "web/own.ts": "own" }, "work");
  git("checkout", "-q", "dev");
  const trunk = { ...BASE, inbox: planning ? { repo: store, planning: true } : { repo: store } };
  storeFor(store, { env }).writeFiles(
    ["fixture/throwaway-x-plan.md", "fixture/throwaway-x-prd.md"],
    () => ({ "fixture/throwaway-x-plan.md": OLD, "fixture/throwaway-x-prd.md": PRD_TEXT }),
    "seed",
    { log: () => {} },
  );
  writeFileSync(join(repo, "risa.json"), JSON.stringify(trunk, null, 2));
  git("rm", "-q", PLAN, PRD);
  git("add", "-A");
  git("commit", "-qm", "chore(backlog): plans to the store");
  git("checkout", "-q", "prd/throwaway-x");
  // The worktree's config: the branch's, before the merge, with no planning key.
  const configFile = join(repo, "risa.json");
  const { config } = loadConfig({ path: configFile });
  return { repo, git, env, config, configFile };
}

describe("plan-sync aside by the trunk's config", () => {
  it("copies the branch's edited plan aside and lets the merge finish with no conflict", () => {
    const { repo, git, env, config, configFile } = setUp(true);
    expect(config.inbox).toBeUndefined();
    const moved = aside(config, "throwaway-x", repo, "dev", { env, configFile });
    expect(moved.sort()).toEqual([PLAN, PRD].sort());
    const kept = join(
      repo,
      git("rev-parse", "--git-path", "risa-plans/throwaway-x.aside"),
      "throwaway-x-plan.md",
    );
    expect(readFileSync(kept, "utf8")).toBe(NEW);
    // The PRD was unchanged on the branch: no copy aside.
    expect(existsSync(kept.replace("-plan.md", "-prd.md"))).toBe(false);
    // The merge as prd.sh's sync_merge runs it with the moved files.
    try {
      git("merge", "--no-ff", "--no-commit", "-m", "merge", "dev");
    } catch {
      // The modify/delete conflict on the plan, resolved below as sync_merge does.
    }
    git("rm", "-q", "--cached", "--ignore-unmatch", "--", ...moved);
    expect(git("diff", "--name-only", "--diff-filter=U")).toBe("");
    git("commit", "-q", "--no-edit");
    expect(git("ls-files", "plans")).toBe("");
    expect(JSON.parse(readFileSync(configFile, "utf8")).inbox.planning).toBe(true);
  });

  it("returns nothing when the trunk's config keeps the plan in the repo", () => {
    const { repo, git, env, config, configFile } = setUp(false);
    expect(aside(config, "throwaway-x", repo, "dev", { env, configFile })).toEqual([]);
    expect(existsSync(join(repo, git("rev-parse", "--git-path", "risa-plans/throwaway-x.aside")))).toBe(
      false,
    );
  });
});
