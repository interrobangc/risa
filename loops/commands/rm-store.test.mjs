// `rm` and the landed checks on a store topic (inbox.planning, private-planning-3): the
// plan read from the plan's home, not the branch, and unsaved edits in a pulled copy
// holding a removal. test-support/rotate-fixture.mjs's throwaway repo, a temp bare repo for the
// private store (its backlog and the topics' plans) and a config of the test's own
// (RISA_CONFIG) with the clones in a temp folder (RISA_INBOX_STORE): no ~/.risa read.
// Tests ./rm.sh (the rm command).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parse, render } from "../../backlog/format.ts";
import { storeFor } from "../../backlog/inbox-store-write.ts";
import { landedTopics } from "../landing/landed.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import {
  env,
  git,
  loops,
  main,
  MERGED,
  plan,
  root,
  run,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const LEFT = plan(`${MERGED}\n| 3 | 2 | not started | |`);
const REGISTRY = `# Backlog tracker

## PRDs

The registry.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`sd\` | — | — | — | store plan, nothing left |
| \`su\` | — | — | — | store plan, unsaved edits |
| \`ld\` | — | — | — | landed docs, store plan done |
| \`lb\` | — | — | — | branch plan with a slice left, store plan done |
| \`ls\` | — | — | — | no branch plan, store plan with a slice left |
| \`lr\` | — | — | — | a repo topic |
| \`sn\` | — | — | — | a new store topic, nothing written |

## Items
`;

/** The store config's env: rm.sh's and the backlog tool's. */
let storeEnv;
/** The fixture's own config (no inbox): the setting off. */
let repoConfig;

/** `backlog …` from the main checkout on the store config. */
const backlog = (...args) =>
  execFileSync("node", [join(main, "backlog/backlog.mjs"), ...args], {
    cwd: main,
    encoding: "utf8",
    env: storeEnv,
  }).trim();
const flagsOf = (topic) => JSON.parse(backlog("prd", "list", "--json")).find((r) => r.topic === topic).flags;
/** A prd/<topic> worktree at dev (merged), with no plan of the topic on the branch. */
const prdWorktree = (topic) => {
  const dir = join(loops, topic);
  git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, dir, "dev");
  return dir;
};
/** prd/<topic> with FILES, landed in dev with a --no-ff merge; its worktree gone. */
const landBranch = (topic, files) => {
  const dir = join(root, `land-${topic}`);
  git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, dir, "dev");
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", `feat(${topic}): work`);
  git(main, "merge", "-q", "--no-ff", "-m", `feat(${topic}): land`, `prd/${topic}`);
  git(main, "worktree", "remove", dir);
};

beforeAll(() => {
  const storeRemote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", storeRemote]);
  repoConfig = env.RISA_CONFIG;
  const raw = JSON.parse(readFileSync(repoConfig, "utf8"));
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
  Object.assign(process.env, IDENTITY);
  const folder = raw.name;
  const files = {
    [`${folder}/backlog.md`]: render(parse(REGISTRY)),
    [`${folder}/sd-plan.md`]: plan(MERGED),
    [`${folder}/su-plan.md`]: plan(MERGED),
    [`${folder}/ld-plan.md`]: plan(MERGED),
    [`${folder}/lb-plan.md`]: plan(MERGED),
    [`${folder}/ls-plan.md`]: LEFT,
  };
  storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(root, "clones-seed") } }).writeFiles(
    Object.keys(files),
    () => files,
    "seed",
    { log: () => {} },
  );
}, scaledWait(60_000));

describe("rm on a store topic", () => {
  it("marks a merged PRD worktree done when the store's plan has no slice left", () => {
    prdWorktree("sd");
    const r = run("commands/rm.sh", ["sd"], storeEnv);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Marked sd done in the PRD registry (flags done)");
    expect(flagsOf("sd")).toEqual(["done"]);
  });

  it("refuses a worktree whose pulled copy has unsaved edits, --force too, and leaves it", () => {
    const dir = prdWorktree("su");
    backlog("plans", "pull", "su", "--dir", dir);
    writeFileSync(join(dir, "plans/su-plan.md"), `${plan(MERGED)}\nAn edit.\n`);
    for (const args of [["su"], ["su", "--force"]]) {
      const r = run("commands/rm.sh", args, storeEnv);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("rm: su has unsaved plan edits: pnpm backlog plans save su first");
      expect(existsSync(dir)).toBe(true);
      expect(git(main, "branch", "--list", "prd/su")).not.toBe("");
    }
    expect(flagsOf("su")).toEqual([]);
  });
  // RISA-3821: `plans status` of a new store topic with nothing written reads "new store
  // topic, no files yet", neither saved nor unsaved: nothing to lose, so rm goes ahead.
  it("removes an empty new store topic's worktree, calling nothing unsaved", () => {
    const dir = prdWorktree("sn");
    backlog("plans", "pull", "sn", "--new", "--dir", dir);
    expect(backlog("plans", "status", "sn", "--dir", dir)).toMatch(/^new store topic/);
    const r = run("commands/rm.sh", ["sn"], storeEnv);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).not.toContain("unsaved");
    expect(existsSync(dir)).toBe(false);
  });
});

describe("landedTopics on a store topic", () => {
  const saved = {};
  const setEnv = (vars) => {
    for (const [k, v] of Object.entries(vars)) {
      if (!(k in saved)) saved[k] = process.env[k];
      process.env[k] = v;
    }
  };
  afterAll(() => {
    for (const [k, v] of Object.entries(saved))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });
  beforeAll(() => {
    // A landing of docs alone, no plan on the branch: only the store's plan says it's finished.
    landBranch("ld", { "docs/ld.md": "# ld\n" });
    landBranch("lb", { "lb.txt": "x\n", "plans/lb-plan.md": LEFT });
    // Code landed, no plan on the branch: finished by the branch's read, not by the store's.
    landBranch("ls", { "ls.txt": "x\n" });
    landBranch("lr", { "lr.txt": "x\n", "plans/lr-plan.md": plan(MERGED) });
  });
  const TOPICS = ["ld", "lb", "ls", "lr"];

  it("reads a store topic's plan from the store, a repo topic's from its branch", () => {
    setEnv({
      RISA_CONFIG: storeEnv.RISA_CONFIG,
      RISA_INBOX_STORE: storeEnv.RISA_INBOX_STORE,
      RISA_MACHINE_CONFIG: storeEnv.RISA_MACHINE_CONFIG,
    });
    expect(Object.keys(landedTopics(main, TOPICS, "dev")).sort()).toEqual(["lb", "ld", "lr"]);
  });

  it("with the setting off reads every branch's plan, as before", () => {
    setEnv({ RISA_CONFIG: repoConfig });
    expect(Object.keys(landedTopics(main, TOPICS, "dev")).sort()).toEqual(["lr", "ls"]);
  });
});
