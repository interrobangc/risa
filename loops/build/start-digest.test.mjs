// The orchestrator's start digest (start-digest.ts): the pure lines on fictional plan text,
// job records, anchors and preferences, and the reader once on a temp worktree.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { readRecords } from "../jobs/door.ts";
import { jobsIn, writeRecord } from "../test-support/job-record.ts";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { digestLines, startDigest } from "./start-digest.ts";

/** A fictional plan whose Slice cells are `cell(n)`; wave 1 landed. */
function plan(cell) {
  return [
    "# gizmo: plan",
    "",
    "## Status",
    "",
    "**From the user:**",
    "",
    "- keep it small",
    "",
    "**Landing mode:** run through.",
    "",
    "**Now:** wave 2 starting.",
    "",
    "**Next:** wave 2 merge.",
    "",
    "| Slice | Wave | State | Merge SHAs |",
    "| ----- | ---- | ----- | ---------- |",
    `| ${cell(1, "Alpha")} | 1 | landed | abc1234 |`,
    `| ${cell(2, "Beta")} | 2 | to do | |`,
    `| ${cell(3, "Gamma")} | 2 | building | |`,
    `| ${cell(4, "Delta")} | 3 | to do | |`,
    "",
    "## How to run this plan",
    "",
    "Wave 2: slices 2 and 3 at once.",
    "",
    ...[1, 2, 3, 4].flatMap((n) => [
      `## Slice ${n}: Name ${n}`,
      "",
      `Stack: no · Reads: none${n} · Tests: unit`,
      "",
      `Body text ${n} that stays out.`,
      "",
    ]),
  ].join("\n");
}

const numbered = (n, name) => `${n}. ${name}`;
const bare = (n) => String(n);
const none = { misses: [], warnings: [] };
const base = { topic: "gizmo", jobs: [], anchors: none, prefsText: null };
const text = (lines) => lines.join("\n");

