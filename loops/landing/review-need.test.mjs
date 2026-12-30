// Which reviews a change is owed (review-need.ts, RISA-5872), on throwaway repos.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { ordinaryDocs, reviewNeed } from "./review-need.ts";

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

/** What a branch that writes FILES over BASE is owed; the trunk has moved on meanwhile. */
function owed(/** @type {Record<string, string>} */ files) {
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
  return reviewNeed(repo, "dev", "work");
}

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
    expect(owed(files)).toBe("codex");
  });
});

describe("ordinaryDocs", () => {
  it("leaves out the files the config's roles name, and only those", () => {
    const docs = new RegExp(
      ordinaryDocs({
        roles: { check: { additions: "docs/check.md" }, hotfix: { replacement: "./h/fix.md" } },
      }),
    );
    expect(["docs/check.md", "h/fix.md", "a.ts"].filter((f) => docs.test(f))).toEqual([]);
    expect(
      ["docs/check.md.md", "docs/other.md", "docsXcheck.md", "AGENTS.md"].every((f) => docs.test(f)),
    ).toBe(true);
  });
});
