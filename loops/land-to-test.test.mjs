// landing/land.sh's to-test file and its done-marking at a topic's last landing. The
// throwaway repo is test-support/land-fixture.mjs's; land.test.mjs has landing/land.sh's PR path and the
// rest, split so Vitest's workers spread them.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { root, repo, config, git, commit, branch, useLandRepo } from "./test-support/land-fixture.mjs";

useLandRepo();

describe("landing/land.sh writes a to-test file", () => {
  // The project's landing hook (how to try a landing): a stub that gives the app's URL.
  beforeEach(() => {
    const stub = join(root, "landing-hook.sh");
    writeFileSync(
      stub,
      '[ "$1" = try ] && echo "Run the app in ${2:-the main checkout} and open http://localhost:5173."\nexit 0\n',
    );
    const raw = JSON.parse(readFileSync(config, "utf8"));
    raw.hooks.landing = `bash '${stub}'`;
    writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
  });
  const landFor = (mergeFails = false) =>
    spawnSync(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "-m",
        "feat(throwaway-x): t (B-1)",
        "--force",
        "--no-review",
        "--by-user",
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          PR_HEAD: git("rev-parse", "prd/throwaway-x"),
          GH_MERGE_FAIL: mergeFails ? "1" : "",
        },
      },
    );
  const files = () => (existsSync(join(repo, "to-test")) ? readdirSync(join(repo, "to-test")) : []);

  it("writes one file with its parts after a code landing", () => {
    branch({ "web/b.ts": "2", "plans/throwaway-x-prd.md": "# PRD: Throwaway (a test topic)\n" });
    const r = landFor();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(files()).toHaveLength(1);
    expect(files()[0]).toMatch(/^\d{4}-\d{2}-\d{2}-\d{4}-throwaway-x\.md$/);
    const text = readFileSync(join(repo, "to-test", files()[0]), "utf8");
    for (const part of [
      "# Landed: Throwaway (a test topic)",
      "feat(throwaway-x): t (B-1)",
      "- B-1 A throwaway feature",
      "- work (`",
      "https://example.test/pr/7",
      "## What landed",
      "## What to try, and where",
      "http://localhost:5173",
      "web/b.ts",
      "the check was skipped (--force)",
      "merged without a clean Codex verdict (--no-review)",
      "## Follow-ups and still open",
      "- B-2 A follow-up bug",
    ])
      expect(text).toContain(part);
    expect(text).not.toContain("An earlier wave");
    expect(text).toContain(git("rev-parse", "--short", "dev"));
  });

  it("writes none after a docs-only landing", () => {
    branch({ "docs/x.md": "d" });
    const r = landFor();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(files()).toEqual([]);
  });

  it("writes one after a local hotfix landing too, naming the local merge", () => {
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit({ "web/c.ts": "3" }, "fix it");
    git("checkout", "-q", "dev");
    const r = spawnSync(
      "bash",
      ["loops/landing/land.sh", "hotfix/throwaway-y", "--local", "--force", "--by-user", "-m", "fix(web): c"],
      { cwd: repo, encoding: "utf8" },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(files()).toHaveLength(1);
    expect(files()[0]).toMatch(/-throwaway-y\.md$/);
    const text = readFileSync(join(repo, "to-test", files()[0]), "utf8");
    expect(text).toContain("# Landed: throwaway-y");
    expect(text).toContain("landed locally: no PR and no Codex review");
    expect(text).toContain(`as \`${git("rev-parse", "--short", "dev")}\``);
    expect(text).toContain("- fix it (`");
  });

  it("lists the landed items after a local landing: read before the merge makes them landed", () => {
    branch({ "lib/b.ts": "2" });
    const r = spawnSync(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "--local",
        "--force",
        "--by-user",
        "-m",
        "feat(throwaway-x): t (B-1)",
      ],
      { cwd: repo, encoding: "utf8" },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    // The stub backlog now reads B-1 as landed: dev holds its commit.
    expect(git("merge-base", "--is-ancestor", "prd/throwaway-x", "dev")).toBe("");
    const text = readFileSync(join(repo, "to-test", files()[0]), "utf8");
    expect(text).toMatch(/## What landed\n\n- B-1 A throwaway feature\n/);
    expect(text).not.toContain("(none marked done)");
  });

  it("gives a tooling-only landing the commands to try, not the app's URL and sign-ins", () => {
    branch({ "loops/x.sh": "echo x", "backlog/y.mjs": "1", "docs/x.md": "d" });
    const r = landFor();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const text = readFileSync(join(repo, "to-test", files()[0]), "utf8");
    const tryPart = text.slice(text.indexOf("## What to try"), text.indexOf("## What wasn't checked"));
    expect(tryPart).toContain("Only docs and tooling changed");
    expect(tryPart).toContain("`pnpm prd help`");
    expect(tryPart).toContain("`pnpm backlog`");
    expect(tryPart).toContain("loops/x.sh");
    expect(tryPart).not.toContain("localhost");
    expect(tryPart).not.toContain("example.com");
  });

  it("a code file among the tooling still gets the app's URL", () => {
    branch({ "loops/x.sh": "echo x", "lib/b.ts": "2" });
    expect(landFor().status).toBe(0);
    const text = readFileSync(join(repo, "to-test", files()[0]), "utf8");
    expect(text).toContain("http://localhost:5173");
    expect(text).not.toContain("Only docs and tooling changed");
  });

  it("says each line of 'What wasn't checked' once", () => {
    branch({ "loops/x.sh": "echo x" });
    const r = spawnSync(
      "bash",
      ["loops/landing/land.sh", "throwaway-x", "--local", "--tier", "none", "-m", "fix(throwaway-x): t"],
      { cwd: repo, encoding: "utf8" },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const text = readFileSync(join(repo, "to-test", files()[0]), "utf8");
    const part = text.slice(text.indexOf("## What wasn't checked"), text.indexOf("## Follow-ups"));
    const lines = part.split("\n").filter((l) => l.startsWith("- "));
    expect(lines.length).toBeGreaterThan(1);
    expect(new Set(lines).size).toBe(lines.length);
    expect(part.match(/none needed/g)).toHaveLength(1);
  });

  it("writes none when the merge fails", () => {
    branch({ "web/b.ts": "2" });
    const r = landFor(true);
    expect(r.status).not.toBe(0);
    expect(files()).toEqual([]);
  });
});

// B-431: the topic's last landing marks it done, so a commit after it can't leave
// the row planned for the dispatcher to start again. A stub backlog: one row,
// $ITEMS as the topic's items, each `prd set` logged.
describe("landing/land.sh marks a topic done at its last landing", () => {
  const STUB = `import { appendFileSync } from "node:fs";
const a = process.argv.slice(2);
if (a[0] === "prd" && a[1] === "list") console.log(JSON.stringify([{ topic: "throwaway-x", flags: ["hold"], hot: [] }]));
else if (a[0] === "prd" && a[1] === "set") appendFileSync(process.env.PRD_SET_LOG, a.slice(2).join(" ") + "\\n");
else console.log(process.env.ITEMS ?? "[]");
`;
  const PLAN = (rows) =>
    `# Plan: X\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n${rows}\n`;
  const DONE = "| 1 | 1 | merged | abc |";
  const landLocal = (items) => {
    const log = join(root, "prd-set.log");
    const r = spawnSync(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "--local",
        "--force",
        "--by-user",
        "-m",
        "feat(throwaway-x): t",
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, PRD_SET_LOG: log, ITEMS: JSON.stringify(items) },
      },
    );
    return { r, set: existsSync(log) ? readFileSync(log, "utf8") : "" };
  };
  const landedItem = { id: "B-1", status: "landed" };

  it("marks it done when no slice is left and every item is landed, keeping its other flags", () => {
    commit({ "backlog/backlog.mjs": STUB }, "stub");
    branch({ "lib/b.ts": "2", "plans/throwaway-x-plan.md": PLAN(DONE) });
    const { r, set } = landLocal([landedItem, { id: "B-2", status: "dropped" }]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("Marked throwaway-x done in the PRD registry");
    expect(set).toBe("throwaway-x flags=done\n");
  });

  it("leaves it while a slice is left, or an item isn't landed", () => {
    commit({ "backlog/backlog.mjs": STUB }, "stub");
    branch({ "lib/b.ts": "2", "plans/throwaway-x-plan.md": PLAN(`${DONE}\n| 2 | 2 | not started | |`) });
    let { r, set } = landLocal([landedItem]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).not.toContain("done in the PRD registry");
    expect(set).toBe("");

    git("branch", "-D", "prd/throwaway-x");
    branch({ "lib/c.ts": "3", "plans/throwaway-x-plan.md": PLAN(DONE) });
    ({ r, set } = landLocal([landedItem, { id: "B-2", status: "triaged" }]));
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("Not marking throwaway-x done: no slice is left, but B-2 aren't landed");
    expect(set).toBe("");
  });
});
