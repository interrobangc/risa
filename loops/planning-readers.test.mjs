// The registry's readers outside backlog.mjs (the planner's row's flags, the asks queue's
// rows, the cost report's topic test) read it through the backlog's home: the inbox
// store's copy with `inbox.planning`, the main checkout's file without. A temp bare repo
// stands in for the private store, the clones' folder is the test's own
// (RISA_INBOX_STORE), and the configs are temp files (RISA_CONFIG), so nothing reads ~/.risa.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "./config/config.ts";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { storeFor } from "./store/private-store-write.ts";
import { SECTION } from "./test-support/backlog-text.ts";
import { isTopic } from "./commands/cost-facts.ts";
import { flagsOrNull } from "./planning/planner-model.ts";
import { tempDir } from "./test-support/test-temp.mjs";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const ENV_KEYS = [...Object.keys(IDENTITY), "RISA_CONFIG", "RISA_INBOX_STORE"];

const HERE = dirname(fileURLToPath(import.meta.url));

/** A registry with ROWS, each [topic, flags, after?], under the heading this process's registry module reads. */
const REGISTRY = (rows) => `# Backlog

${SECTION}

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
${rows.map(([t, flags, after = "—"]) => `| \`${t}\` | ${flags} | ${after} | — | notes |`).join("\n")}

## Items
`;

/** @type {string} */ let root;
/** @type {string} */ let remote;
/** @type {string} */ let main;
/** @type {Record<string, string | undefined>} */ let saved;

/** The sample config with INBOX as its `inbox` group (undefined: none), as RISA_CONFIG. */
const useConfig = (inbox) => {
  const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  if (inbox === undefined) delete raw.inbox;
  else raw.inbox = inbox;
  // The heading the registry module loaded here reads, so a child (commands/ask-front.ts) reads it too.
  raw.backlog.prdsHeading = SECTION;
  const path = join(root, "cfg.json");
  writeFileSync(path, JSON.stringify(raw));
  process.env.RISA_CONFIG = path;
  return loadConfig({ path }).config;
};
/** Writes the store's copy of the project's backlog (sample/backlog.md). */
const storeBacklog = (text) =>
  storeFor(remote).writeFiles(["sample/backlog.md"], () => ({ "sample/backlog.md": text }), "backlog", {
    log: () => {},
  });
const trunkBacklog = (text) => {
  mkdirSync(join(main, "work"), { recursive: true });
  writeFileSync(join(main, "work/backlog.md"), text);
};

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  Object.assign(process.env, IDENTITY);
  root = realpathSync(tempDir("planning-readers-"));
  remote = join(root, "store.git");
  main = join(root, "main");
  mkdirSync(main);
  process.env.RISA_INBOX_STORE = join(root, "clones");
  execFileSync("git", ["init", "-q", "--bare", remote]);
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  rmSync(root, { recursive: true, force: true });
});

/**
 * The asks queue's reasons for a question from TOPIC, through commands/ask-front.ts's CLI (it runs at
 * import, so it exports nothing): a registry row coming after TOPIC raises it.
 */
const askReasons = (topic) => {
  const stubs = join(root, "bin");
  mkdirSync(stubs, { recursive: true });
  for (const name of ["osascript", "notify-send"]) {
    writeFileSync(join(stubs, name), "#!/bin/sh\n");
    chmodSync(join(stubs, name), 0o755);
  }
  const env = {
    ...process.env,
    PATH: `${stubs}:${process.env.PATH}`,
    RISA_ASKS_DIR: join(main, ".loops/.asks"),
    RISA_SESSIONS_DIR: join(root, "sessions"),
    RISA_SKEPTIC_DIR: join(root, "skeptics"),
  };
  for (const k of ["RISA_ASK_NOTIFY", "RISA_SESSION", "RISA_SESSION_NAME"]) delete env[k];
  mkdirSync(env.RISA_ASKS_DIR, { recursive: true });
  const run = (...args) => {
    const r = spawnSync(process.execPath, [join(HERE, "commands/ask-front.ts"), ...args], {
      encoding: "utf8",
      env,
    });
    if (r.status !== 0) throw new Error(`ask-front.ts ${args[0]}: ${r.stderr}`);
    return r.stdout;
  };
  run(
    "ask",
    "--topic",
    topic,
    "--question",
    "Which?",
    "--option",
    "a",
    "--option",
    "b",
    "--waits",
    "--session",
    "dispatch",
  );
  return JSON.parse(run("asks", "--json"))[0].reasons;
};

describe("with inbox.planning, the readers see the store's registry", () => {
  beforeEach(() => {
    useConfig({ repo: remote, planning: true });
    // The trunk's file is stale: the row lives only in the store.
    trunkBacklog(REGISTRY([["old", "—"]]));
    storeBacklog(
      REGISTRY([
        ["drawn", "design-fable"],
        ["plain", "—"],
        ["later", "—", "`drawn`"],
      ]),
    );
  });

  it("the planner's flags are a design row's only in the store", () => {
    expect(flagsOrNull("drawn", main)).toEqual(["design-fable"]);
    expect(flagsOrNull("plain", main)).toEqual([]);
  });

  it("the asks queue's rows and the cost report's topic test see a row only in the store", () => {
    expect(askReasons("drawn")).toContain("later waits on it");
    expect(isTopic(main, "drawn")).toBe(true);
    expect(isTopic(main, "old")).toBe(false);
  });
});

it("a finished topic's flags are read from its archived row, where asked for (RISA-6346)", () => {
  useConfig(undefined);
  trunkBacklog(REGISTRY([["open", "needs-ios-build"]]));
  const finished = { finished: true };
  expect(flagsOrNull("baked", main, finished)).toEqual([]);
  const archive = REGISTRY([
    ["baked", "done, needs-safari"],
    ["open", "needs-android"],
  ]);
  writeFileSync(join(main, "work/archive.md"), archive);
  expect(flagsOrNull("baked", main, finished)).toEqual(["done", "needs-safari"]);
  expect(flagsOrNull("baked", main)).toEqual([]);
  expect(flagsOrNull("open", main, finished)).toEqual(["needs-ios-build"]);
});

describe("without the setting, the readers read the main checkout's file as before", () => {
  it("picks from the trunk's registry and ignores the store's copy", () => {
    useConfig({ repo: remote });
    storeBacklog(
      REGISTRY([
        ["stored", "design-fable"],
        ["later", "—", "`other`"],
      ]),
    );
    trunkBacklog(
      REGISTRY([
        ["drawn", "design-fable"],
        ["later", "—", "`drawn`"],
      ]),
    );
    expect(flagsOrNull("drawn", main)).toEqual(["design-fable"]);
    expect(flagsOrNull("stored", main)).toEqual([]);
    expect(askReasons("drawn")).toContain("later waits on it");
    expect(isTopic(main, "drawn")).toBe(true);
    expect(isTopic(main, "stored")).toBe(false);
  });

  it("with no inbox group at all, and no flags when there is no backlog", () => {
    useConfig(undefined);
    expect(flagsOrNull("drawn", main)).toEqual([]);
    trunkBacklog(REGISTRY([["drawn", "design-fable"]]));
    expect(flagsOrNull("drawn", main)).toEqual(["design-fable"]);
  });

  it("a registry that can't be read is not a row with no flags: null, said on stderr", () => {
    useConfig(undefined);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const broken = { backlog: { files: null } };
      expect(flagsOrNull("drawn", main, { config: broken })).toBeNull();
      expect(String(err.mock.calls[0]?.[0])).toMatch(/^planner-model: drawn's row didn't read/);
    } finally {
      err.mockRestore();
    }
  });
});
