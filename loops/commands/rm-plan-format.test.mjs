// `rm` on a slice worktree with a pulled store plan copy (inbox.planning,
// backlog/plan-copy.mjs). A copy only reformatted, as a slice's format step leaves it
// (RISA-1348), is no unsaved edit. A merged slice's copy isn't read at all (RISA-2185): the
// plan is saved from the integration worktree, so a stale or edited copy goes with the
// worktree. An unmerged slice's edited copy, and a prd/ worktree's, still refuse with the save hint. test-support/rotate-fixture.mjs's throwaway repo, with Risa's own
// Prettier linked in as the project's, a temp bare repo for the private store and a config
// of the test's own (RISA_CONFIG) with the clones in a temp folder: no ~/.risa read.
// Tests ./rm.sh (the rm command).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parse, render } from "../../backlog/format.mjs";
import { storeFor } from "../../backlog/inbox-store.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { env, git, loops, main, root, run, useRotateRepo } from "../test-support/rotate-fixture.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const REGISTRY = `# Backlog tracker

## PRDs

The registry.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`fx\` | — | — | — | a store topic |

## Items
`;
// The store's copy as saved, not as Prettier writes it; FORMATTED is the same plan through Prettier.
const SAVED = "# Plan: fx\n\n* one\n* two\n\n| Slice | State |\n|---|---|\n| 1 | merged |\n";
const FORMATTED =
  "# Plan: fx\n\n- one\n- two\n\n| Slice | State  |\n| ----- | ------ |\n| 1     | merged |\n";

let storeEnv;
const backlog = (...args) =>
  execFileSync("node", [join(main, "backlog/backlog.mjs"), ...args], {
    cwd: main,
    encoding: "utf8",
    env: storeEnv,
  }).trim();
/** slice/fx/<n>, merged into prd/fx, in a worktree with the store's plan pulled. */
const sliceWorktree = (n) => {
  const dir = join(loops, `fx-${n}`);
  git(main, "worktree", "add", "-q", "-b", `slice/fx/${n}`, dir, "prd/fx");
  backlog("plans", "pull", "fx", "--dir", dir);
  expect(readFileSync(join(dir, "plans/fx-plan.md"), "utf8").trim()).toBe(
    backlog("plans", "show", "fx", "plan"),
  );
  return dir;
};

beforeAll(() => {
  // The project's Prettier: Risa's own, linked into the fixture's node_modules.
  const prettier = dirname(createRequire(import.meta.url).resolve("prettier/package.json"));
  mkdirSync(join(main, "node_modules"), { recursive: true });
  symlinkSync(prettier, join(main, "node_modules/prettier"));
  git(main, "branch", "prd/fx", "dev");
  const storeRemote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", storeRemote]);
  const raw = JSON.parse(readFileSync(env.RISA_CONFIG, "utf8"));
  const storeConfig = join(root, "store-config.json");
  writeFileSync(
    storeConfig,
    JSON.stringify({ ...raw, inbox: { repo: storeRemote, planning: true } }, null, 2),
  );
  storeEnv = {
    ...env,
    ...IDENTITY,
    RISA_CONFIG: storeConfig,
    RISA_CONFIG_FOUND: "",
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_MACHINE_CONFIG: join(root, "no-machine.json"),
    BACKLOG_PICKUP: "off",
  };
  const files = { [`${raw.name}/backlog.md`]: render(parse(REGISTRY)), [`${raw.name}/fx-plan.md`]: SAVED };
  storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(root, "clones-seed") } }).writeFiles(
    Object.keys(files),
    () => files,
    "seed",
    { log: () => {} },
  );
}, scaledWait(60_000));

describe("rm on a slice worktree with a reformatted store plan copy", () => {
  it("takes a copy that differs from the pull only in formatting, and drops it", () => {
    const dir = sliceWorktree(1);
    writeFileSync(join(dir, "plans/fx-plan.md"), FORMATTED);
    expect(backlog("plans", "status", "fx", "--dir", dir)).toBe("saved");
    expect(backlog("plans", "save", "fx", "--dir", dir)).toBe("nothing to save: fx's plan is saved");
    const r = run("commands/rm.sh", ["fx-1"], storeEnv);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Removed fx-1 and its branch slice/fx/1 (merged into prd/fx)");
    expect(existsSync(dir)).toBe(false);
  });

  it("removes a merged slice whose copy is behind the store, leaving the store's plan alone", () => {
    const dir = sliceWorktree(2);
    // The orchestrator saves a Status edit from elsewhere; the slice's copy has its own.
    const other = join(root, "orch-2");
    execFileSync("git", ["init", "-q", other]);
    backlog("plans", "pull", "fx", "--dir", other);
    const moved = SAVED.replace("| 1 | merged |", "| 1 | landed |");
    writeFileSync(join(other, "plans/fx-plan.md"), moved);
    backlog("plans", "save", "fx", "--dir", other);
    writeFileSync(join(dir, "plans/fx-plan.md"), SAVED.replace("| 1 | merged |", "| 1 | running |"));
    let status = "";
    try {
      backlog("plans", "status", "fx", "--dir", dir);
    } catch (e) {
      status = String(e.stdout);
    }
    expect(status).toMatch(/^unsaved: plan\n.+/);
    const r = run("commands/rm.sh", ["fx-2"], storeEnv);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).not.toContain("unsaved plan edits");
    expect(existsSync(dir)).toBe(false);
    expect(git(main, "branch", "--list", "slice/fx/2")).toBe("");
    expect(backlog("plans", "show", "fx", "plan")).toBe(moved.trim());
  });

  it("removes a merged slice whose copy has a real edit", () => {
    const dir = sliceWorktree(3);
    writeFileSync(join(dir, "plans/fx-plan.md"), `${FORMATTED}\nAn edit.\n`);
    const r = run("commands/rm.sh", ["fx-3"], storeEnv);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(dir)).toBe(false);
    expect(git(main, "branch", "--list", "slice/fx/3")).toBe("");
  });

  it("still refuses an unmerged slice's real edit, with the save hint, and leaves the worktree", () => {
    const dir = sliceWorktree(4);
    writeFileSync(join(dir, "code.txt"), "slice work\n");
    git(dir, "add", "code.txt");
    execFileSync("git", ["-C", dir, "commit", "-qm", "slice work"], { env: { ...process.env, ...IDENTITY } });
    writeFileSync(join(dir, "plans/fx-plan.md"), `${FORMATTED}\nAn edit.\n`);
    const r = run("commands/rm.sh", ["fx-4"], storeEnv);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("rm: fx-4 has unsaved plan edits: pnpm backlog plans save fx first");
    expect(existsSync(dir)).toBe(true);
    expect(git(main, "branch", "--list", "slice/fx/4")).not.toBe("");
  });

  it("still refuses a prd/ worktree's unsaved copy", () => {
    const dir = join(loops, "fx");
    git(main, "worktree", "add", "-q", dir, "prd/fx");
    backlog("plans", "pull", "fx", "--dir", dir);
    writeFileSync(
      join(dir, "plans/fx-plan.md"),
      `${readFileSync(join(dir, "plans/fx-plan.md"), "utf8")}\nAn edit.\n`,
    );
    const r = run("commands/rm.sh", ["fx"], storeEnv);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("rm: fx has unsaved plan edits");
    expect(existsSync(dir)).toBe(true);
  });
});
