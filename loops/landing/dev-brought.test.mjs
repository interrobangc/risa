// What dev brought since the last sync (dev-brought.ts), over throwaway repositories,
// with the sample project's check plan rules, its command line on the fixture project's
// (a project's own risky kinds: scripts/project/check-plan-rules.test.mjs).
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkPlanFor } from "../check-plan.mjs";
import { loadConfig } from "../config/config.mjs";
import { devBrought as brought } from "./dev-brought.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { tempDir } from "../test-support/test-temp.mjs";

const SAMPLE = loadConfig({ path: SAMPLE_CONFIG });
// The sample, with CI's two lists named.
const plan = checkPlanFor({
  ...SAMPLE,
  config: {
    ...SAMPLE.config,
    paths: { ...SAMPLE.config.paths, brakeList: "ci/brakes.txt", quarantine: "ci/q.txt" },
  },
});
const devBrought = (repo, dev, tip) => brought(repo, dev, tip, { plan });

const HERE = new URL(".", import.meta.url).pathname;

let root;
let repo;
let n = 0;
const git = (...args) =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const write = (file, text = `${++n}\n`) => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
};
const commit = (...files) => {
  for (const f of files) write(f);
  git("add", "-A");
  git("commit", "-qm", `change ${files.join(" ")}`);
  return git("rev-parse", "HEAD");
};
const on = (branch) => git("checkout", "-q", branch);

