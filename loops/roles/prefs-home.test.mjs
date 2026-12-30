// The preferences home: a temp bare repo stands in for the private store, each clone's
// folder is the test's own (RISA_INBOX_STORE), the configs are temp files and the
// checkout a temp folder, so nothing reads ~/.risa.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { BRANCH, StoreError } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { prefsHome, prefsPath, prefsText, writePrefs } from "./prefs-home.ts";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const quiet = () => {};

/** @type {string} */ let root;
/** @type {string} */ let remote;
/** @type {string} */ let checkout;
/** @type {Record<string, string | undefined>} */ let env;
const saved = { ...process.env };

const store = () => storeFor(remote, { env });
const onRemote = (...args) => execFileSync("git", ["-C", remote, ...args], { encoding: "utf8" }).trim();
const commits = () => Number(onRemote("rev-list", "--count", BRANCH));
const touched = (sha) =>
  onRemote("diff-tree", "--root", "--no-commit-id", "--name-only", "-r", sha).split("\n").sort();

/** The sample config with INBOX as its `inbox` group (undefined: none), loaded from a temp file. */
const configWith = (inbox) => {
  const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  if (inbox === undefined) delete raw.inbox;
  else raw.inbox = inbox;
  const path = join(root, "cfg.json");
  writeFileSync(path, JSON.stringify(raw));
  return loadConfig({ path }).config;
};
const planned = () => configWith({ repo: remote, planning: true });

/** Writes TEXT as the checkout's `paths.preferences` file. */
const repoCopy = (config, text) => {
  const path = join(checkout, config.paths.preferences);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  root = realpathSync(tempDir("prefs-home-"));
  remote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  checkout = join(root, "main");
  mkdirSync(checkout);
  env = { ...process.env, RISA_INBOX_STORE: join(root, "clones") };
});
afterEach(() => {
  for (const k of Object.keys(IDENTITY)) if (!(k in saved)) delete process.env[k];
  removeTemp(root);
});

describe("without inbox.planning", () => {
  it("has no store path, lives in the repo and reads the checkout's file", () => {
    const config = configWith(undefined);
    repoCopy(config, "# Taste\n");
    expect(prefsPath(config)).toBeNull();
    expect(prefsHome(config, { env })).toBe("repo");
    expect(prefsText(config, checkout, { env })).toBe("# Taste\n");
    expect(() => writePrefs(config, "x\n", "m", { env })).toThrow(/in the repo/);
  });
});

describe("with inbox.planning", () => {
  it("is the store folder's preferences.md", () => {
    expect(prefsPath(planned())).toBe("sample/preferences.md");
  });

  it("lives in the repo while the store holds no doc", () => {
    repoCopy(planned(), "# Taste\n");
    expect(prefsHome(planned(), { env })).toBe("repo");
    expect(prefsText(planned(), checkout, { env })).toBe("# Taste\n");
  });

  it("lives in the store once it holds the doc, over a different checkout copy", () => {
    repoCopy(planned(), "repo taste\n");
    store().write("sample/preferences.md", () => "store taste\n", "prefs", { log: quiet });
    expect(prefsHome(planned(), { env })).toBe("store");
    expect(prefsText(planned(), checkout, { env })).toBe("store taste\n");
  });

  it("reads the last fetched copy when the remote is gone", () => {
    store().write("sample/preferences.md", () => "store taste\n", "prefs", { log: quiet });
    expect(prefsHome(planned(), { env })).toBe("store");
    rmSync(remote, { recursive: true, force: true });
    expect(prefsHome(planned(), { env })).toBe("store");
    expect(prefsText(planned(), checkout, { env })).toBe("store taste\n");
  });

  it("writes the doc in one store commit touching only it", () => {
    store().write("sample/backlog.md", () => "# Backlog\n", "backlog", { log: quiet });
    const before = commits();
    const sha = writePrefs(planned(), "new taste\n", "prefs: save", { env, log: quiet });
    expect(sha).toBe(onRemote("rev-parse", BRANCH));
    expect(commits()).toBe(before + 1);
    expect(touched(sha)).toEqual(["sample/preferences.md"]);
    expect(prefsText(planned(), checkout, { env })).toBe("new taste\n");
    expect(writePrefs(planned(), "new taste\n", "prefs: again", { env, log: quiet })).toBeNull();
    expect(commits()).toBe(before + 1);
  });

  it("throws a StoreError naming the store when it can't be fetched and was never fetched", () => {
    const gone = join(root, "gone.git");
    const config = configWith({ repo: gone, planning: true });
    repoCopy(config, "# Taste\n");
    expect(() => prefsHome(config, { env })).toThrow(StoreError);
    expect(() => prefsHome(config, { env })).toThrow(gone);
    expect(() => prefsText(config, checkout, { env })).toThrow(StoreError);
    // No fetch: no network, and nothing fetched to read.
    expect(prefsHome(config, { env, fetch: false })).toBe("repo");
    expect(prefsText(config, checkout, { env, fetch: false })).toBe("# Taste\n");
  });

  it.skipIf(process.getuid?.() === 0)(
    "throws for a repo copy behind a folder that can't be searched, never taking it for none (RISA-5890)",
    () => {
      const config = configWith(undefined);
      repoCopy(config, "# Taste\n");
      const folder = join(checkout, config.paths.preferences, "..");
      chmodSync(folder, 0o000);
      try {
        expect(() => prefsText(config, checkout, { env })).toThrow(/EACCES/);
      } finally {
        chmodSync(folder, 0o755);
      }
    },
  );

  it("throws for a configured path that leads through a file (RISA-5890)", () => {
    const config = configWith(undefined);
    writeFileSync(join(checkout, config.paths.preferences.split("/")[0]), "a file\n");
    expect(() => prefsText(config, checkout, { env })).toThrow(/ENOTDIR/);
  });

  it("gives null with no doc anywhere", () => {
    expect(prefsText(planned(), checkout, { env })).toBeNull();
    expect(prefsText(configWith(undefined), checkout, { env })).toBeNull();
  });
});
