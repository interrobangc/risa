// A backlog on the trunk's files: a write is one commit, or folds into dev's HEAD when amend.ts
// says so. The CLI end to end, against a throwaway repo: a "main checkout" on dev plus a prd/
// worktree, like the real layout. Tests ./trunk-home.ts and ./amend.ts through the command.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup, tempDir } from "../../loops/test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CLI = new URL("../../loops/commands/backlog-front.ts", import.meta.url).pathname;
const env = { ...process.env, BACKLOG_BY: "", GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test" };
const run = (file, args, cwd, over = {}) => {
  const r = runGroup(file, args, { cwd, encoding: "utf8", env: { ...env, ...over } });
  return { status: r.status, out: String(r.stdout).trim(), err: String(r.stderr) };
};
const ok = (r) => {
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.err}`);
  return r.out;
};
const git = (cwd, ...a) => ok(run("git", ["-C", cwd, ...a]));
const cli = (cwd, ...a) => ok(run("node", [CLI, ...a], cwd));
const cliFails = (cwd, ...a) => {
  const r = run("node", [CLI, ...a], cwd);
  if (r.status === 0) throw new Error("expected the command to fail");
  return r.err;
};

/** Items as the CLI writes them, for fixtures written straight to disk (B-754). */
const items = (...rows) =>
  rows
    .map(
      ([id, type, title, status = "inbox", prd = ""]) =>
        `\n### ${id} · ${type} · ${title}\n\n- status: ${status}\n- prd:${prd && ` ${prd}`}\n- owner:\n- commit:\n`,
    )
    .join("");

