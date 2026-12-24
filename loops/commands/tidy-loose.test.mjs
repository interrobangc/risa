// `risa tidy` and loose files at the top of .loops/ (RISA-2112): the pure sorter,
// then tidy-cli.ts against a throwaway repo (stub hooks, a stub lsof; no session,
// stack or GitHub is touched).
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { tidy } from "../build/tidy.ts";
import { fixtureTierData, stubHookConfig } from "../test-support/config-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./tidy-cli.ts", import.meta.url).pathname;
const DAY = 86400;

describe("the loose-files rule", () => {
  const file = (/** @type {string} */ name, /** @type {number} */ days) => ({
    name,
    path: `/fake/.loops/${name}`,
    dir: false,
    ageSecs: days * DAY,
  });
  const dir = (/** @type {string} */ name, /** @type {boolean} */ worktree) => ({
    name,
    path: `/fake/.loops/${name}`,
    dir: true,
    worktree,
  });
  const listed = (/** @type {ReturnType<typeof tidy>} */ l) =>
    [...l.safe, ...l.ask, ...l.kept].filter((f) => f.kind.startsWith("loose"));

  it("a file 8 days old is safe; one 6 days old and a dot-named one of any age aren't listed", () => {
    const l = tidy({ looseFiles: [file("old.txt", 8), file("new.txt", 6), file(".state", 90)] });
    expect(listed(l)).toEqual([expect.objectContaining({ kind: "loose", target: "/fake/.loops/old.txt" })]);
    expect(l.safe).toHaveLength(1);
  });

  it("a folder that isn't a registered worktree is an ask; a worktree folder isn't listed", () => {
    const l = tidy({ looseFiles: [dir("stray", false), dir("t-1", true)] });
    expect(listed(l)).toEqual([expect.objectContaining({ kind: "loose-dir", target: "/fake/.loops/stray" })]);
    expect(l.ask).toHaveLength(1);
  });

  it("an unreadable age or worktree listing keeps the entry", () => {
    const l = tidy({
      looseFiles: [
        { ...file("odd.txt", 0), ageSecs: null },
        { ...dir("stray", false), worktree: null },
      ],
    });
    expect(l.safe).toEqual([]);
    expect(l.ask).toEqual([]);
    expect(l.kept.map((f) => f.kind)).toEqual(["loose", "loose-dir"]);
  });
});

describe("tidy-cli.ts and loose .loops/ files", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  /** @type {string} */ let loops;
  /** @type {string} */ let asks;
  /** @type {Record<string, string | undefined>} */ let env;

  const tidyCli = (/** @type {string[]} */ args) => {
    const r = runGroup(process.execPath, [CLI, ...args], { cwd: main, encoding: "utf8", env });
    if (r.status !== 0) throw new Error(`tidy ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
  const aged = (/** @type {string} */ path, /** @type {number} */ days) => {
    const at = new Date(Date.now() - days * DAY * 1000);
    utimesSync(path, at, at);
  };

  beforeEach(() => {
    root = realpathSync(testTempDir("tidy-loose-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    asks = join(root, "asks");
    const bin = join(root, "bin");
    const state = join(root, "stack-state");
    for (const d of [main, bin, state]) mkdirSync(d, { recursive: true });
    // No process works anywhere; no notifier pops up.
    writeFileSync(join(bin, "lsof"), "#!/bin/sh\nexit 1\n");
    writeFileSync(join(bin, "osascript"), "#!/bin/sh\nexit 0\n");
    for (const f of ["lsof", "osascript"]) chmodSync(join(bin, f), 0o755);
    runGroup("git", ["init", "-q", "-b", "dev", main]);
    const git = (/** @type {string[]} */ a) => {
      const r = runGroup("git", ["-C", main, ...a], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${a.join(" ")} failed: ${r.stderr}`);
    };
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    git(["config", "commit.gpgsign", "false"]);
    env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TRUNK: "dev",
      RISA_MAIN: main,
      RISA_JOBS_DIR: join(root, "jobs"),
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_ASKS_DIR: asks,
      RISA_ASK_NOTIFY: "",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_TMP_ROOT: join(root, "tmp"),
      SAMPLE_STACK_STATE: state,
      SAMPLE_STACK_LOG: join(root, "stack.log"),
    };
    env.RISA_CONFIG = stubHookConfig(main);
    fixtureTierData(main);
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git(["add", "."]);
    git(["commit", "-q", "-m", "chore: init"]);

    // Each case: an old and a new loose file, an old dot-named one, a stray
    // folder and a registered worktree.
    mkdirSync(loops, { recursive: true });
    for (const [name, days] of /** @type {const} */ ([
      ["old.txt", 8],
      ["new.txt", 6],
      [".state.json", 30],
    ])) {
      writeFileSync(join(loops, name), "scratch\n");
      aged(join(loops, name), days);
    }
    mkdirSync(join(loops, "stray"));
    writeFileSync(join(loops, "stray", "notes.md"), "work\n");
    aged(join(loops, "stray"), 30);
    git(["worktree", "add", "-q", "-b", "slice/t/1", join(loops, "t-1")]);
    aged(join(loops, "t-1"), 30);
  });

  it("--yes removes only the old loose file, and the report asks about the stray folder", () => {
    const out = tidyCli(["--yes"]);
    expect(out).toMatch(/^removed loose .*old\.txt$/m);
    expect(existsSync(join(loops, "old.txt"))).toBe(false);
    for (const left of ["new.txt", ".state.json", "stray/notes.md", "t-1"])
      expect(existsSync(join(loops, left)), left).toBe(true);

    const filed = readdirSync(asks).filter((f) => f.endsWith(".json"));
    expect(filed).toHaveLength(1);
    const text = JSON.parse(readFileSync(join(asks, filed[0]), "utf8")).text;
    expect(text).toContain(`loose-dir ${join(loops, "stray")}`);
    for (const name of ["t-1", "new.txt", ".state.json"]) expect(text).not.toContain(join(loops, name));
  });
});
