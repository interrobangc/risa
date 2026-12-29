// `risa backlog ci-file` (./backlog-filing.ts) through its front, on a project whose backlog is on the trunk: the finds and
// the quarantine list in one commit. Off the trunk the list is a commit of its own: the store's and
// the hub's homes test that (backlog/storage/store-home.test.mjs, hub-home.test.mjs). What becomes of
// each find is filing.mjs's tests'. Each call starts the command, most of this file's time, so a run's
// finds go in one call wherever the cases don't need two (RISA-3698).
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
      `# Backlog\n\n${loadConfig().config.backlog.prdsHeading}\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| \`fixes-tooling\` | standing | — | — | the fixes |\n| \`orchard\` | — | — | \`${LIST}\` | the orchard |\n\n## Items\n`,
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

  describe("a second run, of several finds", () => {
    const [b, c, d] = ["b", "c", "d"].map((n, i) => ({
      ...{ ...flake, key: `k${i + 2}`, title: `CI flake: ${n}`, quarantine: null },
    }));
    /** @type {string} */ let head;
    /** @type {any[]} */ let filed;
    beforeAll(() => {
      head = git(repo, "rev-parse", "HEAD");
      const out = file([{ ...flake, note: "flaked once more" }, b, c, { ...c, note: "flaked again" }, d]);
      expect(out.pushed).toBe(null);
      filed = out.filed;
    });

    it("only adds a note to one it knows, and never amends", () => {
      expect(filed[0]).toMatchObject({ id: "B-1", created: false });
      expect(git(repo, "rev-parse", "HEAD~1")).toBe(head);
      expect(list().match(/B-1/g)).toHaveLength(1);
      const text = readFileSync(join(repo, "plans/backlog.md"), "utf8");
      expect(text.match(/### B-/g)).toHaveLength(4);
      expect(text).toContain("[ci-key k1]");
      expect(text.slice(text.indexOf("### B-1"), text.indexOf("### B-2"))).toContain("flaked once more");
    });

    it("files a brake-list flake with no entry", () => {
      expect(filed[1]).toMatchObject({ id: "B-2", created: true });
      expect(list()).not.toContain("B-2");
    });

    it("makes two finds of one key one item", () => {
      expect(filed.slice(2, 4)).toMatchObject([
        { id: "B-3", created: true },
        { id: "B-3", created: false },
      ]);
    });

    it("a running topic with the list among its hot files keeps its flake off it, noted (RISA-2658)", () => {
      const { id } = filed[4];
      git(repo, "worktree", "add", "-q", "-b", "prd/orchard", join(dir, "orchard"));
      const r = command(repo, ["claim", id, "--as", "prd/orchard"]);
      expect(r.status, r.err).toBe(0);
      const out = file([{ ...d, quarantine: { file: FILE, name: "five" } }]);
      expect(out.held).toEqual([expect.objectContaining({ id, topic: "orchard" })]);
      expect(list()).not.toContain(id);
    });
  });

  it("a done item's entry leaves on the next write, whose push is never forced onto a diverged origin", () => {
    expect(command(repo, ["set", "B-1", "status=dropped"]).status).toBe(0);
    const other = join(dir, "other");
    git(dir, "clone", "-q", "-b", "dev", origin, other);
    git(other, "config", "user.email", "test@example.com");
    git(other, "config", "user.name", "Test");
    git(other, "commit", "-q", "--allow-empty", "-m", "elsewhere");
    git(other, "push", "-q", "origin", "dev");
    const theirs = git(other, "rev-parse", "HEAD");
    const out = file([], "--push");
    expect(out).toMatchObject({ removed: [`${FILE}\tone\tB-1`], pushed: false });
    expect(list()).not.toContain("B-1");
    expect(readFileSync(join(repo, LIST), "utf8")).not.toContain("B-1");
    expect(git(origin, "rev-parse", "dev")).toBe(theirs);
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
