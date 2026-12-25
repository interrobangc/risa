// `risa backlog plans`: the pulled copy of a store topic's plan. A temp bare repo stands in
// for the private store (holding `sample/t-prd.md` and `sample/t-plan.md`, but for
// `pull --new`'s tests), the project is
// a temp repo with `inbox.planning` and a worktree of its own, and the clones folders are
// the test's (RISA_INBOX_STORE), so nothing reads ~/.risa or this checkout.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { parse, render } from "../test-support/backlog-text.ts";
import { BRANCH } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { planAnswer } from "./plan-copy.ts";

const BACKLOG = new URL("../commands/backlog-front.ts", import.meta.url).pathname;
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const BASE_BACKLOG = `# Backlog

## PRDs

Which PRDs exist.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`t\` | — | — | — | the store topic |
| \`u\` | — | — | — | a repo topic, not written |

## Items
`;
const PRD = "# PRD: t\n";
const PLAN = "# Plan: t\n\n## Slice 1\n";
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

/** @type {string} */ let root;
/** @type {string} */ let storeRemote;
/** @type {string} */ let dir;
/** @type {string} */ let wt;
/** @type {Record<string, string | undefined>} */ let env;

/** `backlog …` from CWD (default: the worktree), with the clones folder CLONES (a machine of its own). */
const backlog = (args, { cwd = wt, clones = "clones" } = {}) => {
  const r = spawnSync("node", [BACKLOG, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...env, RISA_CONFIG: join(dir, "risa.json"), RISA_INBOX_STORE: join(root, clones) },
  });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const elsewhere = () => storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(root, "clones-other") } });
const storeFile = (file) => elsewhere().read(file);
const storeCommits = () => Number(git(storeRemote, "rev-list", "--count", BRANCH));
const local = (kind, at = wt) => join(at, "plans", `t-${kind}.md`);

beforeEach(() => {
  root = realpathSync(tempDir("plan-copy-"));
  storeRemote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", storeRemote]);
  env = {
    ...process.env,
    ...IDENTITY,
    BACKLOG_BY: "",
    BACKLOG_PICKUP: "off",
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
  };
  Object.assign(process.env, IDENTITY);
  dir = join(root, "sample");
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
    ["commit.gpgsign", "false"],
  ])
    git(dir, "config", k, v);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(dir, "risa.json"),
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: storeRemote, planning: true } }, null, 2),
  );
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  wt = join(root, "wt");
  git(dir, "worktree", "add", "-q", "-b", "slice/t/1", wt);
  elsewhere().writeFiles(
    ["sample/backlog.md"],
    () => ({ "sample/backlog.md": render(parse(BASE_BACKLOG)) }),
    "seed",
    {
      log: () => {},
    },
  );
});
afterEach(() => removeTemp(root));

