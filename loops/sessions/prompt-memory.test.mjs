// The auto memory line and guide in the backlog prompt (RISA-1957): the sections a
// render chose and the facts the line carries (gathered by ./standing-prompt.ts; test-support/prompt-render.ts), on the sample
// project with a temp bare repo as its private store. The clones are the test's own
// (RISA_INBOX_STORE), never ~/.risa.
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRANCH } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { storeOf } from "../../backlog/memory-copy.ts";
import { markerAt } from "../../backlog/memory-retired.ts";
import { writePrefs } from "../../backlog/prefs-home.ts";
import { loadConfig } from "../config/config.ts";
import { renderSections } from "../test-support/prompt-render.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const ENTRIES = { "tone.md": "Short.\n", "ship.md": "Tag after.\n" };
const sha = (/** @type {string} */ t) => createHash("sha256").update(t).digest("hex");

/** @type {string} */ let root;
/** @type {string} */ let configPath;
/** @type {Record<string, any>} */ let config;
/** @type {Record<string, string>} */ let env;

beforeEach(() => {
  root = realpathSync(tempDir("prompt-memory-"));
  const remote = join(root, "store.git");
  const init = runGroup("git", ["init", "-q", "--bare", "-b", BRANCH, remote], { encoding: "utf8" });
  expect(init.status, String(init.stderr)).toBe(0);
  const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  configPath = join(root, "risa.json");
  writeFileSync(configPath, JSON.stringify({ ...raw, inbox: { repo: remote, planning: true } }));
  config = loadConfig({ path: configPath }).config;
  env = { ...IDENTITY, RISA_INBOX_STORE: join(root, "clones") };
});
afterEach(() => removeTemp(root));

const storeEnv = () => ({ ...process.env, ...env });
const write = (/** @type {string} */ file, /** @type {unknown} */ value) =>
  storeFor(storeOf(config).repo, { env: storeEnv() }).write(
    file,
    () => `${JSON.stringify(value)}\n`,
    `write ${file}`,
    { log: () => {} },
  );
const memory = (/** @type {Record<string, string>} */ files) => write(storeOf(config).file, { files });
const retired = (/** @type {Record<string, string>} */ files) =>
  write(markerAt(config).file, {
    at: "2026-01-01T00:00:00.000Z",
    files: Object.fromEntries(Object.entries(files).map(([n, t]) => [n, sha(t)])),
  });
const prefsInStore = () => writePrefs(config, "# Preferences\n", "prefs", { env: storeEnv(), log: () => {} });

/** The backlog prompt's render: its sections, the memory line (or ""), its text. */
const render = (/** @type {Record<string, string>} */ extra = {}, args = ["backlog"]) => {
  const [r] = renderSections(configPath, { cases: [args], env: { ...env, ...extra } });
  const line = r.text.split("\n").find((l) => l.startsWith("- auto memory")) ?? "";
  return { ...r, line };
};

describe("the backlog prompt's auto memory line", () => {
  it("counts the entries to move, and names the preferences as first while they're a repo file", () => {
    memory(ENTRIES);
    const repo = render();
    expect(repo.sections).toContain("memory-notice");
    expect(repo.line).toContain("2 entries");
    expect(repo.line).toContain("private store");
    expect(repo.line).toContain("they come first");
    prefsInStore();
    const stored = render();
    expect(stored.line).toContain("2 entries");
    expect(stored.line).toContain("memory retire");
    expect(stored.line).not.toContain("they come first");
  });

  it("is gone once retired, and names an entry that reached the store after it", () => {
    prefsInStore();
    memory(ENTRIES);
    retired(ENTRIES);
    expect(render().sections).not.toContain("memory-notice");
    memory({ ...ENTRIES, "late.md": "From the other machine.\n" });
    const late = render();
    expect(late.sections).toContain("memory-notice");
    expect(late.line).toContain("late.md");
    expect(late.line).not.toContain("tone.md");
  });

  it("adds nothing, and never fails the prompt, with no store or a broken one", () => {
    memory(ENTRIES);
    writeFileSync(join(root, "not-a-folder"), "");
    const broken = render({ RISA_INBOX_STORE: join(root, "not-a-folder") });
    const empty = render({ RISA_INBOX_STORE: join(root, "no-clones") });
    for (const r of [broken, empty]) {
      expect(r.text).toContain("(exit 0)");
      expect(r.sections).not.toContain("memory-notice");
      expect(r.line).toBe("");
    }
  });
});

describe("the memory guide", () => {
  it("is a task of its own, naming the commands of the move, listed by --guide", () => {
    const guide = render({}, ["backlog", "--guide", "memory"]);
    expect(guide.sections).toContain("guide-memory");
    for (const command of ["prefs pull", "prefs save", "memory retire"])
      expect(guide.text).toContain(command);
    expect(render({}, ["backlog", "--guide"]).text).toContain("`memory`");
    const bogus = render({}, ["backlog", "--guide", "bogus"]);
    expect(bogus.text).toContain("(exit 1)");
    expect(bogus.stderr).toContain("memory");
  });
});

// The auto memory line's node starts (RISA-3624): a `node` on PATH that logs each call
// and answers `memory notice` itself, else runs the real one.
describe("the node starts of the auto memory line", () => {
  /** A render with RISA_CONFIG set on the sample config plus EXTRA: its sections and node calls. */
  const renderLogged = (/** @type {string} */ name, /** @type {Record<string, unknown>} */ extra) => {
    const bin = join(root, name);
    mkdirSync(bin);
    const log = join(bin, "calls");
    writeFileSync(
      join(bin, "node"),
      `#!/bin/sh\necho "$*" >>"${log}"\ncase "$*" in *"memory notice") echo "auto memory: stub"; exit 0 ;; esac\nexec "${process.execPath}" "$@"\n`,
    );
    chmodSync(join(bin, "node"), 0o755);
    const config = join(bin, "risa.json");
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")), ...extra }));
    const [r] = renderSections(config, {
      cases: [["backlog"]],
      env: childEnv({ RISA_CONFIG: config, PATH: `${bin}:${process.env.PATH}` }),
    });
    return { sections: r?.sections, calls: readFileSync(log, "utf8") };
  };

  it("starts no node for it with no store, and no `config.ts where` with RISA_CONFIG set", () => {
    const { sections, calls } = renderLogged("no-store", {});
    expect(calls).not.toMatch(/config\.ts where/);
    expect(calls).not.toContain("memory notice");
    expect(sections).not.toContain("memory-notice");
  });

  it("still renders the line when the project has a store", () => {
    const { sections, calls } = renderLogged("store", { inbox: { repo: join(root, "no-store.git") } });
    expect(calls).not.toMatch(/config\.ts where/);
    expect(sections).toContain("memory-notice");
  });
});
