// landedNames: the commits on main whose subjects name an item, as a whole token (RISA-1734).
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runShort, testTempDir } from "../loops/test-support/test-temp.mjs";
import { landedNames } from "./landed-names.ts";

const git = (cwd, ...a) => {
  const r = runShort("git", ["-C", cwd, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
};

/** A throwaway repo on BRANCH with one empty commit per message. */
function repo(branch, ...messages) {
  const dir = join(testTempDir("landed-names-"), "repo");
  git(".", "init", "-q", "-b", branch, dir);
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "commit.gpgsign", "false");
  for (const m of messages) git(dir, "commit", "-q", "--allow-empty", "--no-verify", "-m", m);
  return dir;
}

describe("landedNames", () => {
  it("returns the commits whose subjects name an id as a whole token, never a longer id or a body", () => {
    const dir = repo(
      "main",
      "fix(x): the short one (RISA-17)",
      "fix(x): a longer id (RISA-173)",
      "fix(x): a body mention\n\nSee RISA-9.",
    );
    const short = git(dir, "rev-parse", "--short", "HEAD~2");
    const found = landedNames(dir, ["RISA-17", "RISA-9"]);
    expect([...found.keys()]).toEqual(["RISA-17"]);
    expect(found.get("RISA-17")).toEqual([{ sha: short, subject: "fix(x): the short one (RISA-17)" }]);
  });

  it("returns an empty map, without throwing, for a repo with no main", () => {
    const dir = repo("dev", "fix(x): named (RISA-17)");
    expect(landedNames(dir, ["RISA-17"]).size).toBe(0);
  });

  it("skips backlog bookkeeping commits, so they never take a real commit's place", () => {
    const dir = repo(
      "main",
      "fix(x): a real one (RISA-17)",
      "feat(x): another (RISA-18)",
      ...[1, 2, 3, 4].map((n) => `chore(backlog): RISA-17, RISA-19: set status=s${n}`),
    );
    const fix = git(dir, "rev-parse", "--short", "HEAD~5");
    const feat = git(dir, "rev-parse", "--short", "HEAD~4");
    const found = landedNames(dir, ["RISA-17", "RISA-18", "RISA-19"]);
    expect(found.get("RISA-17")).toEqual([{ sha: fix, subject: "fix(x): a real one (RISA-17)" }]);
    expect(found.get("RISA-18")).toEqual([{ sha: feat, subject: "feat(x): another (RISA-18)" }]);
    expect(found.has("RISA-19")).toBe(false);
  });

  it("keeps the newest three real commits, a bookkeeping one between them taking no place", () => {
    const dir = repo(
      "main",
      ...[1, 2, 3].map((n) => `fix(x): real ${n} (RISA-17)`),
      "chore(backlog)!: claim RISA-17",
      ...[4, 5].map((n) => `fix(x): real ${n} (RISA-17)`),
    );
    const subjects = landedNames(dir, ["RISA-17"])
      .get("RISA-17")
      .map((h) => h.subject);
    expect(subjects).toEqual([
      "fix(x): real 5 (RISA-17)",
      "fix(x): real 4 (RISA-17)",
      "fix(x): real 3 (RISA-17)",
    ]);
  });
});
