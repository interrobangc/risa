// landing/land.sh on a store topic (inbox.planning, its plan in the inbox store): the title
// and the done mark read the store's plan, an unsaved pulled copy refuses, and a plan
// branch with its plan saved and nothing committed has nothing to land. A temp bare
// repo stands in for the store, its clones in the test's folder (RISA_INBOX_STORE);
// the stub backlog hands `plans` to the real one, so the plan's home answers. The
// landing report goes into the store's to-test-<folder>/ (landing/landings.ts), else, the
// store unreachable, into the checkout's to-test/.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { cloneName, storeFor } from "../backlog/inbox-store.mjs";
import { root, repo, config, git, commit, useLandRepo } from "./test-support/land-fixture.mjs";

useLandRepo();

const REAL_BACKLOG = new URL("../backlog/backlog.mjs", import.meta.url).pathname;
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
// One registry row, $ITEMS as the topic's items, each `prd set` logged; `plans` is the real one's.
const STUB = `import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const a = process.argv.slice(2);
if (a[0] === "plans") process.exit(spawnSync("node", [${JSON.stringify(REAL_BACKLOG)}, ...a], { stdio: "inherit" }).status ?? 1);
else if (a[0] === "prd" && a[1] === "list") console.log(JSON.stringify([{ topic: "throwaway-x", flags: [], hot: [] }]));
else if (a[0] === "prd" && a[1] === "set") appendFileSync(process.env.PRD_SET_LOG, a.slice(2).join(" ") + "\\n");
else console.log(process.env.ITEMS ?? "[]");
`;
const PLAN = (rows) =>
  `# Plan: The store's plan\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n${rows}\n`;
const DONE = "| 1 | 1 | merged | abc |";
const PRD = "# PRD: The store's title\n";

let env;
const log = () => join(root, "prd-set.log");
const set = () => (existsSync(log()) ? readFileSync(log(), "utf8") : "");
const runWith = (extra, ...args) =>
  spawnSync("bash", ["loops/landing/land.sh", ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...env, PRD_SET_LOG: log(), ITEMS: JSON.stringify([{ id: "B-1", status: "landed" }]), ...extra },
  });
const run = (...args) => runWith({}, ...args);
const toTest = () => (existsSync(join(repo, "to-test")) ? readdirSync(join(repo, "to-test")) : []);
/** The store's landing reports (names, no `.md`). */
const reports = () =>
  storeFor(join(root, "store.git"), { env })
    .notes("to-test-fixture", { dates: false })
    .map(({ name }) => name.replace(/\.md$/, ""));
const LAND = ["throwaway-x", "--local", "--force", "--by-user", "-m", "feat(throwaway-x): t"];
const backlog = (cwd, ...args) => spawnSync("node", [REAL_BACKLOG, ...args], { cwd, encoding: "utf8", env });
/** A worktree for BRANCH (new, from dev) at .loops/NAME, with FILES committed there. */
const worktree = (branch, name, files = {}) => {
  const wt = join(repo, ".loops", name);
  git("worktree", "add", "-q", "-b", branch, wt, "dev");
  if (Object.keys(files).length) {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(wt, path), text);
    git("-C", wt, "add", "-A");
    git("-C", wt, "commit", "-qm", "work");
  }
  return wt;
};

/** The store holding the topic's PRD and plan, and the config naming it with inbox.planning. */
const storeTopic = (plan) => {
  const store = join(root, "store.git");
  spawnSync("git", ["init", "-q", "--bare", store]);
  storeFor(store, { env: { RISA_INBOX_STORE: join(root, "clones-seed") } }).writeFiles(
    ["fixture/throwaway-x-prd.md", "fixture/throwaway-x-plan.md"],
    () => ({ "fixture/throwaway-x-prd.md": PRD, "fixture/throwaway-x-plan.md": plan }),
    "seed",
    { log: () => {} },
  );
  const cfg = JSON.parse(readFileSync(config, "utf8"));
  writeFileSync(config, JSON.stringify({ ...cfg, inbox: { repo: store, planning: true } }, null, 2));
};

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  env = { ...process.env, ...IDENTITY, BACKLOG_PICKUP: "off", RISA_INBOX_STORE: join(root, "clones") };
  commit({ ".gitignore": ".loops/\nto-test/\n", "backlog/backlog.mjs": STUB }, "the stub backlog");
});

