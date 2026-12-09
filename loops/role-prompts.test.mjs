// The researcher's and the task's prompts (prompt.sh researcher|task, prompts/researcher.sh
// and task.sh; session-roles, RISA-2082), rendered through prompt-render.mjs on the
// sample project: what each must name, the flavor line only on the researcher's, the
// brief's _From the user_ lines quoted, and the refusals (an empty brief; a task
// without one).
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { renderPrompts, renderSections } from "./prompt-render.mjs";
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
  const rendered = renderSections(SAMPLE_CONFIG, { cases: Object.values(cases) });
  Object.keys(cases).forEach((key, i) => {
    const m = /^===== .* \(exit (\d+)\)\n([\s\S]*)$/.exec(rendered[i].text);
    if (!m) throw new Error(`unparsed case ${key}`);
    runs.set(key, { code: Number(m[1]), out: m[2], err: rendered[i].stderr });
  });
});
afterAll(() => removeTemp(dir));

// The ask format (RISA-2095): only the roles the user talks to carry it, and its text
// lives only in shared.sh, so a change reaches each of them.
const ASK_FORMAT = "**The ask format:** before each question to the user";
describe("the ask format rule", () => {
  /** @type {Map<string, string>} */
  const outs = new Map();
  beforeAll(() => {
    const cases = {
      backlog: ["backlog"],
      coordinator: ["coordinator"],
      hotfixUser: ["hotfix", "h", "the menu closes twice"],
      hotfixCoordinator: ["hotfix", "r", "the menu closes twice"],
      orchestrator: ["orchestrator", "T"],
      slice: ["slice", "T", "1"],
      planner: ["plan", "T"],
    };
    const text = renderPrompts(SAMPLE_CONFIG, { cases: Object.values(cases) });
    const parts = text.split(/^===== /m).slice(1);
    Object.keys(cases).forEach((key, i) => outs.set(key, parts[i] ?? ""));
  });

  it("is in the interactive roles' prompts and in no relayed role's", () => {
    for (const key of ["researcher", "task"]) expect(run(key).out, key).toContain(ASK_FORMAT);
    for (const key of ["backlog", "coordinator", "hotfixUser"])
      expect(outs.get(key), key).toContain(ASK_FORMAT);
    for (const key of ["hotfixCoordinator", "orchestrator", "slice", "planner"]) {
      expect(outs.get(key), key).toMatch(/\(exit 0\)/);
      expect(outs.get(key), key).not.toContain(ASK_FORMAT);
    }
  });

  // RISA-3108: auto mode denies a slice agent's `stack down`; the hand-off's read runs it.
  it("asks no slice agent to run stack down", () => {
    expect(outs.get("slice")).toMatch(/\(exit 0\)/);
    expect(outs.get("slice")).not.toMatch(/stack down`/);
  });

  // RISA-2222: the dialog covers the text above it, so the explanation is its own
  // message and the reply still ends with a self-contained AskUserQuestion that pings.
  it("sends the explanation in its own message before the AskUserQuestion", () => {
    for (const key of ["backlog", "coordinator", "hotfixUser"]) {
      const rule = /\*\*The ask format:\*\*[^\n]*/.exec(outs.get(key) ?? "")?.[0] ?? "";
      expect(rule, key).toContain("The explanation is its own message, sent first");
      expect(rule, key).toContain("always end the same reply with one short AskUserQuestion");
      expect(rule, key).toContain("full text above");
    }
  });

  it("has its text only in shared.sh", () => {
    const prompts = join(import.meta.dirname, "prompts");
    const holders = readdirSync(prompts).filter((f) =>
      readFileSync(join(prompts, f), "utf8").includes("The ask format:"),
    );
    expect(holders).toEqual(["shared.sh"]);
  });
});

const run = (/** @type {string} */ key) =>
  /** @type {{ code: number, out: string, err: string }} */ (runs.get(key));
const FLAVOR = /^- You are .+: let a light touch/m;
const OVERRIDE = "When the user tells you to do one of the backlog session's jobs";

// Neither role has a handbook (role-docs, RISA-2088): each prompt writes its own bye
// checks in place, never the backlog handbook's, and keeps bye's run-then-ask steps.
const BYE_STEPS =
  "then run `risa bye`. Clean, it ends this session: say nothing after it. Otherwise ask the user about each open thing it lists";
describe("the bye line", () => {
  it("holds each role's own checks and names no backlog handbook", () => {
    const checks = {
      researcher: "first check that what you found is saved (`risa research`) and reported to whoever asked,",
      task: "first check that each command of your brief is finished, or its state reported to the coordinator,",
    };
    for (const [key, own] of Object.entries(checks)) {
      const { out } = run(key);
      expect(out, key).not.toContain("`risa doc backlog`");
      expect(out, key).toContain(`- **A message of just 'bye'** (from the phone too): ${own} ${BYE_STEPS}`);
    }
  });
});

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
    expect(out).toContain('`risa message sample --to coordinator "<text>"`');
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