describe("digestLines: plan parts", () => {
  for (const [name, cell] of [
    ["n. Name cells", numbered],
    ["bare-number cells", bare],
  ]) {
    it(`cuts landed rows and lists the open wave's headings and fields lines (${name})`, () => {
      const out = text(digestLines({ ...base, planText: plan(cell) }));
      for (const kept of ["keep it small", "**Landing mode:**", "**Now:**", "**Next:**"])
        expect(out).toContain(kept);
      expect(out).not.toContain("abc1234");
      expect(out).toContain("Wave 2: slices 2 and 3 at once.");
      const wave = out.slice(out.indexOf("### The open wave"), out.indexOf("### Jobs"));
      expect(wave).toContain("## Slice 2: Name 2");
      expect(wave).toContain("## Slice 3: Name 3");
      expect(wave).toContain("Reads: none3");
      expect(wave).not.toContain("## Slice 4:");
      expect(wave).not.toContain("Body text");
    });
  }

  it("prints every unmerged slice section whole and no merged one, nested under How to run, and counts those left out (RISA-4041)", () => {
    const nested = plan(bare).replace(/^## Slice/gm, "### Slice");
    const history =
      "| Slice | Wave | State | Merge SHAs |\n| - | - | - | - |\n| 3 | 2 | merged | def5678 |\n";
    const out = digestLines({ ...base, planText: nested, historyText: history });
    const how = out.slice(out.indexOf("### How to run this plan") + 1, out.indexOf("### Slices to run"));
    expect(how).toEqual(["", "Wave 2: slices 2 and 3 at once.", ""]);
    const all = text(out);
    for (const n of [2, 4]) {
      expect(all).toContain(`### Slice ${n}: Name ${n}`);
      expect(all).toContain(`Body text ${n} that stays`);
    }
    for (const n of [1, 3]) expect(all).not.toContain(`Body text ${n}`);
    expect(all).not.toContain("### Slice 1:");
    expect(all).toMatch(/\b2 merged slice/);
    expect(all).toContain("`plans/gizmo-plan.md`");
  });

  it("keeps a non-slice subsection between nested slices under How to run (RISA-4041)", () => {
    const nested = plan(bare)
      .replace(/^## Slice/gm, "### Slice")
      .replace("### Slice 2:", "### Gate after wave 1\n\nGate text stays.\n\n### Slice 2:");
    const out = digestLines({ ...base, planText: nested });
    const how = text(out.slice(out.indexOf("### How to run this plan"), out.indexOf("### Slices to run")));
    expect(how).toContain("### Gate after wave 1");
    expect(how).toContain("Gate text stays.");
    expect(how).not.toContain("Body text");
    expect(text(out)).not.toContain("Body text 1");
  });

  it("leaves out and counts a landed slice whose Status cell is numbered (RISA-4041)", () => {
    const out = text(digestLines({ ...base, planText: plan(numbered) }));
    expect(out).not.toContain("Body text 1");
    expect(out).toContain("Body text 2");
    expect(out).toMatch(/\b1 merged slice/);
  });

  it("prints the other parts and no open wave for a plan with no Status table", () => {
    const out = text(
      digestLines({
        ...base,
        planText: "# p\n\n## Status\n\n**Now:** idle.\n\n## How to run this plan\n\nGo.\n",
      }),
    );
    expect(out).toContain("no open wave");
    expect(out).toContain("**Now:** idle.");
    expect(out).toContain("Go.");
    expect(out).toContain("none");
    expect(out).toContain("clean");
  });
});

describe("digestLines: jobs, anchors, preferences", () => {
  const rec = (id, fields) => ({
    id,
    state: "running",
    started: "2026-12-15T10:00:00.000Z",
    cwd: "/x",
    runnerPid: 1,
    cmd: ["risa", "check"],
    ...fields,
  });
  const now = Date.parse("2026-12-15T10:05:00.000Z");
  const jobs = [
    rec("j-topic", { data: { topic: "gizmo" } }),
    rec("j-owner", { owner: "prd-gizmo" }),
    rec("j-checkout", { checkout: "/repo/.loops/gizmo" }),
    rec("j-other", { topic: "widget", owner: "prd-widget", checkout: "/repo/.loops/widget" }),
    rec("j-gone", { topic: "gizmo" }),
    rec("j-namesake", { checkout: "/elsewhere/gizmo" }),
  ];
  const checkout = "/repo/.loops/gizmo";
  const alive = (r) => r.id !== "j-gone";

  it("lists the topic's live jobs by topic, owner or checkout, leaving out other topics and lost ones", () => {
    const out = text(digestLines({ ...base, checkout, planText: plan(bare), jobs, now, alive }));
    for (const id of ["j-topic", "j-owner", "j-checkout"]) expect(out).toContain(id);
    expect(out).not.toContain("j-other");
    expect(out).not.toContain("j-namesake");
    expect(out).not.toContain("j-gone");
    expect(out).toContain("5m risa check");
  });

  it("counts a record with only a cwd in the topic's checkout (RISA-4021)", () => {
    const dir = realpathSync(testTempDir("start-digest-cwd-"));
    const kept = join(dir, "jobs");
    writeRecord(kept, rec("j-cwd", { cwd: dir }));
    const out = text(
      digestLines({
        ...base,
        checkout: dir,
        planText: plan(bare),
        jobs: readRecords(jobsIn(kept)),
        now,
        alive,
      }),
    );
    expect(out).toContain("j-cwd");
  });

  it("says none without jobs", () => {
    const out = digestLines({ ...base, planText: plan(bare), jobs: [jobs[3]], now, alive });
    expect(out[out.indexOf("### Jobs") + 1]).toBe("none");
  });

  it("lists a miss and a warning, or says clean", () => {
    const flagged = text(
      digestLines({
        ...base,
        planText: plan(bare),
        anchors: {
          summary: "1 anchor(s) missing",
          misses: ["slice 2: `x.ts` missing"],
          warnings: ["slice 3: odd"],
        },
      }),
    );
    expect(flagged).toContain("slice 2: `x.ts` missing");
    expect(flagged).toContain("slice 3: odd");
    expect(text(digestLines({ ...base, planText: plan(bare) }))).toContain("### Anchors\nclean");
  });

  it("gives one line per preference's bold lead and the full-text line", () => {
    const prefs = "# Prefs\n\n- **Be brief.** Long text\n  that goes on.\n- **Ask first:** more.\n\nProse.\n";
    const out = digestLines({ ...base, planText: plan(bare), prefsText: prefs });
    const at = out.indexOf("### Preferences");
    expect(out.slice(at + 1)).toEqual(["- Be brief", "- Ask first", "full text: `risa backlog prefs show`"]);
  });
});

describe("startDigest", () => {
  function worktree() {
    const dir = testTempDir("start-digest-");
    const git = (...a) => {
      const r = runShort("git", ["-C", dir, ...a]);
      if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    };
    git("init", "-q", "-b", "main");
    mkdirSync(join(dir, "plans"));
    writeFileSync(join(dir, "plans", "gizmo-plan.md"), plan(numbered));
    const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    config.paths.preferences = "prefs.md";
    writeFileSync(join(dir, "risa.json"), JSON.stringify(config));
    writeFileSync(join(dir, "prefs.md"), "- **Keep it fictional.** x\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    const jobs = join(dir, "jobs");
    mkdirSync(jobs);
    writeFileSync(
      join(jobs, "j1.json"),
      JSON.stringify({
        id: "j1",
        state: "done",
        started: "2026-12-15T10:00:00.000Z",
        cwd: dir,
        topic: "gizmo",
      }),
    );
    const env = {
      ...process.env,
      RISA_JOBS_DIR: jobs,
      RISA_CONFIG: join(dir, "risa.json"),
      RISA_CONFIG_FOUND: "",
    };
    return { dir, env };
  }

  it("prints all seven parts from a plan file and a job store", () => {
    const { dir, env } = worktree();
    const lines = startDigest({ topic: "gizmo", cwd: dir, env, plans: "plans", trunk: "main" });
    for (const head of [
      "Status",
      "How to run this plan",
      "Slices to run",
      "The open wave",
      "Jobs",
      "Anchors",
      "Preferences",
    ])
      expect(lines.some((l) => l.startsWith(`### ${head}`))).toBe(true);
    expect(text(lines)).toContain("- Keep it fictional");
  });

  it("leaves out a slice the trunk's commit subjects name merged (RISA-4041)", () => {
    const { dir, env } = worktree();
    runShort("git", [
      "-C",
      dir,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "feat(gizmo): beta (slice 2)",
    ]);
    const out = text(startDigest({ topic: "gizmo", cwd: dir, env, plans: "plans", trunk: "main" }));
    expect(out).not.toContain("Body text 2");
    expect(out).toContain("Body text 3");
    expect(out).toContain("`plans/gizmo-plan.md`");
  });

  it("lists the anchors run's miss and summary for a plan path missing on the trunk (RISA-4023)", () => {
    const { dir, env } = worktree();
    const file = join(dir, "plans", "gizmo-plan.md");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace("Body text 2", "Edits `loops/nowhere-here.ts`. Body text 2"),
    );
    const lines = startDigest({ topic: "gizmo", cwd: dir, env, plans: "plans", trunk: "main" });
    const part = lines.slice(lines.indexOf("### Anchors") + 1, lines.indexOf("### Preferences"));
    expect(part.some((l) => l.includes("nowhere-here.ts"))).toBe(true);
    expect(part).not.toContain("clean");
    expect(part.length).toBeGreaterThan(2);
  });

  it("throws not in a git repo outside one (RISA-4022)", () => {
    const dir = testTempDir("start-digest-nogit-");
    expect(() =>
      startDigest({ topic: "gizmo", cwd: dir, env: process.env, plans: "plans", trunk: "main" }),
    ).toThrow("not in a git repo");
  });

  it("throws naming the path when the plan is missing", () => {
    const { dir, env } = worktree();
    expect(() => startDigest({ topic: "nope", cwd: dir, env, plans: "plans", trunk: "main" })).toThrow(
      join(dir, "plans", "nope-plan.md"),
    );
  });
});
