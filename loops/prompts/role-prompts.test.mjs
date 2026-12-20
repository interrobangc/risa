// The researcher's and the task's prompts (prompt.sh researcher|task, prompts/researcher.md
// and task.md; session-roles, RISA-2082), rendered through prompts/prompt-render.ts on the
// sample project: what each must name, the flavor line only on the researcher's, the
// brief's _From the user_ lines quoted, and the refusals (an empty brief; a task
// without one).
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { addRow, renderTable } from "../../backlog/registry.ts";
import { cardSection } from "../asks/card-section.ts";
import { renderPrompts, renderSections } from "./prompt-render.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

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
// lives only in shared.md, so a change reaches each of them.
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

  // RISA-2222: the dialog covers the text above it, so the explanation is its own
  // message and the reply still ends with a self-contained AskUserQuestion that pings.
  it("sends the explanation in its own message before the AskUserQuestion", () => {
    for (const key of ["backlog", "coordinator", "hotfixUser"]) {
      const rule = /\*\*The ask format:\*\*[^\n]*/.exec(outs.get(key) ?? "")?.[0] ?? "";
      expect(rule, key).toContain("The explanation is its own message, sent first");
      expect(rule, key).toContain("ask in words");
      expect(rule, key).toContain("past about five lines");
      expect(rule, key).toContain("one short AskUserQuestion");
      expect(rule, key).not.toContain("always end the same reply");
    }
    for (const [key, out] of outs) expect(out, key).not.toMatch(/always end the same reply with/i);
  });

  // RISA-2587: lanes and budget move only on the user's order, never the coordinator's own call.
  it("leaves the coordinator no budget call of its own: a budget or lane share waits for the user's order", () => {
    const from = /^- \*\*From the backlog session:\*\*[^\n]*/m.exec(outs.get("coordinator") ?? "")?.[0] ?? "";
    const own = /Yours: ([^;]*);/.exec(from)?.[1] ?? "";
    expect(own).toContain("rank call the user didn't state");
    expect(own).not.toContain("budget");
    expect(from).toContain("a budget or lane-share change");
    expect(from).toContain("is made only on the user's order, passed on by the backlog session");
  });

  // RISA-1619: the Agent tool runs no shell, so a `$(…)` prompt reaches the agent as text.
  it("tells the orchestrator to brief a slice agent by file, the Agent tool running no shell", () => {
    const wave = /^- Run a wave:[^\n]*/m.exec(outs.get("orchestrator") ?? "")?.[0] ?? "";
    expect(wave).toContain("the Agent tool runs no shell");
    expect(wave).toContain("save that output to a file");
    expect(wave).toContain("Read that file whole first");
  });

  it("has its text only in shared.md", () => {
    const prompts = import.meta.dirname;
    // Files only: code-read/ holds the code-read Markdown, not a bash prompt.
    const holders = readdirSync(prompts, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .filter(
        (f) => !f.endsWith(".test.mjs") && readFileSync(join(prompts, f), "utf8").includes("The ask format:"),
      );
    expect(holders).toEqual(["shared.md"]);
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

// RISA-2390: a session's Remote Control name is `<role> (<project>)`, so a bare
// `coordinator` in SendMessage or ListAgents matches every project's coordinator on the
// account. The message-fallback fragment names the qualified one, from the project.
describe("the SendMessage name of a project session", () => {
  const ROLES = {
    hotfix: ["hotfix", "r", "the menu closes twice"],
    orchestrator: ["orchestrator", "T"],
    coordinator: ["coordinator"],
    backlog: ["backlog"],
    tender: ["tender"],
  };
  /** @type {Map<string, Map<string, string>>} */
  const byProject = new Map();
  beforeAll(() => {
    const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    for (const name of ["alpha", "beta"]) {
      const config = join(dir, `${name}.json`);
      writeFileSync(config, JSON.stringify({ ...sample, name }, null, 2));
      const parts = renderPrompts(config, { cases: Object.values(ROLES) })
        .split(/^===== /m)
        .slice(1);
      byProject.set(name, new Map(Object.keys(ROLES).map((key, i) => [key, parts[i] ?? ""])));
    }
  });
  const out = (/** @type {string} */ name, /** @type {string} */ key) => byProject.get(name)?.get(key) ?? "";
  /** Each sentence that names SendMessage or ListAgents. */
  const sendSentences = (/** @type {string} */ text) =>
    text.split(/(?<=\.)\s+|\n/).filter((s) => /SendMessage|ListAgents/.test(s));

  it("offers `coordinator (<project>)` and `backlog (<project>)`, never the bare role", () => {
    for (const key of Object.keys(ROLES)) {
      const t = out("alpha", key);
      expect(t, key).toMatch(/\(exit 0\)/);
      expect(t, key).toContain(
        "A SendMessage or ListAgents name for a project session is its Remote Control name, `<role> (alpha)` (`coordinator (alpha)`, `backlog (alpha)`), never the bare role",
      );
      for (const s of sendSentences(t)) {
        expect(s, key).not.toMatch(/SendMessage (to )?(the )?`?coordinator`?(?! \()/);
        expect(s, key).not.toMatch(/ListAgents[^.]*`coordinator`/);
      }
    }
  });

  it("derives the name from the project", () => {
    for (const key of Object.keys(ROLES)) {
      const beta = out("beta", key);
      expect(beta, key).toContain("`coordinator (beta)`");
      expect(beta, key).not.toContain("`coordinator (alpha)`");
      expect(out("alpha", key), key).not.toContain("`coordinator (beta)`");
    }
  });

  it("still sends a failed SendMessage again by the message command", () => {
    for (const key of Object.keys(ROLES))
      expect(out("alpha", key), key).toMatch(
        /SendMessage is only the faster path within one account, and one that fails, with any error \(`session is not active` included\), is never dropped: send the same text by that command\./,
      );
  });
});

// lean-start slice 3: the orchestrator starts from the digest; other roles keep their reads.
describe("the orchestrator's start", () => {
  /** @type {Map<string, string>} */
  const outs = new Map();
  beforeAll(() => {
    const cases = { orchestrator: ["orchestrator", "T"], planner: ["plan", "T"], backlog: ["backlog"] };
    const parts = renderPrompts(SAMPLE_CONFIG, { cases: Object.values(cases) })
      .split(/^===== /m)
      .slice(1);
    Object.keys(cases).forEach((key, i) => outs.set(key, parts[i] ?? ""));
  });

  it("runs the digest for its topic and no longer reads the preferences or the whole plan at start", () => {
    const out = outs.get("orchestrator") ?? "";
    expect(out).toContain("`risa orchestrator start T`");
    expect(out).not.toMatch(/`[^`]*backlog prefs show`[^.]*\bstart\b|Read the preferences/);
    expect(out).not.toContain("Then read ");
    expect(out).toContain("risa doc orchestrator");
  });

  it("leaves the planner's and the backlog session's preferences reads in place", () => {
    for (const key of ["planner", "backlog"]) expect(outs.get(key), key).toMatch(/preferences/i);
    expect(outs.get("planner")).toContain("handbook/taste.md");
    expect(outs.get("backlog")).toContain("handbook/taste.md");
  });
});

// RISA-4686: the topic prompt of a row flagged builder is the builder's, whatever asks for it.
describe("a builder topic's prompt", () => {
  const CARD = "Card: one lamp.\n\nWon't do: a second lamp.";
  const files = {
    "work/plans/lamp-prd.md": `# PRD: lamp\n\n${cardSection({ id: "a1", state: "answered", answer: "Build it as carded", text: CARD })}`,
    "work/plans/lamp-plan.md":
      "# Plan: lamp\n\n## Status\n\n| Part | Title | Wave | State | Merge |\n| ---- | ----- | ---- | ----- | ----- |\n| 1 | Lamp | 1 | to do | |\n\n## Part 1: Lamp\n",
    "work/plans/bare-prd.md": "# PRD: bare\n",
    "work/plans/torn-prd.md": "# PRD: torn\n\n## Card\n\nAsk a1, answered\n\n> A card.\n",
    "work/backlog.md": `# Backlog\n\n## Topics\n\n${renderTable(addRow(addRow([], "lamp", ["flags+=builder"]), "bare", ["flags+=builder"]).concat(addRow([], "torn", ["flags+=builder"]))).join("\n")}\n`,
  };
  /** @type {{ text: string, stderr: string, sections: string[] }[]} */
  let rows;
  beforeAll(() => {
    rows = renderSections(SAMPLE_CONFIG, {
      files,
      cases: [
        ["orchestrator", "lamp"],
        ["orchestrator", "lamp", "--resume", "--auto"],
        ["orchestrator", "bare"],
        ["orchestrator", "other"],
        ["plan", "lamp"],
        ["plan", "other"],
        ["orchestrator", "torn"],
      ],
    });
  });

  it("renders from a start and a resume; an unmarked topic keeps the orchestrator's", () => {
    const [start, resume, , other] = rows;
    for (const r of [start, resume]) {
      expect(r.text).toMatch(/\(exit 0\)/);
      expect(r.text).toContain("risa doc builder");
      expect(r.text).not.toContain("risa orchestrator start");
    }
    expect(start.sections).not.toContain("resume");
    expect(start.sections).toContain("attended");
    expect(resume.sections).toEqual(expect.arrayContaining(["resume", "run-through"]));
    expect(resume.text).toContain("land --resume");
    expect(other.text).toContain("risa orchestrator start other");
  });

  it("holds the card whole, and without it is under half the orchestrator's", () => {
    const [start, , bare, other] = rows;
    expect(start.text).toContain(CARD);
    expect(bare.sections).toContain("no-card");
    expect(rows[6].sections).toContain("bad-card");
    expect(rows[6].sections).not.toContain("no-card");
    expect(bare.text.length).toBeLessThan(other.text.length / 2);
  });

  it("sends its planner to the handbook's parts, and an unmarked topic's to slices", () => {
    const [marked, unmarked] = rows.slice(4, 6);
    expect(marked.text).toContain("A builder topic's plan");
    expect(marked.text).not.toMatch(/Opus because|Blocked by/);
    expect(unmarked.text).not.toContain("A builder topic's plan");
    expect(unmarked.text).toContain("Opus because");
  });
});