describe("backlog plans", () => {
  beforeEach(() => {
    elsewhere().writeFiles(
      ["sample/t-prd.md", "sample/t-plan.md"],
      () => ({ "sample/t-prd.md": PRD, "sample/t-plan.md": PLAN }),
      "seed t",
      { log: () => {} },
    );
  });

  it("pulls both files under plans/, hidden from git status, and reads saved", () => {
    expect(backlog(["plans", "pull", "t"]).status).toBe(0);
    expect(readFileSync(local("prd"), "utf8")).toBe(PRD);
    expect(readFileSync(local("plan"), "utf8")).toBe(PLAN);
    expect(existsSync(local("history"))).toBe(false);
    expect(git(wt, "status", "--porcelain")).toBe("");
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 0, out: "saved" });
    // A second pull adds no exclude line twice.
    expect(backlog(["plans", "pull", "t"]).status).toBe(0);
    const exclude = readFileSync(
      join(git(wt, "rev-parse", "--path-format=absolute", "--git-common-dir"), "info/exclude"),
      "utf8",
    );
    expect(exclude.split("\n").filter((l) => l === "/plans/t-plan.md")).toHaveLength(1);
  });

  it("names an edited plan unsaved, saves it in one store commit, then reads saved", () => {
    backlog(["plans", "pull", "t"]);
    writeFileSync(local("plan"), `${PLAN}\n## Slice 2\n`);
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 1, out: "unsaved: plan" });
    const before = storeCommits();
    expect(backlog(["plans", "save", "t", "-m", "m"]).status).toBe(0);
    expect(storeCommits()).toBe(before + 1);
    expect(git(storeRemote, "log", "-1", "--format=%s", BRANCH)).toBe("m");
    expect(storeFile("sample/t-plan.md")).toBe(`${PLAN}\n## Slice 2\n`);
    expect(storeFile("sample/t-prd.md")).toBe(PRD);
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 0, out: "saved" });
  });

  it("saves an edit of the plan's words with no Prettier run, and asks it only of a formatting change (RISA-4556)", () => {
    // The worktree's own Prettier: it logs each run and drops blank lines at the end.
    const bin = join(wt, "node_modules/prettier/bin");
    const runs = join(root, "prettier-runs");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "prettier.cjs"),
      `const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(runs)}, "run\\n");
process.stdout.write(fs.readFileSync(0, "utf8").trimEnd() + "\\n");`,
    );
    backlog(["plans", "pull", "t"]);
    const edited = `${PLAN}\n## Slice 2\n`;
    writeFileSync(local("plan"), edited);
    expect(backlog(["plans", "save", "t", "-m", "m"]).status).toBe(0);
    expect(storeFile("sample/t-plan.md")).toBe(edited);
    expect(existsSync(runs)).toBe(false);
    // Only the formatting differs: one run for the copy, one for the store's text (its base too).
    writeFileSync(local("plan"), `${edited}\n\n`);
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 0, out: "saved" });
    expect(readFileSync(runs, "utf8")).toBe("run\nrun\n");
  });

  it("refuses a save that cuts the plan's tail, naming each lost section and leaving the store (RISA-4306)", () => {
    const full = `${PLAN}\nslice 1's text\n\n## Rules\n\n- one\n\n\`\`\`\`\n\`\`\`\n## not a heading\n\`\`\`\n\`\`\`\`\n\n### Slice 2\n`;
    elsewhere().writeFiles(["sample/t-plan.md"], () => ({ "sample/t-plan.md": full }), "full", {
      log: () => {},
    });
    backlog(["plans", "pull", "t"]);
    writeFileSync(local("plan"), "# Plan: t\n\n## Slice 1\n\nslice 1's text, edited\n");
    const before = storeCommits();
    const r = backlog(["plans", "save", "t", "-m", "cut"]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("would drop 2 sections");
    expect(r.err).toContain("t-plan.md: Rules");
    expect(r.err).toContain("t-plan.md: Slice 2)");
    expect(r.err).not.toContain("not a heading");
    expect(r.err).toContain("--drop");
    expect(storeCommits()).toBe(before);
    expect(storeFile("sample/t-plan.md")).toBe(full);
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 1, out: "unsaved: plan" });
  });

  it("saves a renamed slice, a section moved into the history a level deeper, and lets one go with --drop (RISA-4306)", () => {
    backlog(["plans", "pull", "t"]);
    writeFileSync(local("plan"), "# Plan: t\n\n## Slice 1: renamed\n");
    expect(backlog(["plans", "save", "t", "-m", "renamed"]).status).toBe(0);
    writeFileSync(local("plan"), "# Plan: t\n");
    writeFileSync(local("history"), "# History: t\n\n### Slice 1\n");
    expect(backlog(["plans", "save", "t", "-m", "moved"]).status).toBe(0);
    expect(storeFile("sample/t-history.md")).toBe("# History: t\n\n### Slice 1\n");
    writeFileSync(local("history"), "# History: t\n");
    expect(backlog(["plans", "save", "t", "-m", "gone"]).err).toContain("t-history.md: Slice 1");
    expect(backlog(["plans", "save", "t", "-m", "gone", "--drop"]).status).toBe(0);
    expect(storeFile("sample/t-history.md")).toBe("# History: t\n");
  });

  it("saves a retitled part: a part is its number (RISA-4686)", () => {
    backlog(["plans", "pull", "t"]);
    const parts = (title) => `# Plan: t\n\n## Part 1: ${title}\n\nOne.\n`;
    writeFileSync(local("plan"), parts("Lamp"));
    expect(backlog(["plans", "save", "t", "--drop", "Slice 1", "-m", "m"]).status).toBe(0);
    writeFileSync(local("plan"), parts("Wick"));
    expect(backlog(["plans", "save", "t", "-m", "m"]).status).toBe(0);
    expect(storeFile("sample/t-plan.md")).toContain("## Part 1: Wick");
  });

  it("refuses a save when another clone saved the plan since the pull, and leaves the store", () => {
    backlog(["plans", "pull", "t"]);
    const wt2 = join(root, "wt2");
    git(dir, "worktree", "add", "-q", "-b", "slice/t/2", wt2);
    expect(backlog(["plans", "pull", "t"], { cwd: wt2, clones: "clones-b" }).status).toBe(0);
    writeFileSync(local("plan", wt2), "# Plan: t\n\n## Slice 1\n\ntheirs\n");
    expect(backlog(["plans", "save", "t", "-m", "theirs"], { cwd: wt2, clones: "clones-b" }).status).toBe(0);

    writeFileSync(local("plan"), "# Plan: mine\n");
    const before = storeCommits();
    const r = backlog(["plans", "save", "t", "-m", "mine"]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("the store's t-plan.md changed since this copy's pull");
    expect(r.err).toContain("plans pull t");
    expect(storeCommits()).toBe(before);
    expect(storeFile("sample/t-plan.md")).toBe("# Plan: t\n\n## Slice 1\n\ntheirs\n");
  });

  it("reads a copy equal to the store's current copy as saved, and refuses to save an edit over a newer store copy (RISA-1371)", () => {
    backlog(["plans", "pull", "t"]);
    const wt2 = join(root, "wt2");
    git(dir, "worktree", "add", "-q", "-b", "slice/t/2", wt2);
    expect(backlog(["plans", "pull", "t"], { cwd: wt2, clones: "clones-b" }).status).toBe(0);
    const newer = `${PLAN}\n## Status\n\nnewer\n`;
    writeFileSync(local("plan", wt2), newer);
    expect(backlog(["plans", "save", "t", "-m", "newer"], { cwd: wt2, clones: "clones-b" }).status).toBe(0);

    // A copy taken byte for byte from the store's current copy, its base still the old pull.
    writeFileSync(local("plan"), backlog(["plans", "show", "t", "plan"]).out + "\n");
    expect(readFileSync(local("plan"), "utf8")).toBe(newer);
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 0, out: "saved" });
    const before = storeCommits();
    expect(backlog(["plans", "save", "t"]).out).toContain("nothing to save");

    // An edit on that stale base: status names plans pull, and save writes nothing.
    writeFileSync(local("plan"), `${newer}\nmine\n`);
    const s = backlog(["plans", "status", "t"]);
    expect(s.status).toBe(1);
    expect(s.out.split("\n")[0]).toBe("unsaved: plan");
    expect(s.out).toContain("plans pull t");
    const r = backlog(["plans", "save", "t", "-m", "mine"]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("the store's t-plan.md changed since this copy's pull");
    expect(r.err).toContain("plans pull t");
    expect(storeCommits()).toBe(before);
    expect(storeFile("sample/t-plan.md")).toBe(newer);
  });

  it("pull, save and status refuse a --dir that is missing or not a git work tree in one line", () => {
    const bare = join(root, "not-git");
    mkdirSync(bare);
    const missing = join(root, "missing");
    for (const sub of [
      ["pull", "t"],
      ["status", "t"],
      ["save", "t", "-m", "m"],
    ])
      for (const [at, says] of [
        [bare, "is not a git work tree"],
        [missing, "doesn't exist"],
      ]) {
        const r = backlog(["plans", ...sub, "--dir", at]);
        expect(r.status, r.err).not.toBe(0);
        expect(r.err).toContain(`--dir ${at} ${says}`);
        expect(r.err.split("\n")).toHaveLength(1);
        expect(r.err).not.toMatch(/node:internal|\n\s+at /);
      }
    const fresh = join(root, "fresh");
    git(root, "init", "-q", fresh);
    expect(backlog(["plans", "pull", "t", "--dir", fresh]).status).toBe(0);
    expect(existsSync(local("plan", fresh))).toBe(true);
  });

  it("refuses a pull over an unsaved edit; a repo topic has nothing to pull; show prints the store's text", () => {
    backlog(["plans", "pull", "t"]);
    writeFileSync(local("plan"), "# Plan: edited\n");
    const r = backlog(["plans", "pull", "t"]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("t-plan.md differs from the pull");
    expect(readFileSync(local("plan"), "utf8")).toBe("# Plan: edited\n");

    // u's plan is on the trunk.
    mkdirSync(join(dir, "plans"), { recursive: true });
    writeFileSync(join(dir, "plans", "u-plan.md"), "# Plan: u\n");
    git(dir, "add", "plans/u-plan.md");
    git(dir, "commit", "-q", "-m", "u's plan");
    expect(backlog(["plans", "pull", "u"])).toMatchObject({
      status: 0,
      out: "nothing to pull: u's plan is in the repo",
    });
    expect(backlog(["plans", "status", "u"])).toMatchObject({ status: 0, out: "in the repo" });
    expect(backlog(["plans", "show", "t", "plan"])).toMatchObject({ status: 0, out: PLAN.trim() });
    expect(backlog(["plans", "show", "t", "history"]).status).toBe(1);
  });

  it("pull --keep adopts a never-pulled worktree's differing copy as an edit, which save writes", () => {
    mkdirSync(join(wt, "plans"), { recursive: true });
    const mine = `${PLAN}\n## Status\n\nthe branch's hand-over\n`;
    writeFileSync(local("plan"), mine);
    // Plain pull still refuses over it, and save refuses a worktree that never pulled.
    const refused = backlog(["plans", "pull", "t"]);
    expect(refused.status).toBe(1);
    expect(refused.err).toContain("t-plan.md differs from the pull");
    expect(backlog(["plans", "save", "t"]).err).toContain("hasn't pulled t");

    const kept = backlog(["plans", "pull", "t", "--keep"]);
    expect(kept.status, kept.err).toBe(0);
    expect(kept.out).toContain("kept t-plan.md as unsaved edits");
    expect(readFileSync(local("plan"), "utf8")).toBe(mine);
    expect(readFileSync(local("prd"), "utf8")).toBe(PRD);
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 1, out: "unsaved: plan" });
    expect(backlog(["plans", "save", "t", "-m", "adopt"]).status).toBe(0);
    expect(storeFile("sample/t-plan.md")).toBe(mine);
    expect(storeFile("sample/t-prd.md")).toBe(PRD);
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 0, out: "saved" });
  });

  it("prd list reads a row whose plan is only in the store as planned", () => {
    const rows = JSON.parse(backlog(["prd", "list", "--json"], { cwd: dir }).out);
    expect(rows.map((r) => [r.topic, r.state])).toEqual([
      ["t", "planned"],
      ["u", "to-write"],
    ]);
  });
});

