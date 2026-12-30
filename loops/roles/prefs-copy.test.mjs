// `risa backlog prefs`: the pulled copy of the preferences. A temp bare repo stands in
// for the private store, the project is a temp repo with `inbox.planning` and a
// worktree of its own, and the clones folders are the test's (RISA_INBOX_STORE), so
// nothing reads ~/.risa or this checkout.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { BRANCH } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { PREFS_FILE } from "./prefs-home.ts";

const BACKLOG = new URL("../commands/backlog-front.ts", import.meta.url).pathname;
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const STORE_FILE = `sample/${PREFS_FILE}`;
const TASTE = "# Preferences\n\n- chose: tabs over spaces [agents only: taste]\n";
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

/** @type {string} */ let root;
/** @type {string} */ let storeRemote;
/** @type {string} */ let dir;
/** @type {string} */ let wt;
/** @type {Record<string, string | undefined>} */ let env;

/** `backlog …` from CWD (default: the main checkout), with the clones folder CLONES. */
const backlog = (args, { cwd = dir, clones = "clones" } = {}) => {
  const r = spawnSync("node", [BACKLOG, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...env, RISA_CONFIG: join(dir, "risa.json"), RISA_INBOX_STORE: join(root, clones) },
  });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const elsewhere = () => storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(root, "clones-other") } });
const storeCommits = () => Number(git(storeRemote, "rev-list", "--count", BRANCH));
const local = (at = wt) => join(at, "docs", "preferences.md");
const excludeLines = () => {
  const path = join(git(wt, "rev-parse", "--path-format=absolute", "--git-common-dir"), "info/exclude");
  return (existsSync(path) ? readFileSync(path, "utf8") : "").split("\n");
};

beforeEach(() => {
  root = realpathSync(tempDir("prefs-copy-"));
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
  git(dir, "worktree", "add", "-q", "-b", "plan/t", wt);
  elsewhere().write("sample/backlog.md", () => "# Backlog\n", "seed", { log: () => {} });
});
afterEach(() => removeTemp(root));

