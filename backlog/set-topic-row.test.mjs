// `backlog set <id> prd=<topic>` to a topic with no PRD row is refused, naming the add
// command (RISA-1291 warned; RISA-1623 refuses); one to a topic with a row is silent.
// Against a throwaway repo.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../loops/test-support/test-temp.mjs";

const CLI = new URL("./backlog.mjs", import.meta.url).pathname;
const env = { ...process.env, BACKLOG_BY: "", GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test" };
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();

const BACKLOG = `# Backlog tracker

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`beta\` | — | — | — | [plan](beta-plan.md) |
| \`fixes-bug\` | standing | — | — | standing fixes |
| \`fixes-old\` | done | — | — | retired fixes |
| \`fixes-ui\` | standing | — | — | standing fixes |

## Items

### B-1 · bug · Something

- status: inbox

### B-2 · bug · Another

- status: inbox
`;

/** A throwaway repo with BACKLOG_TEXT (the backlog above by default). */
function repo(backlogText = BACKLOG) {
  const dir = join(testTempDir("set-topic-row-"), "repo");
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "plans"));
  writeFileSync(join(dir, "plans/backlog.md"), backlogText);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

const set = (dir, ...a) => spawnSync("node", [CLI, "set", ...a], { cwd: dir, encoding: "utf8", env });
const item = (dir, id) => readFileSync(join(dir, "plans/backlog.md"), "utf8").split(`### ${id} `)[1];

describe("set prd=<topic>", () => {
  it("to a topic with no row is refused, names the add command, and sets nothing", () => {
    const dir = repo();
    const r = set(dir, "B-1", "prd=orphan", "status=triaged");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/orphan has no PRD row/);
    expect(r.stderr).toMatch(/prd add orphan/);
    expect(item(dir, "B-1")).not.toContain("- prd: orphan");
    expect(item(dir, "B-1")).toContain("- status: inbox");
    expect(r.stderr).not.toMatch(/fix topics: fixes-|has no fix topic/);
  });

  it("to a fixes topic with no row is refused the same", () => {
    const dir = repo();
    const r = set(dir, "B-2", "prd=fixes-perf");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/fixes-perf has no PRD row.*prd add fixes-perf/);
    expect(item(dir, "B-2")).not.toContain("- prd: fixes-perf");
  });

  it("to a done fixes topic names the live ones too (RISA-3351), and a field given twice is refused (RISA-5306)", () => {
    const dir = repo();
    expect(set(dir, "B-2", "prd=fixes-old", "status=triaged").stderr).toMatch(/retired.*fixes-bug, fixes-ui/);
    const r = set(dir, "B-2", "waits=B-1", "waits=a7");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("waits= is given twice");
    expect(item(dir, "B-2")).toContain("- status: inbox");
  });

  // RISA-2362: the refusal names this project's live fix topics, so the item isn't refiled by guess.
  it("to a fixes topic with no row names the project's live fix topics", () => {
    const dir = repo();
    const r = set(dir, "B-2", "prd=fixes-perf");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/fix topics: fixes-bug, fixes-ui/);
    expect(r.stderr).not.toMatch(/fixes-old/);
    expect(item(dir, "B-2")).not.toContain("- prd: fixes-perf");
  });

  it("to a fixes topic on a project with no live fix row says it has none", () => {
    const dir = repo(BACKLOG.replace(/^\| `fixes-(bug|ui)` .*\n/gm, ""));
    const r = set(dir, "B-2", "prd=fixes-perf");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/has no fix topic/);
    expect(r.stderr).not.toMatch(/fix topics: fixes-/);
  });

  it("to a topic with a row is silent", () => {
    const dir = repo();
    for (const topic of ["beta", "fixes-bug"]) {
      const r = set(dir, "B-1", `prd=${topic}`, "status=triaged");
      expect(r.status).toBe(0);
      expect(r.stderr).toBe("");
      expect(item(dir, "B-1")).toContain(`- prd: ${topic}`);
    }
    // A set with no prd= is silent too.
    expect(set(dir, "B-2", "status=triaged").stderr).toBe("");
  });
});