beforeAll(() => {
  root = realpathSync(tempDir("dev-brought-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

// dev and branch, both at one first commit holding the files the tests edit.
beforeEach(() => {
  repo = mkdtempSync(join(root, "repo-"));
  execFileSync("git", ["init", "-q", "-b", "dev", repo]);
  git("config", "user.email", "loop@example.test");
  git("config", "user.name", "Loop");
  git("config", "commit.gpgsign", "false");
  commit("shared.ts", "other.ts", "plans/backlog.md", "plans/inbox.md");
  git("branch", "branch");
});

describe("devBrought", () => {
  it("finds no shared or risky file when dev changed other files", () => {
    on("branch");
    commit("mine.ts");
    on("dev");
    const sha = commit("theirs.ts");
    const v = devBrought(repo, "dev", "branch");
    expect(v).toMatchObject({
      answered: true,
      branchFiles: ["mine.ts"],
      devFiles: ["theirs.ts"],
      commits: [sha],
      drift: true,
      shared: [],
      risky: [],
      refusal: null,
    });
  });

  it("names a shared file", () => {
    on("branch");
    commit("shared.ts");
    on("dev");
    commit("shared.ts");
    const v = devBrought(repo, "dev", "branch");
    expect(v.shared).toEqual(["shared.ts"]);
    expect(v.refusal).toBe("dev changed shared.ts, which the branch touches");
  });

  it.each(["plans/backlog.md", "plans/inbox.md", "plans/backlog-archive.md"])(
    "doesn't count %s as shared",
    (file) => {
      on("branch");
      commit(file);
      on("dev");
      commit(file);
      expect(devBrought(repo, "dev", "branch")).toMatchObject({ drift: false, shared: [], refusal: null });
    },
  );

  it.each([
    ["db/migrations/0100_x.sql", "a migration"],
    ["lock.json", "the lockfile"],
    ["web/package.json", "a package.json"],
    ["web/tsconfig.json", "a TypeScript config"],
  ])("names %s on dev's side as %s", (file, kind) => {
    on("branch");
    commit("mine.ts");
    on("dev");
    commit(file);
    const v = devBrought(repo, "dev", "branch");
    expect(v.risky).toEqual([{ file, kind }]);
    expect(v.refusal).toBe(`dev brought ${kind} (${file})`);
  });

  // Markdown both sides changed stays out of shared: land's verdict reads it so, and
  // unsynced_safe asks merge-tree whether it conflicts instead (RISA-1620).
  it.each(["plans/topic-plan.md", "docs/sync.md"])("doesn't call %s shared", (file) => {
    on("branch");
    commit(file, "mine.ts");
    on("dev");
    commit(file);
    expect(devBrought(repo, "dev", "branch")).toMatchObject({ drift: true, shared: [], refusal: null });
  });

  // RISA-3555: a prompt's words are the code its script was.
  it.each(["loops/prompts/tidy.sh", "loops/prompts/tidy.md"])("needs a sync for %s on both sides", (file) => {
    on("branch");
    commit(file);
    on("dev");
    commit(file);
    expect(devBrought(repo, "dev", "branch")).toMatchObject({
      shared: [file],
      sharedMarkdown: [],
      refusal: `dev changed ${file}, which the branch touches`,
    });
  });

  // RISA-1482: the landing's report names what the merge took.
  it("names Markdown both sides changed in sharedMarkdown, not shared", () => {
    on("branch");
    commit("docs/a.md", "plans/backlog.md", "mine.ts");
    on("dev");
    commit("docs/a.md", "plans/backlog.md");
    expect(devBrought(repo, "dev", "branch")).toMatchObject({
      drift: true,
      shared: [],
      sharedMarkdown: ["docs/a.md"],
      refusal: null,
    });
  });

  it("treats the context map both sides changed as shared docs, code beside it still shared (RISA-2460)", () => {
    on("branch");
    commit("docs/context-map.json", "shared.ts");
    on("dev");
    commit("docs/context-map.json", "shared.ts");
    expect(devBrought(repo, "dev", "branch")).toMatchObject({
      shared: ["shared.ts"],
      sharedMarkdown: ["docs/context-map.json"],
    });
    on("branch");
    git("reset", "-q", "--hard", "HEAD~1");
    commit("docs/context-map.json");
    expect(devBrought(repo, "dev", "branch")).toMatchObject({
      shared: [],
      sharedMarkdown: ["docs/context-map.json"],
      refusal: null,
    });
  });

  it("still names code shared beside a shared plan", () => {
    on("branch");
    commit("plans/topic-plan.md", "shared.ts");
    on("dev");
    commit("plans/topic-plan.md", "shared.ts");
    expect(devBrought(repo, "dev", "branch").shared).toEqual(["shared.ts"]);
  });

  it("leaves Markdown and CI's two lists off the risky list", () => {
    on("branch");
    commit("mine.ts");
    on("dev");
    commit("db/migrations/notes.md", "ci/q.txt", "ci/brakes.txt");
    expect(devBrought(repo, "dev", "branch")).toMatchObject({ risky: [], refusal: null });
  });

  it("doesn't call a dev that moved only CI's lists drift", () => {
    on("branch");
    commit("mine.ts");
    on("dev");
    commit("ci/q.txt");
    expect(devBrought(repo, "dev", "branch")).toMatchObject({ drift: false, risky: [], refusal: null });
  });

  it("doesn't call CI's lists shared once the branch took dev's, though code still is (RISA-1448)", () => {
    on("dev");
    commit("ci/q.txt", "ci/brakes.txt");
    on("branch");
    // A sync with no merge needed: take dev's CI lists as a commit of their own.
    git("checkout", "dev", "--", "ci/q.txt", "ci/brakes.txt");
    git("commit", "-qm", "take dev's CI lists");
    commit("mine.ts");
    on("dev");
    commit("ci/q.txt", "theirs.ts");
    expect(devBrought(repo, "dev", "branch")).toMatchObject({
      answered: true,
      devFiles: ["ci/brakes.txt", "ci/q.txt", "theirs.ts"],
      drift: true,
      shared: [],
      risky: [],
      refusal: null,
    });
    on("branch");
    commit("shared.ts");
    on("dev");
    commit("shared.ts");
    const v = devBrought(repo, "dev", "branch");
    expect(v.shared).toEqual(["shared.ts"]);
    expect(v.refusal).toBe("dev changed shared.ts, which the branch touches");
  });

  it("still calls a CI list shared when the branch edited it itself", () => {
    on("branch");
    commit("ci/q.txt");
    on("dev");
    commit("ci/q.txt", "theirs.ts");
    const v = devBrought(repo, "dev", "branch");
    expect(v.shared).toEqual(["ci/q.txt"]);
    expect(v.refusal).toBe("dev changed ci/q.txt, which the branch touches");
  });

  it("treats dev renaming a file the branch edits as shared", () => {
    write("big.ts", Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n"));
    git("add", "-A");
    git("commit", "-qm", "a file to rename");
    git("branch", "-f", "branch", "HEAD");
    on("branch");
    commit("big.ts");
    on("dev");
    git("mv", "big.ts", "moved.ts");
    git("commit", "-qm", "rename");
    const v = devBrought(repo, "dev", "branch");
    expect(v.devFiles).toEqual(["big.ts", "moved.ts"]);
    expect(v.shared).toEqual(["big.ts"]);
  });

  it("reports no drift on a synced branch", () => {
    on("dev");
    commit("theirs.ts");
    on("branch");
    git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
    commit("mine.ts");
    expect(devBrought(repo, "dev", "branch")).toMatchObject({
      answered: true,
      devFiles: [],
      commits: [],
      drift: false,
      refusal: null,
    });
  });

  it("counts only dev's commits since the last of several syncs", () => {
    for (const file of ["first.ts", "second.ts"]) {
      on("dev");
      commit(file);
      on("branch");
      git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
    }
    commit("mine.ts");
    on("dev");
    const sha = commit("third.ts");
    expect(devBrought(repo, "dev", "branch")).toMatchObject({
      branchFiles: ["mine.ts"],
      devFiles: ["third.ts"],
      commits: [sha],
    });
  });

  it("counts dev's merges once, along its first parent", () => {
    on("dev");
    git("checkout", "-qb", "side");
    commit("side-1.ts");
    commit("side-2.ts");
    on("dev");
    git("merge", "-q", "--no-ff", "-m", "land side", "side");
    const merge = git("rev-parse", "HEAD");
    const v = devBrought(repo, "dev", "branch");
    expect(v.commits).toEqual([merge]);
    expect(v.devFiles).toEqual(["side-1.ts", "side-2.ts"]);
  });

  it("refuses a missing ref, naming it", () => {
    expect(devBrought(repo, "origin/nope", "branch")).toEqual({
      answered: false,
      refusal: "origin/nope isn't in this checkout",
    });
    expect(devBrought(repo, "dev", "nope")).toEqual({
      answered: false,
      refusal: "nope isn't in this checkout",
    });
  });

  it("refuses a directory that isn't a repository", () => {
    const v = devBrought(mkdtempSync(join(root, "plain-")), "dev", "branch");
    expect(v.answered).toBe(false);
  });

  it("refuses unrelated histories", () => {
    git("checkout", "-q", "--orphan", "alone");
    commit("alone.ts");
    expect(devBrought(repo, "dev", "alone")).toEqual({
      answered: false,
      refusal: "alone shares no history with dev",
    });
  });

  it("refuses criss-crossed merges, which have no one last sync", () => {
    on("dev");
    const d = commit("d.ts");
    on("branch");
    const b = commit("b.ts");
    git("merge", "-q", "--no-ff", "-m", "merge dev", d);
    on("dev");
    git("merge", "-q", "--no-ff", "-m", "merge branch", b);
    const v = devBrought(repo, "dev", "branch");
    expect(v.answered).toBe(false);
    expect(v.refusal).toContain("2 merge bases");
  });
});

describe("a risky rule that says unsynced: lint", () => {
  // The sample's rules, its migrations' rule saying a landing may lint instead of sync.
  let linted;
  beforeAll(() => {
    const dir = mkdtempSync(join(root, "rules-"));
    const { tierData, checkPlanRules } = SAMPLE.config.paths;
    mkdirSync(join(dir, "tools"));
    copyFileSync(join(SAMPLE.root, tierData), join(dir, tierData));
    const rules = JSON.parse(readFileSync(join(SAMPLE.root, checkPlanRules), "utf8"));
    rules.suite.rules[0].unsynced = "lint";
    writeFileSync(join(dir, checkPlanRules), JSON.stringify(rules));
    linted = checkPlanFor({ ...SAMPLE, root: dir });
  });

  it("lets dev bring only its files with no refusal, and asks for a lint", () => {
    on("branch");
    commit("mine.ts");
    on("dev");
    commit("db/migrations/0100_x.sql");
    const v = brought(repo, "dev", "branch", { plan: linted });
    expect(v).toMatchObject({ risky: [{ file: "db/migrations/0100_x.sql", kind: "a migration" }] });
    expect(v).toMatchObject({ refusal: null, lint: true });
  });

  it("refuses as before when dev also brings a risky file of a rule without it", () => {
    on("branch");
    commit("mine.ts");
    on("dev");
    commit("db/migrations/0100_x.sql", "lock.json");
    const v = brought(repo, "dev", "branch", { plan: linted });
    expect(v).toMatchObject({ refusal: "dev brought the lockfile (lock.json)", lint: false });
  });

  it("still refuses a shared file", () => {
    on("branch");
    commit("shared.ts");
    on("dev");
    commit("shared.ts", "db/migrations/0100_x.sql");
    const v = brought(repo, "dev", "branch", { plan: linted });
    expect(v).toMatchObject({ refusal: "dev changed shared.ts, which the branch touches", lint: false });
  });

  it("changes nothing for a plan without the field", () => {
    on("branch");
    commit("mine.ts");
    on("dev");
    commit("db/migrations/0100_x.sql");
    expect(devBrought(repo, "dev", "branch")).toMatchObject({
      refusal: "dev brought a migration (db/migrations/0100_x.sql)",
      lint: false,
    });
  });
});

describe("the command line", () => {
  // On the fixture project's config and rules, never the checkout's.
  const env = { ...process.env, RISA_CONFIG: join(HERE, "../fixture-project/risa.json") };
  const cli = (...args) =>
    spawnSync(process.execPath, [join(HERE, "dev-brought.ts"), ...args], { encoding: "utf8", env });

  it("prints the verdict as JSON and exits 0, a refusal included", () => {
    on("branch");
    commit("shared.ts");
    on("dev");
    commit("shared.ts");
    const r = cli("--repo", repo, "--dev", "dev", "--tip", "branch");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ answered: true, shared: ["shared.ts"] });
  });

  it("exits 2 on a missing argument", () => {
    expect(cli("--repo", repo).status).toBe(2);
  });
});

// A guard test reads files by listing them, so file-disjointness can't see it (RISA-1997).
describe("a guard test crossing", () => {
  const GUARD = "loops/test-support/test-loops-files.test.mjs";

  it("refuses when the branch changed the guard and dev brought a file it reads", () => {
    on("branch");
    commit(GUARD);
    on("dev");
    commit("loops/x.test.mjs");
    const v = devBrought(repo, "dev", "branch");
    expect(v).toMatchObject({ shared: [], guards: [{ test: GUARD, file: "loops/x.test.mjs" }], lint: false });
    expect(v.refusal).toContain(GUARD);
    expect(v.refusal).toContain("loops/x.test.mjs");
  });

  it("refuses the reverse: the branch changed a file the guard reads and dev brought the guard", () => {
    on("branch");
    commit("loops/x.test.mjs");
    on("dev");
    commit(GUARD);
    const v = devBrought(repo, "dev", "branch");
    expect(v).toMatchObject({ guards: [{ test: GUARD, file: "loops/x.test.mjs" }], lint: false });
    expect(v.refusal).toContain(GUARD);
  });

  it("still lands unsynced when dev touched a file no guard reads", () => {
    on("branch");
    commit(GUARD);
    on("dev");
    commit("web/x.ts");
    expect(devBrought(repo, "dev", "branch")).toMatchObject({ guards: [], refusal: null });
  });
});
