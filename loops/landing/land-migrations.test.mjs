// The migration clash check (landing/land-migrations.ts): the pure verdict, and its command
// form on temp repos.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { migrationClash } from "./land-migrations.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "land-migrations.ts");

describe("migrationClash", () => {
  const trunk = ["001-a.sql", "002-b.sql", "003-c.sql"];

  it("flags a number already on the trunk", () => {
    const r = migrationClash({ trunk, added: ["003-mine.sql"] });
    expect(r.clashes).toEqual([
      { name: "003-mine.sql", why: expect.stringContaining("already on the trunk") },
    ]);
    expect(r.next).toBe("004");
  });

  it("flags a free number below the trunk's highest", () => {
    const r = migrationClash({ trunk: ["001-a.sql", "003-c.sql"], added: ["002-mine.sql"] });
    expect(r.clashes).toEqual([{ name: "002-mine.sql", why: expect.stringContaining("below") }]);
  });

  it("passes a number above the trunk's highest", () => {
    expect(migrationClash({ trunk, added: ["004-mine.sql"] }).clashes).toEqual([]);
  });

  it("ignores names that aren't numbered .sql files", () => {
    const r = migrationClash({
      trunk: [...trunk, "README.md", "999-notes.txt", "seed.sql", "meta"],
      added: ["001-a.json", "notes.sql", "README.md"],
    });
    expect(r).toEqual({ clashes: [], next: "004" });
  });

  it("reads drizzle's underscore form and pads next to the trunk's width", () => {
    const r = migrationClash({ trunk: ["0000_init.sql", "0001_more.sql"], added: ["0001_mine.sql"] });
    expect(r.clashes.map((c) => c.name)).toEqual(["0001_mine.sql"]);
    expect(r.next).toBe("0002");
  });

  it("starts at 001 with no trunk migrations", () => {
    expect(migrationClash({ trunk: [], added: ["001-first.sql"] })).toEqual({ clashes: [], next: "001" });
  });
});

describe("land-migrations command", () => {
  const git = (repo, ...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  const put = (repo, path, text = "-- x\n") => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };

  /** A repo whose trunk holds TRUNK and a branch `topic` adding ADDED (paths). */
  function repo(trunk, added, files = {}) {
    const dir = join(testTempDir("land-migrations-"), "repo");
    mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.test");
    git(dir, "config", "user.name", "Test");
    put(dir, "README.md", "fixture\n");
    for (const [path, text] of Object.entries(files)) put(dir, path, text);
    for (const path of trunk) put(dir, path);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "trunk");
    git(dir, "checkout", "-qb", "topic");
    for (const path of added) put(dir, path);
    put(dir, "work.txt", "work\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "topic");
    return dir;
  }
  const run = (dir, ...extra) =>
    runGroup(process.execPath, [CLI, dir, "main", "topic", ...extra], { encoding: "utf8", cwd: dir });

  it("refuses a branch adding a taken number and names the next free one", () => {
    const dir = repo(["db/migrations/001-a.sql", "db/migrations/002-b.sql"], ["db/migrations/002-mine.sql"]);
    const r = run(dir);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("db/migrations/002-mine.sql");
    expect(r.stdout).toContain("next free number: 003");
  });

  it("passes a branch adding a free number", () => {
    const dir = repo(["db/migrations/001-a.sql"], ["db/migrations/002-mine.sql"]);
    const r = run(dir);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });

  it("passes when neither side has the folder", () => {
    expect(run(repo([], [])).status).toBe(0);
  });

  it("counts no subfolder's file as a migration", () => {
    const dir = repo(
      ["db/migrations/0000_a.sql", "db/migrations/0003_d.sql", "db/migrations/meta/_journal.json"],
      ["db/migrations/meta/0003_snapshot.json", "db/migrations/meta/0001_old.sql"],
    );
    expect(run(dir).status).toBe(0);
  });

  it("checks the folder the repo's risa.json names", () => {
    const config = JSON.parse(readFileSync(join(HERE, "..", "fixture-project", "risa.json"), "utf8"));
    config.paths.migrations = "packages/data/migrations";
    const dir = repo(
      ["packages/data/migrations/0000_a.sql", "db/migrations/001-a.sql"],
      ["packages/data/migrations/0000_mine.sql", "db/migrations/002-b.sql"],
      { "risa.json": JSON.stringify(config) },
    );
    const r = run(dir);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("packages/data/migrations/0000_mine.sql");
    expect(r.stdout).toContain("next free number: 0001");
    expect(r.stdout).not.toContain("db/migrations");
  });

  it("checks a folder given on the command line", () => {
    const dir = repo(["sql/01-a.sql"], ["sql/01-b.sql"]);
    const r = run(dir, "sql");
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("next free number: 02");
  });
});
