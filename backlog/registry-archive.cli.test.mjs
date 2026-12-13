// The registry's doctor findings, `backlog prd archive` and the configured name in
// usage errors, end to end, on the table registry.cli.test.mjs's cases leave behind.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup } from "../loops/test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BACKLOG, CLI, OLD_TABLE, cli, cliFails, env, git, registryRepo } from "./test-registry-fixture.mjs";

const TABLE = `| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`alpha\` | done | — | — | [PRD](alpha-prd.md): **done** (\`abc1234\`) |
| \`beta\` | — | — | — | [plan](beta-plan.md): 3 slices |
| \`epsilon\` | hold | \`beta\` | — | waits on the user |
| \`gamma\` | — | — | — | to write (B-2) |
| \`delta\` | — | — | — | — |
| \`fixes-x\` | standing | — | \`scripts/loops/\`, \`src/x.ts\` | standing fixes |
`;

let root, main, prd, file, order;
beforeAll(() => {
  ({ root, main, prd, file, order } = registryRepo(BACKLOG.replace(OLD_TABLE, TABLE)));
});
afterAll(() => removeTemp(root));

describe("backlog prd: doctor, archive and usage", () => {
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
      const r = runGroup("node", [CLI, ...a], { cwd: prd, encoding: "utf8", env: renamed });
      if (r.status === 0) throw new Error("expected the command to fail");
      return `${r.stdout}${r.stderr}`;
    };
    expect(fails("prd", "show")).toContain("usage: samplectl backlog prd show <topic>");
    expect(fails("prd", "set")).toContain("usage: samplectl backlog prd set <topic>");
    expect(fails("prd", "move")).toContain("usage: samplectl backlog prd move <topic>");
    expect(fails("prd", "archive", "alpha")).toContain("usage: samplectl backlog prd archive");
  });
});
