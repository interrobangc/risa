// pnpm prd anchors (anchors.ts): the command line, and the git base it reads.
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitBase } from "./anchors.ts";
import { plan } from "./anchors-fixture.ts";
import { runGroup, runShort, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./anchors.ts", import.meta.url).pathname;

/** Run git in DIR, throwing when it fails. */
function gitIn(/** @type {string} */ dir, /** @type {string[]} */ ...a) {
  const r = runShort("git", ["-C", dir, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return String(r.stdout);
}

describe("the command line", () => {
  /** @type {string} */
  let repo;
  const git = (/** @type {string[]} */ ...a) => gitIn(repo, ...a);
  beforeAll(() => {
    repo = tempDir("anchors-");
    git("init", "-q", "-b", "dev");
    mkdirSync(join(repo, "scripts"));
    writeFileSync(join(repo, "scripts/a.mjs"), "export function here() {}\n");
    // The slices' Check file: an untracked one is a budget warning (RISA-3641).
    for (const f of ["a", "a1", "a2"]) writeFileSync(join(repo, `scripts/${f}.test.mjs`), "");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
    mkdirSync(join(repo, "plans"));
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  const withCheck = (/** @type {string} */ body, n = 1) =>
    `### Slice ${n}: thing\n\nStack: no · Reads: x.md · Tests: unit · Blocked by: none · Check: scripts/a.test.mjs\n\n${body}\n`;

  it("prints the single summary line when every anchor resolves, nothing per anchor found", () => {
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      `# Plan\n\n## Wave 1\n\n${withCheck("Edit `scripts/a.mjs` `here`, `scripts/a.mjs` and `scripts/`.")}`,
    );
    const r = runGroup("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("anchors ok on dev (1 unmerged slice)\n");
  });

  it("prints a miss and the summary, exiting 0 whether or not an anchor is missing", () => {
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      `# Plan\n\n## Wave 1\n\n${withCheck("`scripts/a.mjs` `gone` and `scripts/b.mjs`, `scripts/c.mjs`")}`,
    );
    const r = runGroup("node", [CLI, "t", "--repo", repo, "--base", "dev"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe(
      "slice 1: not on dev: `scripts/b.mjs`, `scripts/c.mjs`\n" +
        "slice 1: not in `scripts/a.mjs` on dev: `gone`\n" +
        "3 anchor(s) missing on dev (1 unmerged slice): fix the plan before the first slice\n",
    );
  });

  it("prints a budget warning once, naming each slice it holds for, and where the waves came from in the summary", () => {
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      `${plan("`scripts/a.mjs`")}\n### Slice 2: more\n\n\`scripts/a.mjs\`\n`,
    );
    const r = runGroup("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("warning: slices 1, 2: no Check field (its one test file)\n");
    expect(r.stdout).toMatch(/^anchors ok on dev \(2 unmerged slices; budget .+\)\n$/);
  });

  it("doesn't flag a slice's budget for a glob as its fifth name (RISA-1770)", () => {
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      `# Plan\n\n## Wave 1\n\n${withCheck("**Build:** edit `scripts/a.mjs` and new `scripts/b.mjs`, `scripts/c.mjs`, `scripts/d.mjs` for `*.scratch.test.mjs`.")}`,
    );
    const r = runGroup("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).not.toMatch(/Build changes/);
  });

  it("prints an unmerged slice's unknown Model after the anchor lines and exits 1", () => {
    const withModel = (/** @type {string} */ m) =>
      plan(
        `Stack: no · Reads: x.md · Tests: unit · Check: scripts/a.test.mjs · Model: ${m}\n\n\`scripts/a.mjs\` \`here\``,
      );
    writeFileSync(join(repo, "plans/t-plan.md"), withModel("haiku"));
    let r = runGroup("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("anchors ok on dev (1 unmerged slice)\n");
    expect(r.stderr).toMatch(/^error: slice 1: .*opus.*sonnet.*"haiku"$/m);
    writeFileSync(join(repo, "plans/t-plan.md"), withModel("sonnet"));
    r = runGroup("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("anchors ok on dev (1 unmerged slice)\n");
    expect(r.stderr).not.toMatch(/error/);
  });

  it("warns about a backticked identifier found nowhere in the tree, exiting 0 (RISA-1447)", () => {
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      `# Plan\n\n## Wave 1\n\n${withCheck("Call `goneHelper()` and then `here()` from the loop.")}`,
    );
    const r = runGroup("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe(
      "warning: slice 1: `goneHelper()` is found nowhere in the tree: removed or renamed?\n",
    );
    expect(r.stdout).toBe("anchors ok on dev (1 unmerged slice)\n");
  });

  it("warns about no added, plain or earlier-named identifier, nor one in its own Check field (RISA-1447)", () => {
    const body = (/** @type {string} */ text, n = 1, check = `scripts/a${n}.test.mjs (new)`) =>
      `### Slice ${n}: thing\n\nStack: no · Reads: x.md · Tests: unit · Blocked by: none · Check: ${check}\n\n${text}\n`;
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      [
        "# Plan\n\n## Wave 1\n",
        body("Add `newThing` and a new `other_thing`; keep `gone` and `plain`; call `laterGone`."),
        body("Then `laterGone()` and `newThing.run`.", 2),
        body("Run `gone_case` once.", 3, "scripts/a3.test.mjs -t gone_case"),
      ].join("\n"),
    );
    const r = runGroup("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe(
      "warning: slice 1: `laterGone` is found nowhere in the tree: removed or renamed?\n",
    );
  });

  it("greps a word through the base's tree, outside the excluded directories (RISA-1447)", () => {
    const b = gitBase(repo, "dev", { exclude: ["scripts"] });
    expect(b.grep("here")).toBe(false);
    expect(b.grep("goneHelper")).toBe(false);
    const all = gitBase(repo, "dev");
    expect(all.grep("here")).toBe(true);
    expect(all.grep("her")).toBe(false);
    expect(all.grep("goneHelper")).toBe(false);
  });

  it("answers the same for words it sought together first (RISA-4817)", () => {
    const b = gitBase(repo, "dev");
    b.seek?.(["here", "her", "goneHelper"]);
    expect(["here", "her", "goneHelper"].map((word) => b.grep?.(word))).toEqual([true, false, false]);
    const outside = gitBase(repo, "dev", { exclude: ["scripts"] });
    outside.seek?.(["here"]);
    expect(outside.grep?.("here")).toBe(false);
  });

  it("skips a slice the base's history names merged for this topic", () => {
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      `${plan("`scripts/gone.mjs`")}\n### Slice 2: next\n\n\`scripts/a.mjs\`\n`,
    );
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "feat(t): a thing (slice 1, RISA-9)",
    );
    const r = runGroup("node", [CLI, "t", "--repo", repo], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^anchors ok on dev \(1 unmerged slice[;)]/);
  });

  it("prints a gitignored path, linked in by a symlink, as not checked, and a tracked missing path still as a miss (RISA-2730)", () => {
    const own = testTempDir("anchors-ignored-");
    const g = (/** @type {string[]} */ ...a) => gitIn(own, ...a);
    g("init", "-q", "-b", "main");
    mkdirSync(join(own, "scripts"));
    writeFileSync(join(own, "scripts/a.mjs"), "export function here() {}\n");
    writeFileSync(join(own, "scripts/a.test.mjs"), "");
    writeFileSync(join(own, ".gitignore"), "/.risa-types\n");
    g("add", ".");
    g("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
    // The types pin links the generated folder in; check-ignore fails on a path past a symlink.
    const types = testTempDir("anchors-types-");
    writeFileSync(join(types, "hub-read.mjs"), "");
    symlinkSync(types, join(own, ".risa-types"));
    mkdirSync(join(own, "plans"));
    writeFileSync(
      join(own, "plans/t-plan.md"),
      `# Plan\n\n## Wave 1\n\n${withCheck("Read `.risa-types/hub-read.mjs`; edit `scripts/a.mjs` and `scripts/gone.mjs`.")}`,
    );
    const r = runGroup("node", [CLI, "t", "--repo", own, "--base", "main"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(
      "slice 1: ignored, not checked: `.risa-types/hub-read.mjs`\n" +
        "slice 1: not on main: `scripts/gone.mjs`\n" +
        "1 anchor(s) missing on main (1 unmerged slice): fix the plan before the first slice\n",
    );
  });

  it("takes a bare name the code quotes as a run-time file, and one only a test or prose names as a miss (RISA-4270)", () => {
    const own = testTempDir("anchors-quoted-");
    const g = (/** @type {string[]} */ ...a) => gitIn(own, ...a);
    g("init", "-q", "-b", "main");
    mkdirSync(join(own, "scripts"));
    writeFileSync(join(own, "scripts/a.ts"), 'export const FILE = "brief.json"; // not gone.json\n');
    writeFileSync(join(own, "scripts/a.test.ts"), 'const f = "tested.json";\n');
    g("add", ".");
    g("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
    mkdirSync(join(own, "plans"));
    writeFileSync(
      join(own, "plans/t-plan.md"),
      `# Plan\n\n## Wave 1\n\n${withCheck("Read `brief.json`, `gone.json` and `tested.json`.")}`,
    );
    const out = String(
      runGroup("node", [CLI, "t", "--repo", own, "--base", "main"], { encoding: "utf8" }).stdout,
    );
    const line = (/** @type {string} */ name) => out.split("\n").find((l) => l.includes(name));
    expect(line("brief.json")).toContain("not checked");
    expect(line("gone.json")).toContain("not on main");
    expect(line("tested.json")).toContain("not on main");
  });

  it("refuses a missing plan or ref with exit 2", () => {
    expect(runGroup("node", [CLI, "nope", "--repo", repo]).status).toBe(2);
    writeFileSync(join(repo, "plans/t-plan.md"), plan("x"));
    expect(runGroup("node", [CLI, "t", "--repo", repo, "--base", "no-such"]).status).toBe(2);
    expect(runGroup("node", [CLI]).status).toBe(2);
  });
});