describe("backlog prefs, the store home", () => {
  beforeEach(() => {
    elsewhere().write(STORE_FILE, () => TASTE, "seed prefs", { log: () => {} });
  });

  it("pulls the doc into the worktree, excluded once, with a clean git status", () => {
    const r = backlog(["prefs", "pull", "--dir", wt]);
    expect(r.status, r.err).toBe(0);
    expect(readFileSync(local(), "utf8")).toBe(TASTE);
    expect(excludeLines().filter((l) => l === "/docs/preferences.md")).toHaveLength(1);
    expect(git(wt, "status", "--porcelain")).toBe("");
    expect(backlog(["prefs", "pull", "--dir", wt]).status).toBe(0);
    expect(excludeLines().filter((l) => l === "/docs/preferences.md")).toHaveLength(1);
  });

  it("saves an edit in one store commit with the given subject; an unchanged save makes none", () => {
    backlog(["prefs", "pull", "--dir", wt]);
    const edited = `${TASTE}- chose: one store commit per save [agents only: taste]\n`;
    writeFileSync(local(), edited);
    const before = storeCommits();
    const r = backlog(["prefs", "save", "--dir", wt, "-m", "docs(prefs): a rule"]);
    expect(r.status, r.err).toBe(0);
    expect(storeCommits()).toBe(before + 1);
    expect(git(storeRemote, "log", "-1", "--format=%s", BRANCH)).toBe("docs(prefs): a rule");
    expect(elsewhere().read(STORE_FILE)).toBe(edited);

    expect(backlog(["prefs", "save", "--dir", wt, "-m", "again"])).toMatchObject({
      status: 0,
      out: "nothing to save: the preferences are saved",
    });
    expect(storeCommits()).toBe(before + 1);
  });

  it("refuses a save after another commit moved the store's copy, writing nothing", () => {
    backlog(["prefs", "pull", "--dir", wt]);
    elsewhere().write(STORE_FILE, () => "# Theirs\n", "theirs", { log: () => {} });
    writeFileSync(local(), "# Mine\n");
    const before = storeCommits();
    const r = backlog(["prefs", "save", "--dir", wt, "-m", "mine"]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("the store's preferences changed since the pull: pull again and redo");
    expect(storeCommits()).toBe(before);
    expect(elsewhere().read(STORE_FILE)).toBe("# Theirs\n");
  });

  it("refuses a pull over an unsaved edit", () => {
    backlog(["prefs", "pull", "--dir", wt]);
    writeFileSync(local(), "# Edited\n");
    const r = backlog(["prefs", "pull", "--dir", wt]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("differs from the pull");
    expect(readFileSync(local(), "utf8")).toBe("# Edited\n");
  });

  it("show prints the store's copy over the checkout's", () => {
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(local(dir), "# Repo\n");
    expect(backlog(["prefs", "show"])).toMatchObject({ status: 0, out: TASTE.trim() });
  });
});

describe("backlog prefs, what carries an order", () => {
  const RULE = "- **Default on silence:** take it. Never (`--waits`): money. (a note, 2026-11-22)";
  const CARRIER = "  - [code: risa:loops/review/review-rules.ts]";
  /** Risa's own project, its backlog a file: B-1 waits in a held topic, B-2 in an open one, B-3 was dropped. */
  const risaProject = () => {
    const risa = join(root, "tool");
    mkdirSync(risa);
    git(risa, "init", "-q", "-b", "dev");
    const { inbox: _inbox, ...own } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(risa, "risa.json"),
      JSON.stringify({ ...own, name: "tool", tool: { ...own.tool, self: true } }),
    );
    const item = (n, status, prd) =>
      `### B-${n} · bug · Item ${n}\n\n- status: ${status}\n- prd: ${prd}\n- owner:\n- commit:\n\n`;
    mkdirSync(join(risa, "plans"));
    writeFileSync(
      join(risa, own.paths.backlog),
      `# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| \`jam\` | hold | — | — | x |\n| \`tea\` | — | — | — | x |\n\n## Items\n\n${item(1, "triaged", "jam")}${item(2, "triaged", "tea")}${item(3, "dropped", "jam")}`,
    );
    writeFileSync(env.RISA_MACHINE_CONFIG, JSON.stringify({ repos: [{ path: dir }, { path: risa }] }));
  };

  it("in the store: refused with every fault named and nothing written, saved once each is there", () => {
    risaProject();
    // An old order whose file has gone since: marked, unchanged, so not looked up again.
    const old = "- **Old:** x [code: gone.ts]\n";
    elsewhere().write(STORE_FILE, () => `${TASTE}${old}`, "seed prefs", { log: () => {} });
    backlog(["prefs", "pull", "--dir", wt]);
    const before = storeCommits();
    const bad = [
      "- **Unmarked:** a",
      "- **Held:** b [risa: B-1]",
      "- **Missing:** c [risa: B-9]",
      "- **No file:** d [code: none.ts]",
      "- **No file of Risa's:** e [code: risa:none.ts]",
      "- **Another folder's:** f [code: ../sample/risa.json]",
      `${RULE} [agents only: x]`,
    ];
    writeFileSync(local(), `${TASTE}${old}${bad.join("\n")}\n`);
    const refused = backlog(["prefs", "save", "--dir", wt, "-m", "rules"]);
    expect(refused.status).toBe(1);
    const named = [
      "Unmarked",
      "Held",
      "Missing",
      "No file",
      "No file of Risa's",
      "Another folder's",
      "Default on silence",
    ];
    expect([...refused.err.matchAll(/^ {2}"(.+?)"/gm)].map((m) => m[1])).toEqual(named);
    expect(storeCommits()).toBe(before);

    const good = [
      "- **Item:** a [risa: B-2]",
      "- **Dropped:** b [risa: B-3]",
      "- **File:** c [code: risa.json]",
      RULE,
      CARRIER,
    ];
    writeFileSync(local(), `${TASTE}${old}${good.join("\n")}\n`);
    const saved = backlog(["prefs", "save", "--dir", wt, "-m", "rules"]);
    expect(saved.status, saved.err).toBe(0);
    expect(storeCommits()).toBe(before + 1);
  });

  it("an unchanged copy with an unmarked order is refused too", () => {
    elsewhere().write(STORE_FILE, () => `${TASTE}- **Old:** x\n`, "seed prefs", { log: () => {} });
    backlog(["prefs", "pull", "--dir", wt]);
    const r = backlog(["prefs", "save", "--dir", wt]);
    expect(r.status).toBe(1);
    expect(r.err).toContain('"Old"');
  });

  it("says no item can be looked up where no project on the machine is Risa's own", () => {
    elsewhere().write(STORE_FILE, () => TASTE, "seed prefs", { log: () => {} });
    writeFileSync(env.RISA_MACHINE_CONFIG, JSON.stringify({ repos: [{ path: dir }] }));
    backlog(["prefs", "pull", "--dir", wt]);
    writeFileSync(local(), `${TASTE}- **Item:** a [risa: B-2]\n`);
    const r = backlog(["prefs", "save", "--dir", wt]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("tool.self");
  });

  it("in the repo: checked against the doc at HEAD before it says to commit", () => {
    mkdirSync(join(wt, "docs"), { recursive: true });
    writeFileSync(local(), "- **Old:** x [code: gone.ts]\n");
    git(wt, "add", ".");
    git(wt, "commit", "-q", "-m", "prefs");
    writeFileSync(local(), "- **Old:** x [code: gone.ts]\n- **New:** y\n");
    const r = backlog(["prefs", "save", "--dir", wt]);
    expect(r.status).toBe(1);
    expect(r.err).toContain('"New"');
    expect(r.err).not.toContain('"Old"');
    writeFileSync(local(), "- **Old:** x [code: gone.ts]\n- **New:** y [code: risa.json]\n");
    expect(backlog(["prefs", "save", "--dir", wt])).toMatchObject({
      status: 0,
      out: "the preferences are in the repo: commit docs/preferences.md on the branch",
    });
  });
});

describe("backlog prefs, the repo home", () => {
  it("pull writes nothing and names the repo; save says to commit it; show prints the checkout's", () => {
    expect(backlog(["prefs", "show"]).status).toBe(1);
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(local(dir), "# Repo\n");

    expect(backlog(["prefs", "pull", "--dir", wt])).toMatchObject({
      status: 0,
      out: "nothing to pull: the repo holds the preferences (docs/preferences.md)",
    });
    expect(existsSync(local())).toBe(false);
    expect(excludeLines()).not.toContain("/docs/preferences.md");

    const before = storeCommits();
    expect(backlog(["prefs", "save", "--dir", wt])).toMatchObject({
      status: 0,
      out: "the preferences are in the repo: commit docs/preferences.md on the branch",
    });
    expect(storeCommits()).toBe(before);

    expect(backlog(["prefs", "show"])).toMatchObject({ status: 0, out: "# Repo" });
  });
});