// The config's store is a path with no repo, and this machine never fetched it.
describe("backlog plans pull on an unreachable store", () => {
  /** @type {string} */ let gone;
  beforeEach(() => {
    gone = join(root, "gone.git");
    const config = JSON.parse(readFileSync(join(dir, "risa.json"), "utf8"));
    writeFileSync(
      join(dir, "risa.json"),
      JSON.stringify({ ...config, inbox: { repo: gone, planning: true } }, null, 2),
    );
  });

  it("exits non-zero naming the store, with no nothing-to-pull line", () => {
    const r = backlog(["plans", "pull", "t"]);
    expect(r.status).not.toBe(0);
    expect(r.err).toContain(`couldn't read the store (${gone})`);
    expect(`${r.out}\n${r.err}`).not.toContain("nothing to pull");
  });

  it("refuses --new, writing no base or excludes", () => {
    const r = backlog(["plans", "pull", "t", "--new"]);
    expect(r.status).not.toBe(0);
    expect(r.err).toContain(gone);
    expect(r.out).not.toContain("new store topic");
    expect(
      existsSync(join(git(wt, "rev-parse", "--path-format=absolute", "--git-dir"), "risa-plans/t.base")),
    ).toBe(false);
    const exclude = join(git(wt, "rev-parse", "--path-format=absolute", "--git-common-dir"), "info/exclude");
    expect(existsSync(exclude) ? readFileSync(exclude, "utf8") : "").not.toContain("t-plan.md");
  });
});

