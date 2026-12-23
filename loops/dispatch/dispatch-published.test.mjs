// `publishedPlan`: the plan the fleet's offer reads. A temp bare repo stands in for the
// private store (holding `sample/t-plan.md`), another for the project's origin, and the
// project is a temp repo whose config RISA_CONFIG names; the clones folder is the
// test's (RISA_INBOX_STORE), so nothing reads ~/.risa or this checkout.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse, render } from "../test-support/backlog-text.ts";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { publishedPlan } from "../dispatch.mjs";
import { publishedIn } from "../scheduling/offers.ts";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const BASE_BACKLOG = `# Backlog

## PRDs

Which PRDs exist.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`t\` | — | — | — | the store topic |
| \`u\` | — | — | — | a repo topic |

## Items
`;
const STORE_PLAN = "# Plan: t\n\n## Slice 1\n";
const REPO_PLAN = "# Plan: u\n\n## Slice 1\n";
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

/** @type {string} */ let root;
/** @type {string} */ let storeRemote;
/** @type {string} */ let dir;
/** @type {NodeJS.ProcessEnv} */ let env;

/** The project's config, with `inbox.planning` when PLANNING. */
const writeConfig = (/** @type {boolean} */ planning) => {
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const config = {
    ...fixture,
    name: "sample",
    ...(planning ? { inbox: { repo: storeRemote, planning: true } } : {}),
  };
  writeFileSync(join(root, "risa.json"), JSON.stringify(config, null, 2));
};

beforeEach(() => {
  root = realpathSync(tempDir("dispatch-published-"));
  storeRemote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", storeRemote]);
  const origin = join(root, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "dev", origin]);
  env = {
    ...process.env,
    ...IDENTITY,
    BACKLOG_BY: "",
    BACKLOG_PICKUP: "off",
    RISA_CONFIG: join(root, "risa.json"),
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
  };
  dir = join(root, "sample");
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
    ["commit.gpgsign", "false"],
  ])
    git(dir, "config", k, v);
  // Origin's trunk holds the repo topic's plan only; the store topic's lives in the store.
  mkdirSync(join(dir, "plans"));
  writeFileSync(join(dir, "plans", "u-plan.md"), REPO_PLAN);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", "dev");
  git(dir, "fetch", "-q", "origin");
  storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(root, "clones-seed") } }).writeFiles(
    ["sample/backlog.md", "sample/t-plan.md"],
    () => ({ "sample/backlog.md": render(parse(BASE_BACKLOG)), "sample/t-plan.md": STORE_PLAN }),
    "seed",
    { log: () => {} },
  );
});
afterEach(() => removeTemp(root));

describe("publishedPlan", () => {
  it("takes an empty plan for none, here and where the fleet asks by the repo's own config", () => {
    writeConfig(true);
    copyFileSync(join(root, "risa.json"), join(dir, "risa.json"));
    expect(publishedIn(dir, "t", env)).toBe(true);
    storeFor(storeRemote, { env }).write("sample/t-plan.md", () => "", "emptied", { log: () => {} });
    expect(publishedPlan(dir, "t", env)).toBeNull();
    expect(publishedIn(dir, "t", env)).toBe(false);
  });

  it("with inbox.planning, a store topic's plan comes from the store, with nothing on origin's trunk", () => {
    writeConfig(true);
    expect(() => git(dir, "show", "origin/dev:plans/t-plan.md")).toThrow();
    expect(publishedPlan(dir, "t", env)).toBe(STORE_PLAN);
    // A repo topic still reads origin's trunk copy through the plan's home.
    expect(publishedPlan(dir, "u", env)).toBe(REPO_PLAN);
  });

  it("without the setting, origin's trunk copy, and null when there is none", () => {
    writeConfig(false);
    expect(publishedPlan(dir, "u", env)).toBe(REPO_PLAN);
    expect(publishedPlan(dir, "t", env)).toBeNull();
  });

  it("gives none for a store never fetched and out of reach, and says why", () => {
    writeConfig(true);
    rmSync(storeRemote, { recursive: true });
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(publishedPlan(dir, "t", env)).toBeNull();
    expect(said.mock.calls.flat().join("\n")).toMatch(/t's published plan unread: couldn't read the store/);
    said.mockRestore();
  });
});
