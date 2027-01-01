// What is in hand in a parked lane's folder (lane-empty.ts, RISA-6336), on a throwaway repository.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { inHand } from "./lane-empty.ts";

const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => {
  const who = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
  const r = runShort("git", ["-C", dir, ...who, ...args], { limit: 30 });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
};

describe("inHand", () => {
  it("is nothing in a clean folder whose branch is landed, and names an edit or a commit there", () => {
    const main = join(testTempDir("lane-empty-"), "bakery");
    mkdirSync(main);
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(main, "risa.json"), JSON.stringify(config));
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git(main, "init", "-q", "-b", config.branches.trunk);
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", "start");
    const loops = join(main, ".loops");
    const tree = join(loops, "rye");
    git(main, "worktree", "add", "-q", "-b", `${config.branches.prefixes.prd}rye`, tree);
    const env = childEnv({ HOME: main, RISA_CONFIG: join(main, "risa.json") });
    const facts = /** @type {any} */ ({ p: { main, loops }, g: { processes: () => new Map() }, env });
    const ask = (/** @type {string[]} */ ...landing) =>
      inHand("rye", facts, { list: () => /** @type {any} */ (landing.map((branch) => ({ branch }))) });
    expect(ask(`${config.branches.prefixes.prd}oats`)).toBeNull();
    expect(ask(`${config.branches.prefixes.prd}rye`)).toBe("a landing that isn't finished");
    writeFileSync(join(tree, "loaf.ts"), "export {};\n");
    expect(ask()).toBe("uncommitted changes");
    git(tree, "add", "-A");
    git(tree, "commit", "-q", "-m", "loaf");
    expect(ask()).toBe("a commit that isn't landed");
    rmSync(tree, { recursive: true });
    expect(() => ask()).toThrow();
  });
});
