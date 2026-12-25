// `backlog reopen`, `done` by hand and a wait's refusal end to end, against a throwaway repo with a backlog and an archive.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, runShort, tempDir } from "../loops/test-support/test-temp.mjs";
import { createAsk } from "../loops/attention/asks.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CLI = new URL("./backlog.mjs", import.meta.url).pathname;
const FRONT = new URL("../loops/commands/backlog-front.ts", import.meta.url).pathname;
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();
const env = {
  ...process.env,
  BACKLOG_BY: "tester",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};
const run = (cwd, ...a) => {
  try {
    const out = execFileSync("node", [CLI, ...a], { cwd, encoding: "utf8", env, stdio: "pipe" });
    return { code: 0, out: out.trim(), err: "" };
  } catch (e) {
    return { code: e.status, out: String(e.stdout).trim(), err: String(e.stderr).trim() };
  }
};

const block = ([id, type, title, status, prd = "", owner = "", commit = "", notes = ""]) =>
  `\n### ${id} · ${type} · ${title}\n\n- status: ${status}\n- prd:${prd && ` ${prd}`}\n- owner:${owner && ` ${owner}`}\n- commit:${commit && ` ${commit}`}\n${notes && `\n${notes}\n`}`;

describe("backlog reopen", () => {
  let root, repo;
  const read = (rel) => readFileSync(join(repo, rel), "utf8");
  const head = () => git(repo, "rev-parse", "HEAD");

  beforeAll(() => {
    root = realpathSync(tempDir("backlog-reopen-"));
    repo = join(root, "repo");
    execFileSync("git", ["init", "-q", "-b", "dev", repo]);
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "commit.gpgsign", "false");
    execFileSync("mkdir", ["-p", join(repo, "plans")]);
    writeFileSync(
      join(repo, "plans/backlog.md"),
      `# Backlog\n\n## Items\n${[
        [
          "B-1",
          "bug",
          "Reminder sends twice",
          "landed",
          "fixes-reminders",
          "prd/fixes-reminders",
          "",
          "- first fixed",
        ],
        ["B-3", "bug", "Photo upload stalls", "triaged", "fixes-photos"],
        ["B-4", "feature", "Weekly digest email", "in-progress", "digest", "prd/digest"],
      ]
        .map(block)
        .join("")}`,
    );
    writeFileSync(
      join(repo, "plans/backlog-archive.md"),
      `# Backlog archive\n\n## Items\n${block(["B-2", "bug", "Calendar export drops the time zone", "dropped", "fixes-calendar", "", "", "- won't fix then"])}`,
    );
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
  });
  afterAll(() => removeTemp(root));

  it("reopens a landed item to triaged, commit and owner cleared, topic kept, with the note", () => {
    expect(run(repo, "reopen", "B-1", "--why", "seen again on the nightly run")).toMatchObject({
      code: 0,
      out: "reopened B-1",
    });
    const text = read("plans/backlog.md");
    expect(text).toMatch(
      /### B-1 · bug · Reminder sends twice\n\n- status: triaged\n- prd: fixes-reminders\n- owner:\n- commit:\n\n- first fixed\n- Reopened \(\d{4}-\d\d-\d\d, tester\): seen again on the nightly run/,
    );
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(git(repo, "log", "-1", "--format=%s")).toBe("chore(backlog): B-1: reopen");
  });

  it("moves an archived item back from the archive and reopens it, its id unchanged", () => {
    const before = head();
    expect(run(repo, "reopen", "b-2", "--why", "the export broke again")).toMatchObject({
      code: 0,
      out: "reopened B-2",
    });
    expect(git(repo, "rev-list", "--count", `${before}..HEAD`)).toBe("1"); // one commit
    expect(git(repo, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual([
      "plans/backlog-archive.md",
      "plans/backlog.md",
    ]);
    expect(read("plans/backlog-archive.md")).not.toContain("B-2");
    expect(read("plans/backlog.md")).toMatch(
      /### B-2 · bug · Calendar export drops the time zone\n\n- status: triaged\n- prd: fixes-calendar\n- owner:\n- commit:\n\n- won't fix then\n- Reopened \([^)]*\): the export broke again/,
    );
    expect(run(repo, "show", "B-2").out).not.toMatch(/archived/);
  });

  it("moves it to --prd's topic, and clears a blocked item's wait (RISA-2631, RISA-2925)", () => {
    run(repo, "set", "B-1", "status=dropped");
    const r = run(repo, "reopen", "B-1", "--why", "back again", "--prd", "fixes-photos");
    expect(r).toMatchObject({ code: 0, out: "reopened B-1 in fixes-photos" });
    expect(read("plans/backlog.md")).toMatch(/### B-1 [^\n]*\n\n- status: triaged\n- prd: fixes-photos\n/);
    run(repo, "set", "B-1", "waits=B-3");
    expect(run(repo, "reopen", "B-1", "--why", "no need to wait").code).toBe(0);
    expect(read("plans/backlog.md")).not.toContain("waits:");
  });

  it("refuses an open item, leaving the backlog unchanged", () => {
    const before = head();
    const text = read("plans/backlog.md");
    for (const [id, status] of [
      ["B-3", "triaged"],
      ["B-4", "in-progress"],
    ]) {
      const r = run(repo, "reopen", id, "--why", "again");
      expect(r.code).toBe(1);
      expect(r.err).toContain(`${id} is ${status}`);
    }
    expect(head()).toBe(before);
    expect(read("plans/backlog.md")).toBe(text);
  });

  it("without --why is a usage error", () => {
    const before = head();
    const r = run(repo, "reopen", "B-1");
    expect(r.code).toBe(1);
    expect(r.err).toContain("usage: reopen B-n --why <text>");
    expect(run(repo, "reopen", "B-1", "--why").err).toContain("--why needs a value");
    expect(head()).toBe(before);
  });

  const added = (title) => /B-\d+/.exec(run(repo, "add", "chore", title, "--anyway").out)[0];
  const itemBlock = (id) => new RegExp(`### ${id} [^]*?(?=\\n### |$)`).exec(read("plans/backlog.md"))[0];

  it("done clears a blocked item's wait, and --no-commit closes one finished by hand (RISA-2925, RISA-4795)", () => {
    const [held, hand] = [added("Hang the lamp"), added("Renew the lease")];
    run(repo, "set", held, "waits=B-3");
    expect(run(repo, "done", held).code).toBe(0);
    expect(itemBlock(held)).toMatch(/- status: landed/);
    expect(itemBlock(held)).not.toContain("waits:");
    expect(run(repo, "done", hand, "--no-commit", "signed at the office").code).toBe(0);
    expect(itemBlock(hand)).toMatch(/- status: live\n[^]*- commit:\n[^]*signed at the office/);
    const before = head();
    expect(run(repo, "done", held, "--no-commit", "by hand").err).toContain(`${held} has commit`);
    expect(run(repo, "done", "B-3", "--no-commit", "x", "--commit", "HEAD").code).toBe(2);
    expect(head()).toBe(before);
  });

  it("set waits= refuses a report, and takes a question or an ask it can't find (RISA-3215)", () => {
    const id = added("Choose the lamp's colour");
    const asks = join(root, "asks");
    const report = createAsk(asks, { kind: "report", topic: "x", text: "Landed." }).id;
    const question = createAsk(asks, { kind: "question", topic: "x", text: "Red or blue?" }).id;
    const set = (waits, dir = asks) =>
      runShort("node", [FRONT, "set", id, `waits=${waits}`], {
        cwd: repo,
        encoding: "utf8",
        env: { ...env, RISA_ASKS_DIR: dir },
      });
    const refused = set(report);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("is a report");
    expect(itemBlock(id)).not.toContain("waits:");
    // Asks that can't be read refuse it too, saying so: it might be a report.
    const broken = join(root, "asks-broken");
    mkdirSync(broken);
    writeFileSync(join(broken, "a1.json"), "{");
    const unread = set("a1", broken);
    expect(unread.status).toBe(1);
    expect(unread.stderr).toContain("can't be read");
    expect(set("a99").status).toBe(0);
    expect(set(question).status).toBe(0);
    expect(itemBlock(id)).toContain(`waits: ${question}`);
  });
});
