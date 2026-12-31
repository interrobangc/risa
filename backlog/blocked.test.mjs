// The blocked status and `set note=` (backlog-blocked slice 1), through the CLI on a
// throwaway repo: `waits=<id>` blocks an item, list/show/claim/prd list/doctor read it,
// and the file's `waits:` line round-trips (an older release's rewrites too).
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup, tempDir } from "../loops/test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fmt from "./items.ts";
import { tickRead } from "./tick-read.ts";
import { configPath, loadConfig } from "../loops/config/config.ts";
import { FORM } from "./test-form.mjs";
import { lineWith } from "../loops/test-support/line-with.ts";

const CLI = new URL("../loops/commands/backlog-front.ts", import.meta.url).pathname;
const env = { ...process.env, BACKLOG_BY: "", GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test" };
/** A child in its own process group (loops/test-support/test-temp.mjs), so nothing outlives a killed test. */
const run = (cmd, args, cwd) => runGroup(cmd, args, { cwd, encoding: "utf8", env });
const git = (cwd, ...a) => {
  const r = run("git", ["-C", cwd, ...a]);
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const cli = (cwd, ...a) => {
  const r = run("node", [CLI, ...a], cwd);
  if (r.status !== 0) throw new Error(`backlog ${a.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const cliFails = (cwd, ...a) => {
  const r = run("node", [CLI, ...a], cwd);
  if (r.status === 0) throw new Error("expected the command to fail");
  return `${r.stdout}${r.stderr}`;
};

const BACKLOG = `# Backlog

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`alpha\` | — | — | — | the alpha topic |

## Items

### B-1 · bug · Waits on another project

- status: triaged
- prd: alpha
- owner:
- commit:

### B-2 · feature · Another alpha item

- status: triaged
- prd: alpha
- owner:
- commit:

### B-3 · chore · Notes go here

- status: triaged
- prd:
- owner:
- commit:
`;

/** The tick's read of REPO by its own config, as a caller with ENV finds it. */
const tick = (repo, opts = {}, own = process.env) =>
  tickRead(loadConfig({ path: configPath(own, repo), env: own }), repo, {
    env: own,
    planned: () => [],
    areas: () => null,
    ...opts,
  });

let root, main;
beforeAll(() => {
  root = realpathSync(tempDir("blocked-test-"));
  main = join(root, "repo");
  git(root, "init", "-q", "-b", "dev", main);
  git(main, "config", "user.email", "test@example.com");
  git(main, "config", "user.name", "Test");
  git(main, "config", "commit.gpgsign", "false");
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans/backlog.md"), BACKLOG);
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "init");
});
afterAll(() => removeTemp(root));

const file = () => readFileSync(join(main, "plans/backlog.md"), "utf8");
const item = (id) => fmt.parse(FORM, file()).items.find((i) => i.id === id);
const commits = () => Number(git(main, "rev-list", "--count", "HEAD"));
/** A commit that isn't the backlog's, so the next write adds one instead of amending HEAD (amend.ts). */
const handCommit = () => git(main, "commit", "-q", "--allow-empty", "-m", "hand commit");
const prdRow = (topic) => JSON.parse(cli(main, "prd", "list", "--json")).find((r) => r.topic === topic);

describe("the blocked status", () => {
  it("set waits=<id> blocks the item, keeps its topic, and writes waits last", () => {
    cli(main, "set", "B-1", "waits=rc-11");
    expect(item("B-1")).toMatchObject({ status: "blocked", waits: "RC-11", prd: "alpha" });
    expect(file()).toContain("- status: blocked\n- prd: alpha\n- owner:\n- commit:\n- waits: RC-11\n");
  });

  it("refuses status=blocked with no waits, junk waits, and waits beside another status", () => {
    expect(cliFails(main, "set", "B-2", "status=blocked")).toMatch(/needs what it waits on/);
    expect(cliFails(main, "set", "B-2", "waits=rc 11")).toMatch(/waits must be an item's id/);
    expect(cliFails(main, "set", "B-2", "waits=RC-11", "status=triaged")).toMatch(
      /can't go with status=triaged/,
    );
    expect(item("B-2")).toMatchObject({ status: "triaged" });
    expect(item("B-2").waits).toBeUndefined();
  });

  it("an own-project wait must exist and isn't the item itself", () => {
    expect(cliFails(main, "set", "B-2", "waits=B-99")).toMatch(/no item B-99 to wait on/);
    expect(cliFails(main, "set", "B-2", "waits=2")).toMatch(/waits must be an item's id/);
    expect(cliFails(main, "set", "B-2", "waits=b-2")).toMatch(/can't wait on itself/);
    expect(item("B-2").status).toBe("triaged");
  });

  it("list shows it with its wait, --json carries waits, --status filters, show prints it", () => {
    const line = cli(main, "list")
      .split("\n")
      .find((l) => l.startsWith("B-1"));
    expect(line).toMatch(/ blocked /);
    expect(line).toMatch(/waits on RC-11 · Waits on another project$/);
    const json = JSON.parse(cli(main, "list", "--json"));
    expect(json.find((r) => r.id === "B-1")).toMatchObject({ status: "blocked", waits: "RC-11" });
    expect(json.find((r) => r.id === "B-2").waits).toBeUndefined();
    expect(JSON.parse(cli(main, "list", "--status", "blocked", "--json")).map((r) => r.id)).toEqual(["B-1"]);
    expect(cli(main, "show", "B-1")).toContain("  waits: RC-11");
    expect(cli(main, "show", "B-2")).not.toContain("waits:");
  });

  it("prd list --json --items counts it blocked beside the rows and the open items (RISA-3725)", () => {
    // The dispatcher's tick starts no unblock pass on a count of 0: a miscount strands B-1.
    const read = JSON.parse(cli(main, "prd", "list", "--json", "--items"));
    expect(read.blocked).toBe(1);
    expect(read.rows.map((r) => r.topic)).toEqual(["alpha"]);
    expect(read.items.find((i) => i.id === "B-1")).toEqual({ id: "B-1", status: "blocked", prd: "alpha" });
  });

  it("prd list --json --items gives a done item's notes only when they hold a hotfix's claim (RISA-1746)", () => {
    // A hotfix's worktree keeps its lane while its done item's claim is read; other notes stay out.
    const saved = file();
    const done = (id, note) =>
      `\n### ${id} · bug · Fixed\n\n- status: done\n- prd: alpha\n- owner:\n- commit:\n\n${note}\n`;
    const claim = "- 2026-12-02 (agent): Hotfix hotfix-urgent-4 opened by agent";
    writeFileSync(
      join(main, "plans/backlog.md"),
      saved + done("B-4", claim) + done("B-5", "- 2026-12-02 (agent): fixed"),
    );
    try {
      const read = JSON.parse(cli(main, "prd", "list", "--json", "--items"));
      expect(read.items.find((i) => i.id === "B-4")).toEqual({
        id: "B-4",
        status: "done",
        prd: "alpha",
        notes: claim,
      });
      expect(read.items.find((i) => i.id === "B-5")).toEqual({ id: "B-5", status: "done", prd: "alpha" });
    } finally {
      writeFileSync(join(main, "plans/backlog.md"), saved);
    }
  });

  it("prd list --json --items --digest has list --json's items and the archived ids apart (RISA-3734)", () => {
    const archive = join(main, "plans/backlog-archive.md");
    writeFileSync(
      archive,
      "# Archive\n\n## Items\n\n### B-9 · bug · Long gone\n\n- status: live\n- prd: alpha\n- owner:\n- commit:\n",
    );
    try {
      const read = JSON.parse(cli(main, "prd", "list", "--json", "--items", "--digest"));
      expect(read.items).toEqual(JSON.parse(cli(main, "list", "--json")));
      expect(read.closed).toEqual(["B-9"]);
      const plain = JSON.parse(cli(main, "prd", "list", "--json", "--items"));
      expect(plain).not.toHaveProperty("closed");
      // The dispatcher tick's read, in this process, is the command's (RISA-4473).
      const json = ({ notices, ...v }) => (expect(notices).toEqual([]), JSON.parse(JSON.stringify(v)));
      expect(json(tick(main, { fetch: true, digest: true }))).toEqual(read);
      expect(json(tick(main))).toEqual(plain);
    } finally {
      rmSync(archive);
    }
  });

  it("the tick's read takes main's config, not that of the worktree it started in (RISA-4473)", () => {
    const own = JSON.parse(readFileSync(configPath(), "utf8"));
    const other = tempDir("backlog-tick-other-");
    const mine = join(main, "risa.json");
    try {
      git(other, "init", "-q");
      writeFileSync(mine, JSON.stringify(own));
      const found = join(other, "risa.json");
      writeFileSync(found, JSON.stringify({ ...own, paths: { ...own.paths, backlog: "elsewhere.md" } }));
      const started = { ...process.env, RISA_CONFIG: found, RISA_CONFIG_FOUND: found };
      expect(tick(main, {}, started).rows.map((r) => r.topic)).toContain("alpha");
    } finally {
      rmSync(mine);
      removeTemp(other);
    }
  });

  it("add refuses --status blocked: it has no wait to give", () => {
    expect(cliFails(main, "add", "bug", "No", "wait", "--status", "blocked")).toMatch(
      /status blocked needs what it waits on/,
    );
    expect(file()).not.toContain("No wait");
  });

  it("claim refuses a blocked item", () => {
    expect(cliFails(main, "claim", "B-1", "--as", "prd/alpha")).toMatch(/B-1 is blocked on RC-11/);
    expect(item("B-1").owner).toBe("");
  });

  it("prd list --json counts the topic's blocked items, and waiting leaves them out", () => {
    expect(prdRow("alpha")).toMatchObject({ blocked: 1, waiting: 1, waitingIds: ["B-2"], open: 1 });
  });

  it("prd show and prd list name a topic's blocked items, show saying it isn't started while only they are left (RISA-6279)", () => {
    const blockedLine = () =>
      cli(main, "prd", "show", "alpha")
        .split("\n")
        .find((l) => l.startsWith("  blocked: "));
    expect(blockedLine()).toContain("B-1 on RC-11");
    expect(blockedLine()).not.toContain("not started");
    expect(cli(main, "prd", "list")).toMatch(/^alpha .* 1 \(1 blocked\) /m);
    cli(main, "set", "B-2", "waits=RC-12");
    expect(blockedLine()).toEqual(lineWith("B-1 on RC-11", "B-2 on RC-12", "not started"));
    expect(JSON.parse(cli(main, "prd", "show", "alpha", "--json"))).toMatchObject({ waiting: 0, blocked: 2 });
    // Held, it is the hold that keeps it from starting.
    cli(main, "prd", "set", "alpha", "flags+=hold");
    expect(blockedLine()).not.toContain("not started");
    cli(main, "prd", "set", "alpha", "flags-=hold");
    cli(main, "set", "B-2", "waits=");
  });

  it("doctor flags a blocked item whose topic has no row", () => {
    cli(main, "set", "B-3", "waits=RC-12");
    // Its topic set by hand (set prd= would refuse the topic with no row).
    writeFileSync(
      join(main, "plans/backlog.md"),
      file().replace(
        "- prd:\n- owner:\n- commit:\n- waits: RC-12",
        "- prd: ghost\n- owner:\n- commit:\n- waits: RC-12",
      ),
    );
    git(main, "commit", "-qam", "ghost topic");
    expect(cliFails(main, "doctor")).toMatch(/ghost {2}has 1 waiting item \(B-3\) but no row/);
    git(main, "reset", "-q", "--hard", "HEAD~1");
  });

  it("another status clears waits, and waits= unblocks", () => {
    cli(main, "set", "B-1", "status=triaged");
    expect(item("B-1")).toMatchObject({ status: "triaged", prd: "alpha" });
    expect(item("B-1").waits).toBeUndefined();
    expect(file()).not.toContain("waits: RC-11");
    cli(main, "set", "B-3", "waits=");
    expect(item("B-3").status).toBe("triaged");
    expect(item("B-3").waits).toBeUndefined();
  });

  it("waits on an own item, by any of its id forms, and status=blocked goes beside waits", () => {
    cli(main, "set", "B-2", "waits=b-1");
    expect(item("B-2")).toMatchObject({ status: "blocked", waits: "B-1" });
    cli(main, "set", "B-2", "status=blocked", "waits=B-3");
    expect(item("B-2")).toMatchObject({ status: "blocked", waits: "B-3" });
    cli(main, "set", "B-2", "status=triaged");
  });

  it("waits on an ask or a message by its id, lower-cased, and refuses a near miss", () => {
    cli(main, "set", "B-2", "waits=m1188");
    expect(item("B-2")).toMatchObject({ status: "blocked", waits: "m1188" });
    cli(main, "set", "B-3", "waits=A216");
    expect(item("B-3")).toMatchObject({ status: "blocked", waits: "a216" });
    cli(main, "set", "B-2", "waits=");
    cli(main, "set", "B-3", "waits=");
    // A sent message's hub id, kept as its send printed it (RISA-2891).
    cli(main, "set", "B-2", "waits=Mac-b.local-1798000000000-pantry");
    expect(item("B-2")).toMatchObject({ status: "blocked", waits: "Mac-b.local-1798000000000-pantry" });
    cli(main, "set", "B-2", "waits=");
    expect(cliFails(main, "set", "B-2", "waits=x12")).toMatch(/waits must be/);
    expect(cliFails(main, "set", "B-2", "waits=m")).toMatch(/waits must be/);
    expect(item("B-2").status).toBe("triaged");
  });

  it("parks an item on the user's call or an unfiled request, and the refusal names that route (RISA-3199)", () => {
    cli(main, "set", "B-2", "waits=a12", "--note", "the user's call");
    expect(item("B-2")).toMatchObject({ status: "blocked", waits: "a12" });
    expect(item("B-2").notes).toMatch(/: the user's call$/);
    cli(main, "set", "B-3", "waits=m40");
    expect(item("B-3")).toMatchObject({ status: "blocked", waits: "m40" });
    expect(cli(main, "unblock")).toMatch(/^nothing to unblock \(\d+ still blocked\)$/);
    expect(item("B-2")).toMatchObject({ status: "blocked", waits: "a12" });
    expect(item("B-3")).toMatchObject({ status: "blocked", waits: "m40" });
    cli(main, "set", "B-2", "waits=");
    cli(main, "set", "B-3", "waits=");
    expect(item("B-2").status).toBe("triaged");
    const refusal = cliFails(main, "set", "B-2", "status=blocked");
    expect(refusal).toMatch(/needs what it waits on/);
    expect(refusal).toContain("a<n>");
    expect(refusal).toContain("m<n>");
    expect(item("B-2").status).toBe("triaged");
  });
});

describe("an item filed on the user's words (RISA-6021)", () => {
  const add = (...a) => ["add", "change", ...a, "--prd", "alpha", "--status", "triaged"];
  const their = ["--said", "prefs should probably end some day", "--filled", "30 days"];
  const added = (out) => item(/^added (\S+)/.exec(out)[1]);

  it("with an open question is blocked on it, its words kept, so no builder can take it", () => {
    const out = cli(main, ...add("Preferences end", "--note", "why"), ...their, "--open", "A31");
    const it = added(out);
    expect(it).toMatchObject({ status: "blocked", waits: "a31", prd: "alpha" });
    for (const said of ["why", "prefs should probably end some day", "30 days"])
      expect(it.notes).toContain(said);
    expect(cliFails(main, "claim", it.id, "--as", "prd/alpha")).toMatch(/is blocked on a31/);
  });

  it("with nothing open waits to be built like any other", () => {
    const it = added(cli(main, ...add("Export button moves"), ...their, "--open", "nothing"));
    expect(it).toMatchObject({ status: "triaged", prd: "alpha" });
    expect(it.waits).toBeUndefined();
  });

  it("is refused with a part left out, or an open that names no question", () => {
    const before = file();
    expect(cliFails(main, ...add("Colour change"), "--said", "make it red")).toMatch(/--filled and --open/);
    expect(cliFails(main, ...add("Colour change"), "--open", "a31")).toMatch(/--said and --filled/);
    expect(cliFails(main, ...add("Colour change"), ...their, "--open", "which red?")).toMatch(/risa ask/);
    expect(file()).toBe(before);
  });

  it("a topic that takes no work refuses it, blocked or not", () => {
    const before = file();
    const args = ["add", "change", "Ghost work", "--prd", "ghost", ...their, "--open", "a31"];
    expect(cliFails(main, ...args)).toMatch(/ghost/);
    expect(file()).toBe(before);
  });

  it("a note that quotes the user without the three is filed, with a warning", () => {
    const quoted = run(
      "node",
      [CLI, ...add("Bigger font"), "--note", "The user, today: 'make it big'"],
      main,
    );
    expect(quoted.status).toBe(0);
    expect(String(quoted.stderr)).toMatch(/quotes the user/);
    const plain = run("node", [CLI, ...add("Smaller logo"), "--note", "the user's screen shows 'x'"], main);
    expect(plain.status).toBe(0);
    expect(String(plain.stderr)).not.toMatch(/quotes the user/);
  });
});

describe("set note=", () => {
  it("adds the note with no other pair", () => {
    handCommit();
    const before = commits();
    cli(main, "set", "B-3", "note=hello");
    expect(item("B-3").notes).toMatch(/: hello$/);
    expect(commits()).toBe(before + 1);
  });

  it("sets a field and the note in one commit", () => {
    handCommit();
    const before = commits();
    cli(main, "set", "B-3", "prd=alpha", "note=hi");
    expect(item("B-3").prd).toBe("alpha");
    expect(item("B-3").notes).toMatch(/: hi$/);
    expect(commits()).toBe(before + 1);
    expect(git(main, "log", "-1", "--format=%s")).toBe("chore(backlog): B-3: set prd=alpha, with a note");
  });

  it("refuses an empty note, and two notes", () => {
    expect(cliFails(main, "set", "B-3", "note=")).toMatch(/needs text/);
    expect(cliFails(main, "set", "B-3", "note=a", "--note", "b")).toMatch(/one note/);
  });
});

describe("the waits line in the file", () => {
  const head = "# Backlog\n\n## Items\n\n### B-5 · bug · Waiting\n\n";

  it("round-trips through render", () => {
    const text = `${head}- status: blocked\n- prd: alpha\n- owner:\n- commit:\n- waits: RC-11\n\nA note.\n`;
    const b = fmt.parse(FORM, text);
    expect(b.items[0]).toMatchObject({ status: "blocked", waits: "RC-11", notes: "A note." });
    expect(fmt.parse(FORM, fmt.render(FORM, b)).items[0]).toEqual(b.items[0]);
    expect(fmt.render(FORM, b)).toContain("- commit:\n- waits: RC-11\n\nA note.");
  });

  it("reads a waits line after a blank line (an older release's rewrite) as the field", () => {
    const text = `${head}- status: blocked\n- prd: alpha\n- owner:\n- commit:\n\n- waits: RC-11\n- 2026-12-01 (x): a note\n`;
    expect(fmt.parse(FORM, text).items[0]).toMatchObject({
      status: "blocked",
      waits: "RC-11",
      notes: "- 2026-12-01 (x): a note",
    });
  });

  it("drops a waits line on an item that isn't blocked, and the next write leaves it out", () => {
    const text = `${head}- status: triaged\n- prd: alpha\n- owner:\n- commit:\n\n- waits: RC-11\n- 2026-12-01 (x): a note\n`;
    const b = fmt.parse(FORM, text);
    expect(b.items[0].status).toBe("triaged");
    expect(b.items[0].waits).toBeUndefined();
    expect(fmt.render(FORM, b)).not.toContain("waits");
  });
});
