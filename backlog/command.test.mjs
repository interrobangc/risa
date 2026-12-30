// The backlog CLI end to end, against a throwaway repo: a "main checkout" on
// dev plus a prd/ worktree, like the real layout. The command runs in this process
// (test-backlog-inproc.mjs), as a child only where that is what is tested or it reads
// its stdin: writers at once, a broken config, ci-file.
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { removeTemp, runGroup, tempDir } from "../loops/test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../loops/config/config.ts";
import * as regFixture from "./test-registry-fixture.mjs";
import { lineWith } from "../loops/test-support/line-with.ts";

// Node's own require, never an import: test-backlog-inproc.mjs says why.
/** @type {typeof import("./test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("./test-backlog-inproc.mjs");
const CLI = new URL("../loops/commands/backlog-front.ts", import.meta.url).pathname;
const run = promisify(execFile);
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();
const env = { ...process.env, BACKLOG_BY: "", GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test" };
/** The command's exit code, stdout and stderr, both trimmed. */
const inProc = (cwd, args, over = {}) => runInProc(CLI, args, { cwd, env: { ...env, ...over } });
/** Its stdout; throws when it fails. */
const ok = async (cwd, args, over) => {
  const r = await inProc(cwd, args, over);
  if (r.status !== 0) throw new Error(`${args.join(" ")} (exit ${r.status}): ${r.err}`);
  return r.out;
};
const cli = (cwd, ...a) => ok(cwd, a);
const cliFails = async (cwd, ...a) => {
  const r = await inProc(cwd, a);
  if (r.status === 0) throw new Error("expected the command to fail");
  return r.err;
};

let root, main, prd;
beforeAll(async () => {
  root = realpathSync(tempDir("backlog-test-"));
  main = join(root, "repo");
  prd = join(root, "prd-x");
  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  git(main, "config", "user.email", "test@example.com");
  git(main, "config", "user.name", "Test");
  git(main, "config", "commit.gpgsign", "false");
  execFileSync("mkdir", ["-p", join(main, "plans")]);
  writeFileSync(join(main, "plans/backlog.md"), "# Backlog\n\n## Items\n");
  writeFileSync(join(main, "other.txt"), "x\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "init");
  git(main, "worktree", "add", "-q", "-b", "prd/x", prd);
});
afterAll(() => removeTemp(root));

/**
 * Items as the CLI writes them, for fixtures written straight to disk: each
 * `cli` write is a node start and 25–35 git spawns, so a fixture built through
 * it outran the 10 s hook timeout at load 40 (B-754).
 */
const items = (...rows) =>
  rows
    .map(
      ([id, type, title, status = "inbox", prd = ""]) =>
        `\n### ${id} · ${type} · ${title}\n\n- status: ${status}\n- prd:${prd && ` ${prd}`}\n- owner:\n- commit:\n`,
    )
    .join("");

const file = () => readFileSync(join(main, "plans/backlog.md"), "utf8");
const lastFiles = () => git(main, "show", "--name-only", "--format=", "HEAD");

describe("claim and the commits on main naming an item (RISA-1734)", () => {
  let wt, named;
  beforeAll(async () => {
    const repo = join(root, "claim-repo");
    wt = join(root, "claim-prd");
    git(root, "init", "-q", "-b", "dev", repo);
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "commit.gpgsign", "false");
    mkdirSync(join(repo, "plans"));
    const rows = items(["B-1", "bug", "Fixed one", "triaged"], ["B-2", "bug", "Open one", "triaged"]);
    writeFileSync(join(repo, "plans/backlog.md"), `# Backlog\n\n## Items\n${rows}`);
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    git(repo, "commit", "-q", "--allow-empty", "-m", "fix(x): the fault is gone (B-1)");
    named = git(repo, "rev-parse", "--short", "HEAD");
    git(repo, "branch", "main", "HEAD");
    git(repo, "worktree", "add", "-q", "-b", "prd/c", wt);
  });
  const warning = (id) => new RegExp(`^${id}: main already has ${named} .*still reproduces`, "m");

  it("warns for a claimed item a main commit names, and still claims it; an unnamed one only claims", async () => {
    const out = await cli(wt, "claim", "B-1");
    expect(out).toMatch(warning("B-1"));
    expect(out).toEqual(lineWith("B-1", "prd/c"));
    expect(await cli(wt, "show", "B-1")).toContain("status: in-progress");
    // One line, and no warning beside it.
    expect((await cli(wt, "claim", "B-2")).split("\n")).toEqual([lineWith("B-2", "prd/c")]);
  });

  it("claims two together and warns for the named one only", async () => {
    await cli(wt, "release", "B-1", "B-2");
    const out = await cli(wt, "claim", "B-1", "B-2");
    expect(out).toMatch(warning("B-1"));
    expect(out).not.toMatch(/^B-2: main already has/m);
    expect(out).toEqual(lineWith("B-1", "prd/c"));
    expect(out).toEqual(lineWith("B-2", "prd/c"));
  });
});

