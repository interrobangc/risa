// The auto memory line and guide in the backlog prompt (RISA-1957): the sections the
// prompt chose and the facts the line carries (gathered by ./standing-prompt.ts, in this process), on the
// sample project's config with a temp bare repo as its private store. The clones are the test's own
// (RISA_INBOX_STORE), never ~/.risa.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRANCH } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { prefsHome, writePrefs } from "../roles/prefs-home.ts";
import { memoryNotice, moveLine } from "../providers/memory-retire.ts";
import { standingGiven } from "../commands/prompt-given.ts";
import { inboxStore, loadConfig } from "../config/config.ts";
import { sectionOf } from "../shared/headings.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { standingPrompt } from "./standing-prompt.ts";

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
  // The project's main checkout, which the command asked for the line looks for.
  expect(runGroup("git", ["init", "-q", root]).status).toBe(0);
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

/** What the line says of entries to move, whatever its words: the preferences to go first, or not. */
const toMove = (/** @type {boolean} */ prefsFirst) => moveLine("@", prefsFirst).split("@")[1] ?? "";

/** The backlog prompt on the config at CONFIG, its facts gathered in this process: its sections and the memory line (or ""). */
const ask = async (/** @type {string} */ at, /** @type {Record<string, string>} */ extra = {}) => {
  const r = await standingPrompt(
    "backlog",
    [],
    childEnv({
      PATH: process.env.PATH,
      HOME: join(root, "home"),
      RISA_MAIN: root,
      RISA_CONFIG: at,
      RISA_MACHINE_CONFIG: "",
      RISA_JOBS_DIR: join(root, "jobs"),
      ...env,
      ...extra,
    }),
    standingGiven,
  );
  return { ...r, line: r.text.split("\n").find((l) => l.startsWith("- auto memory")) ?? "" };
};

describe("the backlog prompt's auto memory line", () => {
  // What it says: providers/memory-retire.test.mjs, over a stand-in for where the preferences live.
  it("is the command's: the entries to move, the preferences first while they're a repo file, late ones once retired", async () => {
    memory(ENTRIES);
    const repo = await ask(configPath);
    expect(repo.sections).toContain("memory-notice");
    expect(repo.line).toContain("2 entries");
    expect(repo.line).toContain(toMove(true));
    // The guide it points to is a section of the desk skill, naming the commands of the move.
    expect(repo.line).toContain("risa doc desk");
    const [, name] = /_([^_]+)_/.exec(repo.line) ?? [];
    expect(name).toBeDefined();
    const desk = readFileSync(new URL("../plugin/skills/desk/SKILL.md", import.meta.url), "utf8");
    const guide = sectionOf(desk, name ?? "") ?? "";
    for (const command of ["memory status", "memory retire"]) expect(guide).toContain(command);

    const notice = () =>
      memoryNotice(config, {
        env: storeEnv(),
        prefsHome: (o) => prefsHome(config, { env: storeEnv(), ...o }),
      });
    prefsInStore();
    const stored = notice();
    expect(stored).toContain("2 entries");
    expect(stored).toContain("memory retire");
    expect(stored).toContain(toMove(false));
    retired(ENTRIES);
    expect(notice()).toBeNull();
    memory({ ...ENTRIES, "late.md": "From the other machine.\n" });
    expect(notice()).toContain("late.md");
    expect(notice()).not.toContain("tone.md");
  });

  // With no clone of it: memory-retire.test.mjs's "or no clone".
  it("adds nothing, and never fails the prompt, with a broken store", async () => {
    memory(ENTRIES);
    writeFileSync(join(root, "not-a-folder"), "");
    const broken = await ask(configPath, { RISA_INBOX_STORE: join(root, "not-a-folder") });
    expect(broken.sections).toContain("backlog");
    expect(broken.sections).not.toContain("memory-notice");
    expect(broken.line).toBe("");
  });

  // An install whose `risa backlog` only logs its call and answers (RISA-3624).
  it("is asked for once when the project has a store, and starts no process with none", async () => {
    const tool = join(root, "tool");
    const log = join(tool, "calls");
    mkdirSync(join(tool, "loops/commands"), { recursive: true });
    writeFileSync(log, "");
    writeFileSync(
      join(tool, "loops/commands/backlog-front.ts"),
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n");
console.log("auto memory: stub");
`,
    );
    const without = join(tool, "risa.json");
    writeFileSync(without, readFileSync(SAMPLE_CONFIG, "utf8"));
    expect((await ask(without, { RISA_TOOL_DIR: tool })).sections).not.toContain("memory-notice");
    expect(readFileSync(log, "utf8")).toBe("");
    const { sections, line } = await ask(configPath, { RISA_TOOL_DIR: tool });
    expect(readFileSync(log, "utf8")).toBe("memory notice\n");
    expect(sections).toContain("memory-notice");
    expect(line).toBe("- auto memory: stub");
  });
});
