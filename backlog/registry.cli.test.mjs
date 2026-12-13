// `pnpm backlog prd` and the registry's doctor findings end to end, against a
// throwaway repo: a "main checkout" on dev plus a prd/ worktree.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup, tempDir } from "../loops/test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../loops/test-support/config-fixture.mjs";
import { storeFor } from "./inbox-store.mjs";

const CLI = new URL("./backlog.mjs", import.meta.url).pathname;
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();
const env = { ...process.env, BACKLOG_BY: "", GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test" };
const cli = (cwd, ...a) =>
  execFileSync("node", [CLI, ...a], { cwd, encoding: "utf8", env, stdio: "pipe" }).trim();
/** stdout and stderr of a command that fails, with its exit code. */
const cliFails = (cwd, ...a) => {
  try {
    execFileSync("node", [CLI, ...a], { cwd, encoding: "utf8", env, stdio: "pipe" });
  } catch (e) {
    return { out: `${e.stdout}${e.stderr}`, code: e.status };
  }
  throw new Error("expected the command to fail");
};

// The table before the registry (refused), and the registry's (written by hand in a test).
const OLD_TABLE = `| PRD | Doc | Depends on | Hot files |
| --- | --- | ---------- | --------- |
| \`alpha\` | [PRD](alpha-prd.md): **done** (\`abc1234\`) | — | none now |
| \`beta\` | [plan](beta-plan.md): 3 slices | \`alpha\` | \`scripts/loops/\` |
| \`gamma\` | to write (B-2) | (none) | none now |
| \`fixes-x\` | standing fixes | — | — |
`;
const NEW_TABLE = `| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`alpha\` | done | — | — | [PRD](alpha-prd.md): **done** (\`abc1234\`) |
| \`beta\` | — | — | — | [plan](beta-plan.md): 3 slices |
| \`gamma\` | — | — | — | to write (B-2) |
| \`fixes-x\` | — | — | — | standing fixes |
`;
const BACKLOG = `# Backlog tracker

Intro.

## PRDs

Which PRDs exist.

${OLD_TABLE}
## Items

### B-1 · bug · Something in beta

- status: triaged
- prd: beta

### B-2 · feature · A gamma thing

- status: triaged
- prd: gamma

### B-3 · bug · A fix

- status: triaged
- prd: fixes-x
`;

let root, main, prd;
beforeAll(() => {
  root = realpathSync(tempDir("registry-test-"));
  main = join(root, "repo");
  prd = join(root, "prd-beta");
  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  git(main, "config", "user.email", "test@example.com");
  git(main, "config", "user.name", "Test");
  git(main, "config", "commit.gpgsign", "false");
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans/backlog.md"), BACKLOG);
  writeFileSync(join(main, "plans/beta-plan.md"), "# Plan: beta\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "init");
  git(main, "worktree", "add", "-q", "-b", "prd/beta", prd);
});
afterAll(() => removeTemp(root));

const file = () => readFileSync(join(main, "plans/backlog.md"), "utf8");
const lastMessage = () => git(main, "log", "-1", "--format=%s%n%b");
const order = () => JSON.parse(cli(prd, "prd", "list", "--json")).map((r) => r.topic);

describe("backlog prd", () => {
  it("refuses the old prose table, and the rest works as before; there is no migrate", () => {
    const r = cliFails(prd, "prd", "list");
    expect(r.code).toBe(1);
    expect(r.out).toContain("the PRD table is in the old prose form");
    expect(cliFails(prd, "prd", "set", "beta", "flags=hold").out).toContain("old prose form");
    expect(cliFails(prd, "prd", "migrate").out).toContain(
      'unknown prd command "migrate" (list, show, add, set, move, archive, sweep)',
    );
    expect(cli(prd, "list")).toContain("B-1");
  });

  it("reads the registry's table once it is written by hand", () => {
    writeFileSync(join(main, "plans/backlog.md"), file().replace(OLD_TABLE, NEW_TABLE));
    git(main, "commit", "-q", "-am", "chore(backlog): the registry's columns");
    expect(order()).toEqual(["alpha", "beta", "gamma", "fixes-x"]);
    expect(git(prd, "status", "--porcelain")).toBe("");
  });

  it("lists each topic with its worked-out state", () => {
    const rows = JSON.parse(cli(prd, "prd", "list", "--json"));
    expect(rows.map((r) => [r.topic, r.state])).toEqual([
      ["alpha", "done"],
      ["beta", "running"],
      ["gamma", "to-write"],
      ["fixes-x", "to-write"],
    ]);
    // open: triaged or in-progress items, for the pick's spent-row rule (RISA-1166).
    expect(rows.map((r) => [r.topic, r.waiting, r.open])).toEqual([
      ["alpha", 0, 0],
      ["beta", 1, 1],
      ["gamma", 1, 1],
      ["fixes-x", 1, 1],
    ]);
    const text = cli(prd, "prd", "list").split("\n");
    expect(text[0]).toMatch(/^PRD\s+STATE\s+FLAGS\s+AFTER\s+WAITING\s+HOT FILES$/);
    expect(text[1]).toMatch(/^beta\s+running\s+—\s+—\s+1\s+—$/);
  });

  it("sets a row in one commit, and standing gives planned with items", () => {
    expect(cli(prd, "prd", "set", "fixes-x", "flags=standing", "hot=scripts/loops/,src/x.ts")).toBe(
      "updated fixes-x",
    );
    expect(lastMessage()).toMatch(/^chore\(backlog\): prd set fixes-x: flags=standing, hot=scripts\/loops\//);
    expect(lastMessage()).toMatch(/By: prd\/beta\n\nBacklog-Tool: prd set$/);
    expect(git(main, "show", "--name-only", "--format=", "HEAD")).toBe("plans/backlog.md");
    const fixes = JSON.parse(cli(prd, "prd", "list", "--json")).find((r) => r.topic === "fixes-x");
    expect(fixes).toMatchObject({
      state: "planned",
      flags: ["standing"],
      hot: ["scripts/loops/", "src/x.ts"],
    });
    expect(cliFails(prd, "prd", "set", "fixes-x", "flags=paused").out).toContain("unknown flag paused");
  });

  it("holds and releases with flags+= and flags-=, keeping standing", () => {
    const flags = () =>
      JSON.parse(cli(prd, "prd", "list", "--json")).find((r) => r.topic === "fixes-x").flags;
    cli(prd, "prd", "set", "fixes-x", "flags+=hold");
    expect(flags()).toEqual(["standing", "hold"]);
    expect(lastMessage()).toContain("prd set fixes-x: flags+=hold");
    // Holding a held row changes nothing: no commit.
    const head = git(main, "rev-parse", "HEAD");
    cli(prd, "prd", "set", "fixes-x", "flags+=hold");
    expect(git(main, "rev-parse", "HEAD")).toBe(head);
    cli(prd, "prd", "set", "fixes-x", "flags-=hold");
    expect(flags()).toEqual(["standing"]);
  });

  it("holds with a reason and the date, lists it, and clearing the hold clears it", () => {
    const today = new Date();
    const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const fixes = () => JSON.parse(cli(prd, "prd", "list", "--json")).find((r) => r.topic === "fixes-x");
    cli(prd, "prd", "set", "fixes-x", "flags+=hold", "why=waits on the user's call, see B-3");
    expect(fixes()).toMatchObject({
      flags: ["standing", "hold"],
      state: "hold",
      held: { date, why: "waits on the user's call, see B-3" },
    });
    expect(file()).toContain(`| \`fixes-x\` | standing, hold (${date}: waits on the user's call, see B-3) |`);
    const text = cli(prd, "prd", "list").split("\n");
    const at = text.findIndex((l) => l.startsWith("fixes-x "));
    expect(text[at]).toMatch(/^fixes-x\s+hold\s+standing,hold\s/);
    expect(text[at + 1]).toBe(`  on hold since ${date}: waits on the user's call, see B-3`);
    expect(cliFails(prd, "prd", "set", "beta", "why=nothing").out).toContain("beta isn't held");
    cli(prd, "prd", "set", "fixes-x", "flags-=hold");
    expect(fixes().flags).toEqual(["standing"]);
    expect(fixes().held).toBeUndefined();
    expect(file()).toMatch(/^\| `fixes-x` \| standing \|/m);
    expect(cli(prd, "prd", "list")).not.toContain("on hold since");
  });

  it("refuses to lift a follow-on's hold while it has no unfinished item (RISA-2333)", () => {
    const gamma = () => JSON.parse(cli(prd, "prd", "list", "--json")).find((r) => r.topic === "gamma");
    cli(
      prd,
      "prd",
      "set",
      "gamma",
      "flags+=hold",
      "why=follows beta; waits for the user's pick at its checkpoint",
    );
    cli(prd, "set", "B-2", "status=dropped");
    const r = cliFails(prd, "prd", "set", "gamma", "flags-=hold");
    expect(r.code).toBe(1);
    expect(r.out).toContain("gamma is a follow-on with no items");
    expect(gamma().flags).toEqual(["hold"]);
    // The hold's reason may still be rewritten (a checkpoint's stop) with no items.
    cli(prd, "prd", "set", "gamma", "why=the user stopped it at its checkpoint");
    cli(
      prd,
      "prd",
      "set",
      "gamma",
      "flags+=hold",
      "why=follows beta; waits for the user's pick at its checkpoint",
    );
    cli(prd, "set", "B-2", "status=triaged");
    cli(prd, "prd", "set", "gamma", "flags-=hold");
    expect(gamma().flags).toEqual([]);
  });

  it("closes a held follow-on with no unfinished item with flags=done (RISA-3485)", () => {
    const head = git(main, "rev-parse", "HEAD");
    const why = "why=follows beta; waits for the user's pick at its checkpoint";
    cli(prd, "prd", "add", "beta-2", "flags=hold", why);
    try {
      const r = cliFails(prd, "prd", "set", "beta-2", "flags-=hold");
      expect(r.code).toBe(1);
      expect(r.out).toContain("prd set beta-2 flags=done");
      cli(prd, "prd", "set", "beta-2", "flags=done");
      const row = JSON.parse(cli(prd, "prd", "list", "--json")).find((x) => x.topic === "beta-2");
      expect(row).toMatchObject({ state: "done", flags: ["done"] });
      expect(row.held).toBeUndefined();
      expect(cli(prd, "prd", "archive")).toContain("beta-2");
      expect(order()).not.toContain("beta-2");
    } finally {
      git(main, "reset", "-q", "--hard", head);
    }
  });

  it("adds rows where it's told", () => {
    cli(prd, "prd", "add", "delta");
    cli(
      prd,
      "prd",
      "add",
      "epsilon",
      "--before",
      "gamma",
      "after=beta",
      "flags=hold",
      "notes=waits on the user",
    );
    expect(order()).toEqual(["alpha", "beta", "epsilon", "gamma", "fixes-x", "delta"]);
    expect(file()).toContain("| `epsilon` | hold | `beta` | — | waits on the user |");
    expect(cliFails(prd, "prd", "add", "delta").out).toContain("already a PRD row");
  });

  // The coordinator's short form (RISA-1969): alpha is done and epsilon held here.
  const list = (...a) => {
    const r = runGroup("node", [CLI, "prd", "list", ...a], { cwd: prd, encoding: "utf8", env });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trimEnd().split("\n");
  };
  const topics = (lines) => lines.filter((l) => /^\S/.test(l)).map((l) => l.split(/\s+/)[0]);
  it("lists only the rows neither done nor held with --pending", () => {
    const pending = list("--pending");
    expect(pending[0]).toMatch(/^PRD\s+STATE\s+FLAGS\s+AFTER\s+WAITING$/);
    expect(pending.slice(1, -1).map((l) => l.split(/\s+/)[0])).toEqual(["beta", "gamma", "fixes-x", "delta"]);
    expect(pending.join("\n")).not.toContain("scripts/loops/");
    expect(pending.at(-1)).toMatch(/^2 done or held: .*prd list --all lists them$/);
  });

  // A fresh session's read stays small however many topics are done (RISA-1999).
  it("leaves the done rows out but --all and --json, and cuts a long hot-file list to a count", () => {
    const deflt = list();
    expect(deflt[0]).toMatch(/^PRD\s+STATE\s+FLAGS\s+AFTER\s+WAITING\s+HOT FILES$/);
    expect(topics(deflt.slice(0, -1))).toEqual(["PRD", "beta", "epsilon", "gamma", "fixes-x", "delta"]);
    expect(deflt.at(-1)).toMatch(/^1 done: .*prd list --all lists them$/);
    expect(deflt.join("\n")).toContain("scripts/loops/, src/x.ts");
    expect(topics(list("--all"))).toEqual(["PRD", "alpha", "beta", "epsilon", "gamma", "fixes-x", "delta"]);
    expect(JSON.parse(list("--json").join("\n")).map((r) => r.topic)).toContain("alpha");
    const hot = Array.from({ length: 9 }, (_, n) => `src/h${n}.ts`);
    cli(prd, "prd", "set", "gamma", `hot=${hot.join(",")}`);
    const gamma = list().find((l) => l.startsWith("gamma "));
    expect(gamma).toContain("src/h0.ts");
    expect(gamma).not.toContain("src/h8.ts");
    expect(gamma).toMatch(/\+6 more/);
    expect(cli(prd, "prd", "show", "gamma")).toContain("src/h8.ts");
    cli(prd, "prd", "set", "gamma", "hot=—");
  });

  it("prints the start-up reads under a set size with many done topics", () => {
    const head = git(main, "rev-parse", "HEAD");
    const hot = Array.from({ length: 15 }, (_, n) => `loops/some-long-module-name-${n}.mjs`).join(", ");
    const done = Array.from(
      { length: 80 },
      (_, n) => `| \`old-${n}\` | done | \`alpha\` | ${hot} | [PRD](old-${n}-prd.md) |\n`,
    ).join("");
    writeFileSync(join(main, "plans/backlog.md"), file().replace(/(\| `alpha` \|[^\n]*\n)/, `$1${done}`));
    git(main, "commit", "-q", "-am", "chore(backlog): many done rows");
    try {
      expect(topics(list("--all"))).toHaveLength(87);
      for (const a of [[], ["--pending"]]) expect(list(...a).join("\n").length).toBeLessThan(2000);
    } finally {
      git(main, "reset", "-q", "--hard", head);
    }
  });

  it("moves in all four forms", () => {
    cli(prd, "prd", "move", "delta", "--first");
    expect(order()).toEqual(["delta", "alpha", "beta", "epsilon", "gamma", "fixes-x"]);
    cli(prd, "prd", "move", "delta", "--last");
    expect(order()).toEqual(["alpha", "beta", "epsilon", "gamma", "fixes-x", "delta"]);
    cli(prd, "prd", "move", "delta", "--before", "alpha");
    expect(order()).toEqual(["delta", "alpha", "beta", "epsilon", "gamma", "fixes-x"]);
    expect(cli(prd, "prd", "move", "delta", "--after", "gamma")).toBe("moved delta after gamma");
    expect(order()).toEqual(["alpha", "beta", "epsilon", "gamma", "delta", "fixes-x"]);
    expect(cliFails(prd, "prd", "move", "delta").out).toContain("where to?");
    expect(cliFails(prd, "prd", "move", "delta", "--first", "--last").out).toContain("give one of");
  });

  it("leaves the items, the summary and backlog list alone", () => {
    expect(file()).toContain("| B-3 | bug | triaged | fixes-x |  | A fix |");
    expect(cli(prd, "list").split("\n")).toHaveLength(4);
    expect(cli(main, "doctor")).toBe("backlog ok");
  });

  // The After cells are written by hand in one commit: `prd set` is tested above,
  // and each CLI write is a node start and about 25 git commands, which put
  // this test past its 20 s timeout under load.
  it("doctor reports the registry's findings and --fix touches none", () => {
    const after = { alpha: "`ghost`", gamma: "`delta`", delta: "`gamma`" };
    const rows = file().replace(/^\| `([a-z-]+)` \|([^|]*)\|[^|]*\|/gm, (row, topic, flags) =>
      topic in after ? `| \`${topic}\` |${flags}| ${after[topic]} |` : row,
    );
    writeFileSync(join(main, "plans/backlog.md"), rows);
    git(main, "commit", "-q", "-am", "chore(backlog): after cells by hand");
    // Items in a topic with no row and in a done one: `add` refuses both (RISA-1623), so they
    // are filed into gamma and moved by hand.
    cli(prd, "add", "bug", "Orphan", "--prd", "gamma");
    cli(prd, "add", "bug", "Late", "--prd", "gamma");
    const moved = Object.entries({ "B-4": "nowhere", "B-5": "alpha" }).reduce(
      (text, [id, topic]) =>
        text
          .replace(new RegExp(`(\\| ${id} \\| bug \\| triaged \\| )gamma`), `$1${topic}`)
          .replace(new RegExp(`(### ${id} [^\\n]*\\n\\n- status: triaged\\n- prd: )gamma`), `$1${topic}`),
      file(),
    );
    writeFileSync(join(main, "plans/backlog.md"), moved);
    git(main, "commit", "-q", "-am", "chore(backlog): items moved by hand");
    const expected = [
      'alpha  comes after "ghost", which has no row in the PRD table',
      "gamma  is in a cycle of After: gamma → delta → gamma",
      "nowhere  has 1 waiting item (B-4) but no row in the PRD table",
      "B-5  is triaged, but its topic alpha is done",
      "4 findings",
    ];
    const r = cliFails(main, "doctor");
    expect(r.code).toBe(1);
    expect(r.out.trim().split("\n")).toEqual(expected);
    expect(cliFails(main, "doctor", "--fix").out.trim().split("\n")).toEqual(expected);
  });
  // The rows are set by hand in one commit (as above): a done row, a done one
  // with a worktree (beta's), and After cells that name the done ones.
  it("archives the done rows: list leaves them out, show and add still find them, again is a no-op", () => {
    const flagsAfter = { beta: ["done", "—"], delta: ["done", "—"], epsilon: ["hold", "`beta`, `alpha`"] };
    const rows = file().replace(/^\| `([a-z-]+)` \|[^|]*\|[^|]*\|/gm, (r, topic) =>
      topic in flagsAfter ? `| \`${topic}\` | ${flagsAfter[topic][0]} | ${flagsAfter[topic][1]} |` : r,
    );
    writeFileSync(join(main, "plans/backlog.md"), rows);
    git(main, "commit", "-q", "-am", "chore(backlog): done rows by hand");
    expect(cli(prd, "prd", "archive").split("\n")).toEqual([
      "archived 2 done PRD rows to plans/backlog-archive.md: alpha, delta",
      "kept beta: a prd/ worktree is still there",
    ]);
    expect(git(main, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual([
      "plans/backlog-archive.md",
      "plans/backlog.md",
    ]);
    const listed = JSON.parse(cli(prd, "prd", "list", "--json"));
    expect(listed.map((r) => r.topic)).toEqual(["beta", "epsilon", "gamma", "fixes-x"]);
    expect(listed.find((r) => r.topic === "epsilon").after).toEqual(["beta"]);
    expect(listed.find((r) => r.topic === "gamma").after).toEqual([]);
    expect(cli(prd, "prd", "list")).not.toMatch(/^(alpha|delta) /m);
    const archive = readFileSync(join(main, "plans/backlog-archive.md"), "utf8");
    expect(archive).toMatch(/^## PRDs$/m);
    expect(archive).toContain("| `alpha` | done | `ghost` | — | [PRD](alpha-prd.md)");

    expect(cli(prd, "prd", "show", "alpha").split("\n")[0]).toBe(
      "alpha · done (archived in plans/backlog-archive.md)",
    );
    expect(JSON.parse(cli(prd, "prd", "show", "delta", "--json"))).toMatchObject({
      topic: "delta",
      state: "done",
      archived: true,
    });
    expect(JSON.parse(cli(prd, "prd", "show", "gamma", "--json")).archived).toBe(false);
    expect(cliFails(prd, "prd", "add", "alpha").out).toContain(
      'there\'s already a PRD row "alpha" (archived in plans/backlog-archive.md)',
    );
    expect(cliFails(prd, "prd", "show", "ghost").out).toContain('no PRD row "ghost"');

    const head = git(main, "rev-parse", "HEAD");
    expect(cli(prd, "prd", "archive").split("\n")[0]).toBe("no done PRD rows to archive");
    expect(git(main, "rev-parse", "HEAD")).toBe(head);
    // An archived topic is a known, done one: its items are still flagged, its row's findings went with it.
    expect(cliFails(main, "doctor").out.trim().split("\n")).toEqual([
      "nowhere  has 1 waiting item (B-4) but no row in the PRD table",
      "B-1  is triaged, but its topic beta is done",
      "B-5  is triaged, but its topic alpha is done",
      "3 findings",
    ]);

    // An After set on an archived topic (RISA-999): stored, met in the list the dispatcher reads, and doctor agrees.
    cli(prd, "prd", "set", "epsilon", "after=alpha,beta");
    expect(file()).toContain("| `epsilon` | hold | `alpha`, `beta` |");
    expect(JSON.parse(cli(prd, "prd", "list", "--json")).find((r) => r.topic === "epsilon").after).toEqual([
      "beta",
    ]);
    expect(cliFails(main, "doctor").out).not.toContain("epsilon");
  });

  it("brings an archived standing topic back with prd add, and no other way (RISA-3593)", () => {
    const head = git(main, "rev-parse", "HEAD");
    const archived = () => readFileSync(join(main, "plans/backlog-archive.md"), "utf8");
    const notes = "notes=the tooling's fixes";
    cli(prd, "prd", "add", "fixes-y", "flags=standing,lander,done", "hot=tools/", notes);
    cli(prd, "prd", "add", "finished", "flags=done");
    try {
      cli(prd, "prd", "archive");
      expect(order()).not.toContain("fixes-y");
      const before = git(main, "rev-parse", "HEAD");
      // A finished topic is refused; filing into or setting the standing one names the way back.
      expect(cliFails(prd, "prd", "add", "finished").out).toContain("use a new topic name");
      for (const args of [
        ["set", "B-2", "prd=fixes-y", "status=triaged"],
        ["add", "bug", "A loose hinge", "--prd", "fixes-y"],
        ["prd", "set", "fixes-y", "flags-=done"],
      ])
        expect(cliFails(prd, ...args).out, args.join(" ")).toContain("prd add fixes-y");
      expect(cliFails(prd, "set", "B-2", "prd=finished", "status=triaged").out).not.toContain("prd add");
      expect(git(main, "rev-parse", "HEAD")).toBe(before);

      expect(cli(prd, "prd", "add", "fixes-y", "--first", "after=gamma")).toBe("reopened fixes-y");
      expect(order()[0]).toBe("fixes-y");
      expect(JSON.parse(cli(prd, "prd", "show", "fixes-y", "--json"))).toMatchObject({
        archived: false,
        state: "idle",
        flags: ["standing", "lander"],
        after: ["gamma"],
        hot: ["tools/"],
        notes: "the tooling's fixes",
      });
      expect(archived()).not.toContain("`fixes-y`");
      expect(archived()).toContain("`finished`");
      cli(prd, "add", "bug", "A loose hinge", "--prd", "fixes-y", "--status", "triaged");
      expect(JSON.parse(cli(prd, "prd", "show", "fixes-y", "--json")).waiting).toBe(1);
    } finally {
      git(main, "reset", "-q", "--hard", head);
    }
  });

  it("names the configured command in its usage errors, never a bare prd", () => {
    const dir = join(root, "renamed");
    mkdirSync(dir, { recursive: true });
    const config = JSON.parse(readFileSync(new URL("../risa.json", import.meta.url), "utf8"));
    config.tool = { ...config.tool, prd: "samplectl", backlog: "samplectl backlog" };
    writeFileSync(join(dir, "risa.json"), JSON.stringify(config));
    const renamed = { ...env, RISA_CONFIG: join(dir, "risa.json") };
    const fails = (/** @type {string[]} */ ...a) => {
      try {
        execFileSync("node", [CLI, ...a], { cwd: prd, encoding: "utf8", env: renamed, stdio: "pipe" });
      } catch (e) {
        return `${e.stdout}${e.stderr}`;
      }
      throw new Error("expected the command to fail");
    };
    expect(fails("prd", "show")).toContain("usage: samplectl backlog prd show <topic>");
    expect(fails("prd", "set")).toContain("usage: samplectl backlog prd set <topic>");
    expect(fails("prd", "move")).toContain("usage: samplectl backlog prd move <topic>");
    expect(fails("prd", "archive", "alpha")).toContain("usage: samplectl backlog prd archive");
  });
});

// RISA-1250: with `inbox.planning` the list reads the store's last fetched copy; only a
// list with no clone yet, or `--fetch` (the dispatcher's tick), fetches it.
describe("backlog prd list with a plan store", () => {
  const STORE_BACKLOG = `# Backlog

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`alpha\` | done | — | — | shipped |
| \`beta\` | — | \`omega\` | \`src/b/\` | its plan is in the store |
| \`gamma\` | — | — | — | to write |
| \`delta\` | — | — | — | has a worktree |
| \`fixes-y\` | standing, hold (2026-11-01: waits on the user) | — | — | standing fixes |

## Items

### B-1 · bug · Something in beta

- status: triaged
- prd: beta

### B-2 · feature · A gamma thing

- status: in-progress
- prd: gamma
`;
  const STORE_ARCHIVE = `# Backlog archive

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`omega\` | done | — | — | long done |

## Items
`;
  let base, project, storeRemote, trace, runEnv;
  const elsewhere = () => storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(base, "clones-other") } });
  const list = (...a) => {
    rmSync(trace, { force: true });
    return JSON.parse(
      execFileSync("node", [CLI, "prd", "list", "--json", ...a], {
        cwd: project,
        encoding: "utf8",
        env: runEnv,
        stdio: "pipe",
      }),
    );
  };
  /** The store fetches (and remote probes) the last list made, from its git trace. */
  const fetches = () =>
    readFileSync(trace, "utf8")
      .split("\n")
      .filter((l) => /built-in: git (fetch|ls-remote)\b/.test(l)).length;
  const states = (rows) => rows.map((r) => [r.topic, r.state, r.waiting, r.open]);
  const BEFORE = [
    ["alpha", "done", 0, 0],
    ["beta", "planned", 1, 1],
    ["gamma", "to-write", 0, 1],
    ["delta", "running", 0, 0],
    ["fixes-y", "hold", 0, 0],
  ];

  beforeAll(() => {
    base = realpathSync(tempDir("registry-store-test-"));
    storeRemote = join(base, "store.git");
    project = join(base, "sample");
    trace = join(base, "git-trace.txt");
    execFileSync("git", ["init", "-q", "--bare", storeRemote]);
    execFileSync("git", ["init", "-q", "-b", "dev", project]);
    git(project, "config", "user.email", "test@example.com");
    git(project, "config", "user.name", "Test");
    git(project, "config", "commit.gpgsign", "false");
    git(project, "config", "core.hooksPath", "/dev/null");
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(project, "risa.json"),
      JSON.stringify({ ...fixture, name: "sample", inbox: { repo: storeRemote, planning: true } }),
    );
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "init");
    git(project, "worktree", "add", "-q", "-b", "prd/delta", join(base, "prd-delta"));
    elsewhere().writeFiles(
      ["sample/backlog.md", "sample/backlog-archive.md", "sample/beta-plan.md"],
      () => ({
        "sample/backlog.md": STORE_BACKLOG,
        "sample/backlog-archive.md": STORE_ARCHIVE,
        "sample/beta-plan.md": "# Plan: beta\n",
      }),
      "seed",
      { log: () => {} },
    );
    runEnv = {
      ...env,
      RISA_CONFIG: join(project, "risa.json"),
      RISA_INBOX_STORE: join(base, "clones"),
      RISA_MACHINE_CONFIG: join(base, "machine.json"),
      BACKLOG_PICKUP: "off",
      GIT_TRACE: trace,
    };
  });
  afterAll(() => removeTemp(base));

  it("fetches once with no clone yet, then reads the fetched copy with no fetch", () => {
    const first = list();
    expect(fetches()).toBe(1);
    expect(states(first)).toEqual(BEFORE);
    // The archived omega meets beta's After; the hold keeps its reason.
    expect(first.find((r) => r.topic === "beta")).toMatchObject({ after: [], hot: ["src/b/"] });
    expect(first.find((r) => r.topic === "fixes-y")).toMatchObject({
      flags: ["standing", "hold"],
      held: { date: "2026-11-01", why: "waits on the user" },
    });

    // Another machine plans gamma: a plain list still reads the last fetched copy, with no fetch.
    elsewhere().writeFiles(["sample/gamma-plan.md"], () => ({ "sample/gamma-plan.md": "# Plan\n" }), "plan", {
      log: () => {},
    });
    expect(list()).toEqual(first);
    expect(fetches()).toBe(0);

    // A store that can't be reached changes nothing for it.
    renameSync(storeRemote, `${storeRemote}.away`);
    expect(list()).toEqual(first);
    expect(fetches()).toBe(0);
    renameSync(`${storeRemote}.away`, storeRemote);

    // --fetch (the dispatcher's tick) fetches first and sees the new plan.
    const fetched = list("--fetch");
    expect(fetches()).toBe(1);
    expect(fetched.find((r) => r.topic === "gamma").state).toBe("planned");
    expect(list().find((r) => r.topic === "gamma").state).toBe("planned");
    expect(fetches()).toBe(0);
  });
});