describe("backlog CLI: multi-id writes and amending", () => {
  let r3, m3, p3;
  const f3 = () => readFileSync(join(m3, "plans/backlog.md"), "utf8");
  const count = () => Number(git(m3, "rev-list", "--count", "HEAD"));
  const head = () => git(m3, "rev-parse", "HEAD");
  const msg = (rev = "HEAD") => git(m3, "log", "-1", "--format=%B", rev);
  const item = (id) =>
    f3()
      .split(/^### /m)
      .find((s) => s.startsWith(`${id} `)) ?? "";
  let n = 0;
  /** A commit of someone's own work on dev: never amended. */
  const handCommit = () => {
    writeFileSync(join(m3, "hand.txt"), `${++n}\n`);
    git(m3, "add", "hand.txt");
    git(m3, "commit", "-q", "-m", `hand ${n}`);
    return head();
  };

  beforeAll(() => {
    r3 = realpathSync(tempDir("backlog-test-"));
    m3 = join(r3, "repo");
    p3 = join(r3, "prd-z");
    ok(run("git", ["init", "-q", "-b", "dev", m3]));
    git(m3, "config", "user.email", "test@example.com");
    git(m3, "config", "user.name", "Test");
    git(m3, "config", "commit.gpgsign", "false");
    mkdirSync(join(m3, "plans"), { recursive: true });
    const four = ["One", "Two", "Three", "Four"].map((t, i) => [`B-${i + 1}`, "feature", t]);
    writeFileSync(join(m3, "plans/backlog.md"), `# Backlog\n\n## Items\n${items(...four)}`);
    git(m3, "add", ".");
    git(m3, "commit", "-q", "-m", "init");
    git(m3, "worktree", "add", "-q", "-b", "prd/z", p3);
  });
  afterAll(() => removeTemp(r3));

  it("set with several ids is one commit that changes them all", () => {
    handCommit();
    const before = count();
    expect(cli(p3, "set", "B-1", "b-2", "prd=x", "status=triaged")).toBe("updated B-1, B-2");
    expect(count()).toBe(before + 1);
    for (const id of ["B-1", "B-2"]) expect(item(id)).toMatch(/- status: triaged\n- prd: x/);
    expect(item("B-3")).not.toMatch(/prd: x/);
    expect(git(m3, "log", "-1", "--format=%s")).toBe("chore(backlog): B-1, B-2: set prd=x, status=triaged");
  });

  it("set --note sets the fields and notes each item in one commit; alone it only notes; no text is a usage error", () => {
    handCommit();
    const before = count();
    expect(cli(p3, "set", "B-3", "status=triaged", "prd=fixes-x", "--note", "why")).toBe("updated B-3");
    expect(count()).toBe(before + 1);
    expect(item("B-3")).toMatch(/- status: triaged\n- prd: fixes-x/);
    expect(item("B-3")).toMatch(/\(prd\/z\): why/);
    expect(git(m3, "log", "-1", "--format=%s")).toBe(
      "chore(backlog): B-3: set status=triaged, prd=fixes-x, with a note",
    );

    handCommit();
    expect(cli(p3, "set", "B-2", "B-4", "prd=fixes-y", "--note", "both seen")).toBe("updated B-2, B-4");
    expect(count()).toBe(before + 3);
    for (const id of ["B-2", "B-4"]) expect(item(id)).toMatch(/- prd: fixes-y[\s\S]*\(prd\/z\): both seen/);
    expect(item("B-1")).not.toMatch(/both seen/);

    // `--note` alone notes the item and changes no field (RISA-2135).
    handCommit();
    const fields = item("B-1");
    expect(cli(p3, "set", "B-1", "--note", "why alone")).toBe("updated B-1");
    expect(count()).toBe(before + 5);
    expect(item("B-1")).toMatch(/\(prd\/z\): why alone/);
    const fieldLines = (t) => t.split("\n").filter((l) => /^- \w+: /.test(l));
    expect(fieldLines(item("B-1"))).toEqual(fieldLines(fields));

    const at = head();
    const text = f3();
    expect(cliFails(p3, "set", "B-1")).toMatch(/usage: set B-n… key=value… \[--note TEXT\]/);
    expect(cliFails(p3, "set", "B-1", "--note", " ")).toMatch(/--note needs text/);
    expect(cliFails(p3, "set", "B-1", "prd=z", "--note", " ")).toMatch(/--note needs text/);
    expect(head()).toBe(at);
    expect(f3()).toBe(text);
  });

  it("note with several ids is one commit; ids after the first need the B- prefix", () => {
    handCommit();
    const before = count();
    expect(cli(p3, "note", "B-1", "B-3", "2", "tests", "fail")).toBe("noted B-1, B-3");
    expect(count()).toBe(before + 1);
    for (const id of ["B-1", "B-3"]) expect(item(id)).toMatch(/\(prd\/z\): 2 tests fail/);
    expect(item("B-2")).not.toMatch(/tests fail/);
    expect(git(m3, "log", "-1", "--format=%s")).toBe("chore(backlog): B-1, B-3: note");
  });

  it("claim with several ids is all or nothing, and names the conflict", () => {
    expect(cli(m3, "claim", "B-1", "--as", "prd/a")).toBe("B-1 claimed by prd/a");
    const at = head();
    const text = f3();
    expect(cliFails(p3, "claim", "B-2", "B-1", "B-3")).toMatch(
      /B-1 is already claimed by prd\/a; nothing claimed/,
    );
    expect(head()).toBe(at);
    expect(f3()).toBe(text);
    expect(cli(p3, "claim", "B-2", "B-3")).toBe("B-2 claimed by prd/z\nB-3 claimed by prd/z");
    for (const id of ["B-2", "B-3"]) expect(item(id)).toMatch(/- owner: prd\/z/);
  });

  it("a quick second write amends the first: one commit, every id in the subject, both writes' lines", () => {
    const hand = handCommit();
    cli(p3, "note", "B-1", "first");
    const first = head();
    cli(m3, "set", "B-4", "prd=y");
    expect(git(m3, "rev-parse", "HEAD^")).toBe(hand);
    expect(head()).not.toBe(first);
    expect(git(m3, "log", "-1", "--format=%s")).toBe("chore(backlog): B-1, B-4: note, set");
    expect(msg()).toBe(
      [
        "chore(backlog): B-1, B-4: note, set",
        "",
        "B-1: note",
        "By: prd/z",
        "",
        "B-4: set prd=y",
        "By: Test",
        "",
        "Backlog-Tool: note, set",
        "Backlog-Ids: B-1, B-4",
      ].join("\n"),
    );
    expect(item("B-1")).toMatch(/first/);
    expect(item("B-4")).toMatch(/- prd: y/);
    cli(p3, "note", "B-2", "B-3", "B-4", "B-1", "third");
    expect(git(m3, "rev-parse", "HEAD^")).toBe(hand);
    expect(git(m3, "log", "-1", "--format=%s")).toBe("chore(backlog): B-1, B-4, B-2 +1: note, set");
    expect(git(m3, "status", "--porcelain")).toBe("");
  });

  it("a write after the prd/ branch merged dev makes a new commit", () => {
    handCommit();
    cli(m3, "note", "B-1", "before the sync");
    const synced = head();
    git(p3, "merge", "-q", "--no-ff", "-m", "sync dev", "dev");
    cli(m3, "note", "B-2", "after the sync");
    expect(git(m3, "rev-parse", "HEAD^")).toBe(synced);
    expect(git(m3, "log", "-1", "--format=%s")).toBe("chore(backlog): B-2: note");
  });

  it("a write after a hand commit makes a new commit", () => {
    cli(m3, "note", "B-1", "x");
    const hand = handCommit();
    cli(m3, "note", "B-2", "y");
    expect(git(m3, "rev-parse", "HEAD^")).toBe(hand);
    expect(msg(hand)).toBe("hand " + n);
  });

  it("a write when HEAD is over 10 minutes old makes a new commit", () => {
    handCommit();
    const old = `@${Math.floor(Date.now() / 1000) - 11 * 60} +0000`;
    ok(run("node", [CLI, "note", "B-1", "old"], m3, { GIT_COMMITTER_DATE: old, GIT_AUTHOR_DATE: old }));
    const stale = head();
    cli(m3, "note", "B-2", "new");
    expect(git(m3, "rev-parse", "HEAD^")).toBe(stale);
  });
});
