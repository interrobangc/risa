// `risa backlog ci-file` (./backlog-filing.ts) through its front, on a project whose backlog is on the trunk: the finds and
// the quarantine list in one commit. Off the trunk the list is a commit of its own: the store's and
// the hub's homes test that (backlog/storage/store-home.test.mjs, hub-home.test.mjs). What becomes of
// each find is filing.mjs's tests'.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../loops/config/config.ts";
import { removeTemp, runGroup, runShort, tempDir } from "../loops/test-support/test-temp.mjs";

const CLI = new URL("../loops/commands/backlog-front.ts", import.meta.url).pathname;
const env = { ...process.env, BACKLOG_BY: "", GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test" };
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => {
  const r = runShort("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
};
/** `backlog ARGS` in REPO with INPUT on stdin. */
const command = (
  /** @type {string} */ repo,
  /** @type {string[]} */ args,
  input = "",
  /** @type {Record<string, string>} */ over = {},
) => {
  const r = runGroup("node", [CLI, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...env, ...over },
    input,
  });
  return { status: r.status, out: String(r.stdout).trim(), err: String(r.stderr).trim() };
};

describe("backlog ci-file", () => {
  const FILE = "loops/a.test.mjs";
  const LIST = loadConfig().config.paths.quarantine;
  const flake = {
    key: "k1",
    title: "CI flake: a",
    prd: "fixes-tooling",
    note: "flaked",
    quarantine: { file: FILE, name: "one" },
  };
  /** @type {string} */ let dir;
  /** @type {string} */ let repo;
  /** @type {string} */ let origin;
  const file = (/** @type {any[]} */ findings, /** @type {string[]} */ ...flags) => {
    const r = command(repo, ["ci-file", ...flags], JSON.stringify({ findings }));
    if (r.status !== 0) throw new Error(`ci-file: ${r.err}`);
    return JSON.parse(r.out);
  };
  const count = (ref = "dev") => Number(git(repo, "rev-list", "--count", ref));
  const list = () => git(repo, "show", `HEAD:${LIST}`);
  beforeAll(() => {
    dir = realpathSync(tempDir("backlog-ci-file-"));
    repo = join(dir, "repo");
    origin = join(dir, "origin.git");
    git(dir, "init", "-q", "--bare", "-b", "dev", origin);
    git(dir, "init", "-q", "-b", "dev", repo);
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "commit.gpgsign", "false");
    git(repo, "remote", "add", "origin", origin);
    mkdirSync(join(repo, "plans"));
    mkdirSync(join(repo, LIST, ".."), { recursive: true });
    writeFileSync(
      join(repo, "plans/backlog.md"),
      `# Backlog\n\n${loadConfig().config.backlog.prdsHeading}\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| \`fixes-tooling\` | standing | — | — | the fixes |\n\n## Items\n`,
    );
    writeFileSync(join(repo, LIST), "# the quarantine\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    git(repo, "push", "-q", "origin", "dev");
  });
  afterAll(() => removeTemp(dir));

  it("files and quarantines in one commit, followed by a push", () => {
    const before = count();
    const out = file([flake], "--push");
    expect(out).toMatchObject({ filed: [{ key: "k1", id: "B-1", created: true }], pushed: true });
    expect(count()).toBe(before + 1);
    expect(git(repo, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual([
      "plans/backlog.md",
      LIST,
    ]);
    expect(list()).toContain(`${FILE}\tone\tB-1`);
    expect(git(origin, "rev-parse", "dev")).toBe(git(repo, "rev-parse", "dev"));
    expect(readFileSync(join(repo, LIST), "utf8")).toContain("B-1");
  });

  it("a second find only adds a note, and never amends", () => {
    const head = git(repo, "rev-parse", "HEAD");
    expect(file([flake])).toMatchObject({ filed: [{ id: "B-1", created: false }], pushed: null });
    expect(git(repo, "rev-parse", "HEAD~1")).toBe(head);
    expect(list().match(/B-1/g)).toHaveLength(1);
    const text = readFileSync(join(repo, "plans/backlog.md"), "utf8");
    expect(text.match(/### B-/g)).toHaveLength(1);
    expect(text).toContain("[ci-key k1]");
  });

  it("a brake-list flake is filed with no entry", () => {
    const out = file([{ ...flake, key: "k2", title: "CI flake: b", quarantine: null }]);
    expect(out.filed[0]).toMatchObject({ id: "B-2", created: true });
    expect(list()).not.toContain("B-2");
  });

  it("a done item's entry leaves on the next write", () => {
    expect(command(repo, ["set", "B-1", "status=dropped"]).status).toBe(0);
    expect(file([]).removed).toEqual([`${FILE}\tone\tB-1`]);
    expect(list()).not.toContain("B-1");
    expect(readFileSync(join(repo, LIST), "utf8")).not.toContain("B-1");
  });

  it("refuses to force a push onto a diverged origin", () => {
    const other = join(dir, "other");
    git(dir, "clone", "-q", "-b", "dev", origin, other);
    git(other, "config", "user.email", "test@example.com");
    git(other, "config", "user.name", "Test");
    git(other, "commit", "-q", "--allow-empty", "-m", "elsewhere");
    git(other, "push", "-q", "origin", "dev");
    const theirs = git(other, "rev-parse", "HEAD");
    const out = file(
      [{ ...flake, key: "k3", title: "CI flake: c", quarantine: { file: FILE, name: "three" } }],
      "--push",
    );
    expect(out.pushed).toBe(false);
    expect(git(origin, "rev-parse", "dev")).toBe(theirs);
  });

  it("two finds of one key in one run are one item", () => {
    const again = { ...flake, key: "k4", title: "CI flake: d", quarantine: null };
    const { filed } = file([again, { ...again, note: "flaked again" }]);
    expect(filed.map((/** @type {any} */ f) => f.created)).toEqual([true, false]);
    expect(new Set(filed.map((/** @type {any} */ f) => f.id)).size).toBe(1);
  });

  it("a running topic with the list among its hot files keeps its flake off it, noted (RISA-2658)", () => {
    const held = { ...flake, key: "k5", title: "CI flake: e", quarantine: null };
    const [{ id }] = file([held]).filed;
    git(repo, "worktree", "add", "-q", "-b", "prd/orchard", join(dir, "orchard"));
    for (const args of [
      ["prd", "add", "orchard", `hot=${LIST}`],
      ["claim", id, "--as", "prd/orchard"],
    ]) {
      const r = command(repo, args);
      expect(r.status, r.err).toBe(0);
    }
    const out = file([{ ...held, quarantine: { file: FILE, name: "five" } }]);
    expect(out.held).toEqual([expect.objectContaining({ id, topic: "orchard" })]);
    expect(list()).not.toContain(id);
  });

  it("is refused where the config names no list, with nothing filed", () => {
    const { paths, ...rest } = loadConfig().config;
    const { quarantine: _none, ...others } = paths;
    const config = join(dir, "no-list.json");
    writeFileSync(config, JSON.stringify({ ...rest, paths: others }));
    const before = count();
    const r = command(repo, ["ci-file"], JSON.stringify({ findings: [flake] }), { RISA_CONFIG: config });
    expect([r.status, r.out]).toEqual([1, ""]);
    expect(r.err).toContain("no quarantine list");
    expect(count()).toBe(before);
  });
});
