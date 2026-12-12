// escapes.mjs: each rule on fixture landings and bugs (reopen, named, files), the
// seven-day window, a bug matching two rules counted once, common files set aside from
// the files rule only (and nothing common below the floor); bugsOf on plain items;
// readLandings on a temp repo; and `metrics escapes` on a fictional sample project,
// its text and --json.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { backlogIds } from "../config/config.mjs";
import { bugsOf, escapeTotals, escapes, formatEscapes, readLandings } from "./escapes.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const IDS = backlogIds({ backlog: { idPrefix: "SAM" } });
const METRICS = new URL("./metrics.mjs", import.meta.url).pathname;

const landing = (sha, date, ids, files) => ({ sha, date, ids, files });
const bug = (id, fields = {}) => ({ id, filed: null, named: [], reopens: [], commits: [], ...fields });
const FILES = { c1: ["garden/beds.mjs"], c2: ["fence/posts.mjs", "garden/soil.mjs"], c3: ["shed/door.mjs"] };
const filesOf = (c) => FILES[c] ?? [];

describe("escapes", () => {
  const L = landing(
    "aaaa1111",
    "2026-03-02T10:00:00Z",
    ["SAM-1", "SAM-2"],
    ["garden/beds.mjs", "garden/soil.mjs"],
  );
  const run = (bugs) => escapes({ landings: [L], bugs, filesOf }).landings[0].escapes;

  it("matches each rule on its own case", () => {
    expect(run([bug("SAM-1", { reopens: ["2026-03-05"] })])).toEqual([{ id: "SAM-1", rules: ["reopen"] }]);
    expect(run([bug("SAM-9", { filed: "2026-03-04", named: ["SAM-2"] })])).toEqual([
      { id: "SAM-9", rules: ["named"] },
    ]);
    expect(run([bug("SAM-9", { filed: "2026-03-04", commits: ["c1"] })])).toEqual([
      { id: "SAM-9", rules: ["files"] },
    ]);
  });

  it("leaves out what misses every rule", () => {
    // Another item reopened, another named, another file touched, and a reopen before the landing.
    expect(run([bug("SAM-5", { reopens: ["2026-03-04"] })])).toEqual([]);
    expect(run([bug("SAM-9", { filed: "2026-03-04", named: ["SAM-7"], commits: ["c3"] })])).toEqual([]);
    expect(run([bug("SAM-1", { reopens: ["2026-03-01"] })])).toEqual([]);
    // The landing's own bug is its fix, not its escape.
    expect(run([bug("SAM-2", { filed: "2026-03-03", commits: ["c1"] })])).toEqual([]);
    // Filed before the landing.
    expect(run([bug("SAM-9", { filed: "2026-03-01", named: ["SAM-1"] })])).toEqual([]);
  });

  it("counts a bug filed seven days after, and none filed eight days after", () => {
    expect(run([bug("SAM-9", { filed: "2026-03-09", named: ["SAM-1"] })])).toHaveLength(1);
    expect(run([bug("SAM-9", { filed: "2026-03-10", named: ["SAM-1"], commits: ["c2"] })])).toEqual([]);
    expect(run([bug("SAM-1", { reopens: ["2026-03-10"] })])).toEqual([]);
  });

  it("counts a bug matching two rules once, naming both", () => {
    const result = escapes({
      landings: [L],
      bugs: [bug("SAM-9", { filed: "2026-03-03", named: ["SAM-1"], commits: ["c2"] })],
      filesOf,
    });
    expect(result.landings[0].escapes).toEqual([{ id: "SAM-9", rules: ["named", "files"] }]);
    expect(escapeTotals(result)).toEqual({
      landings: 1,
      withEscapes: 1,
      escapes: 1,
      rate: 1,
      byKind: { reopen: 0, named: 1, files: 1 },
    });
  });

  it("counts escapes by kind, once per rule, and prints the line", () => {
    const result = escapes({
      landings: [L],
      bugs: [
        bug("SAM-1", { reopens: ["2026-03-03"] }),
        bug("SAM-8", { filed: "2026-03-03", named: ["SAM-1"] }),
        bug("SAM-9", { filed: "2026-03-03", named: ["SAM-2"], commits: ["c2"] }),
        bug("SAM-7", { filed: "2026-03-03", named: ["SAM-1"] }),
      ],
      filesOf,
    });
    expect(escapeTotals(result).byKind).toEqual({ reopen: 1, named: 3, files: 1 });
    expect(formatEscapes(result)).toContain("by kind: reopen 1 · named 3 · files 1");
  });

  it("prints a line per landing with escapes, then the totals", () => {
    const quiet = landing("bbbb2222", "2026-03-20T10:00:00Z", ["SAM-3"], ["shed/roof.mjs"]);
    const result = escapes({
      landings: [quiet, L],
      bugs: [bug("SAM-9", { filed: "2026-03-03", named: ["SAM-1"], commits: ["c2"] })],
      filesOf,
    });
    expect(formatEscapes(result, "2026-03-01").split("\n")).toEqual([
      "Bug escapes since 2026-03-01 (bugs filed within 7 days of a landing)",
      "  2026-03-02 aaaa1111 (SAM-1, SAM-2): SAM-9 named, files",
      "Landings: 2, 1 with escapes (50.0%); escapes 1",
      "by kind: reopen 0 · named 1 · files 1",
      "Common files set aside from the files rule: 0",
    ]);
  });
});