describe("landing/land.sh on a store topic", () => {
  it("lands a PRD branch, its title and done mark read from the store's plan", () => {
    storeTopic(PLAN(DONE));
    const wt = worktree("prd/throwaway-x", "throwaway-x", { "b.ts": "2" });
    expect(backlog(wt, "plans", "pull", "throwaway-x").status).toBe(0);
    const r = run(...LAND);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("Marked throwaway-x done in the PRD registry");
    expect(set()).toBe("throwaway-x flags=done\n");
    const [name, ...more] = reports();
    expect(more).toEqual([]);
    expect(name).toMatch(/^\d{4}-\d{2}-\d{2}-\d{4}-throwaway-x$/);
    const text = storeFor(join(root, "store.git"), { env }).read(`to-test-fixture/${name}.md`);
    expect(text).toMatch(/^# Landed: The store's title\n/);
    expect(text).toContain(`as \`${git("rev-parse", "--short", "dev")}\``);
    expect(toTest()).toEqual([]);
    expect(r.stdout).toContain(`landing report: ${name} (inbox store) · open: `);
    expect(r.stdout).toContain(`landings show ${name}`);
  });

  // ~/.risa/inbox-store once held a clone per land test, named after its temp dir (RISA-2184):
  // with HOME a stub, a landing's store clones stay in the test's RISA_INBOX_STORE.
  it("keeps the store's clones under its temp dir, never the home's inbox-store", () => {
    const home = join(root, "home");
    mkdirSync(join(home, ".risa"), { recursive: true });
    env = { ...env, HOME: home };
    storeTopic(PLAN(DONE));
    const wt = worktree("prd/throwaway-x", "throwaway-x", { "b.ts": "2" });
    expect(backlog(wt, "plans", "pull", "throwaway-x").status).toBe(0);
    const r = run(...LAND);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(reports()).toHaveLength(1);
    expect(readdirSync(join(home, ".risa"))).toEqual([]);
    expect(readdirSync(join(root, "clones"))).toContain(cloneName(join(root, "store.git")));
  });

  it("a resume after the store write says it's written and writes no second report", () => {
    storeTopic(PLAN(DONE));
    const wt = worktree("prd/throwaway-x", "throwaway-x", { "b.ts": "2" });
    backlog(wt, "plans", "pull", "throwaway-x");
    expect(runWith({ RISA_LAND_KILL_AT: "to-test-written" }, ...LAND).signal).toBe("SIGKILL");
    const [name] = reports();
    const r = run("--resume", "prd/throwaway-x");
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain(`landing report: ${name} (inbox store)`);
    expect(r.stdout).toContain("(already written)");
    expect(reports()).toEqual([name]);
    expect(toTest()).toEqual([]);
  });

  it("with the store unreachable, lands and writes the checkout's to-test file instead", () => {
    storeTopic(PLAN(DONE));
    const wt = worktree("prd/throwaway-x", "throwaway-x", { "b.ts": "2" });
    backlog(wt, "plans", "pull", "throwaway-x");
    renameSync(join(root, "store.git"), join(root, "store-gone.git"));
    const r = run(...LAND);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("couldn't write the landing report to the store");
    const [file, ...more] = toTest();
    expect(more).toEqual([]);
    expect(readFileSync(join(repo, "to-test", file), "utf8")).toMatch(/^# Landed: The store's title\n/);
    expect(r.stdout).toContain(`to-test file: ${join(repo, "to-test", file)}`);
  });

  it("leaves a PRD branch whose store plan still has a slice left", () => {
    storeTopic(PLAN(`${DONE}\n| 2 | 2 | not started | |`));
    const wt = worktree("prd/throwaway-x", "throwaway-x", { "b.ts": "2" });
    backlog(wt, "plans", "pull", "throwaway-x");
    const r = run("throwaway-x", "--local", "--force", "--by-user", "-m", "feat(throwaway-x): t");
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).not.toContain("done in the PRD registry");
    expect(set()).toBe("");
  });

  it("refuses a PRD branch whose pulled copy has an unsaved Status", () => {
    storeTopic(PLAN("| 1 | 1 | not started | |"));
    const wt = worktree("prd/throwaway-x", "throwaway-x", { "b.ts": "2" });
    backlog(wt, "plans", "pull", "throwaway-x");
    writeFileSync(join(wt, "plans", "throwaway-x-plan.md"), PLAN(DONE));
    const r = run("throwaway-x", "--local", "--force", "--by-user", "-m", "feat(throwaway-x): t");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("unsaved edits (plan)");
    expect(r.stderr).toContain("plans save throwaway-x");
    // The exit trap's queue_leave is defined before this early refusal (RISA-1722).
    expect(r.stderr).not.toContain("command not found");
    expect(git("log", "-1", "--format=%s", "dev")).toBe("the stub backlog");
  });

  it("has nothing to land on a plan branch whose plan is saved, and refuses one unsaved", () => {
    storeTopic(PLAN("| 1 | 1 | not started | |"));
    const wt = worktree("plan/throwaway-x", "plan-throwaway-x");
    expect(backlog(wt, "plans", "pull", "throwaway-x").status).toBe(0);
    let r = run("plan/throwaway-x", "-m", "docs(throwaway-x): t");
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain(
      "Landed already: throwaway-x's plan is in the store, and plan/throwaway-x has nothing more to land",
    );
    expect(r.stdout).toMatch(/^Landed /m);

    writeFileSync(join(wt, "plans", "throwaway-x-plan.md"), PLAN("| 1 | 1 | in progress | |"));
    r = run("plan/throwaway-x", "-m", "docs(throwaway-x): t");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("plans save throwaway-x");
  });

  it("with the setting off, still refuses a plan branch with no commits", () => {
    worktree("plan/throwaway-x", "plan-throwaway-x");
    const r = run("plan/throwaway-x", "-m", "docs(throwaway-x): t");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("nothing to land: plan/throwaway-x has no commits that dev lacks");
  });
});