describe("backlog CLI", () => {
  it("adds from a prd worktree straight onto dev in the main checkout, committing only backlog.md", async () => {
    writeFileSync(join(main, "other.txt"), "staged work\n");
    git(main, "add", "other.txt");
    expect(await cli(prd, "add", "bug", "Sign-in", "twice", "--prd", "quick-fixes")).toMatch(
      /^added\b.*\bB-1$/,
    );
    expect(file()).toContain("### B-1 · bug · Sign-in twice");
    expect(lastFiles()).toBe("plans/backlog.md");
    expect(git(main, "log", "-1", "--format=%s%n%b")).toBe(
      "chore(backlog): add B-1 (bug) Sign-in twice\nBy: prd/x\n\nBacklog-Tool: add\nBacklog-Ids: B-1",
    );
    expect(git(main, "diff", "--cached", "--name-only")).toBe("other.txt"); // the dev keeper's staging is untouched
    git(main, "reset", "-q", "other.txt");
    git(main, "checkout", "-q", "other.txt");
    expect(git(prd, "status", "--porcelain")).toBe(""); // nothing lands on the prd branch
  });

  it("gives concurrent writers distinct ids", async () => {
    await Promise.all(
      [1, 2, 3, 4, 5].map((n) => run("node", [CLI, "add", "feature", `Parallel ${n}`], { cwd: prd, env })),
    );
    const ids = [...file().matchAll(/^### (B-\d+)/gm)].map((m) => m[1]);
    expect(ids).toEqual(["B-1", "B-2", "B-3", "B-4", "B-5", "B-6"]);
    expect(git(main, "status", "--porcelain")).toBe("");
  });

  it("claims for the caller's branch, and the first claim wins", async () => {
    expect(await cli(prd, "claim", "B-2")).toEqual(lineWith("B-2", "prd/x"));
    expect(await cliFails(main, "claim", "B-2", "--as", "prd/y")).toContain("prd/x");
    expect(await cliFails(main, "claim", "B-3")).toMatch(/\bclaim from\b/);
    expect(await cli(prd, "show", "B-2")).toContain("status: in-progress");
  });

  it("notes and sets fields", async () => {
    await cli(prd, "note", "B-2", "found", "a", "thing");
    await cli(main, "set", "B-3", "status=dropped", "title=Renamed");
    expect(file()).toMatch(/- \d{4}-\d\d-\d\d \(prd\/x\): found a thing/);
    expect(file()).toContain("### B-3 · feature · Renamed");
    expect(await cliFails(main, "set", "B-3", "status=bogus")).toMatch(/status must be/);
  });

  it("sets the fields and the note on several ids in one call (RISA-4332)", async () => {
    expect(await cli(main, "set", "B-4", "B-6", "status=triaged", "--note", "both at once")).toEqual(
      lineWith("B-4", "B-6"),
    );
    for (const id of ["B-4", "B-6"]) {
      const shown = await cli(main, "show", id);
      expect(shown).toContain("status: triaged");
      expect(shown).toContain("both at once");
    }
  });

  it("derives ready → landed → staging → live from where the commit is", async () => {
    writeFileSync(join(prd, "work.txt"), "w\n");
    git(prd, "add", "work.txt");
    git(prd, "commit", "-q", "-m", "work");
    await cli(prd, "done", "B-2");
    expect(await cli(main, "show", "B-2")).toMatch(/status: ready/);

    git(main, "merge", "-q", "--no-ff", "-m", "land prd/x", "prd/x");
    expect(await cli(main, "show", "B-2")).toEqual(lineWith("status: landed", "ready"));
    git(main, "branch", "staging", "dev");
    expect(await cli(main, "list")).toMatch(/B-2 +feature +staging/);
    git(main, "branch", "main", "dev");
    expect(await cli(main, "list")).not.toMatch(/B-2/); // live items are hidden…
    expect(await cli(main, "list", "--all")).toMatch(/B-2 +feature +live/); // …unless --all
    expect(await cli(main, "refresh", "--no-fetch")).toEqual(lineWith("B-2", "live"));
    expect(file()).toMatch(/### B-2[^\n]*\n\n- status: live/);
  });

  it("commits hand edits, normalised, and says so", async () => {
    writeFileSync(
      join(main, "plans/backlog.md"),
      file().replace("bug · Sign-in twice", "bug · Sign-in twice (edited)"),
    );
    await cli(main, "note", "B-5", "x");
    expect(git(main, "log", "-1", "--format=%b")).toContain("uncommitted");
    expect(file()).toContain("### B-1 · bug · Sign-in twice (edited)");
    expect(git(main, "status", "--porcelain")).toBe("");
  });

  it("files new inbox bullets, tags them, and commits both files", async () => {
    writeFileSync(
      join(main, "plans/inbox.md"),
      "# Inbox\n\n## Bugs\n\n- Already filed (B-1)\n- Scrolling jumps\n  on my phone\n\n## Questions\n\n- Why so slow?\n",
    );
    git(main, "add", "plans/inbox.md");
    git(main, "commit", "-q", "-m", "inbox");
    expect(await cli(main, "inbox")).toMatch(/\b2\b.*filed/);
    const out = await cli(prd, "ingest");
    expect(out).toMatch(/B-7 +bug +Scrolling jumps/);
    expect(out).toMatch(/B-8 +question +Why so slow\?/);
    const inbox = readFileSync(join(main, "plans/inbox.md"), "utf8");
    expect(inbox).toContain("- Scrolling jumps (B-7)\n  on my phone");
    expect(inbox).toContain("- Why so slow? (B-8)");
    expect(inbox).toContain("- Already filed (B-1)\n");
    expect(await cli(main, "show", "B-7")).toMatch(/status: inbox[\s\S]*From the inbox: on my phone/);
    expect(git(main, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual([
      "plans/backlog.md",
      "plans/inbox.md",
    ]);
    expect(await cli(prd, "ingest")).toContain("nothing");
  });

  it("refuses when the main checkout isn't on dev", async () => {
    git(main, "switch", "-q", "-c", "elsewhere");
    try {
      expect(await cliFails(prd, "add", "bug", "x")).toMatch(/not dev/);
    } finally {
      git(main, "switch", "-q", "dev");
    }
  });
});

// Write safety, doctor, archive and fresh statuses, in a repo of their own.
describe("backlog CLI: safety, doctor and archive", () => {
  let r2, m2, p2;
  const f2 = (rel) => readFileSync(join(m2, rel), "utf8");
  const put = (rel, text) => writeFileSync(join(m2, rel), text);
  const committed = (rel) => git(m2, "show", `HEAD:${rel}`);
  const doctor = async (...a) => {
    const { status, out } = await inProc(m2, ["doctor", ...a]);
    return { code: status, out };
  };
  const INBOX =
    "# Inbox\n\n## Bugs\n\n- Dates overflow on phones\n\n## Changes\n\n- Bigger day headers\n  on every screen\n";

  beforeAll(async () => {
    r2 = realpathSync(tempDir("backlog-test-"));
    m2 = join(r2, "repo");
    p2 = join(r2, "prd-y");
    execFileSync("git", ["init", "-q", "-b", "dev", m2]);
    git(m2, "config", "user.email", "test@example.com");
    git(m2, "config", "user.name", "Test");
    git(m2, "config", "commit.gpgsign", "false");
    execFileSync("mkdir", ["-p", join(m2, "plans")]);
    put("plans/backlog.md", "# Backlog\n\n## Items\n");
    put("plans/inbox.md", INBOX);
    git(m2, "add", ".");
    git(m2, "commit", "-q", "-m", "init");
    git(m2, "worktree", "add", "-q", "-b", "prd/y", p2);
    expect(await cli(m2, "ingest")).toContain("filed 2"); // B-1 dates, B-2 headers
  });
  afterAll(() => removeTemp(r2));

  it("add, set and note commit only backlog.md, leaving a dirty inbox line alone", async () => {
    const dirty = `${f2("plans/inbox.md")}- Half-typed thing (B-3)\n- Another half\n`;
    put("plans/inbox.md", dirty);
    const head = git(m2, "rev-parse", "HEAD");
    expect(await cli(p2, "add", "bug", "Turning", "invites", "off", "blocks", "staff")).toMatch(
      /^added\b.*\bB-4$/,
    ); // B-3 is a tag in the inbox
    await cli(p2, "note", "B-1", "looked");
    await cli(p2, "set", "B-2", "prd=polish");
    expect(git(m2, "diff", "--name-only", head, "HEAD")).toBe("plans/backlog.md");
    expect(f2("plans/inbox.md")).toBe(dirty); // untouched on disk…
    expect(committed("plans/inbox.md")).not.toContain("Half-typed"); // …and not committed
    expect(git(m2, "status", "--porcelain")).toBe("M plans/inbox.md"); // shows as the user's own edit
    expect(git(m2, "diff", "--cached", "--name-only")).toBe("");
  });

  it("doctor reports a mis-tagged bullet, a tag with no item and owners that are gone", async () => {
    // The B-106 case: a bullet about browser tests tagged with another item's id.
    put(
      "plans/inbox.md",
      `${INBOX.replace("- Dates overflow on phones", "- Dates overflow on phones (B-1)").replace("  on every screen", "  on every screen\n- Browser checks hang without a timeout (B-4)\n- Ghost (B-99)")}`,
    );
    put(
      "plans/inbox.md",
      f2("plans/inbox.md").replace("- Bigger day headers\n", "- Bigger day headers (B-2)\n"),
    );
    await cli(m2, "set", "B-1", "owner=prd/gone", "status=in-progress");
    const { code, out } = await doctor();
    expect(code).toBe(1);
    expect(out).toEqual(
      lineWith("B-4 ", '"Browser checks hang without a timeout"', '"Turning invites off blocks staff"'),
    );
    expect(out).toContain("B-99 ");
    expect(out).toEqual(lineWith("B-1 ", "in-progress", "prd/gone"));
    expect(out).not.toMatch(/B-2 /); // a correct tag, with details
    await cli(m2, "set", "B-1", "owner=prd/y");
    put(
      "plans/inbox.md",
      INBOX.replace("- Dates overflow on phones", "- Dates overflow on phones (B-1)").replace(
        "- Bigger day headers\n",
        "- Bigger day headers (B-2)\n",
      ),
    );
    await cli(m2, "commit", "inbox tidy");
    expect(await doctor()).toEqual({ code: 0, out: lineWith(/\bok$/) });
  });

  it("doctor reports duplicate ids, a stale summary and stale statuses, and --fix repairs the safe ones", async () => {
    writeFileSync(join(p2, "work.txt"), "w\n");
    git(p2, "add", "work.txt");
    git(p2, "commit", "-q", "-m", "work");
    await cli(p2, "done", "B-1");
    git(m2, "merge", "-q", "--no-ff", "-m", "land", "prd/y"); // B-1 is now landed, but the file says ready
    const text = f2("plans/backlog.md");
    put(
      "plans/backlog.md",
      text.replace(/^\| B-2 \|.*\n/m, "").replace("| B-4 |", "| B-9 | bug | inbox |  |  | Gone |\n| B-4 |"),
    );
    let { code, out } = await doctor();
    expect(code).toBe(1);
    expect(out).toEqual(lineWith("B-1 ", "ready", "landed", "--fix"));
    expect(out).toEqual(lineWith("B-2 ", "summary"));
    expect(out).toEqual(lineWith("B-9 ", "summary"));
    ({ code, out } = await doctor("--fix"));
    expect(out).toMatch(/fixed 3/);
    expect(out).toMatch(/backlog ok/);
    expect(code).toBe(0);
    expect(committed("plans/backlog.md")).toMatch(/\| B-1 \| bug \| landed \|/);
    expect(committed("plans/backlog.md")).toMatch(/### B-1[^\n]*\n\n- status: landed/);

    const dup = f2("plans/backlog.md").replace("### B-4 · bug ·", "### B-1 · bug ·");
    put("plans/backlog.md", dup);
    ({ code, out } = await doctor());
    expect(code).toBe(1);
    expect(out).toEqual(lineWith("B-1 ", "plans/backlog.md"));
    expect(await cliFails(m2, "note", "B-2", "x")).toMatch(/B-1 appears twice/); // writes refuse it
    put("plans/backlog.md", dup.replace("### B-1 · bug · Turning", "### B-4 · bug · Turning"));
    await cli(m2, "commit");
  });

  it("every write recomputes derived statuses from local refs", async () => {
    await cli(p2, "add", "chore", "More work");
    writeFileSync(join(p2, "work2.txt"), "w\n");
    git(p2, "add", "work2.txt");
    git(p2, "commit", "-q", "-m", "work 2");
    await cli(p2, "done", "B-5");
    expect(committed("plans/backlog.md")).toMatch(/\| B-5 \| chore \| ready \|/);
    git(m2, "merge", "-q", "--no-ff", "-m", "land 2", "prd/y");
    await cli(p2, "note", "B-2", "unrelated");
    expect(committed("plans/backlog.md")).toMatch(/\| B-5 \| chore \| landed \|/);
    expect(git(m2, "log", "-1", "--format=%b")).toContain("B-5 ready → landed");
  });

  it("archive moves finished items and their bullets; reads still find them; ids aren't reused", async () => {
    await cli(m2, "set", "B-4", "status=dropped");
    const dirtyLine = "- Still typing this one\n";
    put("plans/inbox.md", `${f2("plans/inbox.md")}${dirtyLine}`);
    expect(await cli(p2, "archive")).toEqual(lineWith(/\b3\b/, "plans/backlog-archive.md", "B-1, B-4, B-5"));
    const backlog = committed("plans/backlog.md");
    expect(backlog).not.toMatch(/### B-1 |### B-4 |### B-5 /);
    expect(backlog).toMatch(/### B-2 /);
    const archive = committed("plans/backlog-archive.md");
    expect(archive).toMatch(/^# Backlog archive/);
    expect(archive).toMatch(/### B-1 · bug · Dates overflow on phones\n\n- status: landed/);
    expect(archive).toMatch(/\| B-4 \| bug \| dropped \|/);
    // The bullet is gone from the inbox, committed and on disk; the dirty line stays, uncommitted.
    expect(committed("plans/inbox.md")).not.toContain("Dates overflow");
    expect(committed("plans/inbox.md")).toContain("- Bigger day headers (B-2)\n  on every screen");
    expect(f2("plans/inbox.md")).not.toContain("Dates overflow");
    expect(f2("plans/inbox.md")).toContain(dirtyLine);
    expect(committed("plans/inbox.md")).not.toContain("Still typing");
    expect(git(m2, "status", "--porcelain")).toBe("M plans/inbox.md");

    expect(await cli(m2, "show", "B-1")).toMatch(/B-1 · bug · Dates overflow on phones \(archived/);
    expect(await cli(m2, "list")).not.toMatch(/B-1 /);
    expect(await cli(m2, "list", "--all")).toMatch(/B-1 +bug +landed/);
    expect(await cliFails(m2, "note", "B-1", "x")).toMatch(/B-1 is archived/);
    expect(await cli(m2, "add", "bug", "After the archive")).toMatch(/^added\b.*\bB-6$/);
    expect(await cli(m2, "archive")).toContain("nothing");
    expect((await doctor()).out).toEqual(lineWith(/\bok$/));
  });

  it("set and note --archived change an archived item in place; without the flag they refuse, naming it", async () => {
    expect(await cliFails(m2, "set", "B-4", "title=Fixed")).toEqual(lineWith("B-4", "--archived"));
    expect(await cliFails(m2, "note", "B-4", "x")).toEqual(lineWith("B-4", "--archived"));
    const backlogBefore = committed("plans/backlog.md");

    expect(await cli(m2, "set", "B-4", "title=Hygiene fix", "prd=fixes-nit", "--archived")).toContain("B-4");
    expect(await cli(m2, "note", "B-4", "archived", "tidy", "--archived")).toContain("B-4");
    expect(await cli(m2, "set", "B-4", "type=bug", "--note", "set with a note", "--archived")).toContain(
      "B-4",
    );
    const archive = committed("plans/backlog-archive.md");
    expect(archive).toMatch(/### B-4 · bug · Hygiene fix\n\n- status: dropped\n- prd: fixes-nit/);
    expect(archive).toMatch(/- \d{4}-\d\d-\d\d \([^)]*\): archived tidy/);
    expect(archive).toMatch(/- \d{4}-\d\d-\d\d \([^)]*\): set with a note/);
    expect(archive).toMatch(/\| B-4 \| bug \| dropped \| fixes-nit \|/);
    expect(committed("plans/backlog.md")).toBe(backlogBefore); // still archived: not back in backlog.md
    expect(await cli(m2, "show", "B-4")).toMatch(/B-4 · bug · Hygiene fix \(archived/);
    expect(await cliFails(m2, "set", "B-4", "status=nope", "--archived")).toContain("status");
    expect((await doctor()).out).toEqual(lineWith(/\bok$/));
  });

  it("notify+= adds a project once, keeping the others; notify-= removes one, the last dropping the field", async () => {
    const notify = (rel, id) =>
      new RegExp(`### ${id} [^\\n]*\\n\\n(?:- [^\\n]*\\n)*?- notify: ([^\\n]*)`).exec(committed(rel))?.[1];
    await cli(m2, "set", "B-2", "notify=a");
    await cli(m2, "set", "B-2", "notify+=b");
    expect(notify("plans/backlog.md", "B-2")).toBe("a,b");
    await cli(m2, "set", "B-2", "notify+=b");
    expect(notify("plans/backlog.md", "B-2")).toBe("a,b");
    await cli(m2, "set", "B-2", "notify-=a");
    expect(notify("plans/backlog.md", "B-2")).toBe("b");
    await cli(m2, "set", "B-2", "notify-=b");
    expect(committed("plans/backlog.md")).not.toMatch(/- notify:/);
    await cli(m2, "set", "B-2", "notify+=b");
    expect(notify("plans/backlog.md", "B-2")).toBe("b");
    // An archived item, with --archived.
    await cli(m2, "set", "B-4", "notify+=c", "--archived");
    await cli(m2, "set", "B-4", "notify+=d", "--archived");
    expect(notify("plans/backlog-archive.md", "B-4")).toBe("c,d");
    expect((await doctor()).out).toEqual(lineWith(/\bok$/));
  });

  it("done --archived sets an archived item's commit and status in place (RISA-1359)", async () => {
    const sha = git(p2, "rev-parse", "--short", "HEAD");
    const backlogBefore = committed("plans/backlog.md");
    expect(await cliFails(p2, "done", "B-4")).toEqual(
      lineWith("B-4", "plans/backlog-archive.md", "--archived"),
    );
    expect(await cli(p2, "done", "B-4", "--archived")).toEqual(lineWith("B-4", /\bready\b/, sha));
    const archive = committed("plans/backlog-archive.md");
    expect(archive).toMatch(
      new RegExp(
        `### B-4 · bug · Hygiene fix\\n\\n- status: ready\\n- prd: fixes-nit\\n- owner:\\n- commit: ${sha}`,
      ),
    );
    expect(committed("plans/backlog.md")).toBe(backlogBefore); // still archived
    expect(await cli(m2, "show", "B-4")).toMatch(/\(archived/);
  });

  it("done <open id> <archived id> --archived changes both in one commit", async () => {
    writeFileSync(join(p2, "work3.txt"), "w\n"); // not merged yet: the open item stays ready
    git(p2, "add", "work3.txt");
    git(p2, "commit", "-q", "-m", "work 3");
    const sha = git(p2, "rev-parse", "--short", "HEAD");
    // B-5 landed earlier: only a given commit replaces its own.
    expect(await cli(p2, "done", "B-2", "B-5", "--archived", "--commit", "HEAD")).toEqual(
      lineWith("B-2", "B-5", /\bready\b/, sha),
    );
    const files = git(m2, "show", "--name-only", "--format=", "HEAD").split("\n");
    expect(files).toContain("plans/backlog.md");
    expect(files).toContain("plans/backlog-archive.md");
    expect(git(m2, "log", "-1", "--format=%B")).toMatch(/Backlog-Ids: .*B-2.*B-5/);
    expect(committed("plans/backlog.md")).toMatch(
      new RegExp(`### B-2 [^\\n]*\\n\\n- status: ready\\n[\\s\\S]*?- commit: ${sha}`),
    );
    expect(committed("plans/backlog-archive.md")).toMatch(
      new RegExp(`### B-5 [^\\n]*\\n\\n- status: ready\\n[\\s\\S]*?- commit: ${sha}`),
    );
    expect(committed("plans/backlog.md")).not.toMatch(/### B-5 /);
  });

  it("a command without --archived refuses an archived item, naming reopen, not the flag", async () => {
    for (const cmd of ["claim", "release"]) {
      const err = await cliFails(p2, cmd, "B-1");
      expect(err).toEqual(lineWith("B-1", "plans/backlog-archive.md"));
      expect(err).toMatch(/backlog reopen B-1 --why/);
      expect(err).not.toMatch(/--archived/);
    }
  });
});

// A commit-derived status set by hand without a commit (RISA-1473), in a repo of its own.
describe("backlog CLI: set refuses a landed-family status without a commit", () => {
  let r6, m6, p6;
  const f6 = () => readFileSync(join(m6, "plans/backlog.md"), "utf8");
  const item = (id) =>
    f6()
      .split(/^### /m)
      .find((s) => s.startsWith(`${id} `)) ?? "";

  beforeAll(async () => {
    r6 = realpathSync(tempDir("backlog-test-"));
    m6 = join(r6, "repo");
    p6 = join(r6, "prd-w");
    execFileSync("git", ["init", "-q", "-b", "dev", m6]);
    git(m6, "config", "user.email", "test@example.com");
    git(m6, "config", "user.name", "Test");
    git(m6, "config", "commit.gpgsign", "false");
    execFileSync("mkdir", ["-p", join(m6, "plans")]);
    const rows = ["One", "Two", "Three", "Four", "Five"].map((t, i) => [
      `B-${i + 1}`,
      "bug",
      t,
      "triaged",
      "fixes-w",
    ]);
    writeFileSync(join(m6, "plans/backlog.md"), `# Backlog\n\n## Items\n${items(...rows)}`);
    git(m6, "add", ".");
    git(m6, "commit", "-q", "-m", "init");
    git(m6, "worktree", "add", "-q", "-b", "prd/w", p6);
  });
  afterAll(() => removeTemp(r6));

  it("refuses status=ready with no commit and leaves the item as it was", async () => {
    const at = git(m6, "rev-parse", "HEAD");
    const text = f6();
    for (const status of ["ready", "landed", "staging", "live"]) {
      expect(await cliFails(m6, "set", "B-1", `status=${status}`)).toEqual(
        lineWith("B-1", `status ${status}`, "backlog done B-1", "commit="),
      );
    }
    expect(git(m6, "rev-parse", "HEAD")).toBe(at);
    expect(f6()).toBe(text);
    expect(item("B-1")).toMatch(/- status: triaged\n/);
  });

  it("sets status=ready with commit= in one set", async () => {
    expect(await cli(m6, "set", "B-2", "status=ready", "commit=abc1234")).toContain("B-2");
    expect(item("B-2")).toMatch(/- status: ready\n[\s\S]*- commit: abc1234/);
  });

  it("done still gives ready with its commit", async () => {
    writeFileSync(join(p6, "work.txt"), "w\n");
    git(p6, "add", "work.txt");
    git(p6, "commit", "-q", "-m", "work");
    const sha = git(p6, "rev-parse", "--short", "HEAD");
    expect(await cli(p6, "done", "B-3")).toEqual(lineWith("B-3", /\bready\b/, sha));
    expect(item("B-3")).toMatch(new RegExp(`- status: ready\\n[\\s\\S]*- commit: ${sha}`));
  });

  it("leaves dropped and in-progress unaffected", async () => {
    expect(await cli(m6, "set", "B-4", "status=dropped")).toContain("B-4");
    expect(item("B-4")).toMatch(/- status: dropped\n/);
    expect(await cli(m6, "set", "B-5", "status=in-progress")).toContain("B-5");
    expect(item("B-5")).toMatch(/- status: in-progress\n/);
  });
});

// Look-alikes and archiving by id, in a repo of their own.
describe("backlog CLI: look-alikes and archive by id", () => {
  let r4, m4;
  const f4 = (rel) => readFileSync(join(m4, rel), "utf8");
  const raw = async (...a) => {
    const { status, out, err } = await inProc(m4, a);
    return { code: status, out, err };
  };

  beforeAll(async () => {
    r4 = realpathSync(tempDir("backlog-test-"));
    m4 = join(r4, "repo");
    execFileSync("git", ["init", "-q", "-b", "dev", m4]);
    git(m4, "config", "user.email", "test@example.com");
    git(m4, "config", "user.name", "Test");
    git(m4, "config", "commit.gpgsign", "false");
    execFileSync("mkdir", ["-p", join(m4, "plans")]);
    // What adding three items, dropping B-2 and archiving it leaves.
    writeFileSync(
      join(m4, "plans/backlog.md"),
      `# Backlog\n\n## Items\n${items(
        ["B-1", "bug", "Login link can be clicked twice", "triaged", "auth"],
        ["B-3", "feature", "Weekly summary for the family"],
      )}`,
    );
    writeFileSync(
      join(m4, "plans/backlog-archive.md"),
      `# Backlog archive\n\n## Items\n${items(["B-2", "bug", "Calendar export drops the time zone", "dropped"])}`,
    );
    writeFileSync(join(m4, "plans/inbox.md"), "# Inbox\n\n## Bugs\n\n## Features\n");
    git(m4, "add", ".");
    git(m4, "commit", "-q", "-m", "init");
  });
  afterAll(() => removeTemp(r4));

  it("similar lists open and archived matches, and exits 0 with none", async () => {
    const open = await raw("similar", "The", "login", "link", "gets", "clicked", "twice");
    expect(open).toMatchObject({ code: 0, out: lineWith("B-1", "triaged", "auth", "Login link can be") });
    expect(open.out).not.toMatch(/B-[23]|archived/);
    const archived = (await raw("similar", "Calendar export drops time zones")).out;
    expect(archived).toEqual(lineWith("B-2", "dropped", "archived", "Calendar export drops the time zone"));
    expect(archived).not.toMatch(/B-[13]/);
    const [json] = JSON.parse((await raw("similar", "login LINK can be clicked twice", "--json")).out);
    expect(json).toMatchObject({ id: "B-1", status: "triaged", score: 1, exact: "title", commit: "" });
    expect(JSON.parse((await raw("similar", "Twice clicked login link can be", "--json")).out)).toEqual([
      expect.objectContaining({ id: "B-1", score: 1, exact: null }),
    ]);
    const none = await raw("similar", "Something else entirely");
    expect(none.code).toBe(0);
    expect(none.out).not.toMatch(/B-\d/);
    expect(JSON.parse((await raw("similar", "Something else entirely", "--json")).out)).toEqual([]);
  });

  it("add on a look-alike exits 3, names it and files nothing; --anyway files", async () => {
    const head = git(m4, "rev-parse", "HEAD");
    const before = f4("plans/backlog.md");
    const stopped = await raw("add", "bug", "Login link gets clicked twice");
    expect(stopped.code).toBe(3);
    expect(stopped.err).toEqual(lineWith("B-1", "triaged", "auth", "Login link can be"));
    expect(stopped.err).toContain("--anyway");
    expect(git(m4, "rev-parse", "HEAD")).toBe(head);
    expect(f4("plans/backlog.md")).toBe(before);
    expect((await raw("add", "bug", "Calendar export drops time zones")).code).toBe(3); // an archived match stops it too
    expect(await raw("add", "bug", "Login link gets clicked twice", "--anyway")).toMatchObject({
      code: 0,
      out: expect.stringMatching(/^added\b.*\bB-4$/),
    });
  });

  it("ingest files a look-alike line, and its item's note names the match", async () => {
    writeFileSync(
      join(m4, "plans/inbox.md"),
      "# Inbox\n\n## Bugs\n\n- Weekly family summary\n- Nothing like the others\n\n## Features\n",
    );
    const { code, out } = await raw("ingest");
    expect(code).toBe(0);
    expect(out).toMatch(/^B-5 +bug +Weekly family summary\n.*B-3 /m);
    expect(out).toContain("filed 2");
    expect(await cli(m4, "show", "B-5")).toEqual(lineWith("B-3", "inbox", "Weekly summary for the family"));
    expect(await cli(m4, "show", "B-6")).not.toContain("Looks like");
  });

  it("archive B-n moves only that item, and refuses one that isn't finished", async () => {
    await cli(m4, "set", "B-4", "B-6", "status=dropped");
    expect(await raw("archive", "B-4")).toMatchObject({
      code: 0,
      out: lineWith(/\b1\b/, "plans/backlog-archive.md", "B-4"),
    });
    expect(f4("plans/backlog-archive.md")).toMatch(/### B-4 /);
    expect(f4("plans/backlog.md")).toMatch(/### B-6 /); // finished, but not named
    const head = git(m4, "rev-parse", "HEAD");
    const refused = await raw("archive", "B-6", "B-3");
    expect(refused.code).toBe(1);
    expect(refused.err).toEqual(lineWith("B-3", "inbox"));
    expect(git(m4, "rev-parse", "HEAD")).toBe(head);
    expect(f4("plans/backlog.md")).toMatch(/### B-6 /);
  });

  it("list --all --json marks archived items", async () => {
    const rows = JSON.parse(await cli(m4, "list", "--all", "--json"));
    expect(rows.find((r) => r.id === "B-2").archived).toBe(true);
    expect(rows.find((r) => r.id === "B-1").archived).toBeUndefined();
    // --notes keeps each row's notes, which a slice brief reads its slice's item from (RISA-3256).
    expect(rows.find((r) => r.id === "B-5").notes).toBeUndefined();
    const noted = JSON.parse(await cli(m4, "list", "--json", "--notes"));
    expect(noted.find((r) => r.id === "B-5").notes).toContain("Looks like: B-3");
  });
});

// Another project's config (RISA_CONFIG): its own paths, trunk, PRD heading and
// id prefix. Every id, heading, tag and lookup follows it.
describe("backlog CLI: another project's config", () => {
  let r4, m4, p4, cfg;
  const at = (rel) => readFileSync(join(m4, rel), "utf8");
  const run4 = (cwd, ...a) => ok(cwd, a, { RISA_CONFIG: cfg });
  beforeAll(async () => {
    r4 = realpathSync(tempDir("backlog-sample-"));
    m4 = join(r4, "repo");
    p4 = join(r4, "topic-x");
    const sample = loadConfig().config;
    cfg = join(r4, "sample.json");
    writeFileSync(
      cfg,
      JSON.stringify({
        ...sample,
        name: "sample",
        paths: { ...sample.paths, backlog: "todo/list.md", inbox: "todo/in.md", archive: "todo/old.md" },
        branches: {
          ...sample.branches,
          trunk: "trunk",
          prefixes: { ...sample.branches.prefixes, prd: "topic/" },
        },
        backlog: { ...sample.backlog, prdsHeading: "## Topics", idPrefix: "RISA" },
      }),
    );
    execFileSync("git", ["init", "-q", "-b", "trunk", m4]);
    git(m4, "config", "user.email", "test@example.com");
    git(m4, "config", "user.name", "Test");
    git(m4, "config", "commit.gpgsign", "false");
    execFileSync("mkdir", ["-p", join(m4, "todo")]);
    writeFileSync(
      join(m4, "todo/list.md"),
      "# Tracker\n\n## Topics\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| `x` | — | — | — | notes |\n\n## Items\n",
    );
    writeFileSync(join(m4, "todo/in.md"), "# Inbox\n\n## Bugs\n\n- Scrolling jumps\n");
    git(m4, "add", ".");
    git(m4, "commit", "-q", "-m", "init");
    git(m4, "worktree", "add", "-q", "-b", "topic/x", p4);
  });
  afterAll(() => removeTemp(r4));

  it("gives new ids, headings, summary rows and inbox tags the project's prefix", async () => {
    expect(await run4(p4, "add", "bug", "Sign-in", "twice")).toMatch(/^added\b.*\bRISA-1$/);
    expect(at("todo/list.md")).toContain("### RISA-1 · bug · Sign-in twice");
    expect(at("todo/list.md")).toMatch(/^\| RISA-1 \| bug \|/m);
    expect(git(m4, "log", "-1", "--format=%s%n%b")).toBe(
      "chore(backlog): add RISA-1 (bug) Sign-in twice\nBy: topic/x\n\nBacklog-Tool: add\nBacklog-Ids: RISA-1",
    );
    expect(await run4(p4, "ingest")).toMatch(/RISA-2 +bug +Scrolling jumps/);
    expect(at("todo/in.md")).toContain("- Scrolling jumps (RISA-2)");
    expect(git(m4, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual([
      "todo/in.md",
      "todo/list.md",
    ]);
    expect(await run4(p4, "ingest")).toContain("nothing");
  });

  it("finds items by the prefix, a bare number or lower case, and notes several", async () => {
    expect(await run4(m4, "show", "risa-1")).toMatch(/^RISA-1 · bug · Sign-in twice/);
    expect(await run4(m4, "show", "2")).toMatch(/^RISA-2 · bug · Scrolling jumps/);
    expect(await run4(m4, "note", "RISA-1", "RISA-2", "seen", "twice")).toContain("RISA-1, RISA-2");
    const one = await run4(m4, "note", "RISA-1", "B-2", "a", "B-n", "is", "words");
    expect(one).toContain("RISA-1");
    expect(one).not.toMatch(/\b(B|RISA)-2\b/);
    expect(at("todo/list.md")).toMatch(/: B-2 a B-n is words/);
  });

  it("reads the registry under the project's heading, and finds its prd worktrees by their prefix", async () => {
    expect(JSON.parse(await run4(m4, "prd", "list", "--json"))).toMatchObject([
      { topic: "x", state: "running" },
    ]);
  });

  it("archives to the project's archive", async () => {
    await run4(m4, "set", "RISA-1", "status=dropped");
    expect(await run4(m4, "archive")).toEqual(lineWith(/\b1\b/, "todo/old.md", "RISA-1"));
    expect(at("todo/old.md")).toContain("### RISA-1 · bug · Sign-in twice");
    expect(at("todo/old.md")).toContain("`pnpm backlog show RISA-n`");
    expect(await run4(m4, "show", "RISA-1")).toContain("(archived in todo/old.md)");
    expect(await run4(m4, "add", "bug", "Another")).toMatch(/^added\b.*\bRISA-3$/);
  });

  it("orders look-alikes by their number under the project's prefix", async () => {
    expect(await run4(m4, "add", "bug", "Sign-in", "twice", "--anyway")).toMatch(/^added\b.*\bRISA-4$/);
    // RISA-4 is open and RISA-1 archived, so the pool lists RISA-4 first: only the number sorts them.
    expect((await run4(m4, "similar", "Sign-in", "twice")).split("\n").map((l) => l.split(" ")[0])).toEqual([
      "RISA-1",
      "RISA-4",
    ]);
  });
});

// A project whose items came from another project's backlog: with a
// former prefix, a lookup reads B-772 as RISA-772; what it makes keeps RISA.
describe("backlog CLI: a former id prefix", () => {
  let r5, m5, cfg;
  const run5 = (...a) => ok(m5, a, { RISA_CONFIG: cfg });
  beforeAll(async () => {
    r5 = realpathSync(tempDir("backlog-former-"));
    m5 = join(r5, "repo");
    const sample = loadConfig().config;
    cfg = join(r5, "risa.json");
    writeFileSync(
      cfg,
      JSON.stringify({
        ...sample,
        name: "risa",
        backlog: { ...sample.backlog, idPrefix: "RISA", formerIdPrefix: "B", zoneOverflowItem: "RISA-750" },
      }),
    );
    execFileSync("git", ["init", "-q", "-b", sample.branches.trunk, m5]);
    git(m5, "config", "user.email", "test@example.com");
    git(m5, "config", "user.name", "Test");
    git(m5, "config", "commit.gpgsign", "false");
    execFileSync("mkdir", ["-p", join(m5, "plans")]);
    // An item moved here from the other backlog keeps its number.
    writeFileSync(
      join(m5, "plans/backlog.md"),
      "# Backlog\n\n## Items\n\n### RISA-772 · chore · Moved over\n- status: triaged\n- prd: x\n- owner: \n- commit: \n",
    );
    git(m5, "add", ".");
    git(m5, "commit", "-q", "-m", "init");
  });
  afterAll(() => removeTemp(r5));

  it("finds RISA-772 by B-772 in every lookup, and gives new items the current prefix", async () => {
    expect(await run5("show", "B-772")).toMatch(/^RISA-772 · chore · Moved over/);
    expect(await run5("show", "b-772")).toMatch(/^RISA-772 · /);
    expect(await run5("note", "B-772", "seen")).toContain("RISA-772");
    expect(await run5("set", "B-772", "type=bug")).toMatch(/RISA-772/);
    expect(await run5("add", "bug", "Fresh", "one")).toMatch(/^added\b.*\bRISA-773$/);
    expect(await run5("note", "RISA-773", "B-772", "both")).toEqual(lineWith("RISA-773", "RISA-772"));
    const text = readFileSync(join(m5, "plans/backlog.md"), "utf8");
    expect(text).toContain("### RISA-772 · bug · Moved over");
    expect(text).toContain("### RISA-773 · bug · Fresh one");
    expect(text).not.toMatch(/^### B-/m);
  });

  it("ingests an inbox whose line is tagged with a former id as filed", async () => {
    writeFileSync(join(m5, "plans/inbox.md"), "# Inbox\n\n## Chores\n\n- Moved over (B-772)\n- Brand new\n");
    git(m5, "add", ".");
    git(m5, "commit", "-q", "-m", "inbox");
    const out = await run5("ingest");
    expect(out).toMatch(/RISA-774 +feature|RISA-774 +chore/);
    expect(out).not.toMatch(/Moved over/);
    const inbox = readFileSync(join(m5, "plans/inbox.md"), "utf8");
    expect(inbox).toContain("- Moved over (B-772)");
    expect(inbox).toContain("- Brand new (RISA-774)");
    expect(await run5("doctor")).not.toMatch(/\b(?:RISA|B)-772\b/i);
  });
});

describe("backlog CLI: a broken project config", () => {
  let dir;
  beforeAll(async () => {
    dir = realpathSync(tempDir("backlog-broken-"));
  });
  afterAll(() => removeTemp(dir));
  const fails = (text) => {
    const cfg = join(dir, "risa.json");
    writeFileSync(cfg, text);
    const r = spawnSync("node", [CLI, "list"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: cfg },
    });
    return { status: r.status, stderr: r.stderr };
  };

  it("prints one backlog: line and exits non-zero, never a stack", async () => {
    for (const text of ["{ not json", JSON.stringify({ name: "x" })]) {
      const { status, stderr } = fails(text);
      expect(status).toBe(2);
      expect(stderr).toMatch(/^backlog: \S.*\n$/);
      expect(stderr).not.toMatch(/\n\s+at /);
    }
    expect(
      fails(JSON.stringify({ ...loadConfig().config, backlog: { prdsHeading: "## PRDs", idPrefix: "b" } }))
        .stderr,
    ).toMatch(/^backlog: .*backlog\.idPrefix/);
  });

  it("names the command that imported the backlog's modules, not backlog", async () => {
    const cfg = join(dir, "risa.json");
    writeFileSync(cfg, "{ not json");
    for (const [script, who] of [
      ["../loops/planning/builder-topic.ts", "builder-topic"],
      ["../loops/landing/check-and-land.ts", "check-and-land"],
      ["../loops/commands/code-review-front.ts", "code-review"],
      ["../loops/sessions/open-session.ts", "open-session"],
      ["../loops/build/topic-prompt.ts", "topic-prompt"],
    ]) {
      const r = spawnSync("node", [new URL(script, import.meta.url).pathname, "x", dir], {
        cwd: dir,
        encoding: "utf8",
        env: { ...env, RISA_CONFIG: cfg },
      });
      expect(r.status, script).toBe(2);
      expect(r.stderr).toMatch(new RegExp(`^${who}: \\S.*not JSON.*\\n$`));
      expect(r.stderr).not.toMatch(/\n\s+at /);
    }
  });
});

describe("backlog CLI: help and usage (RISA-1346)", () => {
  const runs = async (...a) => {
    const { status, out, err } = await inProc(main, a);
    return { status, stdout: out, stderr: err };
  };

  it("prints the header comment's usage for help, --help, -h and no command, exit 0", async () => {
    for (const args of [["help"], ["--help"], ["-h"], []]) {
      const r = await runs(...args);
      expect(r.status, args.join(" ")).toBe(0);
      expect(r.stdout).toMatch(/^ {2}backlog set B-n/m);
      expect(r.stdout).toMatch(/^ {2}backlog note B-n/m);
      expect(r.stdout).toMatch(/^ {2}backlog plans show <topic>/m);
      expect(r.stdout).not.toMatch(/^\/\//m);
    }
  });

  it("prints just one command's lines for <cmd> --help, and plans needs a command (exit 2)", async () => {
    const help = await runs("plans", "--help");
    expect(help.status).toBe(0);
    const entries = help.stdout.split("\n").filter((l) => /^ {2}backlog /.test(l));
    expect(entries.length).toBe(4);
    for (const l of entries) expect(l).toMatch(/^ {2}backlog plans /);
    expect((await runs("note", "-h")).stdout).not.toMatch(/backlog set /);
    const bare = await runs("plans");
    expect(bare.status).toBe(2);
    expect(bare.stderr).toMatch(/^ {2}backlog plans pull <topic>/m);
    expect(bare.stderr).toMatch(/^ {2}backlog plans show <topic>/m);
    expect((await runs("plans", "bogus")).status).toBe(2);
  });

  it("checks plans show's kind first: swapped arguments and an unknown kind exit 2", async () => {
    const swapped = await runs("plans", "show", "prd", "some-topic");
    expect(swapped.status).toBe(2);
    expect(swapped.stderr).toMatch(/looks swapped/);
    expect(swapped.stderr).toMatch(/plans show some-topic prd/);
    const bogus = await runs("plans", "show", "some-topic", "bogus");
    expect(bogus.status).toBe(2);
    expect(bogus.stderr).toMatch(/<prd\|plan\|history>/);
  });

  it("add takes --details as the note, and add, set and note refuse an unknown flag, filing nothing (RISA-1377)", async () => {
    const added = await cli(prd, "add", "change", "Quokka", "ledger", "--details", "the why", "--anyway");
    const id = added.replace(/^added /, "");
    expect(await cli(prd, "show", id)).toMatch(/\(prd\/x\): the why/);

    const at = git(main, "rev-parse", "HEAD");
    const text = file();
    for (const args of [
      ["add", "change", "Wombat", "--bogus", "y", "--anyway"],
      ["add", "change", "Wombat", "--anyway", "--bogus"],
      ["set", id, "prd=z", "--bogus", "y"],
      ["note", id, "a", "note", "--details", "y"],
    ]) {
      const r = await inProc(prd, args);
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.err).toEqual(lineWith(args[0], /--(bogus|details)/));
      expect(r.err).toMatch(new RegExp(`^ {2}backlog ${args[0]} `, "m"));
    }
    const both = await inProc(prd, ["add", "change", "Wombat", "--note", "a", "--details", "b"]);
    expect(both.status).toBe(2);
    expect(git(main, "rev-parse", "HEAD")).toBe(at);
    expect(file()).toBe(text);
  });

  it("names risa backlog help in an unknown command's error", async () => {
    expect(await cliFails(main, "frobnicate")).toEqual(lineWith('"frobnicate"', "backlog help"));
  });
});

// A filing into a topic with no PRD row (removed, or never made) or a done (retired) one is
// refused (RISA-1623): a retired standing topic's row came back to life with each item filed.
describe("filing into a topic", () => {
  let r5, m5;
  beforeAll(async () => {
    r5 = realpathSync(tempDir("backlog-filing-"));
    m5 = join(r5, "repo");
    runGroup("git", ["init", "-q", "-b", "dev", m5]);
    git(m5, "config", "user.email", "test@example.com");
    git(m5, "config", "user.name", "Test");
    git(m5, "config", "commit.gpgsign", "false");
    mkdirSync(join(m5, "plans"), { recursive: true });
    writeFileSync(
      join(m5, "plans/backlog.md"),
      [
        "# Backlog",
        "",
        "## PRDs",
        "",
        "| PRD | Flags | After | Hot files | Doc and notes |",
        "| --- | ----- | ----- | --------- | ------------- |",
        "| `fixes-bug` | standing | — | — | standing fixes |",
        "| `fixes-old` | standing, done | — | — | retired |",
        "",
        "## Items",
        "",
        "### B-1 · bug · Something",
        "",
        "- status: inbox",
        "",
      ].join("\n"),
    );
    git(m5, "add", ".");
    git(m5, "commit", "-q", "-m", "init");
  });
  afterAll(() => removeTemp(r5));

  const backlog5 = async (...a) => {
    const { status, out, err } = await inProc(m5, a);
    return { status, stdout: out, stderr: err };
  };
  const text5 = () => readFileSync(join(m5, "plans/backlog.md"), "utf8");

  it("add --prd for a topic with no row is refused, naming the topic and the fix topics doc", async () => {
    const head = git(m5, "rev-parse", "HEAD");
    const r = await backlog5("add", "bug", "A wombat bug", "--prd", "fixes-gone");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/\bfixes-gone\b.*no PRD row/);
    expect(r.stderr).toMatch(/doc backlog/);
    expect(r.stderr).toMatch(/prd add fixes-gone/);
    expect(git(m5, "rev-parse", "HEAD")).toBe(head);
    expect(text5()).not.toContain("A wombat bug");
  });

  it("add --prd for a done (retired) topic is refused the same", async () => {
    const r = await backlog5("add", "bug", "A koala bug", "--prd", "fixes-old");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toEqual(lineWith("fixes-old", "retired", "doc backlog"));
    expect(text5()).not.toContain("A koala bug");
  });

  it("add --prd for an existing topic is accepted", async () => {
    const r = await backlog5("add", "bug", "A platypus bug", "--prd", "fixes-bug");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toMatch(/^added B-\d+$/);
    expect(text5()).toContain("A platypus bug");
  });

  it("set prd= to a topic with no row or a done one is refused; to a row, set", async () => {
    for (const topic of ["fixes-gone", "fixes-old"]) {
      const r = await backlog5("set", "B-1", `prd=${topic}`, "status=triaged");
      expect(r.status, topic).not.toBe(0);
      expect(r.stderr).toContain(topic);
    }
    expect(text5()).toMatch(/### B-1 · bug · Something\n\n- status: inbox\n/);
    const ok = await backlog5("set", "B-1", "prd=fixes-bug", "status=triaged");
    expect(ok.status).toBe(0);
    expect(text5()).toMatch(/### B-1 · bug · Something\n\n- status: triaged\n- prd: fixes-bug/);
  });
});

// RISA-1744: a hotfix that fixed another topic's in-progress item (owner prd/fixes-tooling) left
// it in-progress with no commit: nothing that lands a hotfix set them. hotfix-landed (landing/land.sh
// runs it after a hotfix/ merge) gives each in-progress item the hotfix's commits name its commit.
describe("backlog CLI: hotfix-landed", () => {
  let r6, m6, cfg, trunk;
  const sh = (cmd, args, cwd = m6) => {
    const r = runGroup(cmd, args, { cwd, encoding: "utf8", env: { ...env, RISA_CONFIG: cfg } });
    expect(r.status, `${cmd} ${args.join(" ")}: ${r.stderr}`).toBe(0);
    return r.stdout.trim();
  };
  const g = (...a) => sh("git", ["-C", m6, ...a]);
  const run6 = (...a) => ok(m6, a, { RISA_CONFIG: cfg });
  const block = (id) =>
    new RegExp(`### ${id} · [^\\n]*\\n([\\s\\S]*?)(?=\\n### |$)`).exec(
      readFileSync(join(m6, "plans/backlog.md"), "utf8"),
    )[1];
  beforeAll(async () => {
    r6 = realpathSync(tempDir("backlog-hotfix-"));
    m6 = join(r6, "repo");
    const sample = loadConfig().config;
    trunk = sample.branches.trunk;
    cfg = join(r6, "risa.json");
    writeFileSync(
      cfg,
      JSON.stringify({ ...sample, backlog: { ...sample.backlog, idPrefix: "RISA", formerIdPrefix: "B" } }),
    );
    sh("git", ["init", "-q", "-b", trunk, m6], r6);
    g("config", "user.email", "test@example.com");
    g("config", "user.name", "Test");
    g("config", "commit.gpgsign", "false");
    mkdirSync(join(m6, "plans"));
    const item = (id, status, owner) =>
      `\n### ${id} · bug · Item ${id}\n- status: ${status}\n- prd: fixes-tooling\n- owner: ${owner}\n- commit: \n`;
    writeFileSync(
      join(m6, "plans/backlog.md"),
      "# Backlog\n\n## Items\n" +
        item("RISA-1396", "in-progress", "prd/fixes-tooling") +
        item("RISA-1397", "triaged", "") +
        item("RISA-1398", "in-progress", "prd/fixes-tooling"),
    );
    g("add", ".");
    g("commit", "-q", "-m", "init");
  });
  afterAll(() => removeTemp(r6));

  it("lands the in-progress items a merged hotfix's subjects name, by either prefix, and leaves the rest", async () => {
    g("checkout", "-q", "-b", "hotfix/dose-timeout");
    writeFileSync(join(m6, "fix.txt"), "fixed\n");
    g("add", "fix.txt");
    g("commit", "-q", "-m", "fix(dose): the record times out (B-1396, RISA-1397)");
    const fix = g("rev-parse", "--short", "HEAD");
    const tip = g("rev-parse", "HEAD");
    g("checkout", "-q", trunk);
    // Not merged yet: nothing it names lands.
    expect(await run6("hotfix-landed", "hotfix/dose-timeout", tip)).toBe("landed: none");
    g("merge", "-q", "--no-ff", "-m", "fix(dose): the record times out", "hotfix/dose-timeout");

    expect(await run6("hotfix-landed", "hotfix/dose-timeout", tip)).toBe("landed: RISA-1396");
    expect(block("RISA-1396")).toMatch(
      new RegExp(`- status: landed\\n- prd: fixes-tooling\\n- owner:\\s*\\n- commit: ${fix}\\n`),
    );
    expect(block("RISA-1396")).toEqual(lineWith("hotfix/dose-timeout", fix));
    expect(block("RISA-1397")).toMatch(/- status: triaged\n[\s\S]*- commit:\s*\n/);
    expect(block("RISA-1398")).toMatch(
      /- status: in-progress\n- prd: fixes-tooling\n- owner: prd\/fixes-tooling\n/,
    );
  });

  // RISA-1828: after a PR landing, dev_sync merges the remote trunk into the local one, so the
  // hotfix's merge sits on that reconciliation merge's second parent, off the first-parent line.
  it("finds a hotfix merge behind a reconciliation merge's second parent", async () => {
    g("checkout", "-q", "-b", "remote-trunk");
    g("checkout", "-q", "-b", "hotfix/refill-race");
    writeFileSync(join(m6, "race.txt"), "fixed\n");
    g("add", "race.txt");
    g("commit", "-q", "-m", "fix(refill): the reorder races (RISA-1398)");
    const fix = g("rev-parse", "--short", "HEAD");
    const tip = g("rev-parse", "HEAD");
    g("checkout", "-q", "-b", "hotfix/never-merged", trunk);
    writeFileSync(join(m6, "stray.txt"), "stray\n");
    g("add", "stray.txt");
    g("commit", "-q", "-m", "fix(refill): a stray fix (RISA-1398)");
    const stray = g("rev-parse", "HEAD");
    g("checkout", "-q", "remote-trunk");
    g("merge", "-q", "--no-ff", "-m", "fix(refill): the reorder races", "hotfix/refill-race");
    g("checkout", "-q", trunk);
    writeFileSync(join(m6, "local.txt"), "local\n");
    g("add", "local.txt");
    g("commit", "-q", "-m", "chore: a local commit");
    g("merge", "-q", "--no-ff", "-m", "chore: reconcile with the remote trunk", "remote-trunk");

    expect(await run6("hotfix-landed", "hotfix/never-merged", stray)).toBe("landed: none");
    expect(await run6("hotfix-landed", "hotfix/refill-race", tip)).toBe("landed: RISA-1398");
    expect(block("RISA-1398")).toMatch(
      new RegExp(`- status: landed\\n- prd: fixes-tooling\\n- owner:\\s*\\n- commit: ${fix}\\n`),
    );
  });

  // RISA-3701: the hotfix's own `done` after its landing put its worktree's HEAD over the commit.
  it("done keeps the commit of an item already on the trunk; --commit replaces it", async () => {
    const landed = /- commit: (\w+)/.exec(block("RISA-1396"))[1];
    const wt = join(r6, "wt");
    g("worktree", "add", "-q", "-b", "hotfix/later", wt, trunk);
    const commit = (subject) => {
      sh("git", ["commit", "-q", "--allow-empty", "-m", subject], wt);
      return sh("git", ["rev-parse", "--short", "HEAD"], wt);
    };
    const done = (...a) => ok(wt, ["done", ...a], { RISA_CONFIG: cfg });

    const first = commit("chore: on the branch only");
    expect((await done("RISA-1396", "RISA-1397")).split("\n")).toEqual([
      lineWith("RISA-1397", /\bready\b/, first),
      lineWith("RISA-1396", landed, "--commit <sha>"),
    ]);
    expect(block("RISA-1396")).toMatch(new RegExp(`- status: landed\\n[\\s\\S]*- commit: ${landed}\\n`));
    expect(block("RISA-1397")).toMatch(new RegExp(`- status: ready\\n[\\s\\S]*- commit: ${first}\\n`));

    // RISA-1397's commit is only on the branch: set again.
    const second = commit("chore: the branch moves on");
    expect(await done("RISA-1397")).toEqual(lineWith("RISA-1397", /\bready\b/, second));
    expect(block("RISA-1397")).toContain(`- commit: ${second}\n`);

    expect(await done("RISA-1396", "--commit", "HEAD")).toEqual(lineWith("RISA-1396", /\bready\b/, second));
    expect(block("RISA-1396")).toMatch(new RegExp(`- status: ready\\n[\\s\\S]*- commit: ${second}\\n`));
  });
});

describe("prd set lifting a hold at the user's word (RISA-1876)", () => {
  let r;
  beforeAll(async () => {
    r = regFixture.registryRepo(regFixture.BACKLOG.replace(regFixture.OLD_TABLE, regFixture.NEW_TABLE));
  });
  afterAll(() => removeTemp(r.root));
  // Writes within minutes fold into one commit, each write's text a line of its body.
  const lastWrite = () =>
    regFixture
      .git(r.main, "log", "-1", "--format=%s%n%b")
      .split("\n")
      .filter((l) => /^(chore\(backlog\): )?prd set fixes-x: /.test(l))
      .at(-1)
      ?.replace("chore(backlog): ", "");
  const row = async () =>
    JSON.parse(await cli(r.prd, "prd", "list", "--json")).find((x) => x.topic === "fixes-x");

  it("names the lift and its word in the commit; without why= the commit is the plain one", async () => {
    await cli(r.prd, "prd", "set", "fixes-x", "flags+=hold", "why=waits on the user");
    expect((await row()).held).toMatchObject({ why: "waits on the user" });
    await cli(r.prd, "prd", "set", "fixes-x", "flags-=hold", "why=user: go");
    expect(lastWrite()).toEqual(lineWith("prd set fixes-x:", "lifted", "user: go", "flags-=hold"));
    expect((await row()).flags).not.toContain("hold");
    expect((await row()).held).toBeUndefined();
    await cli(r.prd, "prd", "set", "fixes-x", "flags+=hold");
    await cli(r.prd, "prd", "set", "fixes-x", "flags-=hold");
    expect(lastWrite()).toEqual(lineWith("fixes-x", /flags-=hold$/));
    expect(lastWrite()).not.toContain("user: go");
  });
});

// A project's redirect (backlog.redirects, RISA-4346): filing into a topic it sends elsewhere
// (a closing topic's finds, CI's flakes) lands in its target, never restarting the standing topic.
describe("backlog CLI: a project's topic redirect", () => {
  let r5, m5, cfg;
  const sample = loadConfig().config;
  const LIST = sample.paths.quarantine;
  const over = () => ({ RISA_CONFIG: cfg });
  const run5 = (...a) => ok(m5, a, over());
  // A child: ci-file reads its findings from stdin.
  const ciFile = (findings) => {
    const r = runGroup("node", [CLI, "ci-file"], {
      cwd: m5,
      encoding: "utf8",
      env: { ...env, ...over() },
      input: JSON.stringify({ findings }),
    });
    if (r.status !== 0) throw new Error(String(r.stderr));
    return JSON.parse(r.stdout);
  };
  const prdOf = async (id) => JSON.parse(await run5("list", "--json")).find((i) => i.id === id)?.prd;
  beforeAll(async () => {
    r5 = realpathSync(tempDir("backlog-redirect-"));
    m5 = join(r5, "repo");
    cfg = join(r5, "sample.json");
    writeFileSync(
      cfg,
      JSON.stringify({
        ...sample,
        name: "sample",
        backlog: {
          ...sample.backlog,
          redirects: {
            "fixes-tooling": "fixes-tooling-later",
            "fixes-old": "fixes-finished",
            "fixes-lost": "fixes-nowhere",
          },
        },
      }),
    );
    git(r5, "init", "-q", "-b", sample.branches.trunk, m5);
    git(m5, "config", "user.email", "test@example.com");
    git(m5, "config", "user.name", "Test");
    git(m5, "config", "commit.gpgsign", "false");
    mkdirSync(join(m5, sample.paths.backlog, ".."), { recursive: true });
    mkdirSync(join(m5, LIST, ".."), { recursive: true });
    writeFileSync(
      join(m5, sample.paths.backlog),
      `# Backlog\n\n${sample.backlog.prdsHeading}\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| \`fixes-tooling\` | — | — | — | standing |\n| \`fixes-tooling-later\` | — | — | — | later |\n| \`fixes-finished\` | done | — | — | finished |\n\n## Items\n`,
    );
    writeFileSync(join(m5, LIST), "# the quarantine\n");
    git(m5, "add", ".");
    git(m5, "commit", "-q", "-m", "init");
  });
  afterAll(() => removeTemp(r5));

  it("files an add into the redirected topic's target, and one into the target as asked", async () => {
    await run5("add", "bug", "A closing topic's find", "--prd", "fixes-tooling");
    await run5("add", "bug", "Another tooling fault", "--prd", "fixes-tooling-later");
    expect(await prdOf(`${sample.backlog.idPrefix}-1`)).toBe("fixes-tooling-later");
    expect(await prdOf(`${sample.backlog.idPrefix}-2`)).toBe("fixes-tooling-later");
  });

  it("files a CI flake into the target", async () => {
    const findings = [
      { key: "k1", title: "CI flake: a", prd: "fixes-tooling", note: "flaked", quarantine: null },
    ];
    const out = ciFile(findings);
    expect(await prdOf(out.filed[0].id)).toBe("fixes-tooling-later");
  });

  it.each([
    ["finished", "fixes-old"],
    ["missing", "fixes-lost"],
  ])("files a CI find redirected to a %s topic in the inbox, saying why (RISA-4535)", async (_what, from) => {
    const findings = [{ key: from, title: `CI flake: ${from}`, prd: from, note: "flaked", quarantine: null }];
    const { filed } = ciFile(findings);
    const item = JSON.parse(await run5("list", "--json")).find((i) => i.id === filed[0].id);
    expect(item).toMatchObject({ status: "inbox", prd: "" });
    // Its own note, and the one saying why.
    expect((await run5("show", item.id)).match(/^- \d{4}-/gm)).toHaveLength(2);
  });

  it("prd list names the redirect on the redirected topic's row alone (RISA-4233)", async () => {
    const rows = JSON.parse(await run5("prd", "list", "--json"));
    expect(rows.find((r) => r.topic === "fixes-tooling").redirect).toBe("fixes-tooling-later");
    expect(rows.find((r) => r.topic === "fixes-tooling-later").redirect).toBeUndefined();
  });

  it("refuses moving a waiting item into the redirected topic", async () => {
    const id = `${sample.backlog.idPrefix}-2`;
    await expect(run5("set", id, "prd=fixes-tooling")).rejects.toThrow();
    expect(await prdOf(id)).toBe("fixes-tooling-later");
  });
});
