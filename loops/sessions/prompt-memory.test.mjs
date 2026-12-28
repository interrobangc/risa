// The auto memory line and guide in the backlog prompt (RISA-1957): the sections a
// render chose and the facts the line carries (gathered by ./standing-prompt.ts; test-support/prompt-render.ts), on the sample
// project with a temp bare repo as its private store. The clones are the test's own
// (RISA_INBOX_STORE), never ~/.risa.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRANCH } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { writePrefs } from "../roles/prefs-home.ts";
import { inboxStore, loadConfig } from "../config/config.ts";
import { renderSections } from "../test-support/prompt-render.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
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

// Every render is a repo of its own, its scripts compiled once for the file.
const compileCache = useCompileCache();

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
/** VALUE in the store as NAME, in the project's folder there. */
const write = (/** @type {string} */ name, /** @type {unknown} */ value) => {
  const store = /** @type {{ repo: string, file: string }} */ (inboxStore(config));
  const file = `${store.file.replace(/\.md$/, "")}/${name}`;
  storeFor(store.repo, { env: storeEnv() }).write(file, () => `${JSON.stringify(value)}\n`, `write ${file}`, {
    log: () => {},
  });
};
const memory = (/** @type {Record<string, string>} */ files) => write("memory.json", { files });
const retired = (/** @type {Record<string, string>} */ files) =>
  write("memory-retired.json", {
    at: "2026-01-01T00:00:00.000Z",
    files: Object.fromEntries(Object.entries(files).map(([n, t]) => [n, sha(t)])),
  });
const prefsInStore = () => writePrefs(config, "# Preferences\n", "prefs", { env: storeEnv(), log: () => {} });

/** The backlog prompt's render: its sections, the memory line (or ""), its text. */
const render = (/** @type {Record<string, string>} */ extra = {}) => {
  const [r] = renderSections(configPath, { cases: [["backlog"]], env: { ...env, ...extra }, compileCache });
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
    const cases = [
      ["backlog", "--guide", "memory"],
      ["backlog", "--guide"],
      ["backlog", "--guide", "bogus"],
    ];
    const [guide, list, bogus] = renderSections(configPath, { cases, env, compileCache });
    expect(guide.sections).toContain("guide-memory");
    for (const command of ["prefs pull", "prefs save", "memory retire"])
      expect(guide.text).toContain(command);
    expect(list.text).toContain("`memory`");
    expect(bogus.text).toContain("(exit 1)");
    expect(bogus.stderr).toContain("memory");
  });
});

// When the auto memory line is asked for at all (RISA-3624): an install whose `risa backlog` only
// logs its call and answers.
describe("the asking for the auto memory line", () => {
  /** A render on the sample config plus EXTRA: its sections, and the calls the install's command got. */
  const renderLogged = (/** @type {Record<string, unknown>} */ extra) => {
    const tool = join(root, "tool");
    const log = join(tool, "calls");
    mkdirSync(join(tool, "loops/commands"), { recursive: true });
    writeFileSync(log, "");
    writeFileSync(
      join(tool, "loops/commands/backlog-front.ts"),
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n");
console.log("- auto memory: stub");
`,
    );
    const config = join(tool, "risa.json");
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")), ...extra }));
    const [r] = renderSections(config, {
      cases: [["backlog"]],
      compileCache,
      env: childEnv({ RISA_CONFIG: config, RISA_TOOL_DIR: tool }),
    });
    return { sections: r?.sections, calls: readFileSync(log, "utf8") };
  };

  it("starts no process for it with no store", () => {
    const { sections, calls } = renderLogged({});
    expect(calls).toBe("");
    expect(sections).not.toContain("memory-notice");
  });

  it("asks once and prints the line when the project has a store", () => {
    const { sections, calls } = renderLogged({ inbox: { repo: join(root, "no-store.git") } });
    expect(calls).toBe("memory notice\n");
    expect(sections).toContain("memory-notice");
  });
});
