// plan-sync.ts's retry (RISA-1242): a plan edit a sync couldn't save to the store is saved
// by the next sync. A temp bare repo stands in for the private store, the project is a temp
// repo with `inbox.planning`, and the clones folder is the test's (RISA_INBOX_STORE), so
// nothing reads ~/.risa or this checkout. The store goes down by renaming its bare repo,
// with the clone already cached: the pull reads the clone, the save can't push.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../loops/test-support/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../loops/test-support/config-fixture.mjs";
import { loadConfig } from "../loops/config/config.ts";
import { BRANCH } from "../loops/store/private-store-read.ts";
import { storeFor } from "../loops/store/private-store-write.ts";
import { aside, restore, retry } from "./plan-sync.ts";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const PLAN = "plans/t-plan.md";
const OLD = "# Plan: t\n\n## Status\n\nwave 1 planned\n";
const NEW = `${OLD}\nwave 1 landed; hand-over: slice 3 next\n`;
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

/** @type {string} */ let root;
/** @type {string} */ let store;
/** @type {string} */ let dir;
/** @type {string} */ let wt;
/** @type {Record<string, string | undefined>} */ let env;
/** @type {Record<string, any>} */ let config;

const elsewhere = () => storeFor(store, { env: { RISA_INBOX_STORE: join(root, "clones-other") } });
const storeCommits = () => Number(git(store, "rev-list", "--count", BRANCH));
const down = () => renameSync(store, `${store}.away`);
const up = () => renameSync(`${store}.away`, store);

beforeEach(() => {
  root = realpathSync(tempDir("plan-sync-"));
  store = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", store]);
  env = {
    ...process.env,
    ...IDENTITY,
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
  };
  Object.assign(process.env, IDENTITY);
  dir = join(root, "sample");
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  for (const [k, v] of [
    ["core.hooksPath", "/dev/null"],
    ["commit.gpgsign", "false"],
  ])
    git(dir, "config", k, v);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(dir, "risa.json"),
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: store, planning: true } }, null, 2),
  );
  mkdirSync(join(dir, "plans"), { recursive: true });
  writeFileSync(join(dir, PLAN), OLD);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  config = loadConfig({ path: join(dir, "risa.json"), env }).config;
  wt = join(root, "wt");
});
afterEach(() => removeTemp(root));

describe("plan-sync retry", () => {
  /** The branch edits its plan, the trunk moves it to the store, a sync's save fails. */
  const failedSync = () => {
    git(dir, "branch", "prd/t");
    elsewhere().writeFiles(["sample/t-plan.md"], () => ({ "sample/t-plan.md": OLD }), "seed", {
      log: () => {},
    });
    git(dir, "rm", "-q", PLAN);
    git(dir, "commit", "-q", "-m", "plans to the store");
    git(dir, "worktree", "add", "-q", wt, "prd/t");
    writeFileSync(join(wt, PLAN), NEW);
    git(wt, "commit", "-q", "-am", "hand-over");
    // prd.sh's sync: aside (caches the clone), the merge taking the deletion, restore.
    expect(aside(config, "t", wt, "dev", { env })).toEqual([PLAN]);
    // A modify/delete conflict on the plan, as in prd.sh (`|| true`).
    spawnSync("git", ["-C", wt, "merge", "--no-ff", "--no-commit", "-m", "merge dev", "dev"]);
    git(wt, "rm", "-q", "--cached", "--ignore-unmatch", "--", PLAN);
    down();
    const line = restore(config, "t", wt, { env });
    git(wt, "commit", "-q", "--no-edit");
    return line;
  };

  it("leaves the edit a failed save couldn't store, then saves it once the store is back", () => {
    expect(failedSync()).toMatch(/not saved \(.*\): plans save t$/);
    expect(readFileSync(join(wt, PLAN), "utf8")).toBe(NEW);
    up();
    expect(elsewhere().read("sample/t-plan.md")).toBe(OLD);
    const before = storeCommits();
    const line = retry(config, "t", wt, { env });
    expect(line).toMatch(/^t's plan had an edit no sync saved; saved t-plan\.md to .* as [0-9a-f]{7}$/);
    expect(elsewhere().read("sample/t-plan.md")).toBe(NEW);
    expect(storeCommits()).toBe(before + 1);
    expect(readFileSync(join(wt, PLAN), "utf8")).toBe(NEW);
    // Saved now: the sync after it does nothing new.
    expect(retry(config, "t", wt, { env })).toBe("");
    expect(storeCommits()).toBe(before + 1);
  });

  it("keeps the copies and the not-saved line while the store stays down", () => {
    failedSync();
    const line = retry(config, "t", wt, { env });
    expect(line).toMatch(/^t's plan had an edit no sync saved; not saved \(.*\): plans save t$/);
    expect(readFileSync(join(wt, PLAN), "utf8")).toBe(NEW);
    expect(git(wt, "status", "--porcelain")).toBe("");
    up();
    expect(elsewhere().read("sample/t-plan.md")).toBe(OLD);
  });

  it("does nothing for a worktree with no pulled copy or no unsaved edit", () => {
    git(dir, "worktree", "add", "-q", "-b", "prd/t", wt);
    expect(retry(config, "t", wt, { env })).toBe("");
    // A pulled copy the same as the store's: nothing to save, no store commit.
    git(dir, "rm", "-q", PLAN);
    git(dir, "commit", "-q", "-m", "plans to the store");
    elsewhere().writeFiles(["sample/t-plan.md"], () => ({ "sample/t-plan.md": OLD }), "seed", {
      log: () => {},
    });
    git(wt, "merge", "-q", "dev");
    expect(restore(config, "t", wt, { env })).toContain("nothing to save");
    const before = storeCommits();
    expect(retry(config, "t", wt, { env })).toBe("");
    expect(storeCommits()).toBe(before);
    expect(readFileSync(join(wt, PLAN), "utf8")).toBe(OLD);
  });
});
