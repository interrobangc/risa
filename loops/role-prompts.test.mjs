// The researcher's and the task's prompts (prompt.sh researcher|task, prompts/researcher.sh
// and task.sh; session-roles, RISA-2082), rendered through prompt-render.mjs on the
// sample project: what each must name, the flavor line only on the researcher's, the
// brief's _From the user_ lines quoted, and the refusals (an empty brief; a task
// without one).
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { renderPrompts } from "./prompt-render.mjs";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { removeTemp, tempDir } from "./test-temp.mjs";

const QUOTE = '- 2026-12-04: "ship v1.4 once the queue is clear"';
/** @type {string} */ let dir;
/** @type {Map<string, { code: number, out: string, err: string }>} */
const runs = new Map();

beforeAll(() => {
  dir = tempDir("role-prompts-");
  const brief = join(dir, "brief.md");
  const empty = join(dir, "empty.md");
  writeFileSync(brief, `## From the user\n\n${QUOTE}\n\n## Steps\n\n1. risa ship 1.4.0\n`);
  writeFileSync(empty, " \n\n");
  const cases = {
    researcher: ["researcher", "flows"],
    researcherBrief: ["researcher", "flows", "--brief", brief],
    researcherEmpty: ["researcher", "flows", "--brief", empty],
    task: ["task", "ship-v1", "--brief", brief],
    taskEmpty: ["task", "ship-v1", "--brief", empty],
    taskBare: ["task", "ship-v1"],
  };
  const text = renderPrompts(SAMPLE_CONFIG, { cases: Object.values(cases) });
  const parts = text.split(/^===== /m).slice(1);
  Object.keys(cases).forEach((key, i) => {
    const m = /^.* \(exit (\d+)\)\n([\s\S]*)----- stderr\n([\s\S]*)$/.exec(parts[i]);
    if (!m) throw new Error(`unparsed case ${key}`);
    runs.set(key, { code: Number(m[1]), out: m[2], err: m[3] });
  });
});
afterAll(() => removeTemp(dir));

const run = (/** @type {string} */ key) =>
  /** @type {{ code: number, out: string, err: string }} */ (runs.get(key));
const FLAVOR = /^- You are .+: let a light touch/m;
const OVERRIDE = "When the user tells you to do one of the backlog session's jobs";

describe("prompt.sh researcher", () => {
  it("names the research notes, the index layout, the read-only bans and the override rule, and wears a flavor line", () => {
    const { code, out } = run("researcher");
    expect(code).toBe(0);
    for (const cmd of ["`risa research append <topic>", "`risa research edit <topic>"])
      expect(out).toContain(cmd);
    expect(out).toContain("`<topic>-<sub>`");
    for (const ban of [
      "no commits",
      "no `risa backlog` writes",
      "no PRD holds or row moves",
      "hotfixes or jobs",
    ])
      expect(out).toContain(ban);
    expect(out).toContain(OVERRIDE);
    expect(out).toMatch(FLAVOR);
  });

  it("quotes a brief's From the user lines; an empty brief refuses", () => {
    const { code, out } = run("researcherBrief");
    expect(code).toBe(0);
    expect(out).toContain(QUOTE);
    expect(out).toContain("_From the user_ lines, which quote the user");
    expect(run("researcherEmpty").code).toBe(1);
    expect(run("researcherEmpty").out).toBe("");
  });
});

describe("prompt.sh task", () => {
  it("routes off-path questions to the coordinator, or an ask with none; no edits, no rotation, no flavor", () => {
    const { code, out } = run("task");
    expect(code).toBe(0);
    expect(out).toContain('`risa message sample "<text>"`');
    expect(out).toContain("`coordinator: none`");
    expect(out).toContain("`risa ask --topic ship-v1 --question");
    expect(out).toContain("No file edits");
    expect(out).toContain("never run `risa rotate --self`");
    expect(out).toContain("`risa ask --topic ship-v1 --report");
    expect(out).toContain("`risa bye`");
    expect(out).toContain(OVERRIDE);
    expect(out).not.toMatch(FLAVOR);
    expect(out).toContain(QUOTE);
  });

  it("refuses an empty brief, and no brief at all: a task is its brief", () => {
    for (const key of ["taskEmpty", "taskBare"]) {
      expect(run(key).code, key).toBe(1);
      expect(run(key).out, key).toBe("");
    }
  });
});
