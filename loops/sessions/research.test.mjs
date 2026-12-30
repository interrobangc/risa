// `risa research`: the CLI against a temp bare remote standing in for the private store;
// the clones (RISA_INBOX_STORE), the machine config and the project are the test's own,
// never ~/.risa or this checkout's config.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { ResearchRefusal, appended, dayOf, research } from "./research.ts";
import { runShort, tempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./research.ts", import.meta.url).pathname;
const RISA = new URL("../../bin/risa", import.meta.url).pathname;
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();

/** @type {string} */ let root;
/** @type {string} */ let remote;
/** @type {string} */ let project;
/** @type {string} */ let elsewhere;
/** @type {Record<string, string | undefined>} */ let env;

const today = () => dayOf(new Date());
const commits = () => {
  try {
    return Number(
      execFileSync("git", ["-C", remote, "rev-list", "--count", "main"], { encoding: "utf8", stdio: "pipe" }),
    );
  } catch {
    return 0;
  }
};
const onStore = (file) => git(remote, "show", `main:${file}`);

/** The CLI from CWD (the project by default), with ENV's additions; INPUT is stdin. */
const cli = (args, { cwd = project, input, extra = {} } = {}) => {
  const r = spawnSync("node", [CLI, ...args], { cwd, encoding: "utf8", input, env: { ...env, ...extra } });
  return { status: r.status, out: r.stdout, err: r.stderr.trim() };
};

beforeEach(() => {
  root = realpathSync(tempDir("research-"));
  remote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  elsewhere = join(root, "elsewhere");
  mkdirSync(elsewhere);
  project = join(root, "sample");
  execFileSync("git", ["init", "-q", "-b", "main", project]);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(project, "risa.json"),
    JSON.stringify({ ...fixture, name: "sample-app", inbox: { repo: remote } }, null, 2),
  );
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: project, work: true }] }));
  const { RISA_CONFIG: _, ...rest } = process.env;
  env = {
    ...rest,
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@example.com",
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_MACHINE_CONFIG: machine,
    RISA_MACHINE_NAME: "mac-a",
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("edit, show and list", () => {
  it("makes a note from a file, shows it, and lists it: topic, date, heading", () => {
    expect(cli(["list"]).out).toBe("no research notes\n");
    const f = join(root, "note.md");
    writeFileSync(f, "# Fleet prioritization\n\nOldest first.\n");
    const r = cli(["edit", "fleet-order", "--from", f]);
    expect(r.status).toBe(0);
    expect(r.out).toBe(`fleet-order: edited as ${git(remote, "rev-parse", "--short=7", "main")}\n`);
    expect(git(remote, "log", "-1", "--format=%s", "main")).toBe(
      "research(fleet-order): edit from sample-app on mac-a",
    );
    expect(cli(["show", "fleet-order"]).out).toBe("# Fleet prioritization\n\nOldest first.\n");
    expect(cli(["show", "fleet-order", "--no-fetch"]).out).toBe("# Fleet prioritization\n\nOldest first.\n");
    cli(["edit", "plain"], { input: "no heading here\n" });
    expect(cli(["list"], { cwd: elsewhere }).out).toBe(
      `fleet-order\t${today()}\tFleet prioritization\nplain\t${today()}\t\n`,
    );
    expect(cli(["list", "--no-fetch"]).status).toBe(0);
  });

  it("--over saves only over the text it was merged from", () => {
    const was = join(root, "was.md");
    writeFileSync(was, "");
    expect(cli(["edit", "t", "--over", was], { input: "# T\n" }).status).toBe(0);
    writeFileSync(was, cli(["show", "t"]).out);
    cli(["append", "t", "another session's"]);
    const between = onStore("research/t.md");
    const late = cli(["edit", "t", "--over", was], { input: "# Merged\n" });
    expect(late.status).toBe(1);
    expect(late.err).toContain("changed since");
    expect(onStore("research/t.md")).toBe(between);
    writeFileSync(was, cli(["show", "t"]).out);
    expect(cli(["edit", "t", "--over", was], { input: "# Merged\n" }).status).toBe(0);
    expect(onStore("research/t.md")).toBe("# Merged");
  });

  it("writes no commit for an edit with the note's own text", () => {
    cli(["edit", "t"], { input: "# T\n" });
    const before = commits();
    const r = cli(["edit", "t"], { input: "# T\n" });
    expect(r.status).toBe(0);
    expect(r.out).toBe("t: unchanged; nothing written\n");
    expect(commits()).toBe(before);
  });
});

describe("show's output", () => {
  /** `show big` in bash with REST after it, its own exit code the shell's. */
  const shown = (rest) => {
    const script = `"$1" "$2" show big ${rest}; exit "\${PIPESTATUS[0]}"`;
    const args = ["--norc", "--noprofile", "-c", script, "bash", process.execPath, CLI];
    return runShort("bash", args, { cwd: project, env, encoding: "utf8" });
  };

  it("ends quietly when its reader closes early, and fails on any other write error", () => {
    // Far over a pipe's buffer, so show is still writing when head ends.
    const text = "a line of the note\n".repeat(50_000);
    const f = join(root, "big.md");
    writeFileSync(f, text);
    expect(cli(["edit", "big", "--from", f]).status).toBe(0);
    expect(cli(["show", "big"]).out === text).toBe(true);
    const early = shown("| head -c 1");
    expect([early.status, early.stdout, early.stderr]).toEqual([0, "a", ""]);
    // Standard output open for reading only: the write fails EBADF.
    expect(shown("1< /dev/null").status).not.toBe(0);
  });
});

describe("append", () => {
  it("adds a dated section naming the project and machine, `—` outside a repo", () => {
    expect(cli(["append", "t", "first finding"]).status).toBe(0);
    expect(onStore("research/t.md")).toBe(`## ${today()} · sample-app on mac-a\n\nfirst finding`);
    expect(cli(["append", "t", "second"], { cwd: elsewhere }).status).toBe(0);
    expect(cli(["show", "t"]).out).toBe(
      `## ${today()} · sample-app on mac-a\n\nfirst finding\n\n## ${today()} · — on mac-a\n\nsecond\n`,
    );
    expect(git(remote, "log", "-1", "--format=%s", "main")).toBe("research(t): append from — on mac-a");
  });

  it("builds on the tip another clone moved: both writes stay", () => {
    cli(["edit", "t"], { input: "# T\n" });
    cli(["show", "t"]);
    const b = { RISA_INBOX_STORE: join(root, "clones-b"), RISA_MACHINE_NAME: "mac-b" };
    expect(cli(["append", "t", "from b"], { extra: b }).status).toBe(0);
    expect(cli(["append", "t", "from a"]).status).toBe(0);
    expect(onStore("research/t.md")).toBe(
      `# T\n\n## ${today()} · sample-app on mac-b\n\nfrom b\n\n## ${today()} · sample-app on mac-a\n\nfrom a`,
    );
    expect(commits()).toBe(3);
  });

  it("puts a section after a note's text with or without its last newline", () => {
    expect(appended("# T", "## h", "x")).toBe("# T\n\n## h\n\nx\n");
    expect(appended("# T\n\n", "## h", "x\n\n")).toBe("# T\n\n## h\n\nx\n");
    expect(appended(null, "## h", "x")).toBe("## h\n\nx\n");
  });
});

describe("refusals: exit 1, nothing pushed", () => {
  it("refuses a bad topic, an unknown note, empty text and no store", () => {
    cli(["edit", "t"], { input: "# T\n" });
    const before = commits();
    let r = cli(["edit", "Bad_Name"], { input: "x" });
    expect([r.status, r.err]).toEqual([
      1,
      expect.stringMatching(/Bad_Name: not a topic.*nothing was written/),
    ]);
    r = cli(["show", "Bad_Name"]);
    expect(r.status).toBe(1);
    r = cli(["show", "nope"]);
    expect([r.status, r.err]).toEqual([1, expect.stringContaining("risa research list")]);
    r = cli(["edit", "t"], { input: "  \n" });
    expect([r.status, r.err]).toEqual([1, expect.stringMatching(/empty.*nothing was written/)]);
    r = cli(["append", "t", ""]);
    expect(r.status).toBe(1);
    r = cli(["edit", "t", "--from", join(root, "missing.md")]);
    expect(r.status).toBe(1);
    r = cli(["frob"]);
    expect([r.status, r.err]).toEqual([1, expect.stringContaining("usage: risa research")]);
    const none = { RISA_MACHINE_CONFIG: "", RISA_INBOX_STORE: join(root, "no-clones") };
    r = cli(["append", "t", "x"], { extra: none });
    expect([r.status, r.err]).toEqual([1, expect.stringMatching(/no inbox store.*nothing was written/)]);
    expect(cli(["list"], { extra: none }).status).toBe(1);
    expect(commits()).toBe(before);
  });

  it("refuses an edit with no --from when stdin is a terminal", () => {
    const tried = () => research(["edit", "t"], { env, cwd: project, stdin: () => null, out: () => {} });
    expect(tried).toThrow(ResearchRefusal);
    expect(tried).toThrow(/no text \(give --from <file>, or pipe it in\)/);
    expect(commits()).toBe(0);
  });
});

describe("bin/risa", () => {
  it("sends `risa research list` to the module", () => {
    const r = spawnSync(RISA, ["research", "list"], { cwd: elsewhere, encoding: "utf8", env });
    expect([r.status, r.stdout]).toEqual([0, "no research notes\n"]);
  });
});
