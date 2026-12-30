// Which reviews a change is owed (review-need.ts, RISA-5872), on throwaway repos.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { nothingToReview, ordinaryDocs, reviewNeed } from "./review-need.ts";

const LOCK = (/** @type {string} */ risa, other = "1.0.0") =>
  `importers:\n\n  .:\n    dependencies:\n      other:\n        version: ${other}\n      risa:\n        version: ${risa}\n`;
const json = (/** @type {object} */ o) => `${JSON.stringify(o, null, 2)}\n`;
const PACKAGE = { name: "x", scripts: { test: "a" }, dependencies: { risa: "1.0.0", other: "1.0.0" } };
const CONFIG = { name: "x", risaVersion: "1.0.0", tool: { prd: "risa" } };
const BASE = {
  "notes.md": "a",
  "web/a.ts": "a",
  "package.json": json(PACKAGE),
  "pnpm-lock.yaml": LOCK("1.0.0"),
  "risa.json": json(CONFIG),
};
const PIN = {
  "package.json": json({ ...PACKAGE, dependencies: { risa: "2.0.0", other: "1.0.0" } }),
  "pnpm-lock.yaml": LOCK("2.0.0"),
  "risa.json": json({ ...CONFIG, risaVersion: "2.0.0" }),
};

/** A repo whose branch `work` writes FILES over BASE; its trunk `dev` has moved on meanwhile. */
function branchOf(/** @type {Record<string, string>} */ files) {
  const repo = testTempDir("review-need-");
  const git = (/** @type {string[]} */ ...args) => {
    const r = runShort("git", ["-C", repo, ...args], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const commit = (/** @type {Record<string, string>} */ all) => {
    for (const [file, text] of Object.entries(all)) {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), text);
    }
    git("add", "-A");
    git("commit", "-qm", "a change");
  };
  git("init", "-q", "-b", "dev");
  commit(BASE);
  git("checkout", "-qb", "work");
  commit(files);
  git("checkout", "-q", "dev");
  commit({ "web/b.ts": "the trunk's own" });
  return repo;
}
const owed = (/** @type {Record<string, string>} */ files) => reviewNeed(branchOf(files), "dev", "work");

describe("reviewNeed", () => {
  it.each([
    ["ordinary docs", { "notes.md": "b", "docs/café.md": "c" }],
    ["the Risa pin with a note", { ...PIN, "notes.md": "b" }],
  ])("asks none for %s", (_what, files) => {
    expect(owed(files)).toBe("none");
  });

  it.each([
    ["a skill", { "tools/skills/x/more.md": "b" }],
    ["a prompt", { "loops/build/words.md": "b" }],
    ["a role doc beside the pin", { ...PIN, "loops/docs/loop.md": "b" }],
    ["AGENTS.md", { "AGENTS.md": "b" }],
    ["AGENTS.md in a folder", { "apps/web/AGENTS.md": "b" }],
    ["CLAUDE.md", { "CLAUDE.md": "b" }],
    ["CLAUDE.md in a folder", { "apps/web/CLAUDE.md": "b" }],
    ["a tooling script", { "loops/x.sh": "b" }],
    ["a package script beside the pin", { "package.json": PIN["package.json"].replace('"a"', '"b"') }],
    ["a setting beside the pin", { "risa.json": PIN["risa.json"].replace('"prd": "risa"', '"prd": "r"') }],
  ])("asks the code review alone for %s", (_what, files) => {
    expect(owed(files)).toMatch(/^code ./);
  });

  it.each([
    ["the project's code", { "web/a.ts": "b", "notes.md": "b" }],
    ["another package moved with the pin", { "pnpm-lock.yaml": LOCK("2.0.0", "2.0.0") }],
  ])("asks both for %s", (_what, files) => {
    expect(owed(files)).toBe("both");
  });
});

it("a package.json or config whose pin doesn't move is no pin's move", () => {
  const custom = { ...PACKAGE, risaVersion: "9" };
  for (const file of [JSON.stringify(PACKAGE), json(custom)])
    expect(nothingToReview(branchOf({ "package.json": file }), "dev", "work")).toBe(false);
});

it("asks both, saying why, where the project's config doesn't load", () => {
  const repo = branchOf({ "notes.md": "b" });
  writeFileSync(join(repo, "broken.json"), "{");
  const env = { ...process.env, RISA_CONFIG: join(repo, "broken.json") };
  const words = [join(import.meta.dirname, "review-need.ts"), repo, "dev", "work"];
  const r = runShort(process.execPath, words, { cwd: repo, encoding: "utf8", env });
  expect(r.stdout.trim()).toBe("both");
  expect(r.stderr).toContain("review-need: ");
});

it("asks the code review of a file the project's own config names as a role's words", () => {
  const repo = branchOf({ "h/fix.md": "b" });
  const config = {
    ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")),
    roles: { hotfix: { replacement: "h/fix.md" } },
  };
  writeFileSync(join(repo, "own.json"), json(config));
  const env = { ...process.env, RISA_CONFIG: join(repo, "own.json") };
  const words = [join(import.meta.dirname, "review-need.ts"), repo, "dev", "work"];
  const r = runShort(process.execPath, words, { cwd: repo, encoding: "utf8", env });
  expect(r.stdout, r.stderr).toMatch(/^code ./);
});

describe("ordinaryDocs", () => {
  it("leaves out the files the config's roles name, and only those", () => {
    const docs = new RegExp(
      ordinaryDocs({
        roles: { check: { additions: "docs/check.md" }, hotfix: { replacement: "h/fix.md" } },
      }),
    );
    expect(["docs/check.md", "h/fix.md", "a.ts"].filter((f) => docs.test(f))).toEqual([]);
    expect(
      ["docs/check.md.md", "docs/other.md", "docsXcheck.md", "docs/AGENTS.md.md"].every((f) => docs.test(f)),
    ).toBe(true);
  });
});
