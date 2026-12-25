// The last look before an idle lane's worktree goes (park-look.ts) on a throwaway repo: any doubt refuses.
// Every topic and session is made up.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { parkLook } from "./park-look.ts";

const LAST = Date.parse("2027-01-15T03:00:00Z");
const NOW = LAST + 20 * 60_000;

/** @type {string} */ let root;
/** @type {string} */ let dir;
const git = (/** @type {string[]} */ ...a) => {
  const r = runGroup("git", ["-C", dir, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
};
const commit = (/** @type {string} */ name) => {
  writeFileSync(join(dir, name), "x\n");
  git("add", name);
  git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", name);
};
const beats = () => join(root, ".heartbeat", "prd-pk");
const beat = (more = {}) =>
  writeFileSync(
    join(beats(), "7.json"),
    JSON.stringify({ pid: 7, lastEnd: new Date(LAST).toISOString(), ...more }),
  );
const look = (more = {}) =>
  parkLook(
    {
      ...{ dir, branch: "prd/pk", trunk: "main", session: "prd-pk", sessions: join(root, ".sessions") },
      ...{ since: LAST, pushed: true, ...more },
    },
    NOW,
  );

beforeAll(() => {
  root = tempDir("park-look-");
  dir = join(root, "pk");
  mkdirSync(dir);
  mkdirSync(beats(), { recursive: true });
  git("init", "-q", "-b", "main");
  commit("first.txt");
  git("init", "-q", "--bare", join(root, "origin.git"));
  git("remote", "add", "origin", join(root, "origin.git"));
  git("checkout", "-q", "-b", "prd/pk");
  commit("second.txt");
  git("push", "-q", "origin", "prd/pk");
});
afterAll(() => removeTemp(root));
beforeEach(() => beat());

describe("parkLook", () => {
  it("lets a clean, pushed worktree with an idle session go", () => {
    expect(look()).toBe("");
  });

  it("refuses an untracked file, even in a repo set to hide them", () => {
    writeFileSync(join(dir, "stray.txt"), "x\n");
    git("config", "status.showUntrackedFiles", "no");
    expect(look()).toContain("1 uncommitted or untracked file(s)");
    git("config", "--unset", "status.showUntrackedFiles");
    rmSync(join(dir, "stray.txt"));
  });

  it("refuses a commit that isn't on origin, once the push is done", () => {
    commit("third.txt");
    expect(look({ pushed: false })).toBe("");
    expect(look()).toContain("1 commit(s) of prd/pk aren't on origin");
    git("push", "-q", "origin", "prd/pk");
    expect(look()).toBe("");
  });

  it("refuses a worktree on another branch or that git can't read", () => {
    expect(look({ branch: "prd/other" })).toContain("not prd/other");
    expect(look({ dir: join(root, "nowhere") })).toContain("can't be read");
  });

  it("refuses a session at work since, one with a call running and one it can't read", () => {
    expect(look({ since: LAST - 1 })).toContain("at work again");
    beat({ running: { t1: { tool: "Bash", command: "pnpm test" } } });
    expect(look()).toContain("at work again");
    beat({ running: { t1: { tool: "Bash", command: "risa wait any" } } });
    expect(look()).toBe("");
    writeFileSync(join(beats(), "7.json"), "{ cut");
    expect(look()).toContain("can't be read");
  });
});
