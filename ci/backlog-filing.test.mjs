// `risa backlog ci-file` (./backlog-filing.ts) through its front, on a project whose backlog is on the trunk: the finds and
// the quarantine list in one commit. Off the trunk the list is a commit of its own: the store's and
// the hub's homes test that (backlog/storage/store-home.test.mjs, hub-home.test.mjs). What becomes of
// each find is filing.mjs's tests'. The first case starts the command, its finds on stdin; the rest run it
// in this process, as Node's start was most of this file's time (RISA-3698).
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runBacklog } from "../backlog/door.ts";
import { loadConfig } from "../loops/config/config.ts";
import { inProcess } from "../loops/test-support/in-process.ts";
import { refIn } from "../loops/test-support/git-init.mjs";
import { removeTemp, runGroup, runShort, tempDir } from "../loops/test-support/test-temp.mjs";
import { ciFile } from "./backlog-filing.ts";

const CLI = new URL("../loops/commands/backlog-front.ts", import.meta.url).pathname;
const env = { ...process.env, BACKLOG_BY: "", GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test" };
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => {
  const r = runShort("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
};
/** The commit of dev in the git folder DIR, read with no git started (RISA-3698). */
const tip = (/** @type {string} */ dir) => refIn(dir, "refs/heads/dev");
/** `backlog ARGS` in REPO with INPUT on stdin, as the command by itself. */
const command = (/** @type {string} */ repo, /** @type {string[]} */ args, input = "") => {
  const r = runGroup("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env, input });
  return { status: r.status, out: String(r.stdout).trim(), err: String(r.stderr).trim() };
};
/** The same in this process, OVER in its environment. */
const here = async (
  /** @type {string} */ repo,
  /** @type {string[]} */ argv,
  input = "",
  /** @type {Record<string, string>} */ over = {},
) => {
  const own = { ...env, ...over };
  const words = { "ci-file": (/** @type {any} */ w) => ciFile(w, () => input) };
  const call = async () => {
    const config = loadConfig({ env: own });
    (await runBacklog({ config, argv, env: own, here: repo, words })).end();
  };
  const r = await inProcess(call, { env: own, cwd: repo });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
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
  const answer = (/** @type {{ status: number | null, out: string, err: string }} */ r) => {
    if (r.status !== 0) throw new Error(`ci-file: ${r.err}`);
    return JSON.parse(r.out);
  };
  const file = async (/** @type {any[]} */ findings, /** @type {string[]} */ ...flags) =>
    answer(await here(repo, ["ci-file", ...flags], JSON.stringify({ findings })));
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
    const out = answer(command(repo, ["ci-file", "--push"], JSON.stringify({ findings: [flake] })));
    expect(out).toMatchObject({ filed: [{ key: "k1", id: "B-1", created: true }], pushed: true });
    expect(count()).toBe(before + 1);
    expect(git(repo, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual([
      "plans/backlog.md",
      LIST,
    ]);
    expect(list()).toContain(`${FILE}\tone\tB-1`);
    expect(tip(origin)).toBe(tip(join(repo, ".git")));
    expect(readFileSync(join(repo, LIST), "utf8")).toContain("B-1");
  });

  describe("a second run, of several finds", () => {
    const [b, c, d] = ["b", "c", "d"].map((n, i) => ({
      ...{ ...flake, key: `k${i + 2}`, title: `CI flake: ${n}`, quarantine: null },
    }));
    /** @type {string} */ let head;
    /** @type {any[]} */ let filed;
    beforeAll(async () => {
      head = tip(join(repo, ".git"));
      const out = await file([
        { ...flake, note: "flaked once more" },
        b,
        c,
        { ...c, note: "flaked again" },
        d,
      ]);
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

    it("a running topic with the list among its hot files keeps its flake off it, noted (RISA-2658)", async () => {
      const { id } = filed[4];
      git(repo, "worktree", "add", "-q", "-b", "prd/orchard", join(dir, "orchard"));
      const r = await here(repo, ["claim", id, "--as", "prd/orchard"]);
      expect(r.status, r.err).toBe(0);
      const out = await file([{ ...d, quarantine: { file: FILE, name: "five" } }]);
      expect(out.held).toEqual([expect.objectContaining({ id, topic: "orchard" })]);
      expect(list()).not.toContain(id);
    });
  });

  it("a done item's entry leaves on the next write, whose push is never forced onto a diverged origin", async () => {
    expect((await here(repo, ["set", "B-1", "status=dropped"])).status).toBe(0);
    const other = join(dir, "other");
    git(dir, "clone", "-q", "-b", "dev", origin, other);
    git(other, "config", "user.email", "test@example.com");
    git(other, "config", "user.name", "Test");
    git(other, "commit", "-q", "--allow-empty", "-m", "elsewhere");
    git(other, "push", "-q", "origin", "dev");
    const theirs = tip(join(other, ".git"));
    const out = await file([], "--push");
    expect(out).toMatchObject({ removed: [`${FILE}\tone\tB-1`], pushed: false });
    expect(list()).not.toContain("B-1");
    expect(readFileSync(join(repo, LIST), "utf8")).not.toContain("B-1");
    expect(tip(origin)).toBe(theirs);
  });

  it("a landing's stale entry leaves the trunk in one commit, pushed, its item noted (RISA-6347)", async () => {
    git(repo, "fetch", "-q", "origin");
    git(repo, "merge", "-q", "-m", "theirs", "origin/dev");
    const { filed } = await file([
      { ...flake, key: "k9", title: "CI flake: nine", quarantine: { file: FILE, name: "nine" } },
    ]);
    const [{ id }] = filed;
    expect(list()).toContain(`${FILE}\tnine\t${id}`);
    const { config } = loadConfig();
    const own = join(dir, "checked.json");
    // Refuses any list that names a test: none of them is in the trunk any more.
    writeFileSync(join(dir, "check.sh"), `! grep -q "^loops/" "$1/${LIST}"\n`);
    writeFileSync(
      own,
      JSON.stringify({ ...config, hooks: { quarantineCheck: `bash ${join(dir, "check.sh")}` } }),
    );
    const before = count();
    const input = JSON.stringify({ findings: [], landed: [FILE] });
    const out = answer(await here(repo, ["ci-file", "--push"], input, { RISA_CONFIG: own }));
    expect(out).toMatchObject({
      gone: [{ id, file: FILE, name: "nine", noted: true }],
      unjudged: [],
      pushed: true,
    });
    expect(count()).toBe(before + 1);
    expect(list()).not.toContain(id);
    expect(tip(origin)).toBe(tip(join(repo, ".git")));
    const text = readFileSync(join(repo, "plans/backlog.md"), "utf8");
    expect(text.slice(text.indexOf(`### ${id}`))).toContain('the entry for "nine"');
  });

  it("is refused where the config names no list, with nothing filed", async () => {
    const { paths, ...rest } = loadConfig().config;
    const { quarantine: _none, ...others } = paths;
    const config = join(dir, "no-list.json");
    writeFileSync(config, JSON.stringify({ ...rest, paths: others }));
    const before = count();
    const r = await here(repo, ["ci-file"], JSON.stringify({ findings: [flake] }), { RISA_CONFIG: config });
    expect([r.status, r.out]).toEqual([1, ""]);
    expect(r.err).toContain("no quarantine list");
    expect(count()).toBe(before);
  });
});