describe("escapes: common files", () => {
  // Ten landings all change the hot file; garden/beds.mjs is the first's alone.
  const HOT = "loops/hot.mjs";
  const lands = Array.from({ length: 10 }, (_, i) =>
    landing(`l${i}`, `2026-03-0${Math.min(i + 1, 9)}T10:00:00Z`, [`SAM-${i + 1}`], [HOT, `bed${i}.mjs`]),
  );
  lands[0].files.push("garden/beds.mjs");
  const OF = { hot: [HOT], beds: ["garden/beds.mjs"] };
  const of = (c) => OF[c] ?? [];
  const at = (result, sha) => result.landings.find((l) => l.sha === sha).escapes;

  it("sets aside a file most landings change from the files rule only", () => {
    const result = escapes({
      landings: lands,
      bugs: [
        bug("SAM-90", { filed: "2026-03-01", commits: ["hot"] }),
        bug("SAM-91", { filed: "2026-03-01", commits: ["beds"] }),
        bug("SAM-92", { filed: "2026-03-01", named: ["SAM-1"], commits: ["hot"] }),
        bug("SAM-1", { reopens: ["2026-03-02"] }),
      ],
      filesOf: of,
    });
    expect(result.common).toEqual([HOT]);
    expect(at(result, "l0")).toEqual([
      { id: "SAM-91", rules: ["files"] },
      { id: "SAM-92", rules: ["named"] },
      { id: "SAM-1", rules: ["reopen"] },
    ]);
    expect(result.landings.every((l) => !l.escapes.some((e) => e.id === "SAM-90"))).toBe(true);
    const text = formatEscapes(result).split("\n");
    expect(text.at(-1)).toBe(`Common files set aside from the files rule: 1 (${HOT})`);
  });

  it("finds nothing common below the floor", () => {
    const two = lands.slice(0, 2);
    const result = escapes({
      landings: two,
      bugs: [bug("SAM-90", { filed: "2026-03-01", commits: ["hot"] })],
      filesOf: of,
    });
    expect(result.common).toEqual([]);
    expect(at(result, "l0")).toEqual([{ id: "SAM-90", rules: ["files"] }]);
  });

  it("names up to five common files, then how many more", () => {
    const many = Array.from({ length: 7 }, (_, i) => `f${i}.mjs`);
    const result = escapes({
      landings: lands.map((l) => ({ ...l, files: many })),
      bugs: [],
      filesOf: of,
    });
    expect(formatEscapes(result).split("\n").at(-1)).toBe(
      "Common files set aside from the files rule: 7 (f0.mjs, f1.mjs, f2.mjs, f3.mjs, f4.mjs, and 2 more)",
    );
  });
});

describe("bugsOf", () => {
  it("reads a bug's filing date, named ids, reopens and commits; another item only by its reopens", () => {
    const items = [
      {
        id: "SAM-9",
        type: "bug",
        commit: "abc1234",
        notes:
          "- 2026-03-03 (Pat Example): beds wilt after sam-1, see SAM-9 and B-4\n" +
          "- 2026-03-04 (Pat Example): also SAM-2\n- Reopened (2026-03-06, Pat Example): again",
      },
      {
        id: "SAM-1",
        type: "feature",
        commit: "",
        notes: "- 2026-03-01 (Lee): beds\n- Reopened (2026-03-05, Lee): wilts",
      },
      { id: "SAM-3", type: "feature", commit: "def5678", notes: "- 2026-03-01 (Lee): shed" },
      { id: "SAM-4", type: "bug", commit: "", notes: "Free text, no dated note" },
    ];
    expect(bugsOf(items, IDS)).toEqual([
      { id: "SAM-9", filed: "2026-03-03", named: ["SAM-1"], reopens: ["2026-03-06"], commits: ["abc1234"] },
      { id: "SAM-1", filed: null, named: [], reopens: ["2026-03-05"], commits: [] },
      { id: "SAM-4", filed: null, named: [], reopens: [], commits: [] },
    ]);
  });
});

