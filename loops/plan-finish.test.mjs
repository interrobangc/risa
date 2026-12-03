// Finishing a plan (plan-finish.mjs, through land.sh's plan/ path) on land-store's
// fixture: a store topic flagged draft lands only on the plan skeptic's verdict made
// since its draft began (a go, or a send-back on a held row), with or without a
// plan branch, and a branch carrying plan files refuses. The stub backlog's one row
// has $ROW_FLAGS; each `prd set` is logged.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { storeFor } from "../backlog/inbox-store.mjs";
import { root, repo, config, git, commit, useLandRepo } from "./land-fixture.mjs";
import { markPlanStart, questionHash, recordVerdict, useRecord } from "./skeptics.mjs";

useLandRepo();

const REAL_BACKLOG = new URL("../backlog/backlog.mjs", import.meta.url).pathname;
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const STUB = `import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const a = process.argv.slice(2);
if (a[0] === "plans") process.exit(spawnSync("node", [${JSON.stringify(REAL_BACKLOG)}, ...a], { stdio: "inherit" }).status ?? 1);
else if (a[0] === "prd" && a[1] === "list") console.log(JSON.stringify([{ topic: "throwaway-x", flags: JSON.parse(process.env.ROW_FLAGS), hot: [] }]));
else if (a[0] === "prd" && a[1] === "set") appendFileSync(process.env.PRD_SET_LOG, a.slice(2).join(" ") + "\\n");
else console.log("[]");
`;
const PLAN =
  "# Plan: The store's plan\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n| 1 | 1 | not started | |\n";
const MIN = 60_000;

let env, skeptics;
const log = () => join(root, "prd-set.log");
const set = () => (existsSync(log()) ? readFileSync(log(), "utf8") : "");
const land = (flags, ...args) => landAs("throwaway-x", flags, ...args);
const landAs = (topic, flags, ...args) =>
  spawnSync("bash", ["loops/land.sh", `plan/${topic}`, "-m", `docs(${topic}): t`, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...env, PRD_SET_LOG: log(), ROW_FLAGS: JSON.stringify(flags) },
  });
const backlog = (cwd, ...args) => spawnSync("node", [REAL_BACKLOG, ...args], { cwd, encoding: "utf8", env });
/** The planner's checkout at .loops/plan-throwaway-x: detached at dev, or on BRANCH with FILES committed. */
const checkout = (branch, files = {}) => {
  const wt = join(repo, ".loops", "plan-throwaway-x");
  git("worktree", "add", "-q", ...(branch ? ["-b", branch] : ["--detach"]), wt, "dev");
  expect(backlog(wt, "plans", "pull", "throwaway-x").status).toBe(0);
  if (Object.keys(files).length) {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(wt, path), text);
    git("-C", wt, "add", ...Object.keys(files));
    git("-C", wt, "commit", "-qm", "work");
  }
  return wt;
};
const verdict = (v, ago) =>
  recordVerdict(skeptics, {
    kind: "plan",
    verdict: v,
    why: "read it",
    topic: "throwaway-x",
    now: Date.now() - ago,
  });

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  skeptics = join(root, "skeptic");
  env = {
    ...process.env,
    ...IDENTITY,
    BACKLOG_PICKUP: "off",
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_SKEPTIC_DIR: skeptics,
  };
  commit({ ".gitignore": ".loops/\nto-test/\n", "backlog/backlog.mjs": STUB }, "the stub backlog");
  const store = join(root, "store.git");
  spawnSync("git", ["init", "-q", "--bare", store]);
  storeFor(store, { env: { RISA_INBOX_STORE: join(root, "clones-seed") } }).writeFiles(
    ["fixture/throwaway-x-prd.md", "fixture/throwaway-x-plan.md"],
    () => ({
      "fixture/throwaway-x-prd.md": "# PRD: The store's title\n",
      "fixture/throwaway-x-plan.md": PLAN,
    }),
    "seed",
    { log: () => {} },
  );
  const cfg = JSON.parse(readFileSync(config, "utf8"));
  writeFileSync(config, JSON.stringify({ ...cfg, inbox: { repo: store, planning: true } }, null, 2));
  markPlanStart(skeptics, "throwaway-x", Date.now() - 120 * MIN);
});

describe("finishing a store topic's plan", () => {
  it("lands a draft with no plan branch on a go older than an hour, clearing draft", () => {
    checkout(null);
    verdict("go", 90 * MIN);
    const r = land(["draft"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("throwaway-x: plan finished in the store");
    expect(set()).toBe("throwaway-x flags-=draft\n");
  });

  it("refuses a go from before the draft began, and lands a used go made since", () => {
    checkout(null);
    verdict("go", 150 * MIN);
    let r = land(["draft"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("prompt skeptic plan");
    expect(set()).toBe("");

    const { id } = verdict("go", 5 * MIN);
    closeSync(openSync(join(skeptics, `${id}.used`), "wx"));
    r = land(["draft"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(set()).toBe("throwaway-x flags-=draft\n");
  });

  it("refuses with no verdict or a newest send-back, and lands a send-back an ask used on a held row", () => {
    checkout(null);
    let r = land(["draft"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("prompt skeptic plan");

    verdict("go", 20 * MIN);
    const { id } = verdict("send-back", 5 * MIN);
    r = land(["draft"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("prompt skeptic plan");
    expect(set()).toBe("");

    // The planner's second send-back: an ask --waits uses the record, and the row is held.
    const question = "The plan was sent back twice: which way?";
    useRecord(skeptics, id, {
      use: "ask",
      topic: "throwaway-x",
      questionHash: questionHash(question),
      askerClass: "waits",
      question,
    });
    r = land(["draft", "hold"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(set()).toBe("throwaway-x flags-=draft\n");
  });

  it("lands a plan branch of area docs, and refuses one carrying plan files", () => {
    verdict("go", 5 * MIN);
    const wt = checkout("plan/throwaway-x", { "docs-area.md": "# Area\n" });
    let r = land(["draft"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(git("log", "-1", "--format=%s", "dev")).toBe("docs(throwaway-x): t");
    expect(set()).toBe("throwaway-x flags-=draft\n");

    writeFileSync(join(wt, "plans", "other-plan.md"), "# Plan: another\n");
    git("-C", wt, "add", "-f", "plans/other-plan.md");
    git("-C", wt, "commit", "-qm", "leak");
    r = land(["draft"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("plans/other-plan.md");
    expect(set()).toBe("throwaway-x flags-=draft\n");
  });

  it("lands a repo-home topic's plan branch that adds its plan file", () => {
    const wt = join(repo, ".loops", "plan-throwaway-y");
    git("worktree", "add", "-q", "-b", "plan/throwaway-y", wt, "dev");
    mkdirSync(join(wt, "plans"), { recursive: true });
    writeFileSync(join(wt, "plans", "throwaway-y-plan.md"), PLAN);
    git("-C", wt, "add", "-f", "plans/throwaway-y-plan.md");
    git("-C", wt, "commit", "-qm", "the plan");
    const r = landAs("throwaway-y", []);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(git("log", "-1", "--format=%s", "dev")).toBe("docs(throwaway-y): t");
  });
});