// The store holds no t here: t is new, or a repo topic.
describe("backlog plans pull --new", () => {
  const basePath = (at = wt) =>
    join(git(at, "rev-parse", "--path-format=absolute", "--git-dir"), "risa-plans/t.base");
  const commitPlan = (at, branch) => {
    writeFileSync(join(at, "plans", "t-plan.md"), PLAN);
    git(at, "add", "plans/t-plan.md");
    git(at, "commit", "-q", "-m", `plan on ${branch}`);
  };

  it("starts a new store topic: an empty copy that saves both files in one store commit", () => {
    expect(backlog(["plans", "pull", "t", "--new"])).toMatchObject({ status: 0, out: "new store topic: t" });
    expect(existsSync(local("prd"))).toBe(false);
    expect(existsSync(local("plan"))).toBe(false);
    // No file anywhere yet: not saved (RISA-1643).
    const empty = backlog(["plans", "status", "t"]);
    expect(empty.status).toBe(0);
    expect(empty.out).toMatch(/^new store topic, no files yet/);

    mkdirSync(join(wt, "plans"), { recursive: true });
    writeFileSync(local("plan"), PLAN);
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 1, out: "unsaved: plan" });
    writeFileSync(local("prd"), PRD);
    expect(git(wt, "status", "--porcelain")).toBe("");
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 1, out: "unsaved: prd, plan" });
    const before = storeCommits();
    expect(backlog(["plans", "save", "t", "-m", "first"]).status).toBe(0);
    expect(storeCommits()).toBe(before + 1);
    expect(git(storeRemote, "show", "--name-only", "--format=", BRANCH).split("\n").sort()).toEqual([
      "sample/t-plan.md",
      "sample/t-prd.md",
    ]);
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 0, out: "saved" });
    expect(backlog(["plans", "show", "t", "plan"])).toMatchObject({ status: 0, out: PLAN.trim() });
  });

  it("planAnswer names status's store answers, its repo answers (no plan among them) and nothing else (RISA-3911)", () => {
    const said = (topic) => {
      const r = backlog(["plans", "status", topic]);
      return `${r.out}\n${r.err}`.trim();
    };
    const noPlan = said("u");
    expect(noPlan).toContain("--new");
    expect(backlog(["plans", "pull", "t", "--new"]).status).toBe(0);
    const fresh = said("t");
    mkdirSync(join(wt, "plans"), { recursive: true });
    writeFileSync(local("plan"), PLAN);
    const unsaved = said("t");
    expect(backlog(["plans", "save", "t", "-m", "first"]).status).toBe(0);
    const saved = said("t");
    mkdirSync(join(dir, "plans"), { recursive: true });
    writeFileSync(join(dir, "plans", "u-plan.md"), "# Plan: u\n");
    git(dir, "add", "plans/u-plan.md");
    git(dir, "commit", "-q", "-m", "u's plan");
    const repo = said("u");
    expect([fresh, unsaved, saved].map(planAnswer)).toEqual(["store", "store", "store"]);
    expect([repo, noPlan].map(planAnswer)).toEqual(["repo", "repo"]);
    // A failed status (no recognised line) is neither: the lander throws, never guesses.
    expect(["", "error: base unreadable"].map(planAnswer)).toEqual([null, null]);
  });

  it("seeds a new fixes topic's plan with the skeleton, unsaved, which save writes (RISA-1233)", () => {
    const plan = join(wt, "plans", "fixes-x-plan.md");
    expect(backlog(["plans", "pull", "fixes-x", "--new"])).toMatchObject({
      status: 0,
      out: "new store topic: fixes-x (a fixes plan skeleton, unsaved: plans save fixes-x)",
    });
    const text = readFileSync(plan, "utf8");
    expect(text).toMatch(/^# Plan: fixes-x\n[\s\S]*\n## Status\n[\s\S]*\n## How to run this plan\n/);
    expect(text).toContain("**From the user:** (none yet)");
    expect(text).toContain("**Landing mode:**");
    expect(text).toContain("| Slice | Wave | Item | Model | State | Merge into `prd/fixes-x` |");
    expect(existsSync(join(wt, "plans", "fixes-x-prd.md"))).toBe(false);
    expect(git(wt, "status", "--porcelain")).toBe("");
    // Nobody's work yet, so nothing for rm to keep (RISA-4636); an edit is.
    expect(backlog(["plans", "status", "fixes-x"])).toMatchObject({
      status: 0,
      out: expect.stringMatching(/^new store topic, no files yet/),
    });
    writeFileSync(plan, `${text}\nA line.\n`);
    expect(backlog(["plans", "status", "fixes-x"])).toMatchObject({ status: 1, out: "unsaved: plan" });
    writeFileSync(plan, text);
    const before = storeCommits();
    expect(backlog(["plans", "save", "fixes-x"]).status).toBe(0);
    expect(storeCommits()).toBe(before + 1);
    expect(storeFile("sample/fixes-x-plan.md")).toBe(text);
    expect(backlog(["plans", "status", "fixes-x"])).toMatchObject({ status: 0, out: "saved" });
  });

  it("leaves a topic on the trunk in the repo", () => {
    mkdirSync(join(dir, "plans"), { recursive: true });
    commitPlan(dir, "dev");
    expect(backlog(["plans", "pull", "t", "--new"])).toMatchObject({
      status: 0,
      out: "nothing to pull: t's plan is in the repo",
    });
    expect(existsSync(basePath())).toBe(false);
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 0, out: "in the repo" });
  });

  it("leaves a resumed plan branch whose HEAD holds the plan in the repo", () => {
    mkdirSync(join(wt, "plans"), { recursive: true });
    commitPlan(wt, "slice/t/1");
    expect(backlog(["plans", "pull", "t", "--new"])).toMatchObject({
      status: 0,
      out: "nothing to pull: t's plan is in the repo",
    });
    expect(existsSync(basePath())).toBe(false);
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 0, out: "in the repo" });
  });

  it("refuses a plain pull and status of a topic in neither place, naming --new (RISA-1643, RISA-2355); is today's pull without the setting", () => {
    const r = backlog(["plans", "pull", "t"]);
    expect(r.status).toBe(1);
    expect(`${r.out}\n${r.err}`).toContain("--new");
    expect(`${r.out}\n${r.err}`).not.toContain("nothing to pull");
    // status agrees with pull: the same refusal, not `in the repo` (RISA-2355).
    const s = backlog(["plans", "status", "t"]);
    expect(s.status).toBe(1);
    expect(`${s.out}\n${s.err}`.trim()).toBe(`${r.out}\n${r.err}`.trim());
    expect(existsSync(basePath())).toBe(false);

    const config = JSON.parse(readFileSync(join(dir, "risa.json"), "utf8"));
    writeFileSync(
      join(dir, "risa.json"),
      JSON.stringify({ ...config, inbox: { repo: storeRemote } }, null, 2),
    );
    expect(backlog(["plans", "pull", "t"])).toMatchObject({
      status: 0,
      out: "nothing to pull: t's plan is in the repo",
    });
    expect(backlog(["plans", "pull", "t", "--new"])).toMatchObject({
      status: 0,
      out: "nothing to pull: t's plan is in the repo",
    });
    expect(backlog(["plans", "status", "t"])).toMatchObject({ status: 0, out: "in the repo" });
    expect(existsSync(basePath())).toBe(false);
  });
});