/** A temp repo on main: two landings (merges of topic branches) and a fix commit, dated. */
function fixtureRepo() {
  const repo = testTempDir("escapes-repo-");
  const env = (date) => ({
    ...process.env,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
    GIT_AUTHOR_NAME: "Pat Example",
    GIT_AUTHOR_EMAIL: "pat@example.test",
    GIT_COMMITTER_NAME: "Pat Example",
    GIT_COMMITTER_EMAIL: "pat@example.test",
  });
  const git = (date, ...args) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env: env(date), stdio: "pipe" }).trim();
  const write = (file, text) => {
    mkdirSync(join(repo, file, ".."), { recursive: true });
    writeFileSync(join(repo, file), text);
  };
  const T0 = "2026-03-01T09:00:00Z";
  git(T0, "init", "-q", "-b", "main");
  write("garden/beds.mjs", "export const beds = 1;\n");
  write("fence/posts.mjs", "export const posts = 1;\n");
  git(T0, "add", "-A");
  git(T0, "commit", "-q", "-m", "chore: start");
  const land = (date, branch, file, subject) => {
    git(date, "checkout", "-q", "-b", branch);
    write(file, `// ${branch}\n`);
    git(date, "commit", "-q", "-am", `feat: ${branch}`);
    git(date, "checkout", "-q", "main");
    git(date, "merge", "-q", "--no-ff", "-m", subject, branch);
    return git(date, "rev-parse", "HEAD");
  };
  const l1 = land(
    "2026-03-02T10:00:00Z",
    "topic/garden",
    "garden/beds.mjs",
    "feat(garden): beds (wave 1, SAM-1)",
  );
  const l2 = land("2026-03-05T10:00:00Z", "topic/fence", "fence/posts.mjs", "feat(fence): posts (SAM-2)");
  write("garden/beds.mjs", "export const beds = 2;\n");
  git("2026-03-06T10:00:00Z", "commit", "-q", "-am", "fix(garden): beds wilt (SAM-10)");
  const fix = git("2026-03-06T10:00:00Z", "rev-parse", "HEAD");
  return { repo, l1, l2, fix };
}

describe("readLandings", () => {
  it("returns each first-parent merge's ids, date and changed files, newest first", () => {
    const { repo, l1, l2 } = fixtureRepo();
    const got = readLandings(repo, "main", undefined, { ids: IDS });
    expect(got.map((l) => ({ ...l, date: Date.parse(l.date) }))).toEqual([
      { sha: l2, date: Date.parse("2026-03-05T10:00:00Z"), ids: ["SAM-2"], files: ["fence/posts.mjs"] },
      { sha: l1, date: Date.parse("2026-03-02T10:00:00Z"), ids: ["SAM-1"], files: ["garden/beds.mjs"] },
    ]);
    expect(readLandings(repo, "main", "2026-03-03", { ids: IDS }).map((l) => l.sha)).toEqual([l2]);
  });
});

describe("metrics escapes", () => {
  it("prints the per-landing lines and the rate; --json matches", () => {
    const { repo, l1, l2, fix } = fixtureRepo();
    const items = [
      "### SAM-1 · feature · Garden beds\n- status: triaged\n\n- 2026-02-20 (Lee): beds",
      "### SAM-2 · feature · Fence posts\n- status: triaged\n\n- 2026-02-21 (Lee): posts\n- Reopened (2026-03-08, Lee): they lean",
      `### SAM-10 · bug · Beds wilt\n- status: landed\n- commit: ${fix.slice(0, 7)}\n\n- 2026-03-06 (Pat Example): beds wilt`,
      "### SAM-11 · bug · Beds flood\n- status: triaged\n\n- 2026-03-04 (Pat Example): since SAM-1 the beds flood",
      "### SAM-12 · bug · Old gate\n- status: triaged\n\n- 2026-03-20 (Pat Example): SAM-2's gate sticks",
    ];
    mkdirSync(join(repo, "work"), { recursive: true });
    writeFileSync(
      join(repo, "work/backlog.md"),
      `# Backlog\n\n## Items\n\n${items.slice(0, 3).join("\n\n")}\n`,
    );
    writeFileSync(join(repo, "work/archive.md"), `# Archive\n\n## Items\n\n${items.slice(3).join("\n\n")}\n`);
    const env = { ...process.env, RISA_CONFIG: SAMPLE_CONFIG };
    delete env.RISA_CONFIG_FOUND;
    const metrics = (...args) => {
      const r = runGroup(
        process.execPath,
        [METRICS, "--main", repo, "escapes", "--since", "2026-03-01", ...args],
        {
          cwd: repo,
          env,
          encoding: "utf8",
          limit: 60,
        },
      );
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      return String(r.stdout);
    };
    expect(metrics().trim().split("\n")).toEqual([
      "Bug escapes since 2026-03-01 (bugs filed within 7 days of a landing)",
      `  2026-03-05 ${l2.slice(0, 8)} (SAM-2): SAM-2 reopen`,
      `  2026-03-02 ${l1.slice(0, 8)} (SAM-1): SAM-10 files; SAM-11 named`,
      "Landings: 2, 2 with escapes (100.0%); escapes 3",
      "by kind: reopen 1 · named 1 · files 1",
      "Common files set aside from the files rule: 0",
    ]);
    const json = JSON.parse(metrics("--json"));
    expect(json).toMatchObject({
      since: "2026-03-01",
      days: 7,
      landings: 2,
      withEscapes: 2,
      escapes: 3,
      rate: 1,
      byKind: { reopen: 1, named: 1, files: 1 },
      common: [],
    });
    expect(json.byLanding.map((l) => [l.sha, l.escapes])).toEqual([
      [l2, [{ id: "SAM-2", rules: ["reopen"] }]],
      [
        l1,
        [
          { id: "SAM-10", rules: ["files"] },
          { id: "SAM-11", rules: ["named"] },
        ],
      ],
    ]);
  });
});
